import * as path from "node:path";
import * as vscode from "vscode";
import type { Worktree } from "./model";
import type {
  EmbeddedSession,
  PendingTerminalOutput,
  WorkspaceTerminalState,
} from "./embeddedTerminalTypes";
import { log, logError } from "./logger";
import { TerminalControlSanitizer } from "./terminalControl";
import {
  cleanupShellWrapper,
  sanitizedOutputForEditor,
  terminalAliasFromLabel,
} from "./terminalEnvironment";

export abstract class EmbeddedTerminalStore {
  protected view: vscode.WebviewView | undefined;
  protected readonly sessions = new Map<string, EmbeddedSession>();
  protected readonly explorerWorktreeChanged = new vscode.EventEmitter<
    string | undefined
  >();
  readonly onDidChangeExplorerWorktree = this.explorerWorktreeChanged.event;
  protected activeSessionId: string | undefined;
  protected terminalOrderSeq = 0;
  protected readonly terminalSeqByWorktree = new Map<string, number>();
  protected webviewReady = false;
  protected webviewTerminalStateInitialized = false;
  protected webviewReloadId: number | undefined;
  protected fallbackRendered = false;
  protected initialReplayPending = false;
  protected terminalCols = 80;
  protected terminalRows = 24;
  protected readonly terminalOrder = new Map<string, number>();
  protected readonly sessionIdsByWorktree = new Map<string, Set<string>>();
  protected readonly pendingOutputBySession = new Map<
    string,
    PendingTerminalOutput
  >();
  protected readonly outputPausedSessionIds = new Set<string>();
  protected outputInFlight:
    { id: string; chars: number; sentAt: number } | undefined;
  protected lastOutputDeliverySessionId: string | undefined;
  protected outputFlushTimer: ReturnType<typeof setTimeout> | undefined;
  protected renderSessionsPromise: Promise<void> | undefined;
  protected renderSessionsAgain = false;
  protected workspaceStateCache: WorkspaceTerminalState | undefined;
  protected workspaceStatePromise: Promise<WorkspaceTerminalState> | undefined;
  protected workspaceStatePromiseSignature: string | undefined;
  protected workspaceStateVersion = 0;
  constructor(protected readonly extensionUri: vscode.Uri) {}
  protected abstract renderSessions(): Promise<void>;
  protected abstract invalidateWorkspaceStateCache(): void;
  protected abstract removeSessionFromWorktreeIndex(
    session: EmbeddedSession,
  ): void;
  protected abstract nextSessionId(): string | undefined;
  protected abstract addSessionToWorktreeIndex(session: EmbeddedSession): void;
  protected abstract html(webview: vscode.Webview): string;
  abstract openTerminal(worktree: Worktree): Promise<void>;
  protected killSessions(
    predicate: (session: EmbeddedSession) => boolean,
  ): number {
    const matches = [...this.sessions.values()].filter(predicate);
    for (const session of matches) this.terminateSession(session);
    if (matches.length) log("killed sessions", { count: matches.length });
    if (this.activeSessionId && !this.sessions.has(this.activeSessionId)) {
      this.activeSessionId = this.nextSessionId();
    }
    void this.renderSessions();
    return matches.length;
  }

  protected closeSessionById(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.terminateSession(session);
    if (this.activeSessionId === id) {
      this.activeSessionId = this.nextSessionId();
    }
    log("closed embedded session by id", {
      id,
      repo: session.worktree.repo.label,
      worktree: session.worktree.name,
    });
    return true;
  }

  protected terminateSession(session: EmbeddedSession): void {
    this.sessions.delete(session.id);
    this.removeSessionFromWorktreeIndex(session);
    this.terminalOrder.delete(session.id);
    this.clearOutputDelivery(session.id);

    if (session.state === "running") {
      try {
        session.process.write("\x03");
      } catch (error) {
        logError("failed to interrupt embedded terminal command", {
          id: session.id,
          error,
        });
      }
    }
    try {
      session.process.kill("SIGHUP");
    } catch (error) {
      logError("failed to terminate embedded terminal", {
        id: session.id,
        error,
      });
    }
    cleanupShellWrapper(session);
  }

  protected async openSessionOutput(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) {
      void vscode.window.showWarningMessage(
        "Terminal output is no longer available.",
      );
      return;
    }

    const sanitizedOutput = sanitizedOutputForEditor(session.output);
    const output = sanitizedOutput.length
      ? sanitizedOutput
      : "No captured output yet.\n";
    const content = [
      `Terminal: ${session.label}`,
      `Worktree: ${session.worktree.name}`,
      `Branch: ${session.worktree.branch ?? ""}`,
      `Path: ${session.worktree.path}`,
      `Status: ${session.statusText}`,
      "",
      "--- Output ---",
      "",
      output,
    ].join("\n");
    const document = await vscode.workspace.openTextDocument({
      content,
      language: "log",
    });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  protected async resetSessionOutput(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) {
      void vscode.window.showWarningMessage(
        "Terminal output is no longer available.",
      );
      return;
    }

    session.output.splice(0, session.output.length);
    session.outputCharCount = 0;
    session.outputStartOffset = session.outputEndOffset;
    session.terminalSnapshot = undefined;
    session.preview = "";
    session.previewLineRemainder = "";
    session.previewPendingCarriageReturn = false;
    session.previewSanitizer = TerminalControlSanitizer.forPreview();
    this.clearOutputDelivery(id);
    this.view?.webview.postMessage({ type: "clear", id });
    await this.renderSessions();
  }

  protected async postSessionReplays(): Promise<void> {
    const view = this.view;
    if (!view) return;
    const reloadId = this.webviewReloadId;
    let rawReplayChars = 0;
    let snapshotReplayChars = 0;
    let deltaReplayChars = 0;
    let snapshotSessions = 0;
    const replays = [...this.sessions.values()].map((session) => {
      const snapshot = validTerminalSnapshot(session);
      const data = snapshot?.data ?? session.output.join("");
      const delta = snapshot
        ? retainedOutputFromOffset(session, snapshot.outputOffset)
        : "";
      if (reloadId !== undefined && snapshot) {
        snapshotSessions += 1;
        snapshotReplayChars += data.length;
        deltaReplayChars += delta.length;
      } else if (reloadId !== undefined) {
        rawReplayChars += data.length;
      }
      return {
        type: "replay",
        id: session.id,
        data,
        delta,
        outputOffset: session.outputEndOffset,
      };
    });
    for (const replay of replays) this.clearOutputDelivery(replay.id);
    if (reloadId !== undefined) {
      log("terminal webview replay batch", {
        reloadId,
        sessionCount: replays.length,
        snapshotSessions,
        rawReplayChars,
        snapshotReplayChars,
        deltaReplayChars,
      });
      await view.webview.postMessage({
        type: "replayProfileStart",
        sessionCount: replays.length,
      });
    }
    for (const replay of replays) {
      if (this.view !== view || this.webviewReloadId !== reloadId) return;
      await view.webview.postMessage(replay);
    }
  }

  protected clearOutputDelivery(id: string): void {
    this.pendingOutputBySession.delete(id);
    if (this.outputInFlight?.id === id) {
      this.outputInFlight = undefined;
    }
    if (this.lastOutputDeliverySessionId === id) {
      this.lastOutputDeliverySessionId = undefined;
    }
    if (this.outputPausedSessionIds.delete(id)) {
      this.sessions.get(id)?.process.resume();
    }
  }

  protected async setTerminalAliasForSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;

    const alias = await vscode.window.showInputBox({
      prompt: `Alias for ${session.label}`,
      placeHolder: session.worktree.name,
      value: terminalAliasFromLabel(session.label) ?? session.worktree.name,
    });
    if (alias === undefined) return;

    session.label = this.formatTerminalLabel(
      session.terminalNumber,
      alias.trim() || session.worktree.name,
    );
    await this.renderSessions();
  }

  protected nextTerminalLabel(worktree: Worktree): {
    label: string;
    terminalNumber: number;
  } {
    const key = this.worktreeKey(worktree);
    const terminalNumber = (this.terminalSeqByWorktree.get(key) ?? 0) + 1;
    this.terminalSeqByWorktree.set(key, terminalNumber);
    return {
      label: this.formatTerminalLabel(terminalNumber, worktree.name),
      terminalNumber,
    };
  }

  protected formatTerminalLabel(terminalNumber: number, alias: string): string {
    return `t${String(terminalNumber)} - ${alias}`;
  }

  protected worktreeKey(worktree: Worktree): string {
    return path.resolve(worktree.path);
  }
}

function validTerminalSnapshot(session: EmbeddedSession) {
  const snapshot = session.terminalSnapshot;
  if (
    !snapshot ||
    snapshot.outputOffset < session.outputStartOffset ||
    snapshot.outputOffset > session.outputEndOffset
  ) {
    return undefined;
  }
  return snapshot;
}

function retainedOutputFromOffset(
  session: EmbeddedSession,
  outputOffset: number,
): string {
  let remaining = session.outputEndOffset - outputOffset;
  if (remaining === 0) return "";

  // Join only the suffix; slicing a full history join can keep its backing
  // string alive for the lifetime of the replay batch.
  let first = session.output.length;
  while (first > 0 && remaining > 0) {
    remaining -= session.output[--first].length;
  }
  const chunks = session.output.slice(first);
  if (remaining < 0) chunks[0] = chunks[0].slice(-remaining);
  return chunks.join("");
}
