# 04 — Worktree Health & Cleanup

**Status:** Proposed · **Priority:** Later

## Goal

Help users decide which old worktrees need attention and which can be removed safely, without guessing whether a checkout still contains local work.

## First release

- Show **Dirty**, **Locked**, and **Prunable** indicators. Reuse Git's existing lock and prune metadata. Count staged, unstaged, and untracked changes as dirty; report an unavailable check as **Unknown**, not **Clean**.
- Preview one worktree at a time: show the branch or detached HEAD, path, and current status. Distinguish deleting a checkout from pruning Git metadata for a missing checkout.
- Require explicit confirmation for removal, use Git's normal protections, and keep branches intact. No force removal, batch removal, or automatic cleanup in the first release.

## Implementation outline

1. Extend the model and `src/worktreeView.ts` to surface existing `locked` and `prunable` metadata. Load dirty status asynchronously on demand or when the user opens the cleanup view; cap concurrent Git calls and do not poll while rendering the terminal.
2. In `src/extensionWorkspaceCommands.ts`, build the preview around the existing removal command. Recheck eligibility before executing Git, leave terminals and UI state intact if removal fails, and refresh only after success. Keep the existing repository-level prune action separate and clearly label its scope.
3. Never offer removal for a primary checkout, dirty or locked worktree, or unknown status. For a prunable entry, explain what Git reports and direct users to the separate prune action instead of offering directory deletion.

## Acceptance checks

- Deterministic fixtures cover clean, staged, unstaged, untracked, locked, and missing worktrees, plus a failed status check.
- A worktree that becomes dirty after the preview is rejected by the final check or Git. A failed or cancelled removal does not close an embedded terminal or report success.
- Successful removal refreshes the worktree list and leaves the branch intact.

**Later:** Consider ahead/behind and merged-branch indicators, but do not use a missing or outdated remote status as proof that removal is safe.
