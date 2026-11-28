import * as path from "node:path";
import * as fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { log, logError } from "./logger";
import type { BareRepository } from "./model";

const exec = promisify(execFile);

export async function resolveGitDir(fsPath: string): Promise<string> {
  const bareDir = path.join(fsPath, ".bare");
  const bareStat = await statIfExists(bareDir);
  if (bareStat?.isDirectory()) return bareDir;

  const gitFile = path.join(fsPath, ".git");
  const gitStat = await statIfExists(gitFile);
  if (!gitStat) return fsPath;
  if (gitStat.isDirectory()) return gitFile;
  if (!gitStat.isFile()) return fsPath;

  const match = /^gitdir:\s*(.+)$/i.exec(
    (await fs.promises.readFile(gitFile, "utf8")).trim(),
  );
  if (!match) return fsPath;
  return path.isAbsolute(match[1]) ? match[1] : path.resolve(fsPath, match[1]);
}

async function statIfExists(fsPath: string): Promise<fs.Stats | undefined> {
  try {
    return await fs.promises.stat(fsPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

export async function normalizeConfiguredRepositoryPath(
  fsPath: string,
): Promise<string> {
  if (await statIfExists(path.join(fsPath, ".bare"))) return fsPath;
  if (fsPath.endsWith(".git")) {
    const repoRoot = fsPath.slice(0, -".git".length);
    if (await statIfExists(path.join(repoRoot, ".bare"))) {
      log("normalized legacy .git config path to .bare repo root", {
        configPath: fsPath,
        repoRoot,
      });
      return repoRoot;
    }
  }
  return fsPath;
}

export async function discoverRepository(
  configPath: string,
  label?: string,
): Promise<BareRepository | undefined> {
  try {
    const fsPath = await normalizeConfiguredRepositoryPath(configPath);
    const gitDir = await resolveGitDir(fsPath);
    if (await isBareRepository(gitDir)) {
      return {
        configPath,
        fsPath,
        gitDir,
        label: label ?? path.basename(fsPath),
        kind: "bare",
      };
    }
    // Don't accidentally treat an arbitrary subdirectory as a workspace root.
    if (gitDir === fsPath) return;
    const { stdout } = await exec("git", [
      "-C",
      fsPath,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const commonDir = stdout.replace(/\r?\n$/, "");
    if (!path.isAbsolute(commonDir)) return;
    const listing = await readWorktreeList(commonDir);
    const [first, flag] = listing.split("\0", 2);
    if (!first.startsWith("worktree ")) return;
    const mainPath = first.slice("worktree ".length);
    const kind = flag === "bare" ? "bare" : "regular";
    const root =
      kind === "bare" && path.basename(commonDir) === ".bare"
        ? path.dirname(commonDir)
        : mainPath;
    return {
      configPath: root,
      fsPath: root,
      gitDir: commonDir,
      label: path.basename(root),
      kind,
    };
  } catch (error) {
    logError("workspace repository discovery failed", { configPath, error });
    return undefined;
  }
}

export async function readWorktreeList(gitDir: string): Promise<string> {
  const { stdout } = await exec("git", [
    `--git-dir=${gitDir}`,
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);
  return stdout;
}

async function isBareRepository(gitDir: string): Promise<boolean> {
  try {
    const { stdout } = await exec("git", [
      `--git-dir=${gitDir}`,
      "rev-parse",
      "--is-bare-repository",
    ]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}
