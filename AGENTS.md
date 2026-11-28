## Agent Rules

- Keep tests deterministic.
- Performance target: 60 FPS, <=16.67 ms/frame; UI work <=1–2 ms and avoid per-frame work unless needed.
- All commands must exit 0.
- Support Mac os and Linux.
- Preserve keyboard input everywhere: typing must work in the embedded terminal, including after it loses DOM focus, without stealing keystrokes from extension inputs or other VS Code editors and terminals. A prior regression dropped embedded-terminal input after focus changes, so keyboard/focus changes require regression tests for both terminal fallback input and editable-control isolation.
- Do not interpret, repair, or recreate terminal state yourself when xterm.js already owns that state.

## Verification

- Before finishing, run `node verify.js --config verify.config.json`.
- It covers format, typecheck, tests, coverage, and compile.
- Pass requires exit 0 and every `STEP ... status=0`.
- On failure, use printed logs/error excerpts and `duration_ms`; fix and rerun.
- Commit exception: skip rerun only if verify already passed and files are unchanged since.

## Test the extension locally

Open this repository folder in VS Code, run `npm ci`, then press **F5** with **Run Worktree Manager Extension** selected. VS Code builds the extension and opens a local fixture workspace in an Extension Development Host. No external repositories are needed. To run the unit tests from VS Code, choose **Tasks: Run Test Task**.

Fixtures are generated under `.vscode/.dev-fixtures/`:

- `be-project`: a bare repository with `be-1` and `be-2` worktrees. Run `node server.js` from either worktree and open `http://127.0.0.1:3000/`. Set `PORT=3001` for the second server to run both at once.
- `fe-project`: a bare repository with `fe-1` and `fe-2` worktrees. Open `index.html` from either worktree in a browser; no server is needed.
- `main`: a regular Git checkout on the `main` branch.
- `test`: an empty folder with no Git metadata in a fresh fixture workspace.

To reset the fixtures, close the Development Host and move `.vscode/.dev-fixtures/` and `.vscode/.worktree-manager-dev.code-workspace` aside, then press **F5** again.

### Validate regular and bare worktrees together

Launch **Run Worktree Manager Extension (Mixed Worktrees)**. It opens two regular checkouts, two bare worktrees, and a stable first Explorer folder. Follow **Validation Guide (keep first) → README.md** to switch Explorer roots, reconnect to a hidden checkout's terminal, and optionally create a verified bare copy.

The launch preserves fixture edits. To start over, close the Development Host and move `.vscode/.dev-fixtures/mixed-worktrees/` aside before relaunching.

### Validate single-folder and no-workspace startup

- **Run Worktree Manager Extension (Fixture Folder)** opens `.vscode/.dev-fixtures/be-project/` as a single Explorer root, without a `.code-workspace` file. Check that discovery and terminals work and that Explorer focus requires a workspace.
- **Run Worktree Manager Extension (No Workspace)** opens the fixture’s `README.md` as a standalone file. Check that the non-blocking startup notification offers **Create & Open Workspace** and **Not Now**, and that **Terminals by Worktree** still offers workspace creation after dismissing it.
- From the no-workspace launch, choose **Create & Open Workspace**, pick `.vscode/.dev-fixtures/be-project`, and save a `.code-workspace` file under `.vscode/.dev-fixtures/` to keep it out of Git. Verify that the workspace opens in the same window and the startup notification does not return. If the filename already exists, verify that **Open Existing Workspace** and **Choose Another Name** are offered and the existing file is not overwritten.

### Validate terminal scrollback

Run `npm run stress:terminal-scrollback` inside an embedded terminal from this repository. After screen 12 appears, scroll upward. Screens 1 through 11 should remain in terminal history even though each update clears and redraws the viewport.

### Reproduce the missing command name on Linux

1. Make sure zsh is installed at `/bin/zsh`.
2. Launch **Run Worktree Manager Extension (zsh Repro)**. It sets `SHELL=/bin/zsh` for the Development Host without changing the login shell. If a user setting overrides it, set `worktreeManager.terminalShell` to `/bin/zsh` in the development workspace.
3. In a Worktree Manager embedded terminal (not the VS Code integrated terminal), run `sleep 5`. The terminal status should show `sleep` while it runs. If it stays `idle`, the bug is reproduced.

## Profiling performance

1. Enable the `worktreeManager.profileMarkers` and `worktreeManager.webviewRenderTelemetry` settings:

   ```json
   {
     "worktreeManager.profileMarkers": true,
     "worktreeManager.webviewRenderTelemetry": "sampled"
   }
   ```

   Use `"all"` to log every webview render, or launch VS Code with `WTWM_PROFILE=1` to enable extension-host markers.
2. Run **Developer: Show Logs…** and check **Extension Host** or the **Terminals by Worktree** output channel for `profile measure` entries such as `wtwm:terminal.renderSessions` and `wtwm:model.listAllWorktrees`.
3. For UI/render details, open **Developer: Open Webview Developer Tools**, select the Terminals by Worktree webview, and record in the Performance tab while refreshing or selecting worktrees. Webview marks are named `wtwm.webview:*`.
4. Keep profiling off for normal use. See [performance notes](docs/PERFORMANCE.md) for more detail.

## Implementation notes and plans

- Git is the source of truth; the extension does not maintain a separate worktree database.
- For nested worktrees, focus writes relative `files.exclude` and `search.exclude` rules to the containing workspace folder’s `.vscode/settings.json`. The next focus change replaces recognized legacy workspace-level rules.
- See [feature plans](docs/plans/README.md) for proposed improvements and their suggested order.
