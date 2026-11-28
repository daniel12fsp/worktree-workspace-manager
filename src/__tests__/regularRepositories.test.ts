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
  restoreWorktreeSelection,
  syncSelectedRegularWorkspaceFolderNames,
} from "../workspaceFile";
import { selectionSetting } from "../worktreeSelectionSettings";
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

const selectionConfig = () =>
  vscode.workspace.getConfiguration(undefined, null);
const savedSelection = () =>
  selectionConfig().inspect(selectionSetting)?.workspaceValue;
const saveSelection = (paths: string[]) =>
  selectionConfig().update(
    selectionSetting,
    paths,
    vscode.ConfigurationTarget.Workspace,
  );
const getFolders = () =>
  vscode.workspace.workspaceFolders!.map(({ uri }) => uri.fsPath);

function trackFolderUpdates() {
  vi.mocked(vscode.workspace.updateWorkspaceFolders).mockImplementation(
    (start, count, ...added) => {
      const folders = [...vscode.workspace.workspaceFolders!];
      folders.splice(
        start,
        count ?? 0,
        ...added.map(({ uri, name }) => ({
          uri,
          name: name ?? path.basename(uri.fsPath),
          index: -1,
        })),
      );
      Object.assign(vscode.workspace, {
        workspaceFolders: folders.map((folder, index) => ({
          ...folder,
          index,
        })),
      });
      return true;
    },
  );
}

describe("per-repository worktree selection", () => {
  afterEach(() => {
    vi.mocked(vscode.workspace.updateWorkspaceFolders).mockImplementation(
      () => true,
    );
  });

  it("restores the first valid saved path and migrates a legacy multi-selection", async () => {
    const linked = path.join(root, "feature");
    git(main, "worktree", "add", "-b", "feature", linked);
    setFolders(main, root, linked);
    await saveSelection([path.join(root, "missing"), linked, main]);
    trackFolderUpdates();

    await restoreWorktreeSelection();
    expect(savedSelection()).toEqual([linked]);
    expect(await getCheckedWorktreePaths()).toEqual(new Set([linked]));
    expect(getFolders()).toEqual([main, root, linked]);
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
    const scope = vscode.workspace.getConfiguration(
      undefined,
      vscode.Uri.file(root),
    );
    expect(scope.inspect("files.exclude")?.workspaceFolderValue).toEqual({
      "main checkout": true,
    });
  });

  it.each([{ paths: [] }, { paths: ["/no-longer-a-worktree"] }])(
    "falls back to workspace order when saved paths are $paths",
    async ({ paths }) => {
      const linked = path.join(root, "feature");
      git(main, "worktree", "add", "-b", "feature", linked);
      setFolders(root, linked, main);
      await saveSelection(paths);
      trackFolderUpdates();

      expect(await getCheckedWorktreePaths()).toEqual(new Set([linked]));
      await restoreWorktreeSelection();
      expect(savedSelection()).toEqual([linked]);
      expect(getFolders()).toEqual([root, linked]);
    },
  );

  it("restores and switches frontend and backend selections independently", async () => {
    const frontend = path.join(root, "fe-project");
    const backend = path.join(root, "be-project");
    for (const [repo, prefix] of [
      [frontend, "fe"],
      [backend, "be"],
    ]) {
      git(root, "clone", "--bare", "--no-local", "--template=", main, repo);
      for (const suffix of ["1", "2"]) {
        const branch = `${prefix}-${suffix}`;
        git(repo, "worktree", "add", "-b", branch, path.join(repo, branch));
      }
    }
    const fe1 = path.join(frontend, "fe-1");
    const fe2 = path.join(frontend, "fe-2");
    const be1 = path.join(backend, "be-1");
    const be2 = path.join(backend, "be-2");
    setFolders(frontend, backend, main, root);
    trackFolderUpdates();
    // An older workspace saved only the backend selection.
    await saveSelection([be2]);

    await restoreWorktreeSelection();
    expect(savedSelection()).toEqual([be2, fe1, main].sort());
    expect(await getCheckedWorktreePaths()).toEqual(new Set([fe1, be2, main]));

    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(fe2))).toBe(
      "updated",
    );
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(be1))).toBe(
      "updated",
    );
    expect(savedSelection()).toEqual([be1, fe2, main].sort());
    expect(await getCheckedWorktreePaths()).toEqual(new Set([fe2, be1, main]));
    for (const [repo, hidden] of [
      [frontend, "fe-1"],
      [backend, "be-2"],
    ]) {
      const scope = vscode.workspace.getConfiguration(
        undefined,
        vscode.Uri.file(repo),
      );
      expect(scope.inspect("files.exclude")?.workspaceFolderValue).toEqual({
        [hidden]: true,
      });
    }

    // Normalize duplicate choices per repository, not across repositories.
    setFolders(frontend, backend, main, root, fe1, fe2, be2);
    await saveSelection([fe2, fe1, be2, be1]);
    await restoreWorktreeSelection();
    expect(savedSelection()).toEqual([be2, fe2, main].sort());
    expect(getFolders()).toEqual([frontend, backend, main, root, fe2, be2]);
  });

  it("uses the switched regular worktree before VS Code publishes the new configuration", async () => {
    const linked = path.join(root, "test");
    git(main, "worktree", "add", "-b", "test", linked);
    setFolders(root, main);
    await saveSelection([main]);
    trackFolderUpdates();

    const getConfiguration = vi.mocked(vscode.workspace.getConfiguration);
    const original = getConfiguration.getMockImplementation()!;
    getConfiguration.mockImplementation((...args) => {
      const config = original(...args);
      return {
        ...config,
        inspect: (key) =>
          key === selectionSetting
            ? { key, workspaceValue: [main] }
            : config.inspect(key),
      } as typeof config;
    });
    try {
      expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
        "updated",
      );
      expect(getFolders()).not.toContain(main);
      expect(await getCheckedWorktreePaths()).toEqual(new Set([linked]));
    } finally {
      getConfiguration.mockImplementation(original);
    }

    expect(savedSelection()).toEqual([linked]);
    expect(await getCheckedWorktreePaths()).toEqual(new Set([linked]));
    await saveSelection([main]);
    expect(await getCheckedWorktreePaths()).toEqual(new Set([main]));
  });

  it("keeps the selected Explorer root label in sync after branch switches and detach", async () => {
    const linked = path.join(root, "linked-directory");
    git(main, "worktree", "add", "-b", "original-branch", linked);
    const notes = path.join(root, "notes");
    mkdirSync(notes);
    setFolders(root, linked, notes);
    trackFolderUpdates();
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    const update = vi.mocked(vscode.workspace.updateWorkspaceFolders);
    update.mockClear();

    git(linked, "switch", "-c", "topic/new-branch");
    invalidateModelCache();
    await syncSelectedRegularWorkspaceFolderNames(linked);
    expect(update).toHaveBeenCalledExactlyOnceWith(1, 1, {
      uri: vscode.Uri.file(linked),
      name: "main checkout (topic/new-branch)",
    });
    await syncSelectedRegularWorkspaceFolderNames();
    expect(update).toHaveBeenCalledTimes(1);

    git(linked, "switch", "--detach");
    invalidateModelCache();
    await syncSelectedRegularWorkspaceFolderNames();
    expect(update).toHaveBeenLastCalledWith(1, 1, {
      uri: vscode.Uri.file(linked),
      name: "main checkout (detached)",
    });
    expect(getFolders()).toEqual([root, linked, notes]);
    expect(savedSelection()).toEqual([linked]);
  });

  it("does not sync labels for the first root, inactive worktrees, or bare worktrees", async () => {
    const linked = path.join(root, "linked");
    git(main, "worktree", "add", "-b", "linked", linked);
    const bare = path.join(root, "bare.git");
    git(root, "clone", "--bare", "--no-local", "--template=", main, bare);
    const bareTree = path.join(bare, "bare-worktree");
    git(bare, "worktree", "add", "-b", "feature", bareTree);
    setFolders(main, linked, bare, bareTree);
    await saveSelection([main, bareTree]);

    await syncSelectedRegularWorkspaceFolderNames();
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
  });

  it("keeps bare selections when switching regular repository roots", async () => {
    const bare = path.join(root, "bare.git");
    git(root, "clone", "--bare", "--no-local", "--template=", main, bare);
    const bareTree = path.join(bare, "feature");
    git(bare, "worktree", "add", "-b", "feature", bareTree);
    const linked = path.join(root, "regular-linked");
    git(main, "worktree", "add", "-b", "linked", linked);
    setFolders(root, main, bare);
    trackFolderUpdates();
    await restoreWorktreeSelection();
    expect(savedSelection()).toEqual([bareTree, main].sort());

    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    expect(savedSelection()).toEqual([bareTree, linked].sort());
    expect(await getCheckedWorktreePaths()).toEqual(
      new Set([bareTree, linked]),
    );
    expect(getFolders()).toEqual([root, bare]);
    expect(registeredRepositoryPaths()).toEqual([main]);
  });
});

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
    git(main, "worktree", "add", "-b", "topic/login", linked);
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
      name: "main checkout (topic/login)",
    });
    expect(await getCheckedWorktreePaths()).toEqual(new Set([linked]));
    expect((await worktreeAt(main)).branch).toBe("main");
    expect(readFileSync(path.join(main, "tracked.txt"), "utf8")).toBe(
      "original\n",
    );
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(main))).toBe(
      "updated",
    );
    expect(update).toHaveBeenLastCalledWith(1, 1, {
      uri: vscode.Uri.file(main),
      name: "main checkout (main)",
    });
  });

  it("updates the label of an already-open regular worktree without moving it", async () => {
    const linked = path.join(root, "directory-name");
    git(main, "worktree", "add", "-b", "feature/branch-name", linked);
    setFolders(root, linked);
    const update = vi.mocked(vscode.workspace.updateWorkspaceFolders);
    update.mockImplementationOnce((start, _count, entry) => {
      Object.assign(vscode.workspace, {
        workspaceFolders: vscode.workspace.workspaceFolders!.map((folder) =>
          folder.index === start ? { ...folder, name: entry.name } : folder,
        ),
      });
      return true;
    });

    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    expect(update).toHaveBeenCalledWith(1, 1, {
      uri: vscode.Uri.file(linked),
      name: "main checkout (feature/branch-name)",
    });
    expect(getFolders()).toEqual([root, linked]);
    expect(await checkWorktreeInLiveWorkspace(await worktreeAt(linked))).toBe(
      "updated",
    );
    expect(update).toHaveBeenCalledTimes(1);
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
    expect(await getCheckedWorktreePaths()).toEqual(new Set([main]));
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
