import * as path from "node:path";
import * as vscode from "vscode";
import { createBareCopy, inspectBareCopySource } from "./bareCopy";
import { formatErrorMessage } from "./errorMessage";
import { logError } from "./logger";
import { getWorkspaceRepositories } from "./model";
import { discoverRepository } from "./repositoryDiscovery";
import { importBareCopyAndReload } from "./workspaceRepositoryImport";

export function registerRepositoryCommands(): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(
      "worktreeManager.addExistingBareRepository",
      addExistingBareRepository,
    ),
    vscode.commands.registerCommand(
      "worktreeManager.transformInBareGit",
      (repoPath?: unknown) =>
        transformInBareGit(typeof repoPath === "string" ? repoPath : undefined),
    ),
  ];
}

export async function addExistingBareRepository(): Promise<void> {
  const folder = await pickLocalFolder(
    "Choose an existing Git repository folder",
    "Add Git Repository",
  );
  if (!folder) return;
  if (!(await discoverRepository(folder.fsPath))) {
    void vscode.window.showErrorMessage(
      "Choose the folder of a local Git repository or worktree.",
    );
    return;
  }
  await addRepositoryFolder(folder);
}

async function pickLocalFolder(
  title: string,
  openLabel?: string,
): Promise<vscode.Uri | undefined> {
  const folder = (
    await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel,
      title,
    })
  )?.[0];
  if (folder && folder.scheme !== "file") {
    void vscode.window.showErrorMessage(
      "Choose a local Git repository or worktree.",
    );
    return;
  }
  return folder;
}

async function addRepositoryFolder(folder: vscode.Uri): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (
    folders.some(
      ({ uri }) => path.resolve(uri.fsPath) === path.resolve(folder.fsPath),
    )
  )
    return;
  if (!folders.length && !vscode.workspace.workspaceFile) {
    await vscode.commands.executeCommand("vscode.openFolder", folder);
  } else if (
    !vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri: folder })
  ) {
    void vscode.window.showErrorMessage(
      "VS Code did not add the repository folder to the workspace.",
    );
  }
}

async function pickRegularRepository(): Promise<string | undefined> {
  const items = (await getWorkspaceRepositories())
    .filter(({ kind }) => kind === "regular")
    .map(({ label, fsPath }) => ({ label, description: fsPath, fsPath }));
  if (!items.length) return;
  return (
    await vscode.window.showQuickPick(items, {
      placeHolder: "Choose a regular Git repository to copy",
    })
  )?.fsPath;
}

async function isRegularRepository(source: string): Promise<boolean> {
  return (await discoverRepository(source))?.kind === "regular";
}

export async function transformInBareGit(repoPath?: string): Promise<void> {
  try {
    const folder = repoPath ?? (await pickRegularRepository());
    if (!folder) return;
    const source = path.resolve(folder);
    if (!(await isRegularRepository(source))) {
      void vscode.window.showErrorMessage(
        "Create Bare Copy is only available for regular (non-bare) Git repositories.",
      );
      return;
    }
    const snapshot = await inspectBareCopySource(source);
    const destination = (
      await vscode.window.showInputBox({
        prompt: "New folder for the bare copy (must not already exist)",
        value: `${source}-bare`,
        validateInput: (value) =>
          path.isAbsolute(value.trim()) ? undefined : "Enter an absolute path.",
      })
    )?.trim();
    if (!destination || !path.isAbsolute(destination)) return;
    const confirmed = await vscode.window.showWarningMessage(
      `Create a bare copy of branch ${snapshot.branch}?`,
      {
        modal: true,
        detail: `Destination: ${destination}\n\nMake sure your branch is committed and pushed to a trusted remote or backed up independently. The copy does not include untracked or ignored files, local Git configuration, or checked-out submodule files. The original stays untouched; keep it until you verify the new workspace.\n\nAfter verification, the bare copy will be added to Explorer and VS Code will reload. Save your work and finish any commands in embedded terminals before continuing: reloading closes those sessions.`,
      },
      "Create Bare Copy",
    );
    if (confirmed !== "Create Bare Copy") return;
    const created = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Creating and verifying bare copy",
      },
      () => createBareCopy(source, path.resolve(destination), snapshot),
    );
    await importBareCopyAndReload(created);
  } catch (error) {
    logError("bare copy failed", { repoPath, error });
    void vscode.window.showErrorMessage(
      `Could not create bare copy: ${formatErrorMessage(error)}`,
    );
  }
}
