import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { EmbeddedTerminalViewProvider } from "./embeddedTerminalView";
import { log, logError } from "./logger";
import { closeEditorsOutsideWorktree } from "./editorTabs";
import { checkWorktreeInLiveWorkspace } from "./workspaceFile";
import {
  firstWorkspaceFolderMessage,
  focusRequiresWorkspaceMessage,
} from "./workspaceMessages";
import { profileAsync } from "./performance";
import {
  BareRepository,
  Worktree,
  getWorkspaceRepositories,
  invalidateModelCache,
} from "./model";
const execFileAsync = promisify(execFile);
import { defaultWorktreeParent } from "./extensionUtils";
import { pickRepo, pickWorktree, runGit } from "./extensionWorkspaceCommands";
export async function updateWorktreeViewContexts(): Promise<void> {
  const hasWorkspace = Boolean(vscode.workspace.workspaceFile);
  await vscode.commands.executeCommand(
    "setContext",
    "worktreeManager.hasWorkspace",
    hasWorkspace,
  );
  const repos = await getWorkspaceRepositories();
  await vscode.commands.executeCommand(
    "setContext",
    "worktreeManager.hasRepositories",
    hasWorkspace && repos.length > 0,
  );
  await vscode.commands.executeCommand(
    "setContext",
    "worktreeManager.hasRegularRepositories",
    repos.some(({ kind }) => kind === "regular"),
  );
}
export async function checkWorktree(worktreeInput?: Worktree): Promise<void> {
  const worktree = worktreeInput ?? (await pickWorktree());
  if (!worktree) return;
  await profileAsync(
    "extension.checkWorktree",
    async () => {
      try {
        log("check worktree start", {
          worktree: worktree.name,
          path: worktree.path,
          repo: worktree.repo.label,
        });
        const result = await checkWorktreeInLiveWorkspace(worktree);
        log("check worktree result", { worktree: worktree.name, result });
        if (result === "updated") {
          log("check worktree: about to close non-selected editor tabs", {
            worktree: worktree.name,
            path: worktree.path,
          });
          await closeEditorsOutsideWorktree(worktree);
          log("check worktree: finished close non-selected editor tabs", {
            worktree: worktree.name,
          });
          void vscode.window.showInformationMessage("Updated visible worktree");
        } else if (result === "rootFoldersCannotBeHidden") {
          log(
            "check worktree: about to close non-selected editor tabs after root warning",
            { worktree: worktree.name, path: worktree.path },
          );
          await closeEditorsOutsideWorktree(worktree);
          log(
            "check worktree: finished close non-selected editor tabs after root warning",
            { worktree: worktree.name },
          );
          void vscode.window.showWarningMessage(
            "Updated Search/exclude settings, but VS Code cannot hide inactive worktrees that are top-level workspace folders without changing workspace folders.",
          );
        } else if (result === "firstWorkspaceFolder") {
          void vscode.window.showWarningMessage(firstWorkspaceFolderMessage);
        } else if (result === "noWorkspaceFile") {
          void vscode.window.showErrorMessage(focusRequiresWorkspaceMessage);
        } else if (result === "missingFolders") {
          void vscode.window.showErrorMessage(
            "Workspace file must contain a folders array",
          );
        } else {
          void vscode.window.showErrorMessage(
            "Failed to update visible worktree",
          );
        }
      } catch (error) {
        logError("check worktree failed", { worktree: worktree.name, error });
        void vscode.window.showErrorMessage(
          "Failed to update visible worktree",
        );
      }
    },
    { worktree: worktree.name, repo: worktree.repo.label },
  );
}
export async function openTerminalHere(
  worktreeInput: Worktree | undefined,
  terminalProvider: EmbeddedTerminalViewProvider,
): Promise<void> {
  const worktree = worktreeInput ?? (await pickWorktree());
  if (!worktree) return;
  await terminalProvider.openTerminal(worktree);
}
export async function closeRepoTerminals(
  repoInput: BareRepository | undefined,
  terminalProvider: EmbeddedTerminalViewProvider,
): Promise<void> {
  const repo = repoInput ?? (await pickRepo());
  if (!repo) return;
  const confirmed = await vscode.window.showWarningMessage(
    `Close all embedded terminals for ${repo.label}?`,
    { modal: true },
    "Close Terminals",
  );
  if (confirmed !== "Close Terminals") return;
  const killed = terminalProvider.killRepoTerminals(repo);
  void vscode.window.showInformationMessage(
    killed ? `Closed ${String(killed)} terminal(s).` : "No terminals to close.",
  );
}
export async function killWorktreeTerminals(
  worktreeInput: Worktree | undefined,
  terminalProvider: EmbeddedTerminalViewProvider,
): Promise<void> {
  const worktree = worktreeInput ?? (await pickWorktree());
  if (!worktree) return;
  const confirmed = await vscode.window.showWarningMessage(
    `Kill embedded terminals for ${worktree.name}?`,
    { modal: true, detail: worktree.path },
    "Kill Terminals",
  );
  if (confirmed !== "Kill Terminals") return;
  const killed = terminalProvider.killWorktreeTerminals(worktree);
  void vscode.window.showInformationMessage(
    killed ? `Killed ${String(killed)} terminal(s).` : "No terminals to kill.",
  );
}
export async function addWorktree(repoInput?: BareRepository): Promise<void> {
  const repo = repoInput ?? (await pickRepo());
  if (!repo) return;
  const branchInput = await vscode.window.showInputBox({
    prompt: "Branch name for the new worktree",
  });
  const branch = branchInput?.trim();
  if (!branch) return;
  const defaultPath = path.join(
    defaultWorktreeParent(repo),
    branch.replace(/[\\/:*?"<>|]+/g, "-"),
  );
  const worktreePathInput = await vscode.window.showInputBox({
    prompt: "Worktree path",
    value: defaultPath,
  });
  const pathInput = worktreePathInput?.trim();
  if (!pathInput) return;
  const worktreePath = path.resolve(defaultWorktreeParent(repo), pathInput);
  if (await localBranchExists(repo, branch)) {
    await runGit(
      ["--git-dir", repo.gitDir, "worktree", "add", "--", worktreePath, branch],
      `Added ${branch}`,
    );
    invalidateModelCache();
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    `Branch ${branch} does not exist in ${repo.label}. Create it from HEAD?`,
    {
      modal: true,
      detail: `git worktree add -b ${branch} ${worktreePath} HEAD`,
    },
    "Create Branch",
  );
  if (confirmed !== "Create Branch") return;
  await runGit(
    [
      "--git-dir",
      repo.gitDir,
      "worktree",
      "add",
      "-b",
      branch,
      "--",
      worktreePath,
      "HEAD",
    ],
    `Created ${branch}`,
  );
  invalidateModelCache();
}
export function ensureWorkspaceForConfigurationFeature(): boolean {
  if (
    vscode.workspace.workspaceFile ||
    vscode.workspace.workspaceFolders?.length
  )
    return true;
  void vscode.window.showErrorMessage(
    "This feature only works with a workspace.",
  );
  return false;
}
export async function localBranchExists(
  repo: BareRepository,
  branch: string,
): Promise<boolean> {
  try {
    await execFileAsync("git", [
      "--git-dir",
      repo.gitDir,
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}
