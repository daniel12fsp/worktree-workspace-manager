import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  normalizePath,
  excludeObjectsEqual,
  unique,
  excludePatterns,
  pathExcludePatterns,
  hasWorkspaceFile,
  readActiveManagedPathOrder,
  buildManagedBlock,
  patchManagedBlock,
  findExistingBlockRange,
  indentationAt,
  indentBlock,
  repoKey,
  toAbsolutePath,
  lineEndIncludingNewline,
  hideBareRepositoryFolders,
  checkWorktreeInLiveWorkspace,
  getCheckedWorktreePaths,
  removeWorktreeExcludePatterns,
} from "../workspaceFile";
import type { Worktree, BareRepository } from "../model";
import * as vscode from "vscode";

import { removeExistingManagedFolderEntries } from "../workspaceFileFormat";

vi.mock("vscode", () => import("../__mocks__/vscode"));
vi.mock("../logger", () => ({
  log: vi.fn(),
  logError: vi.fn(),
}));

const makeRepo = (overrides: Partial<BareRepository> = {}): BareRepository => ({
  configPath: "/repos/project.git",
  fsPath: "/repos/project",
  gitDir: "/repos/project/.bare",
  label: "project.git",
  ...overrides,
});

const makeWorktree = (overrides: Partial<Worktree> = {}): Worktree => ({
  repo: makeRepo(),
  path: "/tmp/feat-login",
  head: "abc123",
  branch: "feat/login",
  name: "feat-login",
  color: "#e6194b",
  colorKey: "project.git/feat-login",
  ...overrides,
});

describe("normalizePath", () => {
  it("normalizes a path", () => {
    const result = normalizePath("/tmp/test");
    expect(result).toBe("/tmp/test");
  });

  it("normalizes path with double slashes", () => {
    const result = normalizePath("/tmp//test");
    expect(result).toContain("test");
  });

  it("resolves relative paths", () => {
    const result = normalizePath("test/path");
    expect(result).toMatch(/^\//);
  });
});

describe("excludeObjectsEqual", () => {
  it("returns true for equal objects", () => {
    expect(excludeObjectsEqual({ a: true }, { a: true })).toBe(true);
  });

  it("returns false for different values", () => {
    expect(excludeObjectsEqual({ a: true }, { a: false })).toBe(false);
  });

  it("returns false for different keys", () => {
    expect(excludeObjectsEqual({ a: true }, { b: true })).toBe(false);
  });

  it("returns false for different lengths", () => {
    expect(excludeObjectsEqual({ a: true }, { a: true, b: false })).toBe(false);
  });

  it("returns true for empty objects", () => {
    expect(excludeObjectsEqual({}, {})).toBe(true);
  });
});

describe("unique", () => {
  it("removes duplicates", () => {
    expect(unique([1, 2, 2, 3, 3, 3])).toEqual([1, 2, 3]);
  });

  it("preserves order", () => {
    expect(unique([3, 1, 2, 1])).toEqual([3, 1, 2]);
  });

  it("handles empty array", () => {
    expect(unique([])).toEqual([]);
  });
});

describe("excludePatterns", () => {
  it("returns an array of pattern strings", () => {
    const wt = makeWorktree();
    const patterns = excludePatterns(wt);
    expect(Array.isArray(patterns)).toBe(true);
    expect(patterns.length).toBeGreaterThan(0);
    expect(patterns.every((p) => typeof p === "string")).toBe(true);
  });

  it("includes repo/name pattern", () => {
    const wt = makeWorktree();
    const patterns = excludePatterns(wt);
    expect(patterns).toContain("project.git/feat-login");
  });

  it("includes glob patterns", () => {
    const wt = makeWorktree();
    const patterns = excludePatterns(wt);
    expect(patterns.some((p) => p.includes("**"))).toBe(true);
  });
});

describe("hasWorkspaceFile", () => {
  it("returns a boolean", () => {
    const result = hasWorkspaceFile();
    expect(typeof result).toBe("boolean");
  });
});

describe("readActiveManagedPathOrder", () => {
  it("returns empty array for text without markers", () => {
    const result = readActiveManagedPathOrder('{ "folders": [] }');
    expect(result).toEqual([]);
  });

  it("reads paths between markers", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    { "name": "repo: wt1", "path": "/tmp/wt1" },
    // { "name": "repo: wt2", "path": "/tmp/wt2" },
    // END worktreeManager
  ]
}`;
    const result = readActiveManagedPathOrder(text);
    expect(result).toContain("/tmp/wt1");
    expect(result).not.toContain("/tmp/wt2");
  });
});

describe("indentBlock", () => {
  it("adds indent to each line", () => {
    const result = indentBlock("line1\nline2", "  ");
    expect(result).toBe("  line1\n  line2");
  });

  it("handles single line", () => {
    expect(indentBlock("hello", "    ")).toBe("    hello");
  });
});

describe("indentationAt", () => {
  it("returns empty string for start of text", () => {
    expect(indentationAt("hello", 0)).toBe("");
  });

  it("returns indentation at offset", () => {
    expect(indentationAt("  hello", 2)).toBe("  ");
  });
});

describe("lineEndIncludingNewline", () => {
  it("returns position after newline", () => {
    expect(lineEndIncludingNewline("abc\n", 3)).toBe(4);
  });

  it("returns text length when no newline", () => {
    expect(lineEndIncludingNewline("abc", 0)).toBe(3);
  });
});

describe("repoKey", () => {
  it("returns normalized gitDir path", () => {
    const wt = makeWorktree();
    const key = repoKey(wt);
    expect(key).toContain(".bare");
  });
});

describe("toAbsolutePath", () => {
  it("resolves to absolute path", () => {
    const result = toAbsolutePath("relative/path");
    expect(result).toMatch(/^\//);
  });
});

describe("buildManagedBlock", () => {
  it("returns a string with BEGIN and END markers", () => {
    const wt = makeWorktree();
    const all = new Map([[makeRepo(), [wt]]]);
    const result = buildManagedBlock(all, new Set([wt.path]));
    expect(result).toContain("// BEGIN worktreeManager");
    expect(result).toContain("// END worktreeManager");
  });
});

describe("removeExistingManagedFolderEntries", () => {
  it("removes relative worktree roots while keeping unrelated folders", () => {
    const original =
      '{ "folders": [{ "path": "feature" }, { "path": "notes" }] }';
    const cleaned = removeExistingManagedFolderEntries(
      original,
      new Set(["/repos/feature"]),
      "/repos",
    );
    expect(cleaned).not.toContain("feature");
    expect(cleaned).toContain("notes");
  });
});

describe("patchManagedBlock", () => {
  it("inserts block into empty array", () => {
    const text = '{ "folders": [] }';
    const foldersNode = {
      offset: 13,
      length: 2,
      children: [],
      type: "array",
    } as any;
    const block =
      '// BEGIN worktreeManager\n{ "name": "repo: wt", "path": "/tmp/wt" },\n// END worktreeManager';
    const result = patchManagedBlock(text, foldersNode, block);
    expect(result).toContain("BEGIN worktreeManager");
  });

  it("replaces existing block", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    { "name": "old", "path": "/old" },
    // END worktreeManager
  ]
}`;
    // The folders array starts at position 14 (after `"folders": `) and the markers are within that range
    const foldersNode = {
      offset: 14,
      length: text.length - 14,
      children: [],
      type: "array",
    } as any;
    const block =
      '// BEGIN worktreeManager\n  { "name": "new", "path": "/new" },\n// END worktreeManager';
    const result = patchManagedBlock(text, foldersNode, block);
    // The function replaces the block content and re-applies indentation
    expect(result).toContain("BEGIN worktreeManager");
    expect(result).toContain("END worktreeManager");
  });
});

describe("readActiveManagedPathOrder", () => {
  it("returns empty array for text with no managed block", () => {
    const text = '{ "folders": [] }';
    expect(readActiveManagedPathOrder(text)).toEqual([]);
  });

  it("handles malformed lines gracefully", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    { invalid json },
    { "name": "ok", "path": "/tmp/ok" },
    // END worktreeManager
  ]
}`;
    const result = readActiveManagedPathOrder(text);
    expect(result).toContain("/tmp/ok");
  });

  it("skips comment lines", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    // { "name": "commented", "path": "/tmp/commented" },
    { "name": "active", "path": "/tmp/active" },
    // END worktreeManager
  ]
}`;
    const result = readActiveManagedPathOrder(text);
    expect(result).toContain("/tmp/active");
    expect(result).not.toContain("/tmp/commented");
  });
});

describe("excludePatterns", () => {
  it("returns unique patterns", () => {
    const wt = makeWorktree({ name: "test", path: "/tmp/test" });
    const patterns = excludePatterns(wt);
    const uniquePatterns = [...new Set(patterns)];
    expect(patterns.length).toBe(uniquePatterns.length);
  });

  it("includes path-based patterns", () => {
    const wt = makeWorktree({ path: "/workspace/feat-login" });
    const patterns = excludePatterns(wt);
    expect(patterns.some((p) => p.includes("feat-login"))).toBe(true);
  });
});

describe("pathExcludePatterns", () => {
  it("returns path-based exclude patterns", () => {
    const patterns = pathExcludePatterns("/workspace/feat-login");
    expect(patterns.length).toBeGreaterThan(0);
    expect(patterns.some((p) => p.includes("feat-login"))).toBe(true);
  });
});

describe("buildManagedBlock", () => {
  it("marks active worktree as uncommented", () => {
    const wt1 = makeWorktree({ path: "/tmp/wt1", name: "wt1" });
    const wt2 = makeWorktree({ path: "/tmp/wt2", name: "wt2" });
    const all = new Map([[makeRepo(), [wt1, wt2]]]);
    const block = buildManagedBlock(all, new Set([wt1.path]));
    expect(readActiveManagedPathOrder(`{ "folders": [\n${block}\n] }`)).toEqual(
      [wt1.path],
    );
  });

  it("writes each repository's selected checkout", () => {
    const repo1 = makeRepo({
      label: "repo1.git",
      fsPath: "/repos/repo1",
      gitDir: "/repos/repo1/.bare",
    });
    const repo2 = makeRepo({
      label: "repo2.git",
      fsPath: "/repos/repo2",
      gitDir: "/repos/repo2/.bare",
    });
    const wt1 = makeWorktree({ repo: repo1, path: "/tmp/wt1", name: "wt1" });
    const wt2 = makeWorktree({ repo: repo2, path: "/tmp/wt2", name: "wt2" });
    const all = new Map([
      [repo1, [wt1]],
      [repo2, [wt2]],
    ]);
    const block = buildManagedBlock(all, new Set([wt1.path, wt2.path]));
    expect(readActiveManagedPathOrder(`{ "folders": [\n${block}\n] }`)).toEqual(
      [wt1.path, wt2.path],
    );
  });
});

describe("lineEndIncludingNewline", () => {
  it("handles newline at end", () => {
    expect(lineEndIncludingNewline("abc\n", 3)).toBe(4);
  });

  it("handles no newline", () => {
    expect(lineEndIncludingNewline("abc", 0)).toBe(3);
  });

  it("handles newline in middle", () => {
    expect(lineEndIncludingNewline("abc\ndef", 3)).toBe(4);
  });
});

describe("indentationAt", () => {
  it("returns empty for start", () => {
    expect(indentationAt("hello", 0)).toBe("");
  });

  it("returns spaces", () => {
    expect(indentationAt("    hello", 4)).toBe("    ");
  });

  it("returns tabs", () => {
    expect(indentationAt("\t\thello", 2)).toBe("\t\t");
  });
});

describe("repoKey", () => {
  it("returns normalized gitDir", () => {
    const wt = makeWorktree();
    const key = repoKey(wt);
    expect(key).toContain(".bare");
    expect(typeof key).toBe("string");
  });
});

describe("toAbsolutePath", () => {
  it("resolves relative path", () => {
    const result = toAbsolutePath("foo/bar");
    expect(result).toMatch(/^\//);
    expect(result).toContain("foo/bar");
  });

  it("keeps absolute path", () => {
    const result = toAbsolutePath("/absolute/path");
    expect(result).toBe("/absolute/path");
  });
});

describe("hideBareRepositoryFolders", () => {
  it("returns without error when no workspace file", async () => {
    await expect(hideBareRepositoryFolders()).resolves.not.toThrow();
  });
});

describe("checkWorktreeInLiveWorkspace", () => {
  it("returns noWorkspaceFile when no workspace file", async () => {
    const result = await checkWorktreeInLiveWorkspace(makeWorktree());
    expect(result).toBe("noWorkspaceFile");
  });
});

describe("getCheckedWorktreePaths", () => {
  it("returns a Set", async () => {
    const result = await getCheckedWorktreePaths();
    expect(result).toBeInstanceOf(Set);
  });
});

describe("findExistingBlockRange", () => {
  it("returns undefined for text without markers", () => {
    const text = '{ "folders": [] }';
    const result = findExistingBlockRange(text, {
      offset: 0,
      length: text.length,
      children: [],
      type: "object",
    } as any);
    expect(result).toBeUndefined();
  });

  it("finds block range with markers", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    { "name": "repo: wt1", "path": "/tmp/wt1" },
    // END worktreeManager
  ]
}`;
    const foldersNode = {
      offset: 14,
      length: 100,
      children: [],
      type: "array",
    } as any;
    const result = findExistingBlockRange(text, foldersNode);
    expect(result).toBeDefined();
    expect(result!.beginLineStart).toBeGreaterThanOrEqual(0);
  });

  it("returns undefined when only begin marker exists", () => {
    const text = `{
  "folders": [
    // BEGIN worktreeManager
    { "name": "repo: wt1", "path": "/tmp/wt1" },
  ]
}`;
    const foldersNode = {
      offset: 14,
      length: 100,
      children: [],
      type: "array",
    } as any;
    const result = findExistingBlockRange(text, foldersNode);
    expect(result).toBeUndefined();
  });

  it("returns undefined when markers are outside node range", () => {
    const text = `{
  "folders": [],
  "other": "BEGIN worktreeManager END worktreeManager"
}`;
    const foldersNode = {
      offset: 14,
      length: 2,
      children: [],
      type: "array",
    } as any;
    const result = findExistingBlockRange(text, foldersNode);
    expect(result).toBeUndefined();
  });
});

describe("hideBareRepositoryFolders", () => {
  it("returns a promise", () => {
    const result = hideBareRepositoryFolders();
    expect(result).toBeInstanceOf(Promise);
  });
});

describe("getCheckedWorktreePaths", () => {
  it("returns no selection if there are no available worktrees", async () => {
    const missing = makeWorktree({ prunable: true });
    expect(
      await getCheckedWorktreePaths(new Map([[missing.repo, [missing]]])),
    ).toEqual(new Set());
  });

  it("falls back to the first available worktree when no workspace root matches", async () => {
    const missing = makeWorktree({ path: "/tmp/missing", prunable: true });
    const first = makeWorktree({ path: "/tmp/first", repo: missing.repo });
    const second = makeWorktree({ path: "/tmp/second", repo: missing.repo });
    expect(
      await getCheckedWorktreePaths(
        new Map([[missing.repo, [missing, first, second]]]),
      ),
    ).toEqual(new Set([first.path]));
  });
});

describe("removeWorktreeExcludePatterns", () => {
  beforeEach(() => {
    (vscode as any).__resetConfig();
    vscode.workspace.workspaceFile = null;
  });

  it("returns early when no workspace file", async () => {
    await removeWorktreeExcludePatterns(makeWorktree());
    expect(
      vscode.workspace.getConfiguration("files.exclude").get("files.exclude"),
    ).toBeUndefined();
  });

  it("removes exclude patterns for the worktree", async () => {
    vscode.workspace.workspaceFile = vscode.Uri.file(
      "/tmp/test.code-workspace",
    );
    const patterns = excludePatterns(makeWorktree());
    const filesExclude: Record<string, boolean> = {};
    for (const p of patterns) filesExclude[p] = true;
    filesExclude["other-pattern"] = true;
    (vscode as any).__setConfig("files.exclude", filesExclude);
    (vscode as any).__setConfig("search.exclude", { ...filesExclude });

    await removeWorktreeExcludePatterns(makeWorktree());

    const updatedFiles = vscode.workspace
      .getConfiguration(undefined, null)
      .get<Record<string, boolean>>("files.exclude", {});
    const updatedSearch = vscode.workspace
      .getConfiguration(undefined, null)
      .get<Record<string, boolean>>("search.exclude", {});
    expect(updatedFiles["other-pattern"]).toBe(true);
    expect(updatedSearch["other-pattern"]).toBe(true);
    for (const p of patterns) {
      expect(updatedFiles[p]).toBeUndefined();
      expect(updatedSearch[p]).toBeUndefined();
    }
  });

  it("does not write when no patterns match", async () => {
    vscode.workspace.workspaceFile = vscode.Uri.file(
      "/tmp/test.code-workspace",
    );
    (vscode as any).__setConfig("files.exclude", { unrelated: true });
    (vscode as any).__setConfig("search.exclude", { unrelated: true });

    await removeWorktreeExcludePatterns(makeWorktree());

    const updatedFiles = vscode.workspace
      .getConfiguration(undefined, null)
      .get<Record<string, boolean>>("files.exclude", {});
    expect(updatedFiles["unrelated"]).toBe(true);
  });
});
