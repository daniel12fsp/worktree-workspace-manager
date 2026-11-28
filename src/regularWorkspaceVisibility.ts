import * as vscode from "vscode";
import { listWorktrees, type BareRepository } from "./model";
import { firstWorkspaceFolderMessage } from "./workspaceMessages";
import { normalizePath } from "./workspaceFileFormat";
import { setRepositoryRegistered } from "./repositoryRegistry";

export async function detachRegularRepository(
  repo: BareRepository,
): Promise<boolean> {
  const paths = new Set(
    (await listWorktrees(repo)).map(({ path }) => normalizePath(path)),
  );
  const folders = vscode.workspace.workspaceFolders ?? [];
  const matches = (folder: vscode.WorkspaceFolder) =>
    paths.has(normalizePath(folder.uri.fsPath));
  const start = folders.findIndex(matches);
  if (start === 0) {
    void vscode.window.showWarningMessage(firstWorkspaceFolderMessage);
    return false;
  }
  if (start > 0) {
    const tail = folders.slice(start);
    if (
      !vscode.workspace.updateWorkspaceFolders(
        start,
        tail.length,
        ...tail.filter((folder) => !matches(folder)),
      )
    ) {
      void vscode.window.showWarningMessage(
        "VS Code did not remove the repository from Explorer.",
      );
      return false;
    }
  }
  await setRepositoryRegistered(repo.fsPath, false);
  return true;
}
