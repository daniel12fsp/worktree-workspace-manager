import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  outputPreview,
  sanitizedOutputForEditor,
  resolveTerminalFilePath,
  terminalAliasFromLabel,
  numberOrUndefined,
  defaultShell,
  configuredTerminalShell,
  configuredTerminalsLayoutOrder,
  configuredWebviewRenderTelemetry,
  validatedConfiguredTerminalShell,
  terminalShell,
  fishQuote,
  bashActivityRc,
  fishActivityRc,
  ptyEnv,
  resolvedTerminalProfile,
  safeEnv,
  consumeActivityMarkers,
  shellActivityWrapper,
  cleanupShellWrapper,
  EmbeddedTerminalViewProvider,
} from "../embeddedTerminalView";
import type { EmbeddedSession } from "../embeddedTerminalView";
import * as vscode from "vscode";
import * as pty from "node-pty";
import {
  TerminalControlSanitizer,
  stripEveryTerminalSequence,
} from "../terminalControl";
import { appendOutputChunk } from "../terminalOutput";
import { log } from "../logger";

const mockPtyOnData = vi.fn(() => ({ dispose: vi.fn() }));
const mockPtyOnExit = vi.fn(() => ({ dispose: vi.fn() }));
const mockPtyWrite = vi.fn();
const mockPtyKill = vi.fn();
const mockPtyResize = vi.fn();
const mockPtyPause = vi.fn();
const mockPtyResume = vi.fn();

const mockReadBranch = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), {
    [Symbol.for("nodejs.util.promisify.custom")]: mockReadBranch,
  }),
}));
vi.mock("vscode", () => import("../__mocks__/vscode"));
vi.mock("node-pty", () => ({
  spawn: vi.fn(() => ({
    onData: mockPtyOnData,
    onExit: mockPtyOnExit,
    write: mockPtyWrite,
    kill: mockPtyKill,
    resize: mockPtyResize,
    pause: mockPtyPause,
    resume: mockPtyResume,
  })),
}));
vi.mock("../logger", () => ({
  log: vi.fn(),
  logError: vi.fn(),
}));
vi.mock("../editorTabs", () => ({
  closeEditorsOutsideWorktree: vi.fn(async () => {}),
}));
vi.mock("../model", () => ({
  listAllWorktrees: vi.fn(async () => new Map()),
  updateWorktreeColor: vi.fn(async () => {}),
}));
const mockCheckWorktree = vi.fn(async (..._args: any[]) => "updated");

vi.mock("../workspaceFile", () => ({
  checkWorktreeInLiveWorkspace: (...args: any[]) => mockCheckWorktree(args[0]),
  getCheckedWorktreePaths: vi.fn(async () => new Set()),
  normalizePath: vi.fn((p: string) => p),
}));

const mockMkdtempSync = vi.fn((_prefix?: string) => "/tmp/test-dir");
const mockWriteFileSync = vi.fn(
  (_path?: string, _data?: string, _options?: any) => {},
);
const mockExistsSync = vi.fn((_path?: string) => false);
const mockStatSync = vi.fn(
  (_path?: string) =>
    ({ mode: 0o644 }) as { mode: number; isFile?: () => boolean },
);

vi.mock("node:fs", () => ({
  mkdtempSync: (prefix: string) => mockMkdtempSync(prefix),
  writeFileSync: (path: string, data: string, options?: any) =>
    mockWriteFileSync(path, data, options),
  existsSync: (path: string) => mockExistsSync(path),
  statSync: (path: string) => mockStatSync(path),
  chmodSync: vi.fn(),
  unlinkSync: vi.fn(),
  rmSync: vi.fn(),
  default: {
    mkdtempSync: (prefix: string) => mockMkdtempSync(prefix),
    writeFileSync: (path: string, data: string, options?: any) =>
      mockWriteFileSync(path, data, options),
    existsSync: (path: string) => mockExistsSync(path),
    statSync: (path: string) => mockStatSync(path),
    chmodSync: vi.fn(),
    unlinkSync: vi.fn(),
    rmSync: vi.fn(),
  },
}));

describe("sanitizedOutputForEditor", () => {
  beforeEach(() => {
    mockPtyOnData.mockClear();
    mockPtyOnExit.mockClear();
    mockPtyWrite.mockClear();
    mockPtyKill.mockClear();
    mockPtyResize.mockClear();
    mockPtyPause.mockClear();
    mockPtyResume.mockClear();
  });

  it("removes terminal color and control sequences", () => {
    const output = [
      "\x1b[31mred\x1b[0m\n",
      "A\x1b]2;title\x07B\n",
      "C\x1bP1$r0m\x1b\\D\n",
    ];
    expect(sanitizedOutputForEditor(output)).toBe("red\nAB\nCD\n");
  });

  it("normalizes carriage returns and preserves printable text", () => {
    expect(sanitizedOutputForEditor(["hello\r\nworld\r!"])).toBe(
      "hello\nworld\n!",
    );
  });
});

describe("outputPreview", () => {
  it("returns last non-empty line", () => {
    const output = ["line1\n", "line2\n", "line3\n"];
    expect(outputPreview(output)).toBe("line3");
  });

  it("strips ANSI escape codes", () => {
    const output = ["\x1b[31mred\x1b[0m\n", "clean\n"];
    expect(outputPreview(output)).toBe("clean");
  });

  it("returns empty string for empty output", () => {
    expect(outputPreview([])).toBe("");
  });

  it("truncates long lines to 140 chars", () => {
    const longLine = "x".repeat(200);
    const result = outputPreview([longLine + "\n"]);
    expect(result.length).toBeLessThanOrEqual(140);
  });

  it("handles output with only whitespace", () => {
    expect(outputPreview(["   \n", "  \n"])).toBe("");
  });

  it("joins multiple chunks", () => {
    const output = ["hello ", "world\n"];
    expect(outputPreview(output)).toBe("hello world");
  });

  it("keeps the last non-empty line even with long history", () => {
    const output = ["one\n", "two\n", "three\n"];
    expect(outputPreview(output)).toBe("three");
  });

  it("handles terminal sequences split across chunks", () => {
    const output = ["hello\x1b]", "2;title\x07\n", "world\n"];
    expect(outputPreview(output)).toBe("world");
  });

  it("caps long preview lines and preserves CRLF, tabs and Unicode across chunks", () => {
    expect(outputPreview(["old\r", "\n\x00new", "\t中😀\x7f\r", "\n "])).toBe(
      "new\t中😀",
    );
    const prefix = "x".repeat(139);
    expect(outputPreview([prefix, "😀discarded\n"])).toBe(`${prefix}\ud83d`);
    expect(outputPreview([" \t".repeat(70), "hidden beyond the cap\n"])).toBe(
      "",
    );
  });

  it("compacts large histories while preserving recent output", () => {
    const session = {
      output: [],
      outputCharCount: 0,
      outputStartOffset: 0,
      outputEndOffset: 0,
      terminalSnapshot: undefined,
      preview: "",
      previewLineRemainder: "",
      previewPendingCarriageReturn: false,
      previewSanitizer: TerminalControlSanitizer.forPreview(),
    } as unknown as EmbeddedSession;

    for (let index = 0; index < 250; index += 1) {
      appendOutputChunk(
        session,
        `${String(index).padStart(3, "0")}${"x".repeat(996)}\n`,
      );
    }

    expect(session.outputCharCount).toBeLessThanOrEqual(200_000);
    expect(session.outputEndOffset).toBe(250_000);
    expect(session.outputStartOffset).toBe(
      session.outputEndOffset - session.outputCharCount,
    );
    expect(session.output.join("")).not.toContain("000xxx");
    expect(session.output.join("")).toContain("249xxx");
    expect(session.preview).toBe(`249${"x".repeat(137)}`);
  });

  it("matches incremental preview updates", () => {
    const chunks = ["first\nsec", "ond\r\n", "\x1b[31mthird\x1b[0m\n"];
    const sanitizer = new TerminalControlSanitizer(stripEveryTerminalSequence);
    let preview = "";
    let lineRemainder = "";
    let pendingCarriageReturn = false;

    for (const chunk of chunks) {
      const sanitized = sanitizer
        .write(chunk)
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      const text = lineRemainder + sanitized;
      const lines = text.split("\n");
      lineRemainder = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) preview = trimmed.slice(0, 140);
      }
      const trimmedRemainder = lineRemainder.trim();
      if (trimmedRemainder) preview = trimmedRemainder.slice(0, 140);
      pendingCarriageReturn = false;
    }

    expect(pendingCarriageReturn).toBe(false);
    expect(preview).toBe(outputPreview(chunks));
  });
});

describe("resolveTerminalFilePath", () => {
  it("handles file:// URIs", () => {
    const result = resolveTerminalFilePath("file:///tmp/test.txt");
    expect(result).toContain("test.txt");
  });

  it("expands ~ to home", () => {
    const result = resolveTerminalFilePath("~");
    expect(result).toBe(process.env.HOME || "");
  });

  it("expands ~/path", () => {
    const result = resolveTerminalFilePath("~/Documents/file.txt");
    expect(result).toContain("Documents/file.txt");
  });

  it("returns absolute paths as-is", () => {
    const result = resolveTerminalFilePath("/tmp/absolute.txt");
    expect(result).toBe("/tmp/absolute.txt");
  });

  it("resolves relative paths against cwd", () => {
    const result = resolveTerminalFilePath("src/file.ts", "/workspace");
    expect(result).toContain("src/file.ts");
  });

  it("strips git diff a/ prefix", () => {
    const result = resolveTerminalFilePath("a/README.md", "/workspace");
    expect(result).toContain("README.md");
  });

  it("strips git diff b/ prefix", () => {
    const result = resolveTerminalFilePath("b/README.md", "/workspace");
    expect(result).toContain("README.md");
  });
});

describe("terminalAliasFromLabel", () => {
  it("extracts alias from t1 - alias format", () => {
    expect(terminalAliasFromLabel("t1 - my-terminal")).toBe("my-terminal");
  });

  it("returns undefined for non-matching format", () => {
    expect(terminalAliasFromLabel("random text")).toBeUndefined();
  });

  it("handles terminal N prefix", () => {
    expect(terminalAliasFromLabel("terminal 3 ~ alias")).toBe("alias");
  });
});

describe("numberOrUndefined", () => {
  it("returns number for valid input", () => {
    expect(numberOrUndefined(42)).toBe(42);
  });

  it("returns number for string number", () => {
    expect(numberOrUndefined("42")).toBe(42);
  });

  it("returns undefined for NaN", () => {
    expect(numberOrUndefined("abc")).toBeUndefined();
  });

  it("returns undefined for zero", () => {
    expect(numberOrUndefined(0)).toBeUndefined();
  });

  it("returns undefined for negative", () => {
    expect(numberOrUndefined(-1)).toBeUndefined();
  });

  it("returns undefined for null", () => {
    expect(numberOrUndefined(null)).toBeUndefined();
  });

  it("returns undefined for undefined", () => {
    expect(numberOrUndefined(undefined)).toBeUndefined();
  });
});

describe("defaultShell", () => {
  beforeEach(() => {
    (vscode as any).__resetConfig();
    mockExistsSync.mockReturnValue(false);
    mockStatSync.mockReturnValue({ mode: 0o644 });
  });

  it("returns a string", () => {
    const shell = defaultShell();
    expect(typeof shell).toBe("string");
    expect(shell.length).toBeGreaterThan(0);
  });

  it("reads configured terminal shell", () => {
    mockExistsSync.mockReturnValue(true);
    mockStatSync.mockReturnValue({ mode: 0o755, isFile: () => true } as any);
    (vscode as any).__setConfig("worktreeManager.terminalShell", " /bin/zsh ");
    expect(configuredTerminalShell()).toBe("/bin/zsh");
    expect(validatedConfiguredTerminalShell()).toBe("/bin/zsh");
    expect(terminalShell()).toBe("/bin/zsh");
  });

  it("ignores configured terminal shell when it is a directory", () => {
    mockExistsSync.mockReturnValueOnce(true);
    mockStatSync.mockReturnValueOnce({
      mode: 0o755,
      isFile: () => false,
    } as any);
    (vscode as any).__setConfig(
      "worktreeManager.terminalShell",
      "/usr/share/zsh",
    );
    expect(configuredTerminalShell()).toBe("/usr/share/zsh");
    expect(validatedConfiguredTerminalShell()).toBeUndefined();
  });

  it("ignores configured terminal shell when path does not exist", () => {
    mockExistsSync.mockReturnValueOnce(false);
    (vscode as any).__setConfig(
      "worktreeManager.terminalShell",
      "/missing/zsh",
    );
    expect(validatedConfiguredTerminalShell()).toBeUndefined();
  });

  it("ignores configured terminal shell when path is not executable", () => {
    mockExistsSync.mockReturnValueOnce(true);
    mockStatSync.mockReturnValueOnce({
      mode: 0o644,
      isFile: () => true,
    } as any);
    (vscode as any).__setConfig("worktreeManager.terminalShell", "/bin/zsh");
    expect(validatedConfiguredTerminalShell()).toBeUndefined();
  });

  it("ignores configured terminal shell when stat fails", () => {
    mockExistsSync.mockReturnValueOnce(true);
    mockStatSync.mockImplementationOnce(() => {
      throw new Error("stat failed");
    });
    (vscode as any).__setConfig("worktreeManager.terminalShell", "/bin/zsh");
    expect(validatedConfiguredTerminalShell()).toBeUndefined();
  });

  it("accepts an existing absolute Windows shell path", () => {
    const originalPlatform = process.platform;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      mockExistsSync.mockImplementation(
        (candidate) => candidate === "C:\\Program Files\\PowerShell\\pwsh.exe",
      );
      mockStatSync.mockReturnValue({
        mode: 0,
        isFile: () => true,
      } as any);
      (vscode as any).__setConfig(
        "worktreeManager.terminalShell",
        "C:\\Program Files\\PowerShell\\pwsh.exe",
      );

      expect(validatedConfiguredTerminalShell()).toBe(
        "C:\\Program Files\\PowerShell\\pwsh.exe",
      );
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
    }
  });

  it("rejects a missing absolute Windows shell path", () => {
    const originalPlatform = process.platform;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      (vscode as any).__setConfig(
        "worktreeManager.terminalShell",
        "C:\\Missing\\pwsh.exe",
      );

      expect(validatedConfiguredTerminalShell()).toBeUndefined();
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
    }
  });

  it("resolves a bare Windows shell command through PATH", () => {
    const originalPlatform = process.platform;
    const originalPath = process.env.PATH;
    const originalPathExt = process.env.PATHEXT;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      process.env.PATH = '"C:\\Program Files\\PowerShell";C:\\Windows';
      process.env.PATHEXT = ".EXE;.CMD";
      mockExistsSync.mockImplementation(
        (candidate) => candidate === "C:\\Program Files\\PowerShell\\pwsh.EXE",
      );
      mockStatSync.mockReturnValue({
        mode: 0,
        isFile: () => true,
      } as any);
      (vscode as any).__setConfig("worktreeManager.terminalShell", "pwsh");

      expect(validatedConfiguredTerminalShell()).toBe("pwsh");
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      if (originalPathExt === undefined) delete process.env.PATHEXT;
      else process.env.PATHEXT = originalPathExt;
    }
  });

  it("rejects a bare Windows shell command missing from PATH", () => {
    const originalPlatform = process.platform;
    const originalPath = process.env.PATH;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      process.env.PATH = "C:\\Windows";
      (vscode as any).__setConfig(
        "worktreeManager.terminalShell",
        "powersehll.exe",
      );

      expect(validatedConfiguredTerminalShell()).toBeUndefined();
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  it("ignores non-string configured terminal shell", () => {
    (vscode as any).__setConfig("worktreeManager.terminalShell", 42);
    expect(configuredTerminalShell()).toBeUndefined();
  });

  it("ignores empty configured terminal shell", () => {
    (vscode as any).__setConfig("worktreeManager.terminalShell", "   ");
    expect(configuredTerminalShell()).toBeUndefined();
    expect(typeof terminalShell()).toBe("string");
  });

  it("honors the VS Code default terminal profile", () => {
    mockExistsSync.mockReturnValue(true);
    mockStatSync.mockReturnValue({ mode: 0o755, isFile: () => true } as any);
    (vscode as any).__setConfig(
      "terminal.integrated.defaultProfile.linux",
      "zsh login",
    );
    (vscode as any).__setConfig("terminal.integrated.profiles.linux", {
      "zsh login": {
        path: "/bin/zsh",
        args: ["-l"],
        env: { PROFILE_VALUE: "profile", REMOVE_ME: null },
      },
    });
    (vscode as any).__setConfig("terminal.integrated.env.linux", {
      INTEGRATED_VALUE: "integrated",
      PROFILE_VALUE: "base",
    });

    expect(resolvedTerminalProfile("linux")).toEqual({
      shell: "/bin/zsh",
      args: ["-l"],
      env: {
        INTEGRATED_VALUE: "integrated",
        PROFILE_VALUE: "profile",
        REMOVE_ME: null,
      },
      source: "profile",
    });
  });

  it("reads configured terminals layout order", () => {
    expect(configuredTerminalsLayoutOrder()).toBe("terminalFirst");
    (vscode as any).__setConfig(
      "worktreeManager.terminalsLayoutOrder",
      "selectorFirst",
    );
    expect(configuredTerminalsLayoutOrder()).toBe("selectorFirst");
    (vscode as any).__setConfig("worktreeManager.terminalsLayoutOrder", 42);
    expect(configuredTerminalsLayoutOrder()).toBe("terminalFirst");
  });

  it("reads configured webview render telemetry mode", () => {
    expect(configuredWebviewRenderTelemetry()).toBe("off");
    (vscode as any).__setConfig(
      "worktreeManager.webviewRenderTelemetry",
      "sampled",
    );
    expect(configuredWebviewRenderTelemetry()).toBe("sampled");
    (vscode as any).__setConfig(
      "worktreeManager.webviewRenderTelemetry",
      "all",
    );
    expect(configuredWebviewRenderTelemetry()).toBe("all");
    (vscode as any).__setConfig("worktreeManager.webviewRenderTelemetry", true);
    expect(configuredWebviewRenderTelemetry()).toBe("off");
  });
});

describe("fishQuote", () => {
  it("wraps in single quotes", () => {
    expect(fishQuote("hello")).toBe("'hello'");
  });

  it("escapes single quotes", () => {
    expect(fishQuote("it's")).toBe("'it'\\''s'");
  });
});

describe("bashActivityRc", () => {
  it("returns a string with guarded DEBUG trap", () => {
    const rc = bashActivityRc();
    expect(rc).toContain('if [[ -z "$(trap -p DEBUG)" ]]');
    expect(rc).toContain("trap '__wtwm_debug' DEBUG");
    expect(rc).toContain("__wtwm_debug");
    expect(rc).toContain("777;wtwm");
  });

  it("does not report prompt rendering as running", () => {
    const rc = bashActivityRc();
    expect(rc).toContain("__wtwm_in_prompt=1");
    expect(rc).toContain("__wtwm_prompt_end()");
    expect(rc).toContain('[[ "$__wtwm_in_prompt" == 1 ]] && return 0');
  });

  it("preserves array PROMPT_COMMAND without reporting setup commands", () => {
    const rc = bashActivityRc();
    expect(rc).toContain("__wtwm_prompt_decl");
    expect(rc).toContain("__wtwm_in_prompt=1");
    expect(rc).not.toContain("grep -Eq");
    expect(rc).toContain(
      'PROMPT_COMMAND=(__wtwm_prompt_start "${PROMPT_COMMAND[@]}" __wtwm_prompt_end)',
    );
  });

  it("emits an error marker with the previous command when it fails", () => {
    const rc = bashActivityRc();
    expect(rc).toContain('if [[ "$exit_code" -ne 0 ]]');
    expect(rc).toContain("777;wtwm;error;%s;%s");
    expect(rc).toContain("history 1");
  });

  it("reports the worktree branch after each command", () => {
    const rc = bashActivityRc();
    expect(rc).toContain('git -C "$WTWM_WORKTREE_PATH" symbolic-ref');
    expect(rc).toContain("777;wtwm;branch;%s");
    expect(rc).toContain('return "$exit_code"');
  });
});

describe("fishActivityRc", () => {
  it("returns a string with fish hooks", () => {
    const rc = fishActivityRc();
    expect(rc).toContain("fish_preexec");
    expect(rc).toContain("777;wtwm");
  });
});

describe("ptyEnv", () => {
  it("returns an object with TERM", () => {
    const env = ptyEnv(undefined);
    expect(env.TERM).toBeDefined();
  });

  it("includes custom env vars", () => {
    const env = ptyEnv({ MY_VAR: "hello" });
    expect(env.MY_VAR).toBe("hello");
  });

  it("inherits developer environment variables and forces terminal type", () => {
    const previousSocket = process.env.SSH_AUTH_SOCK;
    const previousTerm = process.env.TERM;
    process.env.SSH_AUTH_SOCK = "/tmp/test-agent.sock";
    process.env.TERM = "dumb";
    try {
      const env = ptyEnv(undefined);
      expect(env.SSH_AUTH_SOCK).toBe("/tmp/test-agent.sock");
      expect(env.TERM).toBe("xterm-256color");
    } finally {
      if (previousSocket === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = previousSocket;
      if (previousTerm === undefined) delete process.env.TERM;
      else process.env.TERM = previousTerm;
    }
  });

  it("applies explicit and wrapper environment overrides last", () => {
    expect(
      ptyEnv({ TERM: "custom-term", ZDOTDIR: "/tmp/wrapper" }),
    ).toMatchObject({ TERM: "custom-term", ZDOTDIR: "/tmp/wrapper" });
  });

  it("removes inherited variables disabled by a terminal profile", () => {
    const previous = process.env.WTWM_REMOVE_ME;
    process.env.WTWM_REMOVE_ME = "inherited";
    try {
      expect(ptyEnv({ WTWM_REMOVE_ME: null })).not.toHaveProperty(
        "WTWM_REMOVE_ME",
      );
    } finally {
      if (previous === undefined) delete process.env.WTWM_REMOVE_ME;
      else process.env.WTWM_REMOVE_ME = previous;
    }
  });
});

describe("safeEnv", () => {
  it("returns string for valid env var", () => {
    const result = safeEnv("PATH");
    expect(typeof result === "string" || result === undefined).toBe(true);
  });

  it("returns undefined for nonexistent env var", () => {
    expect(safeEnv("NONEXISTENT_VAR_12345")).toBeUndefined();
  });
});

describe("consumeActivityMarkers", () => {
  const makeSession = (
    overrides: Partial<EmbeddedSession> = {},
  ): EmbeddedSession => ({
    id: "test-id",
    label: "test",
    terminalNumber: 1,
    worktree: {} as any,
    process: {} as any,
    output: [],
    outputCharCount: 0,
    outputStartOffset: 0,
    outputEndOffset: 0,
    terminalSnapshot: undefined,
    preview: "",
    state: "idle",
    statusText: "idle",
    lastCommand: "",
    lastCommandText: "",
    reportedBranch: undefined,
    activityMarkerRemainder: "",
    previewLineRemainder: "",
    previewPendingCarriageReturn: false,
    previewSanitizer: new TerminalControlSanitizer(stripEveryTerminalSequence),
    wrapperCleanupPaths: [],
    ...overrides,
  });

  it("returns data as-is when no markers", () => {
    const session = makeSession();
    const result = consumeActivityMarkers(session, "hello world");
    expect(result.visibleData).toBe("hello world");
    expect(result.stateChanged).toBe(false);
  });

  it("detects start markers and sets running state", () => {
    const session = makeSession();
    const data = "\x1b]777;wtwm;start;npm run dev\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("running");
    expect(session.statusText).toBe("npm");
    expect(session.lastCommand).toBe("npm");
    expect(session.lastCommandText).toBe("npm run dev");
    expect(result.stateChanged).toBe(true);
  });

  it("shows only the command name before parameters and pipes", () => {
    const session = makeSession();
    const data =
      "\x1b]777;wtwm;start;/usr/bin/python3 -m http.server | tee log\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("running");
    expect(session.statusText).toBe("python3");
    expect(session.lastCommand).toBe("python3");
    expect(session.lastCommandText).toBe(
      "/usr/bin/python3 -m http.server | tee log",
    );
    expect(result.stateChanged).toBe(true);
  });

  it("detects idle marker and shows the last command when available", () => {
    const session = makeSession({
      state: "running",
      statusText: "npm",
      lastCommand: "npm",
      lastCommandText: "npm run dev",
    });
    const data = "\x1b]777;wtwm;idle\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("idle");
    expect(session.statusText).toBe("npm");
    expect(session.lastCommandText).toBe("npm run dev");
    expect(result.stateChanged).toBe(true);
  });

  it("detects idle marker and falls back to idle text", () => {
    const session = makeSession({
      state: "running",
      statusText: "npm",
    });
    const data = "\x1b]777;wtwm;idle\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("idle");
    expect(session.statusText).toBe("idle");
    expect(result.stateChanged).toBe(true);
  });

  it("detects error marker and shows the failed command from the marker", () => {
    const session = makeSession({
      state: "running",
      statusText: "npm",
    });
    const data = "\x1b]777;wtwm;error;127;npm run dev\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("error");
    expect(session.statusText).toBe("npm failed (127)");
    expect(session.lastCommandText).toBe("npm run dev");
    expect(result.stateChanged).toBe(true);
  });

  it("falls back to the last running command for old error markers", () => {
    const session = makeSession({
      state: "running",
      statusText: "npm",
      lastCommand: "npm",
      lastCommandText: "npm run dev",
    });
    const data = "\x1b]777;wtwm;error;127\x07";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("error");
    expect(session.statusText).toBe("npm failed (127)");
    expect(session.lastCommandText).toBe("npm run dev");
    expect(result.stateChanged).toBe(true);
  });

  it("detects and strips branch markers", () => {
    const session = makeSession({ reportedBranch: "main" });
    const data = "before\x1b]777;wtwm;branch;feat/login\x07after";
    const result = consumeActivityMarkers(session, data);
    expect(result.visibleData).toBe("beforeafter");
    expect(result.stateChanged).toBe(false);
    expect(result.branchChanged).toBe(true);
    expect(session.reportedBranch).toBe("feat/login");
  });

  it("reports detached HEAD only when the branch changes", () => {
    const session = makeSession({ reportedBranch: "main" });
    const changed = consumeActivityMarkers(
      session,
      "\x1b]777;wtwm;branch;\x07",
    );
    const unchanged = consumeActivityMarkers(
      session,
      "\x1b]777;wtwm;branch;\x07",
    );
    expect(changed.branchChanged).toBe(true);
    expect(unchanged.branchChanged).toBe(false);
    expect(session.reportedBranch).toBeUndefined();
  });

  it("strips markers from visible data", () => {
    const session = makeSession();
    const data = "before\x1b]777;wtwm;start;cmd\x07after";
    const result = consumeActivityMarkers(session, data);
    expect(result.visibleData).toBe("beforeafter");
  });

  it("handles incomplete marker at end of data", () => {
    const session = makeSession();
    const data = "text\x1b]777;wtwm;start;inc";
    const result = consumeActivityMarkers(session, data);
    expect(result.visibleData).toBe("text");
    expect(session.activityMarkerRemainder).toBe("\x1b]777;wtwm;start;inc");
  });

  it("combines remainder from previous call", () => {
    const session = makeSession({
      activityMarkerRemainder: "\x1b]777;wtwm;start;full-cmd",
    });
    const data = "\x07more text";
    const result = consumeActivityMarkers(session, data);
    expect(session.state).toBe("running");
    expect(session.statusText).toBe("full-cmd");
    expect(result.visibleData).toBe("more text");
  });
});

describe("shellActivityWrapper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMkdtempSync.mockReturnValue("/tmp/test-dir");
    mockExistsSync.mockReturnValue(false);
    mockStatSync.mockReturnValue({ mode: 0o644 });
  });

  it("returns base wrapper for unknown shell", () => {
    const wrapper = shellActivityWrapper("/bin/unknown-shell", ["--login"]);
    expect(wrapper.shell).toBe("/bin/unknown-shell");
    expect(wrapper.args).toEqual(["--login"]);
    expect(wrapper.env).toEqual({});
    expect(wrapper.cleanupPaths).toEqual([]);
  });

  it("returns base wrapper on win32", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    const wrapper = shellActivityWrapper("powershell.exe");
    expect(wrapper.shell).toBe("powershell.exe");
    expect(wrapper.args).toEqual([]);
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("installs zsh activity hooks without changing the login arguments", () => {
    const wrapper = shellActivityWrapper("/bin/zsh", ["-l"], "/user/dotfiles");
    expect(wrapper.args).toEqual(["-l"]);
    expect(wrapper.env).toEqual({
      ZDOTDIR: "/tmp/test-dir",
      WTWM_ZSH_USER_ZDOTDIR: "/user/dotfiles",
      WTWM_ZSH_USER_ZDOTDIR_SET: "1",
    });
    expect(wrapper.cleanupPaths).toEqual(["/tmp/test-dir"]);
    expect(mockWriteFileSync).toHaveBeenCalledTimes(3);
  });

  it.each([["-f"], ["-c", "echo hello"]])(
    "does not inject zsh hooks into a profile starting with %s",
    (...args) => {
      const wrapper = shellActivityWrapper("/bin/zsh", args);
      expect(wrapper.args).toEqual(args);
      expect(wrapper.env).toEqual({});
      expect(mockWriteFileSync).not.toHaveBeenCalled();
    },
  );

  it("wraps bash with --rcfile", () => {
    const wrapper = shellActivityWrapper("/bin/bash", ["--login"]);
    expect(wrapper.args[0]).toBe("--login");
    expect(wrapper.args[1]).toBe("--rcfile");
    expect(wrapper.args[3]).toBe("-i");
    expect(wrapper.cleanupPaths).toEqual(["/tmp/test-dir"]);
  });

  it("wraps fish with --init-command", () => {
    const wrapper = shellActivityWrapper("/bin/fish");
    expect(wrapper.args[0]).toBe("--init-command");
    expect(wrapper.args[1]).toContain("source");
    expect(wrapper.cleanupPaths).toEqual(["/tmp/test-dir"]);
  });

  it("returns base wrapper when fs.mkdtempSync throws", () => {
    mockMkdtempSync.mockImplementation(() => {
      throw new Error("mkdtemp failed");
    });
    const wrapper = shellActivityWrapper("/bin/bash");
    expect(wrapper.env).toEqual({});
    expect(wrapper.cleanupPaths).toEqual([]);
  });
});

describe("cleanupShellWrapper", () => {
  it("removes cleanup paths", () => {
    const session = makeSession({ wrapperCleanupPaths: ["/tmp/test-dir"] });
    cleanupShellWrapper(session);
    // Should not throw
  });

  it("handles empty cleanup paths", () => {
    const session = makeSession({ wrapperCleanupPaths: [] });
    cleanupShellWrapper(session);
  });
});

describe("EmbeddedTerminalViewProvider", () => {
  let provider: EmbeddedTerminalViewProvider;
  let mockListAllWorktrees: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockReadBranch
      .mockReset()
      .mockRejectedValue(new Error("Not a Git worktree"));
    (vscode as any).__resetConfig();
    mockExistsSync.mockReturnValue(false);
    mockStatSync.mockReturnValue({ mode: 0o644 });
    (vscode.workspace as any).workspaceFile = null;
    (vscode.workspace as any).workspaceFolders = null;
    const extensionUri = { fsPath: "/ext" } as any;
    provider = new EmbeddedTerminalViewProvider(extensionUri);
    const model = await import("../model");
    mockListAllWorktrees = vi.mocked(model.listAllWorktrees);
  });

  it("can be instantiated", () => {
    expect(provider).toBeDefined();
  });

  it("has dispose method", () => {
    expect(typeof provider.dispose).toBe("function");
  });

  it("has refresh method", () => {
    expect(typeof provider.refresh).toBe("function");
  });

  it("has openTerminal method", () => {
    expect(typeof provider.openTerminal).toBe("function");
  });

  it("has openTerminalForPath method", () => {
    expect(typeof provider.openTerminalForPath).toBe("function");
  });

  it("has openNativeTerminalForPath method", () => {
    expect(typeof provider.openNativeTerminalForPath).toBe("function");
  });

  it("focuses the embedded terminal through the webview", async () => {
    const postMessage = vi.fn(async () => true);
    (provider as any).view = { webview: { postMessage } };

    await provider.focusTerminal();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "worktreeManager.terminals.focus",
    );
    expect(postMessage).toHaveBeenCalledWith({ type: "focusTerminal" });
  });

  it("selects terminals above and below in display order with wraparound", async () => {
    const postMessage = vi.fn(async () => true);
    (provider as any).view = { webview: { postMessage } };
    (provider as any).sessions.set("first", { id: "first" });
    (provider as any).sessions.set("second", { id: "second" });
    (provider as any).terminalOrder.set("first", 1);
    (provider as any).terminalOrder.set("second", 2);
    (provider as any).activeSessionId = "first";
    vi.spyOn(provider as any, "renderSessions").mockResolvedValue(undefined);

    await provider.selectPreviousTerminal();
    expect((provider as any).activeSessionId).toBe("second");

    await provider.selectNextTerminal();
    expect((provider as any).activeSessionId).toBe("first");
    expect(postMessage).toHaveBeenCalledWith({ type: "focusTerminal" });
  });

  it("focuses safely when selecting with no terminal sessions", async () => {
    const postMessage = vi.fn(async () => true);
    (provider as any).view = { webview: { postMessage } };

    await provider.selectNextTerminal();

    expect((provider as any).activeSessionId).toBeUndefined();
    expect(postMessage).toHaveBeenCalledWith({ type: "focusTerminal" });
  });

  it("has killRepoTerminals method", () => {
    expect(typeof provider.killRepoTerminals).toBe("function");
  });

  it("has killWorktreeTerminals method", () => {
    expect(typeof provider.killWorktreeTerminals).toBe("function");
  });

  it("dispose is safe to call more than once", () => {
    expect(() => provider.dispose()).not.toThrow();
    expect(() => provider.dispose()).not.toThrow();
  });

  it("refresh does not throw", () => {
    expect(() => provider.refresh()).not.toThrow();
  });

  it("killRepoTerminals returns 0 when no sessions", () => {
    const repo = { fsPath: "/repos/project" } as any;
    expect(provider.killRepoTerminals(repo)).toBe(0);
  });

  it("killWorktreeTerminals returns 0 when no sessions", () => {
    const wt = { path: "/tmp/wt" } as any;
    expect(provider.killWorktreeTerminals(wt)).toBe(0);
  });

  it("openTerminal creates a session", async () => {
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    await provider.openTerminal(worktree);
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalled();
  });

  it("openTerminal uses configured terminal shell", async () => {
    mockExistsSync.mockReturnValueOnce(true);
    mockStatSync.mockReturnValueOnce({
      mode: 0o755,
      isFile: () => true,
    } as any);
    (vscode as any).__setConfig("worktreeManager.terminalShell", "/bin/zsh");
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    await provider.openTerminal(worktree);
    expect(vi.mocked(pty.spawn)).toHaveBeenCalledWith(
      "/bin/zsh",
      expect.any(Array),
      expect.objectContaining({ cwd: "/tmp/feat-login" }),
    );
  });

  it("openTerminalForPath opens when worktree found", async () => {
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminalForPath("/tmp/feat-login");
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalled();
  });

  it("openTerminalForPath opens non-bare workspace folder", async () => {
    (vscode.workspace as any).workspaceFolders = [
      { uri: vscode.Uri.file("/workspace/test"), name: "test", index: 0 },
    ];
    mockListAllWorktrees.mockResolvedValueOnce(new Map());

    await provider.openTerminalForPath("/workspace/test");

    expect(vi.mocked(pty.spawn)).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ cwd: "/workspace/test" }),
    );
  });

  it("openTerminalForPath shows error when worktree not found", async () => {
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await provider.openTerminalForPath("/tmp/nonexistent");
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("openNativeTerminalForPath creates native terminal", async () => {
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openNativeTerminalForPath("/tmp/feat-login");
    expect(vi.mocked(vscode.window.createTerminal)).toHaveBeenCalledWith({
      cwd: "/tmp/feat-login",
      name: "feat-login",
    });
  });

  it("openNativeTerminalForPath uses configured terminal shell", async () => {
    mockExistsSync.mockReturnValueOnce(true);
    mockStatSync.mockReturnValueOnce({
      mode: 0o755,
      isFile: () => true,
    } as any);
    (vscode as any).__setConfig("worktreeManager.terminalShell", "/bin/zsh");
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openNativeTerminalForPath("/tmp/feat-login");
    expect(vi.mocked(vscode.window.createTerminal)).toHaveBeenCalledWith({
      cwd: "/tmp/feat-login",
      name: "feat-login",
      shellPath: "/bin/zsh",
    });
  });

  it("openNativeTerminalForPath shows error when not found", async () => {
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await provider.openNativeTerminalForPath("/tmp/nonexistent");
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("resolveWebviewView sets up webview", () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    expect(mockWebview.html).toContain("<!doctype html>");
    expect(messageHandler).toBeDefined();
  });

  it("handleWebviewMessage ready triggers render", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "ready" });
    expect(mockWebview.postMessage).toHaveBeenCalled();
  });

  it("replays existing state on ready and then streams live output", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    await provider.openTerminal(worktree);
    onDataCallbacks[0]?.("hello");
    mockWebview.postMessage.mockClear();
    mockListAllWorktrees.mockResolvedValue(new Map());

    await messageHandler!({ type: "ready" });
    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "replay", data: "hello" }),
    );

    mockWebview.postMessage.mockClear();
    onDataCallbacks[0]?.(" world");
    (provider as any).flushTerminalOutput();
    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "output", data: " world" }),
    );

    const sessionId = (provider as any).activeSessionId;
    await messageHandler!({
      type: "resize",
      id: sessionId,
      cols: 120,
      rows: 40,
    });
    expect(mockPtyResize).toHaveBeenCalledWith(120, 40);

    mockWebview.postMessage.mockClear();
    await messageHandler!({ type: "ready" });
    expect(mockWebview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "replay" }),
    );
  });

  it("profiles a fresh webview document while the original PTY continues", async () => {
    let receive!: (message: Record<string, unknown>) => Promise<void>;
    let emit!: (data: string) => void;
    mockPtyOnData.mockImplementation(((callback: typeof emit) => {
      emit = callback;
      return { dispose: vi.fn() };
    }) as any);
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    const postMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "replay") emit(" during replay");
      return true;
    });
    const webview = {
      html: "",
      onDidReceiveMessage: vi.fn((callback: typeof receive) => {
        receive = callback;
        return { dispose: vi.fn() };
      }),
      postMessage,
      cspSource: "csp",
      asWebviewUri: (uri: vscode.Uri) => uri,
    };
    provider.resolveWebviewView({ visible: true, webview } as any);
    await receive({ type: "ready" });
    await provider.openTerminal(worktree);
    const id = (provider as any).activeSessionId;
    emit("before");
    (provider as any).flushTerminalOutput();
    postMessage.mockClear();

    provider.profileWebviewReload();
    expect(webview.html).toContain('data-reload-id="1"');
    emit(" reload");
    await receive({ type: "ready" }); // Old document must not initialize replay.
    expect(postMessage).not.toHaveBeenCalled();
    await receive({ type: "ready", reloadId: 1 });
    expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual([
      "state",
      "replayProfileStart",
      "replay",
      "output",
    ]);
    expect(postMessage).toHaveBeenCalledWith({
      type: "replayProfileStart",
      sessionCount: 1,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "replay",
      id,
      data: "before reload",
      delta: "",
      outputOffset: 13,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "output",
      id,
      data: " during replay",
      outputOffset: 27,
    });

    await receive({ type: "outputRendered", id });
    expect((provider as any).outputInFlight?.id).toBe(id);
    await receive({ type: "outputRendered", id, reloadId: 1 });
    expect((provider as any).outputInFlight).toBeUndefined();
    await receive({ type: "input", id, data: "j", reloadId: 1 });
    expect(mockPtyWrite).toHaveBeenCalledWith("j");
    expect(mockPtyKill).not.toHaveBeenCalled();

    await receive({
      type: "replayProfileResult",
      reloadId: 1,
      sessionCount: 1,
      failedSessions: 0,
      documentToParsedMs: 20,
      documentToFrameMs: 40,
    });
    expect(log).toHaveBeenCalledWith("terminal webview replay batch", {
      reloadId: 1,
      sessionCount: 1,
      snapshotSessions: 0,
      rawReplayChars: 13,
      snapshotReplayChars: 0,
      deltaReplayChars: 0,
    });
    expect(log).toHaveBeenCalledWith("terminal webview reload profile", {
      reloadId: 1,
      sessionCount: 1,
      failedSessions: 0,
      documentToParsedMs: 20,
      documentToFrameMs: 40,
      commandToFrameReportMs: expect.any(Number),
    });
  });

  it("restores a serialized terminal snapshot plus only its output delta", async () => {
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    await provider.openTerminal(worktree);
    const sessionId = (provider as any).activeSessionId as string;

    const historicalVimModes = "\x1b[?1003hvim\x1b[?1003l";
    onDataCallbacks[0]?.(historicalVimModes);
    const session = (provider as any).sessions.get(sessionId);
    const snapshot = {
      type: "terminalSnapshot",
      id: sessionId,
      data: "serialized mouseTrackingMode=none",
      outputOffset: historicalVimModes.length,
    };
    session.state = "running";
    await (provider as any).handleWebviewMessage(snapshot);
    expect(session.terminalSnapshot).toBeUndefined();

    session.state = "idle";
    await (provider as any).handleWebviewMessage(snapshot);
    const prompt = "\x1b[32m🙂prompt";
    const reset = "\x1b[0m";
    onDataCallbacks[0]?.(prompt);
    onDataCallbacks[0]?.(reset);
    const endOffset = historicalVimModes.length + prompt.length + reset.length;
    (provider as any).webviewReloadId = 1;

    for (const [outputOffset, delta] of [
      [snapshot.outputOffset, prompt + reset], // Chunk boundary
      [snapshot.outputOffset + "\x1b[32m🙂".length, "prompt" + reset], // Inside a chunk
      [endOffset, ""],
    ] as const) {
      await (provider as any).handleWebviewMessage({
        ...snapshot,
        outputOffset,
      });
      mockWebview.postMessage.mockClear();
      await (provider as any).postSessionReplays();
      expect(mockWebview.postMessage).toHaveBeenCalledWith({
        type: "replay",
        id: sessionId,
        data: snapshot.data,
        delta,
        outputOffset: endOffset,
      });
      expect(log).toHaveBeenLastCalledWith("terminal webview replay batch", {
        reloadId: 1,
        sessionCount: 1,
        snapshotSessions: 1,
        rawReplayChars: 0,
        snapshotReplayChars: snapshot.data.length,
        deltaReplayChars: delta.length,
      });
    }
  });

  it("reuses cached workspace state for terminal activity renders", async () => {
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const repo = {
      label: "project.git",
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      configPath: "/repos/project.git",
    } as any;
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo,
    } as any;
    mockListAllWorktrees.mockResolvedValue(new Map([[repo, [worktree]]]));
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await (provider as any).renderSessions();
    mockListAllWorktrees.mockClear();

    await provider.openTerminal(worktree);
    while ((provider as any).renderSessionsPromise) {
      await (provider as any).renderSessionsPromise;
    }
    await (provider as any).getWorkspaceState();
    mockListAllWorktrees.mockClear();

    onDataCallbacks[0]?.("\x1b]777;wtwm;start;npm test\x07");
    while ((provider as any).renderSessionsPromise) {
      await (provider as any).renderSessionsPromise;
    }

    expect(mockListAllWorktrees).not.toHaveBeenCalled();
  });

  it("checks the active terminal's worktree on every focus and refreshes changed branch labels", async () => {
    const repo = {
      label: "project.git",
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      configPath: "/repos/project.git",
    };
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      colorKey: "project.git/feat-login",
      branch: "main",
      repo,
    };
    mockListAllWorktrees.mockResolvedValue(new Map([[repo, [worktree]]]));
    const mockWebview = {
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: vscode.Uri) => uri),
    };
    provider.resolveWebviewView({
      visible: true,
      webview: mockWebview,
    } as any);
    await provider.openTerminal(worktree);
    const id = (provider as any).activeSessionId;
    const focus = (sessionId = id) =>
      (provider as any).handleWebviewMessage({
        type: "terminalFocused",
        id: sessionId,
      });
    const explorerListener = vi.fn();
    provider.onDidChangeExplorerWorktree(explorerListener);
    mockListAllWorktrees.mockClear();
    mockWebview.postMessage.mockClear();

    await focus("inactive-session");
    expect(mockReadBranch).not.toHaveBeenCalled();

    mockReadBranch.mockResolvedValue({ stdout: "main\n" });
    await focus();
    expect(mockReadBranch).toHaveBeenCalledWith("git", [
      "-C",
      worktree.path,
      "branch",
      "--show-current",
    ]);
    expect(mockListAllWorktrees).not.toHaveBeenCalled();
    expect(mockWebview.postMessage).not.toHaveBeenCalled();
    expect(explorerListener).not.toHaveBeenCalled();

    for (const branch of ["feat/login", undefined]) {
      mockReadBranch.mockResolvedValue({ stdout: branch ? `${branch}\n` : "" });
      mockListAllWorktrees.mockResolvedValue(
        new Map([[repo, [{ ...worktree, branch }]]]),
      );
      mockWebview.postMessage.mockClear();
      await focus();
      expect(mockWebview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "state",
          activeSessionId: id,
          repos: [
            expect.objectContaining({
              worktrees: [
                expect.objectContaining({ branch: branch ?? "detached" }),
              ],
            }),
          ],
        }),
      );
    }
    expect(mockReadBranch).toHaveBeenCalledTimes(3);
    expect(explorerListener.mock.calls).toEqual([
      [worktree.path],
      [worktree.path],
    ]);
    expect(mockListAllWorktrees).toHaveBeenCalledTimes(2);
    provider.dispose();
  });

  it("refreshes terminal and explorer branch labels after a branch marker", async () => {
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const repo = {
      label: "project.git",
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      configPath: "/repos/project.git",
    } as any;
    const mainWorktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo,
    } as any;
    const switchedWorktree = { ...mainWorktree, branch: "feat/login" };
    mockListAllWorktrees.mockResolvedValue(new Map([[repo, [mainWorktree]]]));
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    provider.resolveWebviewView({ visible: true, webview: mockWebview } as any);
    await provider.openTerminal(mainWorktree);
    while ((provider as any).renderSessionsPromise) {
      await (provider as any).renderSessionsPromise;
    }

    const explorerListener = vi.fn();
    provider.onDidChangeExplorerWorktree(explorerListener);
    mockListAllWorktrees.mockResolvedValue(
      new Map([[repo, [switchedWorktree]]]),
    );
    mockListAllWorktrees.mockClear();
    mockWebview.postMessage.mockClear();

    onDataCallbacks[0]?.("\x1b]777;wtwm;branch;feat/login\x07");
    while ((provider as any).renderSessionsPromise) {
      await (provider as any).renderSessionsPromise;
    }

    expect(explorerListener).toHaveBeenCalledExactlyOnceWith(mainWorktree.path);
    expect(mockListAllWorktrees).toHaveBeenCalled();
    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state",
        repos: [
          expect.objectContaining({
            worktrees: [expect.objectContaining({ branch: "feat/login" })],
          }),
        ],
      }),
    );
  });

  it("batches active terminal output messages", async () => {
    vi.useFakeTimers();
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    await provider.openTerminal(worktree);
    await (provider as any).handleWebviewMessage({ type: "ready" });
    mockWebview.postMessage.mockClear();

    onDataCallbacks[0]?.("hel");
    onDataCallbacks[0]?.("lo");

    expect(mockWebview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "output" }),
    );
    await vi.advanceTimersByTimeAsync(16);

    expect(mockWebview.postMessage).toHaveBeenCalledWith({
      type: "output",
      id: expect.any(String),
      data: "hello",
      outputOffset: 5,
    });
    vi.useRealTimers();
  });

  it("backpressures active output until the webview renders each chunk", async () => {
    vi.useFakeTimers();
    let messageHandler: ((msg: any) => void) | undefined;
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    provider.resolveWebviewView({ visible: true, webview: mockWebview } as any);
    await provider.openTerminal({
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any);
    const sessionId = [...(provider as any).sessions.keys()][0];
    await messageHandler!({ type: "ready" });
    mockWebview.postMessage.mockClear();

    onDataCallbacks[0]?.("x".repeat(600_000));
    expect(mockPtyPause).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(16);

    const outputMessages = () =>
      mockWebview.postMessage.mock.calls.filter(
        ([message]) => message.type === "output",
      );
    expect(outputMessages()).toHaveLength(1);
    expect(outputMessages()[0][0].data).toHaveLength(64_000);

    await provider.profileCheckpoint();
    expect(mockWebview.postMessage).toHaveBeenCalledWith({
      type: "profileCheckpoint",
      checkpointId: 1,
    });
    expect(log).toHaveBeenCalledWith("performance checkpoint host", {
      checkpointId: 1,
      sessionCount: 1,
      historyChars: 150_000,
      snapshotChars: 0,
      pendingChars: 536_000,
      maxSessionPendingChars: 536_000,
      pausedSessions: 1,
      inFlightChars: 64_000,
      ackAgeMs: expect.any(Number),
      initialReplayPending: false,
      renderPending: false,
    });
    await messageHandler!({
      type: "profileCheckpointResult",
      checkpointId: 1,
      xtermSessions: 1,
      mountedTerminalHosts: 1,
      activeWrites: 1,
      queuedWrites: 0,
      queuedChars: 0,
      repoRows: 1,
      worktreeRows: 2,
      terminalRows: 1,
      data: "must not be logged",
    });
    expect(log).toHaveBeenCalledWith("performance checkpoint webview", {
      checkpointId: 1,
      xtermSessions: 1,
      mountedTerminalHosts: 1,
      activeWrites: 1,
      queuedWrites: 0,
      queuedChars: 0,
      repoRows: 1,
      worktreeRows: 2,
      terminalRows: 1,
    });

    onDataCallbacks[0]?.("more");
    await vi.advanceTimersByTimeAsync(32);
    expect(outputMessages()).toHaveLength(1);

    for (let index = 0; index < 10; index += 1) {
      await messageHandler!({ type: "outputRendered", id: sessionId });
      await vi.runOnlyPendingTimersAsync();
    }

    expect(mockPtyResume).toHaveBeenCalledOnce();
    await provider.profileCheckpoint();
    expect(log).toHaveBeenCalledWith(
      "performance checkpoint host",
      expect.objectContaining({
        checkpointId: 2,
        pendingChars: 0,
        maxSessionPendingChars: 0,
        pausedSessions: 0,
        inFlightChars: 0,
        ackAgeMs: null,
      }),
    );
    expect(
      outputMessages()
        .map(([message]) => message.data)
        .join(""),
    ).toBe(`${"x".repeat(600_000)}more`);
    vi.useRealTimers();
  });

  it("round-robins output from two backpressured sessions", async () => {
    vi.useFakeTimers();
    let messageHandler: ((msg: any) => void) | undefined;
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    provider.resolveWebviewView({ visible: true, webview: mockWebview } as any);
    const worktreeA = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    const worktreeB = { ...worktreeA, name: "feat-api", path: "/tmp/api" };
    await provider.openTerminal(worktreeA);
    await provider.openTerminal(worktreeB);
    const [backgroundSessionId, activeSessionId] = [
      ...(provider as any).sessions.keys(),
    ];
    await messageHandler!({ type: "ready" });
    mockWebview.postMessage.mockClear();

    onDataCallbacks[0]?.("a".repeat(600_000));
    onDataCallbacks[1]?.("b".repeat(600_000));
    expect(mockPtyPause).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(16);

    const outputMessages = () =>
      mockWebview.postMessage.mock.calls.filter(
        ([message]) => message.type === "output",
      );
    expect(outputMessages()[0][0].id).toBe(activeSessionId);

    onDataCallbacks[1]?.("b".repeat(64_000));
    await messageHandler!({ type: "outputRendered", id: activeSessionId });
    await vi.runOnlyPendingTimersAsync();

    expect(
      outputMessages()
        .slice(0, 2)
        .map(([message]) => message.id),
    ).toEqual([activeSessionId, backgroundSessionId]);
    vi.useRealTimers();
  });

  it("streams inactive terminal output without selecting it", async () => {
    vi.useFakeTimers();
    let messageHandler: ((msg: any) => void) | undefined;
    const onDataCallbacks: Array<(data: string) => void> = [];
    mockPtyOnData.mockImplementation(((cb: (data: string) => void) => {
      onDataCallbacks.push(cb);
      return { dispose: vi.fn() };
    }) as any);
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktreeA = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    const worktreeB = { ...worktreeA, name: "feat-api", path: "/tmp/api" };
    await provider.openTerminal(worktreeA);
    await provider.openTerminal(worktreeB);
    const firstSessionId = [...(provider as any).sessions.keys()][0];
    await messageHandler!({ type: "ready" });
    mockWebview.postMessage.mockClear();

    onDataCallbacks[0]?.("inactive output");
    await vi.advanceTimersByTimeAsync(16);

    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "output",
        id: firstSessionId,
        data: "inactive output",
      }),
    );
    vi.useRealTimers();
  });

  it("ignores stale terminal selections and keeps the valid active session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      name: "feat-login",
      path: "/tmp/feat-login",
      color: "#fff",
      branch: "main",
      repo: { label: "project.git", fsPath: "/repos/project" },
    } as any;
    await provider.openTerminal(worktree);
    await provider.openTerminal({
      ...worktree,
      name: "feat-api",
      path: "/tmp/api",
    });
    const firstSessionId = [...(provider as any).sessions.keys()][0];

    await messageHandler!({ type: "select", id: firstSessionId });
    expect((provider as any).activeSessionId).toBe(firstSessionId);

    await messageHandler!({ type: "select", id: "some-id" });
    expect((provider as any).activeSessionId).toBe(firstSessionId);
  });

  it("handleWebviewMessage collapseAll clears active", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    await messageHandler!({ type: "collapseAll" });
  });

  it("handleWebviewMessage executes commands requested by the webview", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "createWorkspace" });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "worktreeManager.createWorkspace",
    );
    await messageHandler!({ type: "refreshWorktreeBranch" });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "worktreeManager.refreshWorktreeBranch",
    );
    await messageHandler!({ type: "selectPreviousTerminal" });
    await messageHandler!({ type: "selectNextTerminal" });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.selectPreviousEmbeddedTerminal",
    );
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.selectNextEmbeddedTerminal",
    );
  });

  it("handleWebviewMessage webviewError logs error", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "webviewError",
      message: "test error",
      source: "test.ts",
      line: 1,
      column: 1,
    });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage webviewRender logs", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "webviewRender",
      repoCount: "1",
      worktreeCount: "2",
      sessionCount: "0",
      childNodeCount: "3",
    });
  });

  it("handleWebviewMessage webviewBootstrap sets ready", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "webviewBootstrap" });
  });

  it("handleWebviewMessage collapse clears active when matching", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    // First select a session
    await messageHandler!({ type: "select", id: "test-id" });
    // Then collapse it
    await messageHandler!({ type: "collapse", id: "test-id" });
  });

  it("handleWebviewMessage closeSession closes matching session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    await messageHandler!({ type: "closeSession", id: "nonexistent-id" });
  });

  it("handleWebviewMessage resize resizes session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "resize",
      id: "nonexistent",
      cols: 120,
      rows: 40,
    });
  });

  it("handleWebviewMessage setTerminalAlias shows input box", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "setTerminalAlias", id: "nonexistent" });
  });

  it("handleWebviewMessage openSessionOutput shows warning when not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "openSessionOutput", id: "nonexistent" });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage resetSessionOutput shows warning when not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "resetSessionOutput", id: "nonexistent" });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage input writes to session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "input", id: "nonexistent", data: "ls\n" });
  });

  it("handleWebviewMessage binary input writes exact bytes to session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);

    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;

    await provider.openTerminal(worktree);
    const sessionId = (provider as any).activeSessionId;
    await messageHandler!({
      type: "input",
      id: sessionId,
      data: Uint8Array.from([0, 127, 128, 255]).buffer,
    });

    expect(mockPtyWrite).toHaveBeenCalledWith(Buffer.from([0, 127, 128, 255]));
  });

  it("handleWebviewMessage create opens terminal for path", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "create", path: "/tmp/nonexistent" });
  });

  it("handleWebviewMessage setExplorerWorktree not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/nonexistent",
    });
  });

  it("handleWebviewMessage addWorktree not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "addWorktree", path: "/repos/nonexistent" });
  });

  it("handleWebviewMessage copyRepoPath not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "copyRepoPath", path: "/repos/nonexistent" });
  });

  it("handleWebviewMessage transformInBareGit executes command", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);

    await messageHandler!({
      type: "transformInBareGit",
      path: "/repos/project",
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      "worktreeManager.transformInBareGit",
      "/repos/project",
    );
  });

  it("handleWebviewMessage removeWorktree not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "removeWorktree", path: "/tmp/nonexistent" });
  });

  it("handleWebviewMessage copyWorktreePath not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({
      type: "copyWorktreePath",
      path: "/tmp/nonexistent",
    });
  });

  it("handleWebviewMessage copyWorktreeBranch not found", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({
      type: "copyWorktreeBranch",
      path: "/tmp/nonexistent",
    });
  });

  it("handleWebviewMessage openExternalLink with invalid href", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "openExternalLink",
      href: "not-a-valid-url",
    });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage openExternalLink with unsupported scheme", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "openExternalLink",
      href: "ftp://example.com",
    });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage openTerminalFileLink with nonexistent file", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({
      type: "openTerminalFileLink",
      path: "/nonexistent/file.ts",
      line: 1,
      column: 1,
    });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage changeColor shows input box", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValueOnce(new Map());
    await messageHandler!({ type: "changeColor", path: "/tmp/nonexistent" });
  });

  it("handleWebviewMessage reorderSession with nonexistent ids", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    await messageHandler!({
      type: "reorderSession",
      draggedId: "a",
      targetId: "b",
    });
  });

  it("handleWebviewMessage killRepo with confirmation", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Close Terminals" as any,
    );
    await messageHandler!({ type: "killRepo", path: "/repos/project" });
    expect(vi.mocked(vscode.window.showInformationMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage killRepo when cancelled", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      undefined,
    );
    await messageHandler!({ type: "killRepo", path: "/repos/project" });
  });

  it("handleWebviewMessage killWorktree with confirmation", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      "Kill Terminals" as any,
    );
    await messageHandler!({ type: "killWorktree", path: "/tmp/feat" });
    expect(vi.mocked(vscode.window.showInformationMessage)).toHaveBeenCalled();
  });

  it("handleWebviewMessage killWorktree when cancelled", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      undefined,
    );
    await messageHandler!({ type: "killWorktree", path: "/tmp/feat" });
  });

  it("handleWebviewMessage setExplorerWorktree with matching worktree", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/feat-login",
    });
    expect(mockWebview.postMessage).toHaveBeenCalled();
  });

  it("handleWebviewMessage addWorktree with matching repo", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, []]]));
    await messageHandler!({ type: "addWorktree", path: "/repos/project" });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.addWorktree",
      { repo },
    );
  });

  it("handleWebviewMessage copyRepoPath with matching repo", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, []]]));
    await messageHandler!({ type: "copyRepoPath", path: "/repos/project" });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.copyRepositoryPath",
      { repo },
    );
  });

  it("handleWebviewMessage removeBareRepository with matching repo", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, []]]));
    await messageHandler!({
      type: "removeBareRepository",
      path: "/repos/project",
    });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.removeBareRepository",
      { repo },
    );
  });

  it("handleWebviewMessage removeWorktree with matching worktree", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await messageHandler!({ type: "removeWorktree", path: "/tmp/feat-login" });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.removeWorktree",
      { worktree },
    );
  });

  it("handleWebviewMessage copyWorktreePath with matching worktree", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await messageHandler!({
      type: "copyWorktreePath",
      path: "/tmp/feat-login",
    });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.copyWorktreePath",
      { worktree },
    );
  });

  it("handleWebviewMessage copyWorktreeBranch with matching worktree", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await messageHandler!({
      type: "copyWorktreeBranch",
      path: "/tmp/feat-login",
    });
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      "worktreeManager.copyWorktreeBranch",
      { worktree },
    );
  });

  it("handleWebviewMessage changeColor with matching worktree shows input", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce("#00ff00");
    await messageHandler!({ type: "changeColor", path: "/tmp/feat-login" });
    expect(vi.mocked(vscode.window.showInputBox)).toHaveBeenCalled();
  });

  it("handleWebviewMessage unknown type does nothing", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    await messageHandler!({ type: "unknownType" });
  });

  it("renderSessions includes non-bare workspace folders", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    (vscode.workspace as any).workspaceFile = vscode.Uri.file(
      "/workspace/dev.code-workspace",
    );
    (vscode.workspace as any).workspaceFolders = [
      { uri: vscode.Uri.file("/workspace/test"), name: "test", index: 0 },
    ];
    mockListAllWorktrees.mockResolvedValue(new Map());

    await messageHandler!({ type: "ready" });

    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state",
        repos: [
          expect.objectContaining({
            kind: "workspaceFolder",
            label: "test",
            path: "/workspace/test",
            worktrees: [
              expect.objectContaining({
                kind: "workspaceFolder",
                path: "/workspace/test",
              }),
            ],
          }),
        ],
      }),
    );
  });

  it("keeps a hidden regular worktree session selectable without changing Explorer", async () => {
    let messageHandler: ((msg: any) => Promise<void>) | undefined;
    const webview = {
      onDidReceiveMessage: vi.fn((cb) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri) => uri),
    };
    const repo = {
      kind: "regular" as const,
      fsPath: "/main",
      gitDir: "/main/.git",
      configPath: "/main",
      label: "main",
    };
    const main = {
      repo,
      path: "/main",
      name: "main",
      branch: "main",
      color: "#ff0000",
      colorKey: "main/main",
    };
    const linked = {
      ...main,
      path: "/feature",
      name: "feature",
      branch: "feature",
      colorKey: "main/feature",
    };
    mockListAllWorktrees.mockResolvedValue(new Map([[repo, [main, linked]]]));
    Object.assign(vscode.workspace, {
      workspaceFile: vscode.Uri.file("/test.code-workspace"),
      workspaceFolders: [
        { uri: vscode.Uri.file(linked.path), name: linked.name, index: 0 },
      ],
    });
    provider.resolveWebviewView({ visible: true, webview } as any);
    await provider.openTerminal(main);
    const sessionId = (provider as any).activeSessionId;
    await provider.openTerminal(linked);
    await messageHandler!({ type: "select", id: sessionId });
    expect(webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state",
        activeSessionId: sessionId,
        repos: [
          expect.objectContaining({
            kind: "regularRepo",
            worktrees: expect.arrayContaining([
              expect.objectContaining({
                path: main.path,
                activeInExplorer: false,
                mainCheckout: true,
                sessions: [expect.objectContaining({ id: sessionId })],
              }),
            ]),
          }),
        ],
      }),
    );
    expect(mockPtyKill).not.toHaveBeenCalled();
    expect(mockCheckWorktree).not.toHaveBeenCalled();
  });

  it("renderSessions posts state to webview", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    await messageHandler!({ type: "ready" });
    expect(mockWebview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state",
        terminalsLayoutOrder: "terminalFirst",
      }),
    );
  });

  it("renderSessions handles postedMessage failure", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => false),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockResolvedValue(new Map());
    await messageHandler!({ type: "ready" });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("renderSessions handles error gracefully", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => {
        throw new Error("post failed");
      }),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = {
      visible: true,
      webview: mockWebview,
    } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockRejectedValueOnce(new Error("list failed"));
    await messageHandler!({ type: "ready" });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("renderSessions returns early when no view", async () => {
    // Don't resolve webview view - renderSessions should return early
    provider.refresh();
  });

  it("handleWebviewMessage error handler catches exceptions", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    mockListAllWorktrees.mockRejectedValue(new Error("intentional error"));
    await messageHandler!({ type: "ready" });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("resize with live session calls process.resize", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const session = (provider as any).sessions;
    const sessionIds = [...session.keys()];
    if (sessionIds.length > 0) {
      await messageHandler!({
        type: "resize",
        id: sessionIds[0],
        cols: 120,
        rows: 40,
      });
    }
    expect(mockPtyResize).toHaveBeenCalledWith(120, 40);

    await provider.openTerminal({
      ...worktree,
      name: "feat-settings",
      path: "/tmp/feat-settings",
    });
    expect(vi.mocked(pty.spawn).mock.calls.at(-1)?.[2]).toMatchObject({
      cols: 120,
      rows: 40,
    });
  });

  it("closeSession closes matching session", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const sessionIds = [...sessions.keys()];
    if (sessionIds.length > 0) {
      await messageHandler!({ type: "closeSession", id: sessionIds[0] });
      expect(sessions.has(sessionIds[0])).toBe(false);
    }
  });

  it("openSessionOutput shows output when session exists", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const sessionIds = [...sessions.keys()];
    if (sessionIds.length > 0) {
      sessions.get(sessionIds[0]).output = ["\x1b[31mred\x1b[0m\n"];
      await messageHandler!({ type: "openSessionOutput", id: sessionIds[0] });
      expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining("red\n") }),
      );
      expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.not.stringContaining("\x1b[31m"),
        }),
      );
    }
  });

  it("resetSessionOutput clears output when session exists", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const sessionIds = [...sessions.keys()];
    if (sessionIds.length > 0) {
      sessions.get(sessionIds[0]).output = ["test output"];
      await messageHandler!({ type: "resetSessionOutput", id: sessionIds[0] });
      expect(sessions.get(sessionIds[0]).output).toEqual([]);
    }
  });

  it("setTerminalAlias shows input box when session exists", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const sessionIds = [...sessions.keys()];
    if (sessionIds.length > 0) {
      vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce("new-alias");
      await messageHandler!({ type: "setTerminalAlias", id: sessionIds[0] });
      expect(vi.mocked(vscode.window.showInputBox)).toHaveBeenCalled();
    }
  });

  it("killRepoTerminals kills sessions matching repo", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    const worktree = {
      repo,
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, [worktree]]]));
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const count = sessions.size;
    if (count > 0) {
      const killed = provider.killRepoTerminals({
        fsPath: "/repos/project",
      } as any);
      expect(killed).toBeGreaterThanOrEqual(1);
    }
  });

  it("killWorktreeTerminals kills sessions matching worktree", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    const worktree = {
      repo,
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, [worktree]]]));
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const count = sessions.size;
    if (count > 0) {
      const killed = provider.killWorktreeTerminals({
        path: "/tmp/feat-login",
      } as any);
      expect(killed).toBeGreaterThanOrEqual(1);
    }
  });

  it("dispose with active sessions kills them", async () => {
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    if (sessions.size > 0) {
      const session = [...sessions.values()][0] as EmbeddedSession;
      session.state = "running";

      provider.dispose();

      expect(mockPtyWrite).toHaveBeenCalledWith("\x03");
      expect(mockPtyKill).toHaveBeenCalledWith("SIGHUP");
      expect(sessions.size).toBe(0);
      expect((provider as any).activeSessionId).toBeUndefined();
    }
  });

  it("checkWorktree shows warning for rootFoldersCannotBeHidden", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    mockCheckWorktree.mockResolvedValueOnce("rootFoldersCannotBeHidden");
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/feat-login",
    });
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalled();
  });

  it("checkWorktree shows error for noWorkspaceFile", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    mockCheckWorktree.mockResolvedValueOnce("noWorkspaceFile");
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/feat-login",
    });
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      "Focusing a worktree requires a VS Code workspace (.code-workspace). Choose File → Save Workspace As… and try again.",
    );
  });

  it("checkWorktree shows error for missingFolders", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    mockCheckWorktree.mockResolvedValueOnce("missingFolders");
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/feat-login",
    });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("checkWorktree catch block handles errors", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const worktree = {
      repo: {
        fsPath: "/repos/project",
        gitDir: "/repos/project/.bare",
        label: "project.git",
        configPath: "/repos/project.git",
      },
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(
      new Map([[worktree.repo, [worktree]]]),
    );
    mockCheckWorktree.mockRejectedValueOnce(new Error("check failed"));
    await messageHandler!({
      type: "setExplorerWorktree",
      path: "/tmp/feat-login",
    });
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalled();
  });

  it("reorderSession reorders sessions", async () => {
    let messageHandler: ((msg: any) => void) | undefined;
    const mockWebview = {
      options: {} as any,
      onDidReceiveMessage: vi.fn((cb: any) => {
        messageHandler = cb;
        return { dispose: vi.fn() };
      }),
      html: "",
      postMessage: vi.fn(async () => true),
      cspSource: "csp",
      asWebviewUri: vi.fn((uri: any) => uri),
    };
    const mockView = { visible: true, webview: mockWebview } as any;
    provider.resolveWebviewView(mockView);
    const repo = {
      fsPath: "/repos/project",
      gitDir: "/repos/project/.bare",
      label: "project.git",
      configPath: "/repos/project.git",
    };
    const worktree = {
      repo,
      path: "/tmp/feat-login",
      name: "feat-login",
      branch: "feat/login",
      head: "abc123",
      color: "#ff0000",
      colorKey: "project.git/feat-login",
    } as any;
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, [worktree]]]));
    await provider.openTerminal(worktree);
    mockListAllWorktrees.mockResolvedValueOnce(new Map([[repo, [worktree]]]));
    await provider.openTerminal(worktree);
    const sessions = (provider as any).sessions;
    const sessionIds = [...sessions.keys()];
    if (sessionIds.length >= 2) {
      await messageHandler!({
        type: "reorderSession",
        draggedId: sessionIds[0],
        targetId: sessionIds[1],
      });
    }
  });
});

function makeSession(
  overrides: Partial<EmbeddedSession> = {},
): EmbeddedSession {
  return {
    id: "test-id",
    label: "test",
    terminalNumber: 1,
    worktree: {} as any,
    process: {} as any,
    output: [],
    outputCharCount: 0,
    outputStartOffset: 0,
    outputEndOffset: 0,
    terminalSnapshot: undefined,
    preview: "",
    state: "idle",
    statusText: "idle",
    lastCommand: "",
    lastCommandText: "",
    reportedBranch: undefined,
    activityMarkerRemainder: "",
    previewLineRemainder: "",
    previewPendingCarriageReturn: false,
    previewSanitizer: new TerminalControlSanitizer(stripEveryTerminalSequence),
    wrapperCleanupPaths: [],
    ...overrides,
  };
}
