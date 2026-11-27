import * as vscode from "vscode";
import type { EmbeddedTerminalViewProvider } from "./embeddedTerminalView";
import {
  closeRepoTerminals,
  killWorktreeTerminals,
  openTerminalHere,
} from "./extensionCommands";
import type { BareRepository, Worktree } from "./model";

export function registerTerminalCommands(
  terminalProvider: EmbeddedTerminalViewProvider,
  getSelectedRepo: () => BareRepository | undefined,
  getSelectedWorktree: () => Worktree | undefined,
): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(
      "worktreeManager.openTerminalHere",
      async (node?: { worktree?: Worktree }) =>
        openTerminalHere(
          node?.worktree ?? getSelectedWorktree(),
          terminalProvider,
        ),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.openTerminalForPath",
      async (fsPath: string) => terminalProvider.openTerminalForPath(fsPath),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.focusEmbeddedTerminal",
      async () => terminalProvider.focusTerminal(),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.selectPreviousEmbeddedTerminal",
      async () => terminalProvider.selectPreviousTerminal(),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.selectNextEmbeddedTerminal",
      async () => terminalProvider.selectNextTerminal(),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.openNativeTerminalForPath",
      async (fsPath: string) =>
        terminalProvider.openNativeTerminalForPath(fsPath),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.closeRepoTerminals",
      async (node?: { repo?: BareRepository }) =>
        closeRepoTerminals(node?.repo ?? getSelectedRepo(), terminalProvider),
    ),
    vscode.commands.registerCommand(
      "worktreeManager.killWorktreeTerminals",
      async (node?: { worktree?: Worktree }) =>
        killWorktreeTerminals(
          node?.worktree ?? getSelectedWorktree(),
          terminalProvider,
        ),
    ),
  ];
}
