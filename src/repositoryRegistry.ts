import * as path from "node:path";
import * as vscode from "vscode";

export const repositoryPathsSetting = "worktreeManager.focusedRepositoryPaths";

export function registeredRepositoryPaths(): string[] {
  if (!vscode.workspace.workspaceFile) return [];
  const value = vscode.workspace
    .getConfiguration(undefined, null)
    .inspect<unknown>(repositoryPathsSetting)?.workspaceValue;
  return Array.isArray(value)
    ? value.filter(
        (item): item is string =>
          typeof item === "string" && path.isAbsolute(item),
      )
    : [];
}

export async function setRepositoryRegistered(
  fsPath: string,
  registered: boolean,
): Promise<boolean> {
  if (!vscode.workspace.workspaceFile) return false;
  const paths = new Set(registeredRepositoryPaths());
  if (paths.has(fsPath) === registered) return false;
  if (registered) paths.add(fsPath);
  else paths.delete(fsPath);
  await vscode.workspace
    .getConfiguration(undefined, null)
    .update(
      repositoryPathsSetting,
      paths.size ? [...paths] : undefined,
      vscode.ConfigurationTarget.Workspace,
    );
  return true;
}
