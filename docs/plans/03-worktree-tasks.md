# 03 — Start Worktree Tasks

**Status:** Proposed · **Priority:** Next candidate

## Goal

Help users run familiar dev servers, watchers, and tests in the intended checkout, without copying commands across terminals or accidentally starting them in the wrong branch.

## First release

- Add **Run Task in Worktree…** to the worktree menu. Show only existing VS Code tasks that can be confidently associated with the selected worktree's workspace folder.
- Show the task name and worktree path before launch, then execute it via VS Code Tasks. Use VS Code's task terminal for the first release rather than injecting commands into the embedded terminal.
- If the worktree is not a workspace folder or has no eligible tasks, explain the limitation and offer **Open Terminal Here**. Do not silently run a task scoped to another checkout.

## Implementation outline

1. Prototype what `vscode.tasks.fetchTasks` and `vscode.tasks.executeTask` expose for multi-root workspaces. Start with folder-scoped tasks whose working directory can be verified; exclude ambiguous scopes or working directories rather than rewriting task definitions.
2. Register the action in `src/extension.ts` and `package.json`, reuse the existing worktree picker for Command Palette invocation, and apply VS Code Workspace Trust before launch.
3. Let VS Code own task execution, output, cancellation, and dependencies. Never launch tasks on discovery, activation, or worktree switches.

## Acceptance checks

- Given two worktree folders with the same task label, selecting either runs only that worktree's task in that checkout.
- Cancel, an untrusted workspace, a missing worktree, and an ambiguous task do not launch anything. Discovery and switching never launch tasks.
- The ordinary **Open Terminal Here** flow still works independently of tasks.

**Later:** Explicit launch presets for multiple tasks, if developers routinely start the same set together.
