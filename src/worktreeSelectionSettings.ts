import { isDeepStrictEqual } from "node:util";
import * as vscode from "vscode";

export const selectionSetting = "worktreeManager.activeWorktreePaths";

// VS Code delivers folder and configuration changes independently. After a
// successful write, inspect() can still return the pre-switch configuration.
let pendingSelection:
  | {
      workspace: string;
      previous: unknown;
      next: string[] | undefined;
    }
  | undefined;

function readSelectionValue(): unknown {
  return vscode.workspace
    .getConfiguration(undefined, null)
    .inspect<unknown>(selectionSetting)?.workspaceValue;
}

function effectiveSelectionValue(value: unknown): unknown {
  const workspace = vscode.workspace.workspaceFile?.toString();
  if (
    pendingSelection &&
    pendingSelection.workspace === workspace &&
    isDeepStrictEqual(value, pendingSelection.previous)
  )
    return pendingSelection.next;
  pendingSelection = undefined;
  return value;
}

export function readSelection(): string[] | undefined {
  const value = effectiveSelectionValue(readSelectionValue());
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

export async function writeSelection(
  selected: ReadonlySet<string> | undefined,
): Promise<void> {
  const workspace = vscode.workspace.workspaceFile?.toString();
  if (!workspace) return;
  const previous = readSelectionValue();
  const next = selected ? [...selected].sort() : undefined;
  if (isDeepStrictEqual(effectiveSelectionValue(previous), next)) return;
  await vscode.workspace
    .getConfiguration(undefined, null)
    .update(selectionSetting, next, vscode.ConfigurationTarget.Workspace);
  pendingSelection = { workspace, previous, next };
  effectiveSelectionValue(readSelectionValue());
}
