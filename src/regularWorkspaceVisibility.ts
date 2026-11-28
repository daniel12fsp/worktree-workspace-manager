import * as path from "node:path";
import * as vscode from "vscode";
import { listWorktrees, type BareRepository, type Worktree } from "./model";
import { firstWorkspaceFolderMessage } from "./workspaceMessages";
import { normalizePath } from "./workspaceFileFormat";
import { setRepositoryRegistered } from "./repositoryRegistry";

export async function showRegularWorktree(
  target: Worktree,
  worktrees: Worktree[],
  folders: readonly vscode.WorkspaceFolder[],
): Promise<"updated" | "firstWorkspaceFolder" | "failed"> {
  if (target.prunable) return "failed";
  const targetPath = normalizePath(target.path);
  const inactive = new Set(
    worktrees
      .map(({ path }) => normalizePath(path))
      .filter((path) => path !== targetPath),
  );
  const retained = folders.filter(
    (folder) => !inactive.has(normalizePath(folder.uri.fsPath)),
  );
  // VS Code can restart the extension host when the first workspace folder
  // changes. That would terminate the embedded terminals we're preserving.
  if (!folders.length || retained[0] !== folders[0])
    return "firstWorkspaceFolder";

  const needsRoot = !retained.some((folder) =>
    coversTarget(normalizePath(folder.uri.fsPath), targetPath, inactive),
  );
  return switchRoots(target, folders, inactive, needsRoot);
}

async function switchRoots(
  target: Worktree,
  folders: readonly vscode.WorkspaceFolder[],
  inactive: Set<string>,
  needsRoot: boolean,
): Promise<"updated" | "failed"> {
  const firstRemoved = folders.findIndex((folder) =>
    inactive.has(normalizePath(folder.uri.fsPath)),
  );
  if (!needsRoot && firstRemoved === -1) return "updated";
  const start = firstRemoved === -1 ? folders.length : firstRemoved;
  const lastRemoved = folders.reduce(
    (last, folder, index) =>
      inactive.has(normalizePath(folder.uri.fsPath)) ? index : last,
    -1,
  );
  const deleteCount = Math.max(0, lastRemoved - start + 1);
  const replacement: { uri: vscode.Uri; name: string }[] = [];
  if (needsRoot) {
    replacement.push({
      uri: vscode.Uri.file(target.path),
      name: `${target.repo.label}: ${target.name}`,
    });
  }
  replacement.push(
    ...folders
      .slice(start, start + deleteCount)
      .filter((folder) => !inactive.has(normalizePath(folder.uri.fsPath))),
  );

  const registered = await setRepositoryRegistered(target.repo.fsPath, true);
  const current = vscode.workspace.workspaceFolders ?? [];
  if (
    current.length === folders.length &&
    current.every(
      (folder, i) =>
        folder.uri.fsPath === folders[i].uri.fsPath &&
        folder.name === folders[i].name,
    ) &&
    vscode.workspace.updateWorkspaceFolders(
      start,
      deleteCount,
      ...replacement.map(({ uri, name }) => ({ uri, name })),
    )
  )
    return "updated";
  if (registered) await setRepositoryRegistered(target.repo.fsPath, false);
  return "failed";
}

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
        `VS Code did not remove ${repo.label} from Explorer.`,
      );
      return false;
    }
  }
  await setRepositoryRegistered(repo.fsPath, false);
  return true;
}

function coversTarget(
  root: string,
  target: string,
  inactive: Set<string>,
): boolean {
  if (root === target) return true;
  // A target nested inside an excluded worktree needs its own Explorer root.
  return (
    contains(root, target) &&
    ![...inactive].some(
      (tree) => contains(root, tree) && contains(tree, target),
    )
  );
}

function contains(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return (
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`)
  );
}
