import { writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { logError } from "./logger";
import {
  createWorkspaceLabel,
  createWorkspaceMessage,
} from "./workspaceMessages";

export const createWorkspaceCommand = "worktreeManager.createWorkspace";
const workspaceSuffix = ".code-workspace";

export function hasOpenWorkspace(): boolean {
  return Boolean(
    vscode.workspace.workspaceFile ?? vscode.workspace.workspaceFolders?.length,
  );
}

export async function promptToCreateWorkspace(): Promise<void> {
  if (hasOpenWorkspace()) return;

  const choice = await vscode.window.showInformationMessage(
    createWorkspaceMessage,
    { title: createWorkspaceLabel },
    { title: "Not Now" },
  );
  if (choice?.title === createWorkspaceLabel) {
    await vscode.commands.executeCommand(createWorkspaceCommand);
  }
}

async function chooseWorkspaceDestination(
  project: vscode.Uri,
): Promise<string | undefined> {
  const projectName = path.basename(project.fsPath) || "project";
  const destination = await vscode.window.showSaveDialog({
    title: "Save project workspace",
    saveLabel: createWorkspaceLabel,
    filters: { "VS Code Workspace": ["code-workspace"] },
    defaultUri: vscode.Uri.file(
      path.join(project.fsPath, `${projectName}${workspaceSuffix}`),
    ),
  });
  if (!destination) return;
  if (destination.scheme !== "file") {
    void vscode.window.showErrorMessage(
      "Choose a local workspace file location.",
    );
    return;
  }
  return destination.fsPath.endsWith(workspaceSuffix)
    ? destination.fsPath
    : `${destination.fsPath}${workspaceSuffix}`;
}

export async function createProjectWorkspace(): Promise<void> {
  if (hasOpenWorkspace()) return;

  try {
    const project = (
      await vscode.window.showOpenDialog({
        title: "Choose a project folder",
        openLabel: "Select Project Folder",
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
      })
    )?.[0];
    if (!project) return;
    if (project.scheme !== "file") {
      void vscode.window.showErrorMessage("Choose a local project folder.");
      return;
    }

    const workspacePath = await chooseWorkspaceDestination(project);
    if (!workspacePath) return;
    const contents = { folders: [{ path: project.fsPath }] };
    await writeFile(workspacePath, `${JSON.stringify(contents, null, 2)}\n`, {
      flag: "wx",
    });
    await vscode.commands.executeCommand(
      "vscode.openFolder",
      vscode.Uri.file(workspacePath),
      {
        forceReuseWindow: true,
      },
    );
  } catch (error) {
    reportWorkspaceCreationError(error);
  }
}

function reportWorkspaceCreationError(error: unknown): void {
  logError("failed to create project workspace", error);
  const message =
    error instanceof Error && "code" in error && error.code === "EEXIST"
      ? "A workspace file already exists at that location. Choose a different name."
      : `Could not create or open the workspace: ${error instanceof Error ? error.message : String(error)}`;
  void vscode.window.showErrorMessage(message);
}

export function registerWorkspaceSetup(): vscode.Disposable {
  const registration = vscode.commands.registerCommand(
    createWorkspaceCommand,
    createProjectWorkspace,
  );
  void promptToCreateWorkspace().catch((error: unknown) => {
    logError("failed to prompt for project workspace", error);
  });
  return registration;
}
