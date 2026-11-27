import { beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { listAllWorktrees } from "../model";
import { resetWorktreeExcludes } from "../resetWorktreeExcludes";
import { resetWorktreeExclusionSettings } from "../workspaceExcludes";

vi.mock("vscode", () => import("../__mocks__/vscode"));
vi.mock("../logger", () => ({ logError: vi.fn() }));
vi.mock("../model", () => ({ listAllWorktrees: vi.fn() }));
vi.mock("../workspaceExcludes", () => ({
  hasWorkspaceFile: () => Boolean(vscode.workspace.workspaceFile),
  resetWorktreeExclusionSettings: vi.fn(),
}));

const setWorkspaceFile = (workspaceFile: vscode.Uri | null) =>
  Object.assign(vscode.workspace, { workspaceFile });

beforeEach(() => {
  vi.resetAllMocks();
  setWorkspaceFile(vscode.Uri.file("/repos/test.code-workspace"));
});

describe("Reset Worktree Excludes command", () => {
  it("requires a workspace file", async () => {
    setWorkspaceFile(null);
    expect(await resetWorktreeExcludes()).toBe(false);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledOnce();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(resetWorktreeExclusionSettings).not.toHaveBeenCalled();
  });

  it("does not inspect worktrees or change settings after cancellation", async () => {
    expect(await resetWorktreeExcludes()).toBe(false);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ modal: true }),
      "Reset",
    );
    expect(listAllWorktrees).not.toHaveBeenCalled();
    expect(resetWorktreeExclusionSettings).not.toHaveBeenCalled();
  });

  it("resets settings for the discovered worktrees after confirmation", async () => {
    const all = new Map();
    vi.mocked(listAllWorktrees).mockResolvedValue(all);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue("Reset");

    expect(await resetWorktreeExcludes()).toBe(true);
    expect(resetWorktreeExclusionSettings).toHaveBeenCalledWith(all);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledOnce();
  });

  it("reports failures without showing success", async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue("Reset");
    vi.mocked(listAllWorktrees).mockRejectedValue(new Error("scan failed"));

    expect(await resetWorktreeExcludes()).toBe(false);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledOnce();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });
});
