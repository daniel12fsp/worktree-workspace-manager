import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBareCopy, inspectBareCopySource } from "../bareCopy";
import { addWorktree, updateWorktreeViewContexts } from "../extensionCommands";
import {
  addExistingBareRepository,
  transformInBareGit,
} from "../extensionRepositoryCommands";
import {
  getWorkspaceRepositories,
  invalidateModelCache,
  listAllWorktrees,
  type Worktree,
} from "../model";
import { registeredRepositoryPaths } from "../repositoryRegistry";
import {
  checkWorktreeInLiveWorkspace,
  getCheckedWorktreePaths,
} from "../workspaceFile";
import { workspaceFolderRepos } from "../terminalWorkspaceHelpers";
import { __resetConfig } from "../__mocks__/vscode";

vi.mock("vscode", () => import("../__mocks__/vscode"));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "user.name=Worktree Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

function setFolders(...paths: string[]) {
  Object.assign(vscode.workspace, {
    workspaceFolders: paths.map((dir, index) => ({
      uri: vscode.Uri.file(dir),
      name: path.basename(dir),
      index,
    })),
  });
}

let root: string;
let main: string;

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  invalidateModelCache();
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "wtwm-git-")));
  main = path.join(root, "main checkout");
  git(root, "init", "--template=", "--initial-branch=main", main);
  writeFileSync(path.join(main, ".gitignore"), "ignored.txt\n");
  writeFileSync(path.join(main, "tracked.txt"), "original\n");
  git(main, "add", ".");
  git(main, "commit", "-m", "Initial commit");
  Object.assign(vscode.workspace, {
    workspaceFile: vscode.Uri.file(path.join(root, "test.code-workspace")),
  });
  setFolders(main);
});

afterEach(() => {
  Object.assign(vscode.workspace, {
    workspaceFile: null,
    workspaceFolders: null,
  });
  __resetConfig();
  invalidateModelCache();
  rmSync(root, { recursive: true, force: true });
});

async function worktreeAt(dir: string): Promise<Worktree> {
  const worktree = [...(await listAllWorktrees()).values()]
    .flat()
    .find(({ path }) => path === dir);
  if (!worktree) throw new Error(`Worktree not discovered: ${dir}`);
  return worktree;
}

describe("regular Git worktree integration", () => {
  it("deduplicates main and linked roots and discovers a repository from its linked root alone", async () => {
    const linked = path.join(root, "feature");
    git(main, "worktree", "add", "-b", "feature", linked);
    const unrelated = path.join(main, "not a worktree root");
    mkdirSync(unrelated);
    setFolders(linked, main, unrelated);
    const repos = await getWorkspaceRepositories();
    expect(repos).toMatchObject([
      { kind: "regular", fsPath: main, gitDir: path.join(main, ".git") },
    ]);
    const all = await listAllWorktrees();
    expect(
      [...all.values()].flat().map(({ path, branch }) => [path, branch]),
    ).toEqual([
      [main, "main"],
      [linked, "feature"],
    ]);
    expect(
      (await workspaceFolderRepos(all)).map(({ worktree }) => worktree.path),
    ).toEqual([unrelated]);
    setFolders(linked);
    expect(await getWorkspaceRepositories()).toEqual(repos);
  });

  it("switches regular Explorer roots without losing worktrees or deleting their files", async () => {
    const anchor = path.join(root, "anchor");
    mkdirSync(anchor);
    const linked = path.join(root, "feature");
    git(main, "worktree", "add", "-b", "feature", linked);
    setFolders(anchor, main);
    const update = vi.mocked(vscode.workspace.updateWorkspaceFolders);
    update.mockImplementationOnce((_start, _count, ...additions) => {
      expect(registeredRepositoryPaths()).toEqual([main]);
      setFolders(anchor, ...additions.map(({ uri }) => uri.fsPath));
      return true;
    });
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    expect(update).toHaveBeenCalledWith(1, 1, {
      uri: vscode.Uri.file(linked),
      name: "main checkout: feature",
    });
    expect(await getCheckedWorktreePaths()).toEqual(new Set([anchor, linked]));
    expect((await worktreeAt(main)).branch).toBe("main");
    expect(readFileSync(path.join(main, "tracked.txt"), "utf8")).toBe(
      "original\n",
    );
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(main))).toBe(
      "updated",
    );
    expect(update).toHaveBeenLastCalledWith(1, 1, {
      uri: vscode.Uri.file(main),
      name: "main checkout: main checkout",
    });
  });

  it("uses scoped excludes for descendants and still discovers the checkout after hiding its root", async () => {
    const linked = path.join(root, "feature");
    git(main, "worktree", "add", "-b", "feature", linked);
    setFolders(root, main, linked);
    vi.mocked(vscode.workspace.updateWorkspaceFolders).mockImplementationOnce(
      () => {
        setFolders(root, linked);
        return true;
      },
    );
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    const scope = vscode.workspace.getConfiguration(
      undefined,
      vscode.Uri.file(root),
    );
    expect(scope.inspect("files.exclude")?.workspaceFolderValue).toEqual({
      "main checkout": true,
    });
    setFolders(root);
    expect((await worktreeAt(main)).branch).toBe("main");
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(main))).toBe(
      "updated",
    );
    expect(scope.inspect("files.exclude")?.workspaceFolderValue).toEqual({
      feature: true,
    });
    expect(vscode.workspace.updateWorkspaceFolders).toHaveBeenCalledTimes(1);
  });

  it("keeps the first workspace folder in place and does not persist a rejected switch", async () => {
    const linked = path.join(root, "feature");
    git(main, "worktree", "add", "-b", "feature", linked);
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "firstWorkspaceFolder",
    );
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
    expect(registeredRepositoryPaths()).toEqual([]);

    setFolders(root, main);
    vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValueOnce(
      false,
    );
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "failed",
    );
    expect(await getCheckedWorktreePaths()).toEqual(new Set([root, main]));
    expect(registeredRepositoryPaths()).toEqual([]);
  });

  it("adds an existing regular checkout as a workspace folder without converting it", async () => {
    setFolders(root);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(main),
    ]);
    await addExistingBareRepository();
    expect(vscode.workspace.updateWorkspaceFolders).toHaveBeenCalledWith(1, 0, {
      uri: vscode.Uri.file(main),
    });
    expect(git(main, "rev-parse", "--is-bare-repository").trim()).toBe("false");
  });

  it("adds worktrees through the same command for regular and bare repositories", async () => {
    git(main, "branch", "feature");
    const bare = path.join(root, "bare.git");
    git(root, "clone", "--bare", "--no-local", "--template=", main, bare);
    setFolders(main, bare);
    const repos = await getWorkspaceRepositories();
    expect(repos.map(({ kind }) => kind)).toEqual(["regular", "bare"]);
    for (const repo of repos) {
      const checkout = path.join(root, `${repo.kind}-feature`);
      vi.mocked(vscode.window.showInputBox)
        .mockResolvedValueOnce("feature")
        .mockResolvedValueOnce(checkout);
      await addWorktree(repo);
      expect(git(checkout, "branch", "--show-current").trim()).toBe("feature");
      const newCheckout = path.join(root, `${repo.kind}-new`);
      vi.mocked(vscode.window.showInputBox)
        .mockResolvedValueOnce("new-branch")
        .mockResolvedValueOnce(newCheckout);
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
        "Create Branch",
      );
      await addWorktree(repo);
      expect(git(newCheckout, "branch", "--show-current").trim()).toBe(
        "new-branch",
      );
    }
  });
});

describe("verified bare copy", () => {
  it("hides the palette action in a bare-only workspace and offers only regular sources in a mixed workspace", async () => {
    const bare = path.join(root, "bare.git");
    git(root, "clone", "--bare", "--no-local", "--template=", main, bare);
    setFolders(bare);
    await updateWorktreeViewContexts();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "worktreeManager.hasRegularRepositories",
      false,
    );
    await transformInBareGit();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();

    setFolders(bare, main);
    await updateWorktreeViewContexts();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "worktreeManager.hasRegularRepositories",
      true,
    );
    await transformInBareGit();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [{ label: "main checkout", description: main, fsPath: main }],
      expect.anything(),
    );
  });

  it("rejects an already-bare source without prompting for a copy", async () => {
    const bare = path.join(root, "bare.git");
    git(root, "clone", "--bare", "--no-local", "--template=", main, bare);
    await transformInBareGit(bare);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("only available for regular"),
    );
    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });
  it("preserves local branches, tags and the checked-out branch without changing the source", async () => {
    git(main, "branch", "local-only");
    git(main, "tag", "v1");
    git(main, "switch", "-c", "topic/branch");
    writeFileSync(path.join(main, "ignored.txt"), "not copied");
    const before = await inspectBareCopySource(main);
    const destination = path.join(root, "bare copy");
    expect(await createBareCopy(main, destination, before)).toBe(destination);
    const refs = [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "refs/heads",
      "refs/tags",
    ];
    expect(git(destination, ...refs)).toBe(git(main, ...refs));
    expect(git(destination, "remote")).toBe("");
    expect(
      git(
        path.join(destination, "checkout"),
        "branch",
        "--show-current",
      ).trim(),
    ).toBe("topic/branch");
    expect(await inspectBareCopySource(main)).toEqual(before);
    expect(readFileSync(path.join(main, "ignored.txt"), "utf8")).toBe(
      "not copied",
    );
    expect(() =>
      readFileSync(path.join(destination, "checkout", "ignored.txt")),
    ).toThrow(/ENOENT/);
  });

  it("leaves source and pre-existing destination untouched when a copy is unsafe", async () => {
    const before = await inspectBareCopySource(main);
    const existing = path.join(root, "existing");
    mkdirSync(existing);
    writeFileSync(path.join(existing, "keep.txt"), "keep me");
    await expect(createBareCopy(main, existing, before)).rejects.toThrow(
      /EEXIST/,
    );
    await expect(
      createBareCopy(main, path.join(main, "nested-copy"), before),
    ).rejects.toThrow(/outside/);
    writeFileSync(path.join(main, "untracked.txt"), "do not lose");
    await expect(
      createBareCopy(main, path.join(root, "copy"), before),
    ).rejects.toThrow(/clean the checkout/);
    expect(readFileSync(path.join(existing, "keep.txt"), "utf8")).toBe(
      "keep me",
    );
    expect(readFileSync(path.join(main, "untracked.txt"), "utf8")).toBe(
      "do not lose",
    );
    expect(git(main, "rev-parse", "HEAD").trim()).toBe(before.head);
  });

  it("imports the verified copy alongside the original and reloads only after VS Code confirms the new folder", async () => {
    const destination = path.join(root, "imported copy");
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(destination);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Create Bare Copy",
    );
    const dispose = vi.fn();
    let onChange:
      ((event: vscode.WorkspaceFoldersChangeEvent) => void) | undefined;
    vi.mocked(
      vscode.workspace.onDidChangeWorkspaceFolders,
    ).mockImplementationOnce((listener) => {
      onChange = listener;
      return { dispose };
    });
    const importRequested = new Promise<void>((resolve) => {
      vi.mocked(vscode.workspace.updateWorkspaceFolders).mockImplementationOnce(
        () => {
          resolve();
          return true;
        },
      );
    });

    const copy = transformInBareGit(main);
    await importRequested;
    expect(vscode.workspace.updateWorkspaceFolders).toHaveBeenCalledWith(1, 0, {
      uri: vscode.Uri.file(destination),
    });
    expect(git(destination, "rev-parse", "--is-bare-repository").trim()).toBe(
      "true",
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.reloadWindow",
    );
    onChange?.({
      added: [{ uri: vscode.Uri.file(root), name: "unrelated", index: 1 }],
      removed: [],
    });
    expect(dispose).not.toHaveBeenCalled();

    setFolders(main, destination);
    onChange?.({ added: [vscode.workspace.workspaceFolders![1]], removed: [] });
    await copy;
    expect(dispose).toHaveBeenCalledOnce();
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "workbench.action.reloadWindow",
    );
    expect(
      vscode.workspace.workspaceFolders?.map(({ uri }) => uri.fsPath),
    ).toEqual([main, destination]);
  });

  it("keeps a verified copy but does not reload when the workspace update is rejected", async () => {
    const destination = path.join(root, "not imported");
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(destination);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Create Bare Copy",
    );
    vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValueOnce(
      false,
    );
    await transformInBareGit(main);
    expect(git(destination, "rev-parse", "--is-bare-repository").trim()).toBe(
      "true",
    );
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining(`Verified bare copy created at ${destination}`),
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.reloadWindow",
    );
  });

  it("reports a post-clone verification failure without adding the incomplete copy to Explorer", async () => {
    git(main, "branch", "local-only");
    git(main, "config", "uploadpack.hideRefs", "refs/heads/local-only");
    const destination = path.join(root, "incomplete");
    const original = git(main, "show-ref");
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(destination);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Create Bare Copy",
    );
    await transformInBareGit(main);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("copied branches and tags do not match"),
    );
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.reloadWindow",
    );
    expect(git(main, "show-ref")).toBe(original);
    expect(git(main, "status", "--porcelain")).toBe("");
  });

  it("shows the independent-backup warning and does not copy or change Explorer when cancelled", async () => {
    const destination = path.join(root, "cancelled");
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(destination);
    await transformInBareGit(main);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      "Create a bare copy of branch main?",
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining("backed up independently"),
      }),
      "Create Bare Copy",
    );
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.reloadWindow",
    );
    expect(() => realpathSync(destination)).toThrow(/ENOENT/);
  });
});
