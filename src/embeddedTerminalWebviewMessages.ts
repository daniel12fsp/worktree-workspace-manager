import { performance } from "node:perf_hooks";
import * as vscode from "vscode";
import { EmbeddedTerminalActions } from "./embeddedTerminalActions";
import {
  stringifyUnknown,
  type WebviewMessage,
  type WebviewMessageHandler,
} from "./embeddedTerminalMessageTypes";
import { log, logError } from "./logger";
import {
  configuredWebviewRenderTelemetry,
  numberOrUndefined,
} from "./terminalEnvironment";
import { createWorkspaceCommand } from "./workspaceSetup";

function profileCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
}

export abstract class EmbeddedTerminalWebviewMessages extends EmbeddedTerminalActions {
  protected reloadProfileStartedAt: number | undefined;
  protected profileCheckpointSequence = 0;

  protected webviewMessageHandlers(
    message: WebviewMessage,
  ): Partial<Record<string, WebviewMessageHandler>> {
    return {
      ready: async () => {
        const view = this.view;
        const reloadId = this.webviewReloadId;
        const isCurrentView = () =>
          this.view === view && this.webviewReloadId === reloadId;
        this.webviewReady = true;
        this.fallbackRendered = false;
        this.initialReplayPending =
          !this.webviewTerminalStateInitialized && this.sessions.size > 0;
        log("Terminals by Worktree webview ready", {
          sessionCount: this.sessions.size,
        });
        await this.renderSessions();
        if (isCurrentView() && !this.webviewTerminalStateInitialized) {
          await this.postSessionReplays();
          if (!isCurrentView()) return;
          this.webviewTerminalStateInitialized = true;
          this.initialReplayPending = false;
          this.flushTerminalOutput();
        }
      },
      replayProfileResult: () => {
        const started = this.reloadProfileStartedAt;
        if (started === undefined) return;
        this.reloadProfileStartedAt = undefined;
        log("terminal webview reload profile", {
          reloadId: this.webviewReloadId,
          sessionCount: Number(message.sessionCount) || 0,
          failedSessions: Number(message.failedSessions) || 0,
          documentToParsedMs: numberOrUndefined(message.documentToParsedMs),
          documentToFrameMs: numberOrUndefined(message.documentToFrameMs),
          commandToFrameReportMs: Number(
            (performance.now() - started).toFixed(2),
          ),
        });
      },
      profileCheckpointResult: () => {
        const { checkpointId } = message;
        if (
          typeof checkpointId !== "number" ||
          !Number.isSafeInteger(checkpointId) ||
          checkpointId < 1 ||
          checkpointId > this.profileCheckpointSequence
        )
          return;
        log("performance checkpoint webview", {
          checkpointId,
          xtermSessions: profileCount(message.xtermSessions),
          mountedTerminalHosts: profileCount(message.mountedTerminalHosts),
          activeWrites: profileCount(message.activeWrites),
          queuedWrites: profileCount(message.queuedWrites),
          queuedChars: profileCount(message.queuedChars),
          repoRows: profileCount(message.repoRows),
          worktreeRows: profileCount(message.worktreeRows),
          terminalRows: profileCount(message.terminalRows),
        });
      },
      webviewBootstrap: () => {
        this.webviewReady = true;
        this.fallbackRendered = false;
        log("Terminals by Worktree webview bootstrap script running", {
          sessionCount: this.sessions.size,
        });
      },
      webviewError: () => {
        logError("Terminals by Worktree webview error", {
          message: stringifyUnknown(message.message ?? "unknown webview error"),
          source: message.source ? stringifyUnknown(message.source) : undefined,
          line: message.line ? Number(message.line) : undefined,
          column: message.column ? Number(message.column) : undefined,
          stack: message.stack ? stringifyUnknown(message.stack) : undefined,
        });
        void vscode.window.showErrorMessage(
          `Terminals by Worktree UI error: ${stringifyUnknown(message.message ?? "unknown error")}`,
        );
      },
      webviewRender: () => {
        if (configuredWebviewRenderTelemetry() === "off") return;
        log("Terminals by Worktree webview rendered", {
          repoCount: Number(message.repoCount) || 0,
          worktreeCount: Number(message.worktreeCount) || 0,
          sessionCount: Number(message.sessionCount) || 0,
          childNodeCount: Number(message.childNodeCount) || 0,
          renderCount: Number(message.renderCount) || 0,
          sampled: Boolean(message.sampled),
          durationMs: numberOrUndefined(message.durationMs),
        });
      },
      createWorkspace: async () => {
        await vscode.commands.executeCommand(createWorkspaceCommand);
      },
      openMenu: async () => {
        await vscode.commands.executeCommand("worktreeManager.showMenu");
      },
      selectPreviousTerminal: async () => {
        await vscode.commands.executeCommand(
          "worktreeManager.selectPreviousEmbeddedTerminal",
        );
      },
      selectNextTerminal: async () => {
        await vscode.commands.executeCommand(
          "worktreeManager.selectNextEmbeddedTerminal",
        );
      },
      collapse: () => {
        log("ignored embedded terminal collapse message", {
          id: String(message.id),
        });
      },
      collapseAll: () => {
        log("ignored embedded terminal collapse all message");
      },
    };
  }
}
