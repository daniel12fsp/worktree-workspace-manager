import { beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import type { BareRepository, Worktree } from "../model";
import {
  applyWorktreeExcludes,
  excludePatterns,
  getWorktreeSelection,
  removeWorktreeExcludePatterns,
  resetWorktreeExclusionSettings,
} from "../workspaceExcludes";

vi.mock("vscode", () => import("../__mocks__/vscode"));

const sections = ["files.exclude", "search.exclude"];
const makeRepo = (name: string): BareRepository => ({
  label: name,
  configPath: name,
  fsPath: `/repos/${name}`,
  gitDir: `/repos/${name}/.bare`,
});
const front = makeRepo("front.git");
const back = makeRepo("back.git");
const makeWorktree = (repo: BareRepository, name: string): Worktree => ({
  repo,
  name,
  branch: name,
  path: `${repo.fsPath}/${name}`,
  color: "#ffffff",
});
const frontTree = makeWorktree(front, "feature");
const backTree = makeWorktree(back, "feature");
const all = new Map([
  [front, [frontTree]],
  [back, [backTree]],
]);
const config = (fsPath?: string) =>
  vscode.workspace.getConfiguration(
    undefined,
    fsPath ? vscode.Uri.file(fsPath) : null,
  );
const write = (key: string, value: unknown, fsPath?: string) =>
  config(fsPath).update(
    key,
    value,
    fsPath
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : vscode.ConfigurationTarget.Workspace,
  );
const workspaceValue = (section: string) =>
  config().inspect(section)?.workspaceValue;
const folderValue = (section: string, fsPath: string) =>
  config(fsPath).inspect(section)?.workspaceFolderValue;

function setFolders(...paths: string[]): void {
  Object.assign(vscode.workspace, {
    workspaceFolders: paths.map((fsPath, index) => ({
      uri: vscode.Uri.file(fsPath),
      name: fsPath.split("/").at(-1)!,
      index,
    })),
  });
}

describe("folder-scoped worktree excludes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode as any).__resetConfig();
    Object.assign(vscode.workspace, {
      workspaceFile: vscode.Uri.file("/repos/test.code-workspace"),
    });
    setFolders(front.fsPath, back.fsPath);
  });

  it("writes one rule per setting only in folders containing a hidden worktree", async () => {
    const existing = { "**/*.js": { when: "$(basename).ts" }, keep: false };
    for (const section of sections) await write(section, existing, back.fsPath);

    await applyWorktreeExcludes(all, new Set([frontTree.path]));

    for (const section of sections) {
      expect(folderValue(section, front.fsPath)).toBeUndefined();
      expect(folderValue(section, back.fsPath)).toEqual({
        ...existing,
        feature: true,
      });
      expect(workspaceValue(section)).toEqual({
        ".bare": true,
        ".bare/**": true,
        "**/.bare": true,
        "**/.bare/**": true,
      });
    }

    await applyWorktreeExcludes(all, new Set([backTree.path]));
    for (const section of sections) {
      expect(folderValue(section, front.fsPath)).toEqual({ feature: true });
      expect(folderValue(section, back.fsPath)).toEqual(existing);
    }
  });

  it("migrates old aliases using absolute keys to disambiguate same-named worktrees", async () => {
    const unrelated = {
      "**/vendor": true,
      "**/*.js": { when: "$(basename).ts" },
    };
    for (const section of sections) {
      await write(section, {
        ...Object.fromEntries(
          excludePatterns(frontTree).map((pattern) => [pattern, false]),
        ),
        ...Object.fromEntries(
          excludePatterns(backTree).map((pattern) => [pattern, true]),
        ),
        ...unrelated,
      });
    }

    const selected = getWorktreeSelection(all);
    expect(selected).toEqual(new Set([frontTree.path]));
    await applyWorktreeExcludes(all, selected!);

    for (const section of sections) {
      expect(workspaceValue(section)).toEqual({
        ...unrelated,
        ".bare": true,
        ".bare/**": true,
        "**/.bare": true,
        "**/.bare/**": true,
      });
      expect(folderValue(section, back.fsPath)).toEqual({ feature: true });
    }
    expect(getWorktreeSelection(all)).toEqual(selected);
  });

  it("preserves standalone workspace rules and remembers selection without any hide rules", async () => {
    for (const section of sections) await write(section, { feature: false });
    const selected = new Set([frontTree.path, backTree.path]);
    await applyWorktreeExcludes(all, selected);

    for (const section of sections) {
      expect(workspaceValue(section)).toMatchObject({ feature: false });
      expect(folderValue(section, front.fsPath)).toBeUndefined();
      expect(folderValue(section, back.fsPath)).toBeUndefined();
    }
    expect(getWorktreeSelection(all)).toEqual(selected);
  });

  it("uses the whole relative path in each containing root and never excludes a root from itself", async () => {
    const tree = makeWorktree(back, "nested/feature[1]");
    setFolders("/repos", back.fsPath, tree.path, "/repos/back.git-other");
    await applyWorktreeExcludes(new Map([[back, [tree]]]), new Set());

    for (const section of sections) {
      expect(folderValue(section, "/repos")).toEqual({
        "back.git/nested/feature[[]1[]]": true,
      });
      expect(folderValue(section, back.fsPath)).toEqual({
        "nested/feature[[]1[]]": true,
      });
      expect(folderValue(section, tree.path)).toBeUndefined();
      expect(folderValue(section, "/repos/back.git-other")).toBeUndefined();
    }
    expect(getWorktreeSelection(all)).toEqual(new Set());
  });

  it("resets both scopes and selection while preserving unrelated rules and workspace roots", async () => {
    await applyWorktreeExcludes(all, new Set([frontTree.path]));
    const standalone = { feature: false, "**/vendor": true };
    const manual = { feature: true };
    const folders = vscode.workspace.workspaceFolders;
    for (const section of sections) {
      await write(section, {
        ...Object.fromEntries(
          excludePatterns(backTree).map((pattern) => [pattern, true]),
        ),
        ...standalone,
      });
      await write(section, manual, front.fsPath);
      await write(section, { feature: true, keep: true }, back.fsPath);
    }

    await resetWorktreeExclusionSettings(all);
    await resetWorktreeExclusionSettings(all);

    for (const section of sections) {
      expect(workspaceValue(section)).toEqual({
        ...standalone,
        ".bare": true,
        ".bare/**": true,
        "**/.bare": true,
        "**/.bare/**": true,
      });
      expect(folderValue(section, front.fsPath)).toEqual(manual);
      expect(folderValue(section, back.fsPath)).toEqual({ keep: true });
    }
    expect(
      workspaceValue("worktreeManager.activeWorktreePaths"),
    ).toBeUndefined();
    expect(getWorktreeSelection(all)).toBeUndefined();
    expect(vscode.workspace.workspaceFolders).toBe(folders);
    expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
  });

  it("resets a legacy-only workspace without touching scoped rules", async () => {
    for (const section of sections) {
      await write(
        section,
        Object.fromEntries(
          excludePatterns(backTree).map((pattern) => [pattern, true]),
        ),
      );
      await write(section, { feature: true }, back.fsPath);
    }

    await resetWorktreeExclusionSettings(all);

    for (const section of sections) {
      expect(workspaceValue(section)).toEqual({
        ".bare": true,
        ".bare/**": true,
        "**/.bare": true,
        "**/.bare/**": true,
      });
      expect(folderValue(section, back.fsPath)).toEqual({ feature: true });
    }
  });

  it("removes a deleted worktree's scoped rules and persisted selection", async () => {
    await applyWorktreeExcludes(all, new Set([frontTree.path]));
    await removeWorktreeExcludePatterns(backTree);
    for (const section of sections)
      expect(folderValue(section, back.fsPath)).toBeUndefined();
    await removeWorktreeExcludePatterns(frontTree);
    expect(getWorktreeSelection(all)).toEqual(new Set());
  });
});
