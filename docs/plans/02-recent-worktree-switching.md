# 02 — Switch to Recent Worktree

**Status:** Proposed · **Priority:** Next candidate

## Goal

Make it easy to resume work after reviewing a PR or fixing a bug on another branch. Keep the interaction keyboard-first and reuse the existing focus behavior rather than introducing another way to change workspace visibility.

## First release

- Add **Switch to Recent Worktree…**, a Quick Pick ordered by last successful focus. Show branch, repository, and path so similarly named worktrees are easy to distinguish. Include worktrees that have not yet been selected after recent entries.
- Remember the last active file editor in each worktree and the selected embedded terminal if that session is still alive. Restore the file when available and reselect the live terminal without taking keyboard focus from the editor.
- Limit the first release to workspaces where the existing focus command is supported. Skip missing files and expired sessions; do not restart shells or reconstruct terminal state.

## Implementation outline

1. Register the picker alongside the worktree commands in `src/extension.ts` and `package.json`. Route selection through the same focus flow as `checkWorktree` in `src/extensionCommands.ts`.
2. Capture the outgoing file and terminal selection before focus changes close editors. Keep a bounded, workspace-local history keyed by worktree path and validate entries against the current Git-backed list. Keep live terminal references in memory only.
3. Restore context only after a successful switch. Keep any default shortcut out of the first release until conflicts with VS Code bindings have been checked.

## Acceptance checks

- Switching from A to B and back to A reopens A's last file and reselects A's live session without typing into it. Typing still works when the user explicitly returns to the embedded terminal.
- Cancelled and failed switches leave history unchanged. Removed worktrees, missing files, and closed terminals are skipped safely.
- Typing into extension controls, VS Code editors, or other terminals does not reach the embedded terminal. Add a regression test for fallback terminal input after DOM focus loss.

**Later:** A one-key toggle to the previous worktree if users routinely switch between the same two branches.
