import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { parse, type ParseError } from "jsonc-parser";
import { type BareRepository, type Worktree, listAllWorktrees } from "./model";
import { log, logError } from "./logger";
import {
  buildManagedBlock,
  findFoldersArray,
  normalizePath,
  patchManagedBlock,
  readActiveManagedPathOrder,
  removeExistingManagedFolderEntries,
} from "./workspaceFileFormat";
import {
  applyWorktreeExcludes,
  ensureBareHidden,
  getWorktreeSelection,
  hasWorkspaceFile,
} from "./workspaceExcludes";
import {
  syncRegularWorkspaceFolderNames,
  updateWorkspaceFolderVisibility,
} from "./workspaceFolderVisibility";

type Worktrees = Map<BareRepository, Worktree[]>;

export type CheckWorktreeResult =
  | "updated"
  | "noWorkspaceFile"
  | "missingFolders"
  | "rootFoldersCannotBeHidden"
  | "firstWorkspaceFolder"
  | "failed";

export async function hideBareRepositoryFolders(): Promise<void> {
  if (!hasWorkspaceFile()) return;

  try {
    await Promise.all([
      ensureBareHidden("files.exclude"),
      ensureBareHidden("search.exclude"),
    ]);
  } catch (error) {
    logError("failed to hide bare repository folders", error);
  }
}

// Startup and user-initiated switches must not write competing settings.
let pendingSelection = Promise.resolve();
function changeSelection<T>(run: () => Promise<T>): Promise<T> {
  const result = pendingSelection.then(run);
  pendingSelection = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function checkWorktreeInLiveWorkspace(
  target: Worktree,
): Promise<CheckWorktreeResult> {
  return changeSelection(async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!hasWorkspaceFile() || !folders?.length) return "noWorkspaceFile";
    const all = await listAllWorktrees();
    const selected = resolveWorktreeSelection(
      all,
      folders.map(({ uri }) => uri.fsPath),
      target.path,
    );
    const paths = selectedPaths(selected);
    if (!paths.has(normalizePath(target.path))) return "failed";
    const managed = managedRepositories(all, selected);
    const result = await updateWorkspaceFolderVisibility(
      managed,
      selected,
      folders,
      target,
    );
    if (result === "updated" || result === "rootFoldersCannotBeHidden") {
      await applyWorktreeExcludes(managed, paths);
    }
    return result;
  });
}

export function restoreWorktreeSelection(): Promise<void> {
  return changeSelection(async () => {
    if (!hasWorkspaceFile()) return;
    const all = await listAllWorktrees();
    const selected = resolveWorktreeSelection(
      all,
      await workspaceFolderPaths(),
    );
    if (!selected.size) {
      await hideBareRepositoryFolders();
      return;
    }
    const managed = managedRepositories(all, selected);
    const folders = vscode.workspace.workspaceFolders;
    if (folders?.length) {
      const result = await updateWorkspaceFolderVisibility(
        managed,
        selected,
        folders,
      );
      if (result !== "updated")
        log("could not hide every inactive workspace root on startup", {
          result,
        });
    }
    await applyWorktreeExcludes(managed, selectedPaths(selected));
  }).catch((error: unknown) => {
    logError("failed to restore worktree selection", { error });
  });
}

export function syncSelectedRegularWorkspaceFolderNames(
  fsPath?: string,
): Promise<void> {
  return changeSelection(async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!hasWorkspaceFile() || !folders || folders.length < 2) return;
    const openPaths = folders.map(({ uri }) => normalizePath(uri.fsPath));
    const target = fsPath === undefined ? undefined : normalizePath(fsPath);
    if (target !== undefined && !openPaths.slice(1).includes(target)) return;
    const selected = resolveWorktreeSelection(
      await listAllWorktrees(),
      openPaths,
    );
    const worktrees = [...selected.values()].filter(
      (tree) => target === undefined || normalizePath(tree.path) === target,
    );
    if (!syncRegularWorkspaceFolderNames(folders, worktrees)) {
      log("workspace did not accept worktree folder label update", { fsPath });
    }
  }).catch((error: unknown) => {
    logError("failed to sync workspace folder branch labels", {
      error,
      fsPath,
    });
  });
}

export async function checkWorktreeInWorkspaceFile(
  target: Worktree,
): Promise<CheckWorktreeResult> {
  const workspaceFile = vscode.workspace.workspaceFile?.fsPath;
  if (!workspaceFile) return "noWorkspaceFile";

  const original = await fs.readFile(workspaceFile, "utf8");
  const all = await listAllWorktrees();
  const managedPaths = new Set(
    [...all.values()].flat().map((worktree) => normalizePath(worktree.path)),
  );
  const cleaned = removeExistingManagedFolderEntries(
    original,
    managedPaths,
    path.dirname(workspaceFile),
  );

  const foldersNode = findFoldersArray(cleaned);
  if (!foldersNode) return "missingFolders";

  const selected = resolveWorktreeSelection(
    all,
    readActiveManagedPathOrder(original),
    target.path,
  );
  const block = buildManagedBlock(all, selectedPaths(selected));
  const next = patchManagedBlock(cleaned, foldersNode, block);
  if (!next) return "missingFolders";

  const errors: ParseError[] = [];
  parse(next, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) {
    logError("workspace file parse errors", {
      worktree: target.name,
      count: errors.length,
    });
    return "failed";
  }

  await fs.writeFile(workspaceFile, next, "utf8");
  log("wrote workspace file", { worktree: target.name });
  return "updated";
}

function resolveWorktreeSelection(
  all: Worktrees,
  openPaths: string[],
  targetPath?: string,
): Map<BareRepository, Worktree> {
  const candidates = [
    ...(targetPath === undefined ? [] : [normalizePath(targetPath)]),
    ...(getWorktreeSelection(all) ?? []),
    ...openPaths.map(normalizePath),
  ];
  const selected = new Map<BareRepository, Worktree>();
  for (const [repo, worktrees] of all) {
    const available = new Map(
      worktrees
        .filter((tree) => !tree.prunable)
        .map((tree) => [normalizePath(tree.path), tree]),
    );
    const candidate = candidates.find((fsPath) => available.has(fsPath));
    const active =
      candidate !== undefined
        ? available.get(candidate)
        : repo.kind !== "regular"
          ? available.values().next().value
          : undefined;
    if (active) selected.set(repo, active);
  }
  return selected;
}

function managedRepositories(
  all: Worktrees,
  selected: Map<BareRepository, Worktree>,
): Worktrees {
  return new Map([...all].filter(([repo]) => selected.has(repo)));
}

function selectedPaths(selected: Map<BareRepository, Worktree>): Set<string> {
  return new Set([...selected.values()].map(({ path }) => normalizePath(path)));
}

async function workspaceFolderPaths(): Promise<string[]> {
  const folders = vscode.workspace.workspaceFolders;
  if (folders) return folders.map((folder) => folder.uri.fsPath);
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile?.scheme !== "file") return [];
  try {
    const workspace = parse(
      await fs.readFile(workspaceFile.fsPath, "utf8"),
      undefined,
      {
        allowTrailingComma: true,
      },
    ) as { folders?: ({ path?: unknown } | null)[] } | null;
    if (Array.isArray(workspace?.folders)) {
      return workspace.folders.flatMap((folder: { path?: unknown } | null) =>
        typeof folder?.path === "string"
          ? [path.resolve(path.dirname(workspaceFile.fsPath), folder.path)]
          : [],
      );
    }
  } catch (error) {
    logError("failed to read active worktree paths", { workspaceFile, error });
  }
  return [];
}

export async function getCheckedWorktreePaths(
  all?: Worktrees,
): Promise<Set<string>> {
  return selectedPaths(
    resolveWorktreeSelection(
      all ?? (await listAllWorktrees()),
      await workspaceFolderPaths(),
    ),
  );
}

export {
  buildManagedBlock,
  findExistingBlockRange,
  indentBlock,
  indentationAt,
  lineEndIncludingNewline,
  normalizePath,
  patchManagedBlock,
  readActiveManagedPathOrder,
  repoKey,
  toAbsolutePath,
} from "./workspaceFileFormat";
export {
  excludeObjectsEqual,
  excludePatterns,
  hasWorkspaceFile,
  pathExcludePatterns,
  removeWorktreeExcludePatterns,
  unique,
} from "./workspaceExcludes";
