# 01 — Regular-clone discovery

**Status:** Proposed · **Priority:** First

## Goal

Let developers use the extension from a normal Git clone or one of its linked worktrees, without converting the repo or creating a `.code-workspace` file just to try it.

## First release

- Discover Git repositories from open local workspace folders. If the user opens a linked checkout directly, show the same worktree group as when they open the primary checkout.
- List the primary checkout and its linked worktrees in the existing Worktree view. Offer **Open in New Window** and **Open Terminal Here** for usable paths.
- Keep existing bare-repo actions and focus mode working as they do today. If focus mode is unavailable, explain why rather than hiding the entire view or asking users to convert the repository.

## Implementation outline

1. In `src/model.ts`, use Git's common directory to identify and deduplicate repositories, including linked checkouts. Distinguish regular and bare repositories in the model so bare-only actions are not enabled accidentally.
2. Reuse the Git-backed worktree listing and refresh paths. Use `src/worktreeView.ts`, `src/extensionCommands.ts`, and `package.json` to separate discovery and scoped terminal access from workspace-file-dependent commands.
3. Update the README quick start and the view's empty state. Document what users can do immediately and what still needs the existing workspace setup.

## Acceptance checks

- Opening a normal clone, opening only a linked checkout, and opening both as workspace folders all show the correct worktrees, with no duplicate repo groups.
- A worktree outside the open folder can be opened in a new window or used as the terminal working directory. Missing paths cannot be opened and produce a useful message.
- An empty or non-Git folder does not produce a warning on normal activation, and both supported bare-repo layouts still work.
- Listing or opening a regular worktree does not rewrite Git configuration, move files, or edit workspace settings.

**Later:** Guided setup for users who want focus mode; expanding regular-clone support to create, fetch, or remove worktrees.
