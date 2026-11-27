import * as vscode from "vscode";
import { logError } from "./logger";
import { listAllWorktrees } from "./model";
import {
  hasWorkspaceFile,
  resetWorktreeExclusionSettings,
} from "./workspaceExcludes";

export async function resetWorktreeExcludes(): Promise<boolean> {
  if (!hasWorkspaceFile()) {
    void vscode.window.showErrorMessage(
      "Open a .code-workspace file to reset worktree excludes.",
    );
    return false;
  }

  const confirmed = await vscode.window.showWarningMessage(
    "Reset Worktree Manager exclusions in this workspace?",
    {
      modal: true,
      detail:
        "This clears worktree hiding rules and the saved active selection. Workspace folders and unrelated exclusions are kept.",
    },
    "Reset",
  );
  if (confirmed !== "Reset") return false;

  try {
    await resetWorktreeExclusionSettings(await listAllWorktrees());
    void vscode.window.showInformationMessage("Reset worktree excludes.");
    return true;
  } catch (error) {
    logError("failed to reset worktree excludes", error);
    void vscode.window.showErrorMessage(
      "Could not reset worktree excludes. Check the Worktree Manager output for details.",
    );
    return false;
  }
}
