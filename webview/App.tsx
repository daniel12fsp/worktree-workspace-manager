import { useState, useCallback, useMemo, useRef } from "react";
import { useVsCode } from "./hooks/useVsCode";
import { useTerminal } from "./hooks/useTerminal";
import { useTerminalPaneResize } from "./hooks/useTerminalPaneResize";
import type { RepoData, TerminalsLayoutOrder } from "./types";
import { AppLayout } from "./components/AppLayout";
import { Welcome } from "./components/Welcome";
import { useAppEffects } from "./hooks/useAppEffects";
import { webviewProfileMark } from "./performance";
import { createWorkspaceMessage } from "../src/workspaceMessages";

export interface AppState {
  repos: RepoData[];
  activeSessionId: string | undefined;
  activeOutput: string;
  hasWorkspace: boolean;
  home: string;
  loadingWorktrees: Set<string>;
  terminalsLayoutOrder?: TerminalsLayoutOrder;
  webviewRenderTelemetry?: "off" | "sampled" | "all";
  profileMarkers?: boolean;
}

interface Props {
  initialState: AppState;
}

export function App({ initialState }: Props) {
  const vscode = useVsCode();
  const [state, setState] = useState<AppState>(initialState);
  const collapsedReposRef = useRef(new Set<string>());
  const collapsedWorktreesRef = useRef(new Set<string>());
  const draggedSessionIdRef = useRef<string | undefined>(undefined);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [, forceRender] = useState(0);
  const renderTelemetryCountRef = useRef(0);
  const renderStartedAt = performance.now();
  webviewProfileMark(state.profileMarkers, "App.render.start");

  const handleTerminalData = useCallback(
    (id: string, data: string | ArrayBuffer) => {
      vscode.postMessage({ type: "input", id, data });
    },
    [vscode],
  );

  const handleTerminalFocus = useCallback(
    (id: string) => {
      vscode.postMessage({ type: "terminalFocused", id });
    },
    [vscode],
  );

  const handleTerminalResize = useCallback(
    (id: string, cols: number, rows: number) => {
      vscode.postMessage({ type: "resize", id, cols, rows });
    },
    [vscode],
  );

  const handleTerminalSnapshot = useCallback(
    (id: string, data: string, outputOffset: number) => {
      vscode.postMessage({ type: "terminalSnapshot", id, data, outputOffset });
    },
    [vscode],
  );

  const sendTerminalInput = useCallback(
    (data: string) => {
      if (!state.activeSessionId) return;
      vscode.postMessage({
        type: "input",
        id: state.activeSessionId,
        data,
      });
    },
    [state.activeSessionId, vscode],
  );

  const handleSelectAdjacent = useCallback(
    (direction: -1 | 1) => {
      vscode.postMessage({
        type:
          direction === -1 ? "selectPreviousTerminal" : "selectNextTerminal",
      });
    },
    [vscode],
  );

  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const terminalSessionIds = useMemo(
    () =>
      state.repos.flatMap((repo) =>
        repo.worktrees.flatMap((worktree) =>
          worktree.sessions.map((session) => session.id),
        ),
      ),
    [state.repos],
  );
  const terminalApi = useTerminal(
    terminalContainerRef,
    terminalSessionIds,
    state.activeSessionId,
    {
      onData: handleTerminalData,
      onFocus: handleTerminalFocus,
      onResize: handleTerminalResize,
      onSelectAdjacent: handleSelectAdjacent,
      onSnapshot: handleTerminalSnapshot,
    },
  );

  const handleSelect = useCallback(
    (id: string) => {
      vscode.postMessage({ type: "select", id });
      setState((prev) => ({ ...prev, activeSessionId: id }));
      requestAnimationFrame(() => {
        terminalApi.focus();
      });
    },
    [vscode, terminalApi],
  );

  const handleReorder = useCallback(
    (draggedId: string, targetId: string) => {
      vscode.postMessage({ type: "reorderSession", draggedId, targetId });
    },
    [vscode],
  );

  const handleDragStartSession = useCallback((id: string) => {
    draggedSessionIdRef.current = id;
  }, []);

  const getDraggedSessionId = useCallback(
    () => draggedSessionIdRef.current,
    [],
  );

  const clearDraggedSession = useCallback(() => {
    draggedSessionIdRef.current = undefined;
  }, []);

  const handleCreateTerminal = useCallback(
    (repoLabel: string, path: string) => {
      collapsedWorktreesRef.current.delete(`${repoLabel}:${path}`);
      forceRender((n) => n + 1);
      vscode.postMessage({ type: "create", path });
      requestAnimationFrame(() => {
        terminalApi.focus();
      });
    },
    [vscode, terminalApi],
  );

  const { terminalPanePercent, handleResizeMouseDown } = useTerminalPaneResize(
    splitContainerRef,
    state.terminalsLayoutOrder,
    terminalApi.resize,
  );

  const handleSetExplorerWorktree = useCallback(
    (path: string) => {
      setState((prev) => {
        const next = new Set(prev.loadingWorktrees);
        next.add(path);
        return { ...prev, loadingWorktrees: next };
      });
      vscode.postMessage({ type: "setExplorerWorktree", path });
    },
    [vscode],
  );

  const toggleRepo = useCallback(
    (label: string) => {
      const collapsed = collapsedReposRef.current;
      if (collapsed.has(label)) {
        collapsed.delete(label);
        for (const repo of state.repos) {
          if (repo.label === label) {
            for (const wt of repo.worktrees) {
              collapsedWorktreesRef.current.delete(`${label}:${wt.path}`);
            }
          }
        }
      } else {
        collapsed.add(label);
        for (const repo of state.repos) {
          if (repo.label === label) {
            for (const wt of repo.worktrees) {
              collapsedWorktreesRef.current.add(`${label}:${wt.path}`);
            }
          }
        }
      }
      forceRender((n) => n + 1);
    },
    [state.repos],
  );

  const toggleWorktree = useCallback((repoLabel: string, path: string) => {
    const key = `${repoLabel}:${path}`;
    const collapsed = collapsedWorktreesRef.current;
    if (collapsed.has(key)) {
      collapsed.delete(key);
    } else {
      collapsed.add(key);
    }
    forceRender((n) => n + 1);
  }, []);

  useAppEffects({
    state,
    setState,
    terminalApi,
    vscode,
    renderTelemetryCountRef,
    renderStartedAt,
    sendTerminalInput,
  });

  if (!state.hasWorkspace) {
    return (
      <div className="root">
        <Welcome message={createWorkspaceMessage} showCreateWorkspace />
      </div>
    );
  }

  if (!state.repos.length) {
    return (
      <div className="root">
        <Welcome message="No bare repository workspace folders yet." />
      </div>
    );
  }

  return (
    <AppLayout
      state={state}
      terminalPanePercent={terminalPanePercent}
      splitContainerRef={splitContainerRef}
      terminalContainerRef={terminalContainerRef}
      terminalApi={terminalApi}
      handleResizeMouseDown={handleResizeMouseDown}
      treeProps={{
        collapsedRepos: collapsedReposRef.current,
        collapsedWorktrees: collapsedWorktreesRef.current,
        onToggleRepo: toggleRepo,
        onToggleWorktree: toggleWorktree,
        onCreateTerminal: handleCreateTerminal,
        onSetExplorerWorktree: handleSetExplorerWorktree,
        onSelect: handleSelect,
        onReorder: handleReorder,
        onDragStartSession: handleDragStartSession,
        getDraggedSessionId,
        clearDraggedSession,
      }}
    />
  );
}
