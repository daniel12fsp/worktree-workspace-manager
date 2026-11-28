import * as path from "node:path";
import * as vscode from "vscode";
import { formatErrorMessage } from "./errorMessage";
import { logError } from "./logger";

export async function importBareCopyAndReload(created: string): Promise<void> {
  const folder = vscode.Uri.file(created);
  const folders = vscode.workspace.workspaceFolders ?? [];
  try {
    if (!folders.length) {
      if (vscode.workspace.workspaceFile) {
        // Adding the first workspace root restarts the extension host itself.
        appendWorkspaceFolder(0, folder);
      } else {
        await vscode.commands.executeCommand("vscode.openFolder", folder, {
          forceReuseWindow: true,
        });
      }
      return;
    }

    if (!folders.some(({ uri }) => sameFolder(uri, folder))) {
      await appendAndWaitForWorkspaceFolder(folders.length, folder);
    }
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  } catch (error) {
    logError("bare copy workspace import failed", { created, error });
    void vscode.window.showErrorMessage(
      `Verified bare copy created at ${created}, but automatic import and reload did not complete. ${formatErrorMessage(error)} Use File → Add Folder to Workspace… if the folder is not in Explorer.`,
    );
  }
}

function sameFolder(first: vscode.Uri, second: vscode.Uri): boolean {
  return path.resolve(first.fsPath) === path.resolve(second.fsPath);
}

function appendWorkspaceFolder(index: number, folder: vscode.Uri): void {
  if (!vscode.workspace.updateWorkspaceFolders(index, 0, { uri: folder })) {
    throw new Error("VS Code did not accept the workspace folder update.");
  }
}

function appendAndWaitForWorkspaceFolder(
  index: number,
  folder: vscode.Uri,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const subscription = vscode.workspace.onDidChangeWorkspaceFolders(
      ({ added }) => {
        if (!added.some(({ uri }) => sameFolder(uri, folder))) return;
        cleanup();
        resolve();
      },
    );
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("VS Code did not confirm the new workspace folder."));
    }, 10_000);
    function cleanup(): void {
      clearTimeout(timeout);
      subscription.dispose();
    }

    try {
      appendWorkspaceFolder(index, folder);
    } catch (error) {
      cleanup();
      reject(
        error instanceof Error ? error : new Error(formatErrorMessage(error)),
      );
    }
  });
}
