import * as path from "node:path";
import * as vscode from "vscode";
import { type BareRepository, type Worktree } from "./model";
import { setRepositoryRegistered } from "./repositoryRegistry";
import {
  managedWorkspaceFolderName,
  normalizePath,
  repoKey,
} from "./workspaceFileFormat";

export async function updateWorkspaceFolderVisibility(
  all: Map<BareRepository, Worktree[]>,
  selected: ReadonlyMap<BareRepository, Worktree>,
  folders: readonly vscode.WorkspaceFolder[],
  target?: Worktree,
): Promise<
  "updated" | "rootFoldersCannotBeHidden" | "firstWorkspaceFolder" | "failed"
> {
  const activePaths = new Set(
    [...selected.values()].map((tree) => normalizePath(tree.path)),
  );
  const inactive = new Map<string, Worktree>();
  for (const tree of [...all.values()].flat()) {
    const fsPath = normalizePath(tree.path);
    if (!activePaths.has(fsPath)) inactive.set(fsPath, tree);
  }
  const paths = folders.map((folder) => normalizePath(folder.uri.fsPath));
  const first = inactive.get(paths[0]);
  // Changing the first folder can restart the extension host and kill terminals.
  if (
    first &&
    target?.repo.kind === "regular" &&
    repoKey(first) === repoKey(target)
  ) {
    return "firstWorkspaceFolder";
  }
  const removed = paths.map((fsPath, index) =>
    index > 0 ? inactive.get(fsPath) : undefined,
  );
  const retainedPaths = new Set(paths.filter((_, index) => !removed[index]));
  const additions = missingRoots(selected.values(), retainedPaths, [
    ...inactive.keys(),
  ]);
  const renames = regularFolderRenames(
    folders,
    [...selected.values()].filter(
      (tree) =>
        target && normalizePath(tree.path) === normalizePath(target.path),
    ),
  );
  if (
    !(await applyFolderChanges(
      folders,
      removed,
      retainedPaths,
      additions,
      renames,
    ))
  )
    return "failed";
  return first ? "rootFoldersCannotBeHidden" : "updated";
}

export function syncRegularWorkspaceFolderNames(
  folders: readonly vscode.WorkspaceFolder[],
  selected: Iterable<Worktree>,
): boolean {
  const renames = regularFolderRenames(folders, selected);
  if (!renames.size) return true;
  const { start, deleteCount, replacement } = folderSplice(
    folders,
    [],
    [],
    renames,
  );
  return (
    foldersUnchanged(folders) &&
    vscode.workspace.updateWorkspaceFolders(start, deleteCount, ...replacement)
  );
}

function regularFolderRenames(
  folders: readonly vscode.WorkspaceFolder[],
  selected: Iterable<Worktree>,
): ReadonlyMap<number, string> {
  const names = new Map<string, string>();
  for (const tree of selected) {
    if (tree.repo.kind === "regular")
      names.set(normalizePath(tree.path), managedWorkspaceFolderName(tree));
  }
  const renames = new Map<number, string>();
  if (!names.size) return renames;
  // Leave the first workspace folder untouched to avoid restarting the host.
  for (let i = 1; i < folders.length; i++) {
    const name = names.get(normalizePath(folders[i].uri.fsPath));
    if (name !== undefined && name !== folders[i].name) renames.set(i, name);
  }
  return renames;
}

function missingRoots(
  selected: Iterable<Worktree>,
  retainedPaths: ReadonlySet<string>,
  inactive: string[],
): { uri: vscode.Uri; name: string }[] {
  const roots = [...retainedPaths];
  const additions: { uri: vscode.Uri; name: string }[] = [];
  for (const target of selected) {
    const targetPath = normalizePath(target.path);
    if (
      roots.some(
        (root) =>
          root === targetPath ||
          (contains(root, targetPath) &&
            !inactive.some(
              (tree) => contains(root, tree) && contains(tree, targetPath),
            )),
      )
    )
      continue;
    additions.push({
      uri: vscode.Uri.file(target.path),
      name: managedWorkspaceFolderName(target),
    });
    roots.push(targetPath);
  }
  return additions;
}

async function applyFolderChanges(
  folders: readonly vscode.WorkspaceFolder[],
  removed: (Worktree | undefined)[],
  retainedPaths: Set<string>,
  additions: { uri: vscode.Uri; name: string }[],
  renames: ReadonlyMap<number, string>,
): Promise<boolean> {
  const { start, deleteCount, replacement } = folderSplice(
    folders,
    removed,
    additions,
    renames,
  );
  if (!deleteCount && !replacement.length) return true;

  const registered = await registerHiddenRepositories(removed, retainedPaths);
  if (
    foldersUnchanged(folders) &&
    vscode.workspace.updateWorkspaceFolders(start, deleteCount, ...replacement)
  )
    return true;
  for (const root of registered) await setRepositoryRegistered(root, false);
  return false;
}

function folderSplice(
  folders: readonly vscode.WorkspaceFolder[],
  removed: (Worktree | undefined)[],
  additions: { uri: vscode.Uri; name: string }[],
  renames: ReadonlyMap<number, string>,
) {
  let start = folders.length;
  let end = 0;
  for (let i = 0; i < folders.length; i++) {
    if (removed[i] || renames.has(i)) {
      start = Math.min(start, i);
      end = i + 1;
    }
  }
  const replacement = [...additions];
  for (let i = start; i < end; i++) {
    if (removed[i]) continue;
    const { uri, name } = folders[i];
    replacement.push({ uri, name: renames.get(i) ?? name });
  }
  return { start, deleteCount: Math.max(0, end - start), replacement };
}

function foldersUnchanged(folders: readonly vscode.WorkspaceFolder[]): boolean {
  const current = vscode.workspace.workspaceFolders ?? [];
  return (
    current.length === folders.length &&
    current.every(
      (folder, i) =>
        folder.uri.fsPath === folders[i].uri.fsPath &&
        folder.name === folders[i].name,
    )
  );
}

// Keep repositories discoverable after their last visible checkout is hidden.
async function registerHiddenRepositories(
  removed: (Worktree | undefined)[],
  retainedPaths: Set<string>,
): Promise<string[]> {
  const registered: string[] = [];
  for (const repo of new Set(
    removed.flatMap((tree) => (tree ? [tree.repo] : [])),
  )) {
    if (
      !retainedPaths.has(normalizePath(repo.fsPath)) &&
      (await setRepositoryRegistered(repo.fsPath, true))
    )
      registered.push(repo.fsPath);
  }
  return registered;
}

function contains(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}
