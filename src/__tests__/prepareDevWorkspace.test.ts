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

it("seeds the development workspace and preserves local edits on relaunch", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "wtwm-dev-"));
  try {
    const source = path.resolve(__dirname, "../..");
    const vscode = path.join(temp, ".vscode");
    const template = "worktree-manager-dev.code-workspace";
    mkdirSync(vscode);
    cpSync(path.join(source, ".vscode", template), path.join(vscode, template));
    for (const fixture of ["dev-fixtures", "prepare-dev-workspace.js"]) {
      cpSync(
        path.join(source, "scripts", fixture),
        path.join(temp, "scripts", fixture),
        {
          recursive: true,
        },
      );
    }

    const prepare = () =>
      execFileSync(
        process.execPath,
        [path.join(temp, "scripts/prepare-dev-workspace.js")],
        {
          stdio: "pipe",
        },
      );
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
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
