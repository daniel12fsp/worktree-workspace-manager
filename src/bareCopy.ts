import { execFile } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function git(...args: string[]): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const { stdout } = await exec(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.file.allow=always",
      ...args,
    ],
    {
      env,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return stdout;
}

export async function inspectBareCopySource(
  source: string,
): Promise<{ branch: string; head: string }> {
  const gitFrom = (...args: string[]) => git("-C", source, ...args);
  const topLevel = (await gitFrom("rev-parse", "--show-toplevel")).replace(
    /\n$/,
    "",
  );
  if ((await realpath(source)) !== (await realpath(topLevel))) {
    throw new Error("Choose the root of a regular Git worktree.");
  }
  const branch = (await gitFrom("branch", "--show-current")).trim();
  if (!branch)
    throw new Error("Check out a branch before creating a bare copy.");
  const head = (
    await gitFrom("rev-parse", "--verify", "--quiet", "HEAD").catch(() => "")
  ).trim();
  if (!head) throw new Error("Commit your branch before creating a bare copy.");
  if (
    (await gitFrom("rev-parse", "--is-shallow-repository")).trim() === "true"
  ) {
    throw new Error("Fetch the full Git history before creating a bare copy.");
  }
  if (
    await gitFrom(
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignore-submodules=none",
    )
  ) {
    throw new Error(
      "Commit or back up your changes and clean the checkout before creating a bare copy.",
    );
  }
  return { branch, head };
}

export async function createBareCopy(
  source: string,
  requestedPath: string,
  confirmed: { branch: string; head: string },
): Promise<string> {
  const snapshot = await inspectBareCopySource(source);
  if (
    snapshot.branch !== confirmed.branch ||
    snapshot.head !== confirmed.head
  ) {
    throw new Error(
      "The checked-out branch changed. Review your branch and try again.",
    );
  }
  const destination = await validateDestination(source, requestedPath);
  const refArgs = [
    "for-each-ref",
    "--sort=refname",
    "--format=%(refname) %(objectname)",
    "refs/heads/",
    "refs/tags/",
  ];
  const refs = await git("-C", source, ...refArgs);
  await mkdir(destination);
  try {
    const gitDir = path.join(destination, ".bare");
    await git(
      "clone",
      "--mirror",
      "--no-local",
      "--origin=origin",
      "--template=",
      "--",
      path.resolve(source),
      gitDir,
    );
    // Preserve copied refs without leaving a mirror remote pointed at the original.
    const gitInCopy = (...args: string[]) =>
      git(`--git-dir=${gitDir}`, ...args);
    await gitInCopy("config", "--local", "--remove-section", "remote.origin");
    if ((await gitInCopy(...refArgs)) !== refs) {
      throw new Error(
        "The copied branches and tags do not match the original repository.",
      );
    }
    await gitInCopy("fsck", "--full");
    const checkout = path.join(destination, "checkout");
    await gitInCopy("worktree", "add", "--", checkout, snapshot.branch);
    if (
      (await git("-C", checkout, "rev-parse", "HEAD")).trim() !==
        snapshot.head ||
      (await git("-C", checkout, "branch", "--show-current")).trim() !==
        snapshot.branch
    ) {
      throw new Error("Could not verify the branch in its new worktree.");
    }
    await writeFile(path.join(destination, ".git"), "gitdir: .bare\n", {
      flag: "wx",
    });
    return destination;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Copy failed. The original repository was not changed. A partial copy may remain at ${destination}. ${cause}`,
      { cause: error },
    );
  }
}

async function validateDestination(
  source: string,
  requestedPath: string,
): Promise<string> {
  const destination = path.join(
    await realpath(path.dirname(requestedPath)),
    path.basename(requestedPath),
  );
  const gitFrom = (...args: string[]) => git("-C", source, ...args);
  const listing = await gitFrom("worktree", "list", "--porcelain", "-z");
  const commonDir = (
    await gitFrom("rev-parse", "--path-format=absolute", "--git-common-dir")
  ).replace(/\n$/, "");
  const roots = listing
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice(9));
  for (const root of [source, commonDir, ...roots]) {
    const canonical = await realpath(root).catch(() => root);
    const relative = path.relative(canonical, destination);
    if (
      !path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`)
    ) {
      throw new Error(
        "Choose a new destination outside the original repository and all its worktrees.",
      );
    }
  }
  return destination;
}
