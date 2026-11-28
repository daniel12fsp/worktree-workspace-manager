import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

function copyFixtureScripts(temp: string) {
  const source = path.resolve(__dirname, "../../scripts");
  for (const fixture of ["dev-fixtures", "prepare-dev-workspace.js"]) {
    cpSync(path.join(source, fixture), path.join(temp, "scripts", fixture), {
      recursive: true,
    });
  }
  return (...args: string[]) =>
    execFileSync(
      process.execPath,
      [path.join(temp, "scripts/prepare-dev-workspace.js"), ...args],
      { stdio: "pipe" },
    );
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

it("seeds the development workspace and preserves local edits on relaunch", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "wtwm-dev-"));
  try {
    const source = path.resolve(__dirname, "../..");
    const vscode = path.join(temp, ".vscode");
    const template = "worktree-manager-dev.code-workspace";
    mkdirSync(vscode);
    cpSync(path.join(source, ".vscode", template), path.join(vscode, template));
    const prepare = copyFixtureScripts(temp);
    const fixtures = path.join(vscode, ".dev-fixtures");
    prepare();

    for (const [project, prefix, file] of [
      ["be-project", "be", "server.js"],
      ["fe-project", "fe", "index.html"],
    ]) {
      const repo = path.join(fixtures, project);
      expect(readFileSync(path.join(repo, "README.md"), "utf8")).toContain(
        `${prefix}-1/${file}`,
      );
      expect(
        git(repo, "--git-dir=.bare", "rev-parse", "--is-bare-repository"),
      ).toBe("true");
      for (const branch of [`${prefix}-1`, `${prefix}-2`]) {
        const worktree = path.join(repo, branch);
        expect(git(worktree, "branch", "--show-current")).toBe(branch);
        expect(git(worktree, "show", `HEAD:${file}`)).toContain(
          `Hello from ${project}!`,
        );
        expect(git(worktree, "status", "--porcelain")).toBe("");
      }
    }

    const main = path.join(fixtures, "main");
    expect(statSync(path.join(main, ".git")).isDirectory()).toBe(true);
    expect(git(main, "rev-parse", "--is-bare-repository")).toBe("false");
    expect(git(main, "branch", "--show-current")).toBe("main");
    expect(git(main, "show", "HEAD:README.md")).toContain(
      "Standalone Git fixture",
    );
    expect(existsSync(path.join(fixtures, "test", ".git"))).toBe(false);

    const workspace = path.join(vscode, `.${template}`);
    expect(readFileSync(workspace, "utf8")).toBe(
      readFileSync(path.join(vscode, template), "utf8"),
    );
    const edited = path.join(fixtures, "fe-project/fe-1/index.html");
    const editedGuide = path.join(fixtures, "fe-project/README.md");
    const missingGuide = path.join(fixtures, "be-project/README.md");
    writeFileSync(edited, "local fixture edit\n");
    writeFileSync(editedGuide, "local guide edit\n");
    writeFileSync(workspace, "{}\n");
    rmSync(missingGuide);
    prepare();
    expect(readFileSync(edited, "utf8")).toBe("local fixture edit\n");
    expect(readFileSync(editedGuide, "utf8")).toBe("local guide edit\n");
    expect(readFileSync(missingGuide, "utf8")).toContain("be-1/server.js");
    expect(readFileSync(workspace, "utf8")).toBe("{}\n");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it("seeds an isolated mixed workspace with a stable first root and preserves it on relaunch", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "wtwm-mixed-"));
  try {
    const prepare = copyFixtureScripts(temp);
    prepare("--mixed-worktrees");
    const fixtures = path.join(temp, ".vscode/.dev-fixtures");
    const mixed = path.join(fixtures, "mixed-worktrees");
    const workspace = path.join(mixed, "mixed-worktrees.code-workspace");
    const settings = JSON.parse(readFileSync(workspace, "utf8"));
    expect(settings.folders.map(({ path }: { path: string }) => path)).toEqual([
      "anchor",
      "regular-project",
      "regular-feature",
      "be-project",
    ]);
    expect(existsSync(path.join(mixed, "anchor/.git"))).toBe(false);
    expect(
      readFileSync(path.join(mixed, "anchor/README.md"), "utf8"),
    ).toContain("Validate mixed worktrees");
    const main = path.join(mixed, "regular-project");
    const feature = path.join(mixed, "regular-feature");
    expect(git(main, "rev-parse", "--is-bare-repository")).toBe("false");
    expect(git(main, "status", "--porcelain")).toBe("");
    expect(git(main, "branch", "--show-current")).toBe("main");
    expect(git(feature, "branch", "--show-current")).toBe("feature");
    expect(git(main, "worktree", "list", "--porcelain")).toContain(
      "branch refs/heads/feature",
    );
    expect(git(main, "branch", "--list", "local-only")).toBe("local-only");
    expect(git(main, "tag", "--list")).toBe("fixture-v1");
    expect(
      git(
        path.join(mixed, "be-project"),
        "--git-dir=.bare",
        "worktree",
        "list",
        "--porcelain",
      ),
    ).toContain("\nbare\n");
    expect(existsSync(path.join(fixtures, "main"))).toBe(false);

    writeFileSync(workspace, "{}\n");
    writeFileSync(path.join(feature, "README.md"), "local edit\n");
    prepare("--mixed-worktrees");
    expect(readFileSync(workspace, "utf8")).toBe("{}\n");
    expect(readFileSync(path.join(feature, "README.md"), "utf8")).toBe(
      "local edit\n",
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
