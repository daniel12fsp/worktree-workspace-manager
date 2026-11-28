import { lstat, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { logError } from "./logger";
import {
  createWorkspaceLabel,
  createWorkspaceMessage,
} from "./workspaceMessages";

export const createWorkspaceCommand = "worktreeManager.createWorkspace";
const workspaceSuffix = ".code-workspace";
const openExistingLabel = "Open Existing Workspace";
const chooseAnotherLabel = "Choose Another Name";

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

    const workspacePath = await createOrChooseExistingWorkspace(project);
    if (!workspacePath) return;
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

async function createOrChooseExistingWorkspace(
  project: vscode.Uri,
): Promise<string | undefined> {
  const contents = `${JSON.stringify({ folders: [{ path: project.fsPath }] }, null, 2)}\n`;
  for (;;) {
    const workspacePath = await chooseWorkspaceDestination(project);
    if (!workspacePath) return;
    try {
      await writeFile(workspacePath, contents, { flag: "wx" });
      return workspacePath;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    }
    const choice = await promptForWorkspaceCollision(workspacePath);
    if (choice === openExistingLabel) return workspacePath;
    if (choice !== chooseAnotherLabel) return;
  }
}

async function promptForWorkspaceCollision(
  workspacePath: string,
): Promise<string | undefined> {
  const isFile = (await lstat(workspacePath)).isFile();
  return vscode.window.showWarningMessage(
    isFile
      ? "A workspace file already exists at this location."
      : "This workspace path is already in use.",
    { modal: true, detail: `${workspacePath}\n\nNothing will be overwritten.` },
    ...(isFile
      ? [openExistingLabel, chooseAnotherLabel]
      : [chooseAnotherLabel]),
  );
}

function reportWorkspaceCreationError(error: unknown): void {
  logError("failed to create project workspace", error);
  void vscode.window.showErrorMessage(
    `Could not create or open the workspace: ${error instanceof Error ? error.message : String(error)}`,
  );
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
