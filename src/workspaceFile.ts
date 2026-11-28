import * as fs from "node:fs/promises";
import * as vscode from "vscode";
import { parse, type ParseError } from "jsonc-parser";
import { type BareRepository, type Worktree, listAllWorktrees } from "./model";
import { log, logError } from "./logger";
import {
  buildManagedBlock,
  chooseActiveWorktree,
  findFoldersArray,
  normalizePath,
  patchManagedBlock,
  readActiveManagedPathOrder,
  removeExistingManagedFolderEntries,
  repoKey,
} from "./workspaceFileFormat";
import {
  applyWorktreeExcludes,
  ensureBareHidden,
  getWorktreeSelection,
  hasWorkspaceFile,
} from "./workspaceExcludes";
import { updateWorkspaceFolderVisibility } from "./workspaceFolderVisibility";
import { showRegularWorktree } from "./regularWorkspaceVisibility";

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

export async function checkWorktreeInLiveWorkspace(
  target: Worktree,
): Promise<CheckWorktreeResult> {
  const folders = vscode.workspace.workspaceFolders;
  if (!vscode.workspace.workspaceFile || !folders) return "noWorkspaceFile";

  const all = await listAllWorktrees();
  const previousActivePaths = [...(await getCheckedWorktreePaths())];
  if (target.repo.kind === "regular") {
    return checkRegularWorktree(target, all, folders, previousActivePaths);
  }

  const targetRepoKey = repoKey(target);
  const targetPath = normalizePath(target.path);
  const bare = new Map([...all].filter(([repo]) => repo.kind !== "regular"));
  const regularPaths = new Set(
    [...all]
      .filter(([repo]) => repo.kind === "regular")
      .flatMap(([, worktrees]) =>
        worktrees.map(({ path }) => normalizePath(path)),
      ),
  );
  const selected = new Set(
    previousActivePaths.filter((path) => regularPaths.has(path)),
  );

  log("check worktree in live workspace: choosing selected worktrees", {
    target: target.name,
    targetPath,
    previousActivePaths,
    repoCount: bare.size,
  });

  for (const [repo, worktrees] of bare) {
    const active = chooseActiveWorktree(
      worktrees,
      previousActivePaths,
      targetRepoKey,
      targetPath,
    );
    log("check worktree in live workspace: repo active choice", {
      repo: repo.label,
      worktrees: worktrees.map((worktree) => ({
        name: worktree.name,
        path: normalizePath(worktree.path),
      })),
      active: active
        ? { name: active.name, path: normalizePath(active.path) }
        : undefined,
    });
    if (active) selected.add(normalizePath(active.path));
  }

  log("check worktree in live workspace: selected set before excludes", {
    selected: [...selected],
  });

  await applyWorktreeExcludes(bare, selected);

  const workspaceRootPaths = await updateWorkspaceFolderVisibility(
    bare,
    selected,
    folders,
  );
  const hasHiddenWorkspaceRoot = [...bare.values()]
    .flat()
    .some(
      (worktree) =>
        !selected.has(normalizePath(worktree.path)) &&
        workspaceRootPaths.has(normalizePath(worktree.path)),
    );

  const result = hasHiddenWorkspaceRoot
    ? "rootFoldersCannotBeHidden"
    : "updated";
  log("check worktree in live workspace", {
    worktree: target.name,
    selected: selected.size,
    selectedPaths: [...selected],
    workspaceRootPaths: [...workspaceRootPaths],
    hasHiddenWorkspaceRoot,
    result,
  });
  return result;
}

async function checkRegularWorktree(
  target: Worktree,
  all: Map<BareRepository, Worktree[]>,
  folders: readonly vscode.WorkspaceFolder[],
  previousActivePaths: string[],
): Promise<CheckWorktreeResult> {
  const targetPath = normalizePath(target.path);
  const entry = [...all].find(([repo]) => repo.gitDir === target.repo.gitDir);
  if (!entry) return "failed";
  const [, worktrees] = entry;
  const current = worktrees.find(
    (worktree) => normalizePath(worktree.path) === targetPath,
  );
  if (!current) return "failed";
  const result = await showRegularWorktree(current, worktrees, folders);
  if (result !== "updated") return result;
  const selected = new Set(previousActivePaths);
  for (const worktree of worktrees)
    selected.delete(normalizePath(worktree.path));
  selected.add(targetPath);
  await applyWorktreeExcludes(new Map([entry]), selected);
  return "updated";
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
  const cleaned = removeExistingManagedFolderEntries(original, managedPaths);

  const foldersNode = findFoldersArray(cleaned);
  if (!foldersNode) return "missingFolders";

  const activePaths = readActiveManagedPathOrder(cleaned);
  activePaths.push(normalizePath(target.path));

  const block = buildManagedBlock(all, activePaths, target);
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
  log("wrote workspace file", {
    worktree: target.name,
    activePaths: activePaths.length,
  });
  return "updated";
}

export async function getCheckedWorktreePaths(): Promise<Set<string>> {
  const all = await listAllWorktrees();
  const selected = getWorktreeSelection(all);
  if (selected) return selected;

  const folders = vscode.workspace.workspaceFolders;
  if (folders)
    return new Set(folders.map((folder) => normalizePath(folder.uri.fsPath)));

  const workspaceFile = vscode.workspace.workspaceFile?.fsPath;
  if (!workspaceFile) return new Set();
  try {
    return new Set(
      readActiveManagedPathOrder(await fs.readFile(workspaceFile, "utf8")),
    );
  } catch (error) {
    logError("failed to read active worktree paths", { workspaceFile, error });
    return new Set();
  }
}

export {
  buildManagedBlock,
  chooseActiveWorktree,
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
