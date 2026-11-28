# Feature plans

These are proposals, not shipped features. The goal is to make Worktree Workspace Manager easier to try on an existing project and useful enough to keep using after the first worktree switch.

| Plan (suggested order) | Goal |
| --- | --- |
| [01 — Regular-clone discovery](01-regular-clone-discovery.md) | Try worktree management without converting a repository |
| [02 — Switch to Recent Worktree](02-recent-worktree-switching.md) | Resume work quickly after an interruption |
| [03 — Start Worktree Tasks](03-worktree-tasks.md) | Run recurring dev tasks in the right checkout |
| [04 — Worktree Health & Cleanup](04-worktree-health-and-cleanup.md) | See what needs attention before removing anything |

## How to choose what ships next

1. Ship the smallest regular-clone flow: detect, list, open, and launch a scoped terminal. Keep the current bare-repo workflow intact.
2. Ask a few developers who already use worktrees to install the extension and open a worktree terminal from an existing clone without reading the README. Aim for under one minute; note where they get stuck.
3. Ask what they repeat most: switching between branches, starting dev commands, or cleaning up old worktrees. Prioritize the feature that addresses the most frequent pain. No telemetry is required for this first round.

For all plans: keep Git as the source of truth, support macOS and Linux, and keep background work off the terminal render path. For any terminal focus changes, test fallback typing after the embedded terminal loses DOM focus and isolation from editable controls and other VS Code editors and terminals. Leave terminal state with xterm.js. Before shipping a change, run `node verify.js --config verify.config.json` and require every step to pass.
