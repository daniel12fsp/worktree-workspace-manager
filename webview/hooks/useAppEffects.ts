import React, { useMemo } from "react";
import type { AppState } from "../App";
import { webviewProfileMark } from "../performance";
import { startTerminalReplayProfile } from "./terminalReplayProfile";
import type { useTerminal } from "./useTerminal";
import type { useVsCode } from "./useVsCode";

interface WebviewMessage {
  type: string;
  id?: string;
  repos?: AppState["repos"];
  activeSessionId?: string;
  activeOutput?: string;
  hasWorkspace?: boolean;
  home?: string;
  terminalsLayoutOrder?: AppState["terminalsLayoutOrder"];
  webviewRenderTelemetry?: AppState["webviewRenderTelemetry"];
  profileMarkers?: boolean;
  data?: string;
  delta?: string;
  outputOffset?: number;
  sessionCount?: number;
  checkpointId?: number;
  path?: string;
}

interface AppEffectsOptions {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  terminalApi: ReturnType<typeof useTerminal>;
  vscode: ReturnType<typeof useVsCode>;
  renderTelemetryCountRef: React.RefObject<number>;
  renderStartedAt: number;
  sendTerminalInput: (data: string) => void;
}

export function useAppEffects(options: AppEffectsOptions): void {
  const {
    state,
    setState,
    terminalApi,
    vscode,
    renderTelemetryCountRef,
    renderStartedAt,
    sendTerminalInput,
  } = options;
  React.useEffect(() => {
    if (!state.activeSessionId) return;
    terminalApi.resize();
  }, [state.activeSessionId, terminalApi.resize]);

  React.useEffect(() => {
    if (!state.activeSessionId) return;
    const handleKeydown = (event: KeyboardEvent) => {
      // xterm listens on its own textarea, not on the surrounding terminal pane.
      // Leave xterm, extension inputs, and keys already handled by controls alone.
      if (
        event.defaultPrevented ||
        event.isComposing ||
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement)
      )
        return;
      const input = fallbackKeyboardInput(event);
      if (!input) return;
      event.preventDefault();
      sendTerminalInput(input);
      terminalApi.focus();
    };
    window.addEventListener("keydown", handleKeydown);
    return () => {
      window.removeEventListener("keydown", handleKeydown);
    };
  }, [sendTerminalInput, state.activeSessionId, terminalApi]);

  const replayProgress =
    React.useRef<ReturnType<typeof startTerminalReplayProfile>>(undefined);
  React.useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data as WebviewMessage;
      if (message.type === "focusTerminal") {
        terminalApi.focus();
      } else if (message.type === "state") {
        setState((previous) => stateFromMessage(previous, message));
      } else if (message.type === "replayProfileStart") {
        replayProgress.current = startTerminalReplayProfile(
          message.sessionCount ?? 0,
          vscode,
        );
      } else if (message.type === "profileCheckpoint") {
        vscode.postMessage({
          type: "profileCheckpointResult",
          checkpointId: message.checkpointId,
          ...terminalApi.profileCheckpoint(),
          repoRows: document.querySelectorAll("#list .repo").length,
          worktreeRows: document.querySelectorAll("#list .wt").length,
          terminalRows: document.querySelectorAll("#list .terminalLeaf").length,
        });
      } else if (message.type === "loadingDone") {
        setState((previous) => {
          const next = new Set(previous.loadingWorktrees);
          if (message.path) next.delete(message.path);
          return { ...previous, loadingWorktrees: next };
        });
      } else {
        handleTerminalOutputMessage(
          message,
          terminalApi,
          vscode,
          replayProgress.current,
        );
      }
    };
    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
    };
  }, [terminalApi, setState, vscode]);

  React.useEffect(() => {
    // The host can send state and replay immediately, so listen first.
    vscode.postMessage({ type: "ready" });
  }, [vscode]);

  const renderSummary = useMemo(
    () => ({
      repoCount: state.repos.length,
      worktreeCount: state.repos.reduce(
        (count, repo) => count + repo.worktrees.length,
        0,
      ),
      sessionCount: state.repos.reduce(
        (count, repo) =>
          count +
          repo.worktrees.reduce(
            (innerCount, worktree) => innerCount + worktree.sessions.length,
            0,
          ),
        0,
      ),
    }),
    [state.repos],
  );

  React.useEffect(() => {
    const mode = state.webviewRenderTelemetry ?? "off";
    if (mode === "off") return;
    renderTelemetryCountRef.current += 1;
    const renderCount = renderTelemetryCountRef.current;
    if (mode === "sampled" && renderCount !== 1 && renderCount % 20 !== 0)
      return;
    const durationMs = Number((performance.now() - renderStartedAt).toFixed(2));
    webviewProfileMark(state.profileMarkers, "App.render.commit");
    vscode.postMessage({
      type: "webviewRender",
      ...renderSummary,
      childNodeCount: 0,
      renderCount,
      sampled: mode === "sampled",
      durationMs,
    });
  }, [
    renderSummary,
    renderStartedAt,
    state.profileMarkers,
    state.webviewRenderTelemetry,
    vscode,
    renderTelemetryCountRef,
  ]);
}

function handleTerminalOutputMessage(
  message: WebviewMessage,
  terminalApi: AppEffectsOptions["terminalApi"],
  vscode: AppEffectsOptions["vscode"],
  profile?: ReturnType<typeof startTerminalReplayProfile>,
): void {
  const { id, outputOffset } = message;
  if (!id) return;
  switch (message.type) {
    case "replay": {
      const data = message.data ?? "";
      const delta = message.delta ?? "";
      terminalApi.replay(
        id,
        data,
        delta,
        outputOffset ?? data.length + delta.length,
        profile &&
          ((success) => {
            profile(id, success);
          }),
      );
      break;
    }
    case "output":
      terminalApi.write(id, message.data ?? "", outputOffset, () => {
        vscode.postMessage({ type: "outputRendered", id });
      });
      break;
    case "clear":
      terminalApi.clear(id);
      break;
  }
}

function stateFromMessage(
  previous: AppState,
  message: WebviewMessage,
): AppState {
  return {
    repos: message.repos ?? [],
    activeSessionId: message.activeSessionId,
    activeOutput: activeOutputForMessage(previous, message),
    hasWorkspace: Boolean(message.hasWorkspace),
    home: message.home ?? "",
    loadingWorktrees: previous.loadingWorktrees,
    terminalsLayoutOrder: layoutOrder(message.terminalsLayoutOrder),
    webviewRenderTelemetry: message.webviewRenderTelemetry,
    profileMarkers: Boolean(message.profileMarkers),
  };
}

function activeOutputForMessage(
  previous: AppState,
  message: WebviewMessage,
): string {
  if (previous.activeSessionId !== message.activeSessionId) return "";
  return message.activeOutput ?? "";
}

function layoutOrder(
  value: AppState["terminalsLayoutOrder"],
): NonNullable<AppState["terminalsLayoutOrder"]> {
  return value === "selectorFirst" ? "selectorFirst" : "terminalFirst";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select")) return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  const contentEditable = target.closest("[contenteditable]");
  return Boolean(
    contentEditable &&
    contentEditable.getAttribute("contenteditable")?.toLowerCase() !== "false",
  );
}

function fallbackKeyboardInput(event: KeyboardEvent): string | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  switch (event.key) {
    case "Enter":
      return "\r";
    case "Backspace":
      return "\x7f";
    case "Tab":
      return "\t";
    case "Escape":
      return "\x1b";
    default:
      return event.key.length === 1 ? event.key : undefined;
  }
}
