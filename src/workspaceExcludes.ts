import * as path from "node:path";
import * as vscode from "vscode";
import { type BareRepository, type Worktree } from "./model";
import { normalizePath, toAbsolutePath } from "./workspaceFileFormat";

const sections = ["files.exclude", "search.exclude"] as const;
type ExcludeSection = (typeof sections)[number];
type Excludes = Record<string, boolean | { when: string }>;
const selectionSetting = "worktreeManager.activeWorktreePaths";
const bareExcludes = {
  ".bare": true,
  ".bare/**": true,
  "**/.bare": true,
  "**/.bare/**": true,
};

function readSelection(): string[] | undefined {
  const value = vscode.workspace
    .getConfiguration(undefined, null)
    .inspect<unknown>(selectionSetting)?.workspaceValue;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

async function writeSelection(selected: Set<string>): Promise<void> {
  const previous = readSelection();
  if (
    previous?.length === selected.size &&
    previous.every((p) => selected.has(p))
  ) {
    return;
  }
  await vscode.workspace
    .getConfiguration(undefined, null)
    .update(
      selectionSetting,
      [...selected].sort(),
      vscode.ConfigurationTarget.Workspace,
    );
}

export function getWorktreeSelection(
  all: Map<BareRepository, Worktree[]>,
): Set<string> | undefined {
  const saved = readSelection();
  if (saved) return new Set(saved.map(normalizePath));

  const excludes = sections.map(getWorkspaceExclude);
  const selected = new Set<string>();
  let hasManagedExclude = false;
  for (const worktrees of all.values()) {
    for (const worktree of worktrees) {
      const values = excludes.map((exclude) =>
        legacyExcludeValue(exclude, worktree),
      );
      if (values.some((value) => value !== undefined)) hasManagedExclude = true;
      if (values.includes(false)) selected.add(normalizePath(worktree.path));
    }
  }
  return hasManagedExclude ? selected : undefined;
}

export async function ensureBareHidden(section: ExcludeSection): Promise<void> {
  const current = getWorkspaceExclude(section);
  await writeWorkspaceExclude(section, current, {
    ...current,
    ...bareExcludes,
  });
}

export async function applyWorktreeExcludes(
  all: Map<BareRepository, Worktree[]>,
  selected: Set<string>,
): Promise<void> {
  if (!hasWorkspaceFile()) return;
  const worktrees = [...all.values()].flat();

  await Promise.all(
    sections.map(async (section) => {
      await updateFolderExcludes(
        section,
        worktrees,
        (worktree) => !selected.has(normalizePath(worktree.path)),
      );
      await clearLegacyWorkspaceExcludes(section, worktrees);
    }),
  );
  await writeSelection(selected);
}

export async function resetWorktreeExclusionSettings(
  all: Map<BareRepository, Worktree[]>,
): Promise<void> {
  if (!hasWorkspaceFile()) return;
  const worktrees = [...all.values()].flat();
  const saved = readSelection();
  const selected = new Set(saved?.map(normalizePath));
  // The legacy writer never wrote scoped rules. Only clean up scoped paths
  // that could have been hidden by the last saved focus selection.
  const hidden = saved
    ? worktrees.filter(
        (worktree) => !selected.has(normalizePath(worktree.path)),
      )
    : [];
  await Promise.all(
    sections.map(async (section) => {
      await updateFolderExcludes(section, hidden, () => false);
      await clearLegacyWorkspaceExcludes(section, worktrees);
    }),
  );
  if (saved) {
    await vscode.workspace
      .getConfiguration(undefined, null)
      .update(
        selectionSetting,
        undefined,
        vscode.ConfigurationTarget.Workspace,
      );
  }
}

function legacyExcludeValue(
  exclude: Excludes,
  worktree: Worktree,
): boolean | undefined {
  const absolute = toAbsolutePath(worktree.path);
  const value = exclude[absolute];
  // The old generator always wrote the absolute pair along with its aliases.
  return typeof value === "boolean" && exclude[`${absolute}/**`] === value
    ? value
    : undefined;
}

async function clearLegacyWorkspaceExcludes(
  section: ExcludeSection,
  worktrees: Worktree[],
): Promise<void> {
  const current = getWorkspaceExclude(section);
  const next = new Map(Object.entries(current));
  for (const worktree of worktrees) {
    const value = legacyExcludeValue(current, worktree);
    if (value === undefined) continue;
    for (const pattern of excludePatterns(worktree)) {
      if (current[pattern] === value) next.delete(pattern);
    }
  }
  await writeWorkspaceExclude(section, current, {
    ...Object.fromEntries(next),
    ...bareExcludes,
  });
}

async function updateFolderExcludes(
  section: ExcludeSection,
  worktrees: Worktree[],
  isHidden: (worktree: Worktree) => boolean,
): Promise<void> {
  if (!worktrees.length) return;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const configuration = vscode.workspace.getConfiguration(
      undefined,
      folder.uri,
    );
    const current =
      configuration.inspect<Excludes>(section)?.workspaceFolderValue ?? {};
    const next = new Map(Object.entries(current));
    for (const worktree of worktrees) {
      const relative = relativeChildPath(folder.uri.fsPath, worktree.path);
      if (relative === undefined) continue;
      setFolderExclude(next, relative, isHidden(worktree));
    }
    const updated = Object.fromEntries(next);
    if (!excludeObjectsEqual(current, updated)) {
      await configuration.update(
        section,
        next.size ? updated : undefined,
        vscode.ConfigurationTarget.WorkspaceFolder,
      );
    }
  }
}

function setFolderExclude(
  next: Map<string, Excludes[string]>,
  relative: string,
  hidden: boolean,
): void {
  const pattern = relative.replace(
    /[[\]{}*?,]/g,
    (character) => `[${character}]`,
  );
  if (hidden) next.set(pattern, true);
  else if (next.get(pattern) === true) next.delete(pattern);
}

// Legacy patterns used only to read and clean up existing workspace settings.
export function excludePatterns(worktree: Worktree): string[] {
  return unique([
    `${worktree.repo.label}/${worktree.name}`,
    `${worktree.repo.label}/${worktree.name}/**`,
    worktree.name,
    `${worktree.name}/**`,
    `**/${worktree.name}`,
    `**/${worktree.name}/**`,
    ...pathExcludePatterns(worktree.path),
  ]);
}

export async function removeWorktreeExcludePatterns(
  worktree: Worktree,
): Promise<void> {
  if (!hasWorkspaceFile()) return;
  const worktreePath = normalizePath(worktree.path);
  const previous = readSelection();
  const patternSet = new Set(previous ? [] : excludePatterns(worktree));
  await Promise.all(
    sections.map(async (section) => {
      await updateFolderExcludes(section, [worktree], () => false);
      if (previous) return;
      const current = getWorkspaceExclude(section);
      const next = Object.fromEntries(
        Object.entries(current).filter(([key]) => !patternSet.has(key)),
      );
      await writeWorkspaceExclude(section, current, next);
    }),
  );
  if (previous)
    await writeSelection(
      new Set(previous.filter((p) => normalizePath(p) !== worktreePath)),
    );
}

function relativeChildPath(root: string, child: string): string | undefined {
  const relative = path.relative(toAbsolutePath(root), toAbsolutePath(child));
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return relative.split(path.sep).join("/");
}

export function pathExcludePatterns(fsPath: string): string[] {
  const absolute = toAbsolutePath(fsPath);
  const patterns = [absolute, `${absolute}/**`];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const glob = relativeChildPath(folder.uri.fsPath, absolute);
    if (glob === undefined) continue;
    patterns.push(
      glob,
      `${glob}/**`,
      `**/${glob}`,
      `**/${glob}/**`,
      `${folder.name}/${glob}`,
      `${folder.name}/${glob}/**`,
    );
  }
  return patterns;
}

function getWorkspaceExclude(section: ExcludeSection): Excludes {
  return (
    vscode.workspace
      .getConfiguration(undefined, null)
      .inspect<Excludes>(section)?.workspaceValue ?? {}
  );
}

async function writeWorkspaceExclude(
  section: ExcludeSection,
  current: Excludes,
  next: Excludes,
): Promise<void> {
  if (!hasWorkspaceFile() || excludeObjectsEqual(current, next)) return;
  await vscode.workspace
    .getConfiguration(undefined, null)
    .update(section, next, vscode.ConfigurationTarget.Workspace);
}

export function hasWorkspaceFile(): boolean {
  return Boolean(vscode.workspace.workspaceFile);
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function excludeObjectsEqual(a: Excludes, b: Excludes): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((key) => a[key] === b[key]);
}
