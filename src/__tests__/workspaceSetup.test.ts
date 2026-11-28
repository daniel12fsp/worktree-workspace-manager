import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import {
  createProjectWorkspace,
  promptToCreateWorkspace,
} from "../workspaceSetup";

vi.mock("vscode", () => import("../__mocks__/vscode"));
vi.mock("../logger", () => ({ logError: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("workspace setup prompt", () => {
  it("runs the creation command when accepted", async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce({
      title: "Create & Open Workspace",
    });

    await promptToCreateWorkspace();

    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "worktreeManager.createWorkspace",
    );
  });

  it.each([{ title: "Not Now" }, undefined])(
    "does not run the command for %j",
    async (choice) => {
      vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce(
        choice,
      );

      await promptToCreateWorkspace();

      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    },
  );

  it.each(["folder", "workspace"])(
    "does not prompt or offer pickers in an open %s",
    async (kind) => {
      const state = vscode.workspace as {
        workspaceFile: vscode.Uri | undefined;
        workspaceFolders: readonly vscode.WorkspaceFolder[] | undefined;
      };
      const saved = {
        workspaceFile: state.workspaceFile,
        workspaceFolders: state.workspaceFolders,
      };
      try {
        if (kind === "folder") {
          state.workspaceFolders = [
            {
              uri: vscode.Uri.file("/projects/sample"),
              name: "sample",
              index: 0,
            },
          ];
        } else {
          state.workspaceFile = vscode.Uri.file(
            "/projects/sample.code-workspace",
          );
          state.workspaceFolders = [];
        }
        await promptToCreateWorkspace();
        await createProjectWorkspace();
        expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
        expect(vscode.window.showOpenDialog).not.toHaveBeenCalled();
      } finally {
        Object.assign(state, saved);
      }
    },
  );
});

describe("create project workspace", () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktree-workspace-"));
    project = join(root, "sample project");
    await mkdir(project);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("leaves the window unchanged when folder selection is cancelled", async () => {
    await createProjectWorkspace();

    expect(vscode.window.showSaveDialog).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("does not write or open a file when saving is cancelled", async () => {
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(project),
    ]);

    await createProjectWorkspace();

    expect(vscode.window.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultUri: vscode.Uri.file(
          join(project, "sample project.code-workspace"),
        ),
      }),
    );
    expect(await readdir(project)).toEqual([]);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it.each(["sample", "sample.code-workspace"])(
    "writes and opens a workspace saved as %s",
    async (name) => {
      const workspacePath = join(root, "sample.code-workspace");
      vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
        vscode.Uri.file(project),
      ]);
      vi.mocked(vscode.window.showSaveDialog).mockResolvedValueOnce(
        vscode.Uri.file(join(root, name)),
      );

      await createProjectWorkspace();

      expect(JSON.parse(await readFile(workspacePath, "utf8"))).toEqual({
        folders: [{ path: project }],
      });
      expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
        "vscode.openFolder",
        vscode.Uri.file(workspacePath),
        { forceReuseWindow: true },
      );
    },
  );

  it("preserves the existing workspace and does not open it if the warning is dismissed", async () => {
    const workspacePath = join(root, "sample.code-workspace");
    const contents = '{"folders":[]}';
    await writeFile(workspacePath, contents);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(project),
    ]);
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValueOnce(
      vscode.Uri.file(workspacePath),
    );

    await createProjectWorkspace();

    expect(await readFile(workspacePath, "utf8")).toBe(contents);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("already exists"),
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining(workspacePath),
      }),
      "Open Existing Workspace",
      "Choose Another Name",
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("opens an existing workspace from the default path without changing it", async () => {
    const workspacePath = join(project, "sample project.code-workspace");
    const contents = `{\n  // Existing settings\n  "folders": [{ "path": "." }],\n}\n`;
    await writeFile(workspacePath, contents);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(project),
    ]);
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValueOnce(
      vscode.Uri.file(workspacePath),
    );
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Open Existing Workspace",
    );

    await createProjectWorkspace();

    expect(await readFile(workspacePath, "utf8")).toBe(contents);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.openFolder",
      vscode.Uri.file(workspacePath),
      { forceReuseWindow: true },
    );
  });

  it("can save under another name without asking for the project folder again", async () => {
    const original = join(root, "sample.code-workspace");
    const retry = join(root, "sample new.code-workspace");
    await writeFile(original, '{"folders":[]}');
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(project),
    ]);
    vi.mocked(vscode.window.showSaveDialog)
      .mockResolvedValueOnce(vscode.Uri.file(original))
      .mockResolvedValueOnce(vscode.Uri.file(retry));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Choose Another Name",
    );

    await createProjectWorkspace();

    expect(await readFile(original, "utf8")).toBe('{"folders":[]}');
    expect(JSON.parse(await readFile(retry, "utf8"))).toEqual({
      folders: [{ path: project }],
    });
    expect(vscode.window.showOpenDialog).toHaveBeenCalledOnce();
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.openFolder",
      vscode.Uri.file(retry),
      { forceReuseWindow: true },
    );
  });

  it("does not offer to open a directory at the chosen workspace path", async () => {
    const directory = join(root, "sample.code-workspace");
    await mkdir(directory);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce([
      vscode.Uri.file(project),
    ]);
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValueOnce(
      vscode.Uri.file(directory),
    );

    await createProjectWorkspace();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("already in use"),
      expect.objectContaining({ modal: true }),
      "Choose Another Name",
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});
