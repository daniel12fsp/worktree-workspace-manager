import { describe, it, expect, vi } from "vitest";
import { checkWorktree } from "../extensionCommands";
import { checkWorktreeInLiveWorkspace } from "../workspaceFile";
import {
  shellQuote,
  inferRepositoryRootName,
  existingBareRepositoryScript,
  defaultWorktreeParent,
  workspaceFileParent,
  workspaceFileBaseName,
  gitErrorMessage,
  expandMaybeHome,
  menuItems,
  workspaceFolderMatchesRepository,
  activate,
  type BareRepository,
} from "../extension";

vi.mock("vscode", () => import("../__mocks__/vscode"));
vi.mock("../logger", () => ({
  log: vi.fn(),
  logError: vi.fn(),
  disposeLogger: vi.fn(),
}));
vi.mock("../model", () => ({
  getWorkspaceRepositories: vi.fn(() => []),
  listAllWorktrees: vi.fn(async () => new Map()),
  updateWorktreeColor: vi.fn(async () => {}),
  invalidateModelCache: vi.fn(),
  normalizeConfiguredRepositoryPath: vi.fn(async (p: string) => p),
  resolveGitDir: vi.fn(async (p: string) => p),
}));
vi.mock("../embeddedTerminalView", () => ({
  EmbeddedTerminalViewProvider: vi.fn(function () {
    return {
      dispose: vi.fn(),
      refresh: vi.fn(),
      resolveWebviewView: vi.fn(),
      openTerminal: vi.fn(),
      openTerminalForPath: vi.fn(),
      openNativeTerminalForPath: vi.fn(),
      focusTerminal: vi.fn(),
      selectPreviousTerminal: vi.fn(),
      selectNextTerminal: vi.fn(),
      killRepoTerminals: vi.fn(),
      killWorktreeTerminals: vi.fn(),
      onDidChangeExplorerWorktree: vi.fn(() => ({ dispose: vi.fn() })),
    };
  }),
}));
vi.mock("../worktreeView", () => ({
  RepoNode: vi.fn(),
  WorktreeNode: vi.fn(),
  WorktreeProvider: vi.fn(function () {
    return {
      dispose: vi.fn(),
      refresh: vi.fn(),
      onDidChangeTreeData: vi.fn(),
    };
  }),
}));
vi.mock("../editorTabs", () => ({
  closeEditorsForRepository: vi.fn(async () => {}),
  closeEditorsOutsideWorktree: vi.fn(async () => {}),
}));
vi.mock("../workspaceFile", () => ({
  checkWorktreeInLiveWorkspace: vi.fn(async () => "updated"),
  hideBareRepositoryFolders: vi.fn(async () => {}),
  getCheckedWorktreePaths: vi.fn(async () => new Set()),
}));

describe("terminal keyboard commands", () => {
  it("registers customizable focus and session navigation commands", async () => {
    const vscode = await import("vscode");
    vi.mocked(vscode.commands.registerCommand).mockClear();
    const context = { subscriptions: [] } as any;

    activate(context);

    const registrations = vi.mocked(vscode.commands.registerCommand).mock.calls;
    const commandIds = registrations.map(([id]) => id);
    expect(commandIds).toContain("worktreeManager.focusEmbeddedTerminal");
    expect(commandIds).toContain(
      "worktreeManager.selectPreviousEmbeddedTerminal",
    );
    expect(commandIds).toContain("worktreeManager.selectNextEmbeddedTerminal");
  });
});

it("registers workspace creation and shows a non-modal notification on empty startup", async () => {
  const vscode = await import("vscode");
  vi.mocked(vscode.commands.registerCommand).mockClear();
  vi.mocked(vscode.window.showInformationMessage).mockClear();

  activate({ subscriptions: [] } as any);

  expect(vscode.commands.registerCommand).toHaveBeenCalledWith(
    "worktreeManager.createWorkspace",
    expect.any(Function),
  );
  expect(vscode.window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
    "Keep Explorer and Search focused on your selected worktree. Worktree Focus requires a VS Code workspace to hide inactive worktrees.",
    { title: "Create & Open Workspace" },
    { title: "Not Now" },
  );
});

it("explains how to save a workspace before focusing a worktree", async () => {
  const vscode = await import("vscode");
  vi.mocked(vscode.window.showErrorMessage).mockClear();
  vi.mocked(checkWorktreeInLiveWorkspace).mockResolvedValueOnce(
    "noWorkspaceFile",
  );

  await checkWorktree({
    repo: {
      configPath: "/repos/project",
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project",
    },
    path: "/repos/project/main",
    name: "main",
    color: "#fff",
    colorKey: "project/main",
  });

  expect(vscode.window.showErrorMessage).toHaveBeenCalledExactlyOnceWith(
    "Focusing a worktree requires a VS Code workspace (.code-workspace). Choose File → Save Workspace As… and try again.",
  );
});

it("registers the reset command", async () => {
  const vscode = await import("vscode");
  vi.mocked(vscode.commands.registerCommand).mockClear();
  activate({ subscriptions: [] } as any);
  expect(vscode.commands.registerCommand).toHaveBeenCalledWith(
    "worktreeManager.resetWorktreeExcludes",
    expect.any(Function),
  );
});

it("registers the worktree menu without creating a status bar item", async () => {
  const vscode = await import("vscode");
  vi.mocked(vscode.commands.registerCommand).mockClear();
  vi.mocked(vscode.window.createStatusBarItem).mockClear();
  activate({ subscriptions: [] } as any);
  expect(vscode.commands.registerCommand).toHaveBeenCalledWith(
    "worktreeManager.showMenu",
    expect.any(Function),
  );
  expect(vscode.window.createStatusBarItem).not.toHaveBeenCalled();
});

it("refreshes local branch data and both views on demand", async () => {
  const vscode = await import("vscode");
  const { invalidateModelCache } = await import("../model");
  const { EmbeddedTerminalViewProvider } =
    await import("../embeddedTerminalView");
  const { WorktreeProvider } = await import("../worktreeView");
  const registerCommand = vi.mocked(vscode.commands.registerCommand);
  registerCommand.mockClear();
  vi.mocked(invalidateModelCache).mockClear();
  activate({ subscriptions: [] } as any);

  const registration = registerCommand.mock.calls.find(
    ([id]) => id === "worktreeManager.refreshWorktreeBranch",
  );
  if (!registration) throw new Error("Missing branch refresh command");
  await registration[1]();

  expect(invalidateModelCache).toHaveBeenCalledOnce();
  expect(
    vi.mocked(WorktreeProvider).mock.results.at(-1)?.value.refresh,
  ).toHaveBeenCalledOnce();
  expect(
    vi.mocked(EmbeddedTerminalViewProvider).mock.results.at(-1)?.value.refresh,
  ).toHaveBeenCalledOnce();
});

describe("shellQuote", () => {
  it("wraps in single quotes", () => {
    expect(shellQuote("hello")).toBe("'hello'");
  });

  it("escapes single quotes", () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it("handles empty string", () => {
    expect(shellQuote("")).toBe("''");
  });

  it("handles path with spaces", () => {
    expect(shellQuote("/path/to/my project")).toBe("'/path/to/my project'");
  });
});

describe("existingBareRepositoryScript", () => {
  it("generates conversion and workspace open instructions", () => {
    expect(existingBareRepositoryScript("/tmp/express")).toBe(
      [
        "# 1. Copy and paste this code to terminal",
        "cd '/tmp/express'",
        'branch="$(git branch --show-current)"',
        '[ -n "$branch" ] || branch="HEAD"',
        'staging=".wtwm-main"',
        '[ ! -e "$staging" ] || { echo "$staging already exists" >&2; exit 1; }',
        'mkdir "$staging"',
        'find . -mindepth 1 -maxdepth 1 ! -name \'.git\' ! -name "$staging" -exec mv {} "$staging"/ \\;',
        "mv .git .bare",
        "echo 'gitdir: .bare' > .git",
        "git --git-dir=.bare config core.bare true",
        "git --git-dir=.bare config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'",
        'git --git-dir=.bare worktree add --no-checkout main "$branch"',
        'find "$staging" -mindepth 1 -maxdepth 1 -exec mv {} main/ \\;',
        'rmdir "$staging"',
        "git -C main reset --mixed HEAD",
        "# 2. Create a VS Code workspace file",
        "cat <<'EOF' > '/tmp/express.code-workspace'",
        JSON.stringify(
          {
            folders: [
              {
                name: "express",
                path: "/tmp/express",
              },
            ],
          },
          null,
          2,
        ),
        "EOF",
        "# 3. Open VS Code through the workspace",
        "code '/tmp/express.code-workspace'",
        "",
      ].join("\n"),
    );
  });

  it("quotes paths with spaces in shell commands", () => {
    const script = existingBareRepositoryScript("/tmp/my express");

    expect(script).toContain("cd '/tmp/my express'");
    expect(script).toContain("cat <<'EOF' > '/tmp/my express.code-workspace'");
    expect(script).toContain(
      'git --git-dir=.bare worktree add --no-checkout main "$branch"',
    );
    expect(script).toContain(
      'find . -mindepth 1 -maxdepth 1 ! -name \'.git\' ! -name "$staging" -exec mv {} "$staging"/ \\;',
    );
    expect(script).toContain(
      'find "$staging" -mindepth 1 -maxdepth 1 -exec mv {} main/ \\;',
    );
    expect(script).toContain("git -C main reset --mixed HEAD");
    expect(script).toContain('"path": "/tmp/my express"');
    expect(script).not.toContain("worktreeManager.repositories");
    expect(script).toContain("code '/tmp/my express.code-workspace'");
  });
});

describe("inferRepositoryRootName", () => {
  it("extracts name from git@ URL", () => {
    expect(inferRepositoryRootName("git@github.com:owner/project.git")).toBe(
      "project",
    );
  });

  it("extracts name from https URL", () => {
    expect(
      inferRepositoryRootName("https://github.com/owner/project.git"),
    ).toBe("project");
  });

  it("removes trailing .git", () => {
    expect(inferRepositoryRootName("https://example.com/repo.git")).toBe(
      "repo",
    );
  });

  it("handles URL without .git", () => {
    expect(inferRepositoryRootName("https://example.com/repo")).toBe("repo");
  });

  it("handles trailing slashes", () => {
    expect(inferRepositoryRootName("https://example.com/repo/")).toBe("repo");
  });

  it("returns 'repository' for empty input", () => {
    expect(inferRepositoryRootName("")).toBe("repository");
  });

  it("handles SSH URL with port", () => {
    expect(inferRepositoryRootName("git@github.com:22:owner/project.git")).toBe(
      "project",
    );
  });
});

describe("defaultWorktreeParent", () => {
  it("returns repo root when gitDir is .bare", () => {
    const repo: BareRepository = {
      configPath: "/repos/project.git",
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
    };
    expect(defaultWorktreeParent(repo)).toBe("/repos/project");
  });

  it("returns parent of fsPath when gitDir is different", () => {
    const repo: BareRepository = {
      configPath: "/repos/project.git",
      fsPath: "/repos/project.git",
      gitDir: "/repos/project.git",
      label: "project.git",
    };
    expect(defaultWorktreeParent(repo)).toBe("/repos");
  });
});

describe("workspaceFileParent", () => {
  it("returns grandparent of .bare path", () => {
    expect(workspaceFileParent("/repos/project/.bare")).toBe("/repos");
  });

  it("returns parent of normal path", () => {
    expect(workspaceFileParent("/repos/project")).toBe("/repos");
  });
});

describe("workspaceFileBaseName", () => {
  it("strips .git suffix", () => {
    expect(workspaceFileBaseName("project.git")).toBe("project");
  });

  it("returns label without .git", () => {
    expect(workspaceFileBaseName("myapp")).toBe("myapp");
  });
});

describe("gitErrorMessage", () => {
  it("extracts stderr from error object", () => {
    const error = { stderr: "fatal: not found" };
    expect(gitErrorMessage(error)).toBe("fatal: not found");
  });

  it("extracts message from error object", () => {
    const error = { message: "something went wrong" };
    expect(gitErrorMessage(error)).toBe("something went wrong");
  });

  it("returns string for non-object error", () => {
    expect(gitErrorMessage("simple error")).toBe("simple error");
  });

  it("returns string for null error", () => {
    expect(gitErrorMessage(null)).toBe("null");
  });

  it("prefers stderr over message", () => {
    const error = { stderr: "stderr text", message: "message text" };
    expect(gitErrorMessage(error)).toBe("stderr text");
  });

  it("handles empty stderr", () => {
    const error = { stderr: "", message: "fallback" };
    expect(gitErrorMessage(error)).toBe("fallback");
  });
});

describe("expandMaybeHome", () => {
  it("expands ~ to home", () => {
    expect(expandMaybeHome("~")).toBe(process.env.HOME || "");
  });

  it("expands ~/path", () => {
    const result = expandMaybeHome("~/code");
    expect(result).toContain("code");
  });

  it("expands ~\\path", () => {
    const result = expandMaybeHome("~\\code");
    expect(result).toContain("code");
  });

  it("returns non-tilde paths unchanged", () => {
    expect(expandMaybeHome("/absolute/path")).toBe("/absolute/path");
  });
});

describe("workspaceFolderMatchesRepository", () => {
  const repo: BareRepository = {
    configPath: "/repos/project",
    fsPath: "/repos/project",
    gitDir: "/repos/project/.bare",
    label: "project",
  };

  it("matches repository root workspace folder", async () => {
    await expect(
      workspaceFolderMatchesRepository("/repos/project", repo),
    ).resolves.toBe(true);
  });

  it("matches legacy .git workspace folder", async () => {
    await expect(
      workspaceFolderMatchesRepository("/repos/project.git", repo),
    ).resolves.toBe(true);
  });

  it("does not match another workspace folder", async () => {
    await expect(
      workspaceFolderMatchesRepository("/repos/other", repo),
    ).resolves.toBe(false);
  });
});

describe("menuItems", () => {
  it("returns worktree-first order when worktree selected", () => {
    const items = menuItems(true);
    expect(items[0].label).toBe("Select Worktree");
    expect(items.some((i) => i.label === "Fetch")).toBe(true);
  });

  it("returns repo-first order when no worktree selected", () => {
    const items = menuItems(false);
    expect(items[0].label).toBe("Clone Git Repository…");
    expect(items.some((i) => i.label === "Fetch")).toBe(true);
  });

  it("includes all expected actions", () => {
    const items = menuItems(true);
    const labels = items.map((i) => i.label);
    expect(labels).toContain("Add Worktree…");
    expect(labels).toContain("Remove Git Repository");
    expect(labels).toContain("Fetch");
    expect(labels).toContain("Prune Stale");
    expect(labels).toContain("Refresh");
    expect(items).toContainEqual({
      label: "Reset Worktree Excludes…",
      command: "worktreeManager.resetWorktreeExcludes",
    });
    expect(labels).toContain("Open Workspace File…");
  });
});
