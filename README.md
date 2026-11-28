<div align="center">

# 🌳 Worktree Workspace Manager

**A simple VS Code control center for git worktrees.**

Focus one branch, keep terminals organized, and manage worktrees for bare and regular Git repositories without leaving your workspace.

![Worktree Workspace Manager in action](assets/action.gif)

</div>

---

## Why use it?

Git worktrees are great for working on multiple branches at once, but VS Code can get noisy fast. Worktree Workspace Manager keeps that workflow clean:

- **See every worktree** in one tree view, grouped by repository.
- **Focus a branch in one click** by hiding other worktrees and closing unrelated editors.
- **Group terminals by worktree** so shells stay attached to the branch they belong to.
- **Open scoped terminals** directly from a worktree.
- **Create, remove, fetch, and prune** worktrees from VS Code.
- **Color-code worktrees** automatically, with quick manual overrides.
- **Detect Git repositories from workspace folders** instead of hand-editing workspace settings.

The extension also supports the common bare-repo layout:

```text
my-project/
  .bare/      # git metadata
  .git        # points git to .bare
  main/       # worktree
  feature-x/  # worktree
  bugfix-y/   # worktree
```

---

## Quick start

Requirements: VS Code 1.90+ and `git` on your `PATH`.

1. Open a `.code-workspace` workspace. In an empty VS Code window, choose **Create & Open Workspace** in the bottom-right startup notification or the **Terminals by Worktree** view, select your project folder, and save the workspace file. VS Code opens it in the current window.
2. Open the Command Palette and run **Worktree Manager: Show Menu**.
3. Choose **Add Existing Git Repository…** to add a local checkout or bare repository without changing it. For a remote, choose **Clone Git Repository…** and follow the generated setup instructions.
4. Use **Add Worktree…**. In **Terminals by Worktree**, right-click a worktree and choose **Select Worktree** to focus it in Explorer. Switching terminal sessions does not change Explorer visibility.

After switching branches outside the extension, right-click the worktree row in **Worktree** or **Terminals by Worktree** and choose **Refresh Branch Info**. This updates the displayed branch from local Git state; it does not fetch or pull. When a branch change is detected, the Explorer label of the selected regular worktree also follows the branch, except for the first workspace folder.

You can also add a regular checkout, linked worktree, project folder containing `.bare`, or direct bare repo (such as `my-project.git`) as a VS Code workspace folder.

### Explorer focus for regular worktrees

In a saved `.code-workspace`, Explorer focus hides nested checkouts using scoped excludes and switches worktrees opened as workspace roots without deleting files. Hidden checkouts remain in **Terminals by Worktree**, with their terminals still running. When you select a regular Git worktree opened as an Explorer root, its folder label shows the project and branch, for example `main (feature/login)`. The first workspace folder is left untouched. For root switching, put a stable folder outside the worktrees first in the workspace (for example, a containing folder or a separate workspace folder). VS Code can restart the extension host when the first root changes, so the extension won't replace it during a switch.

### Optional: create a bare copy

Regular repositories do not need conversion. If you prefer a bare layout, choose **Create Bare Copy…** from a regular repository's context menu. The command also appears in the Command Palette when the workspace contains a regular repository and lists only regular repositories. The extension creates a verified copy in a new folder, including local branches, tags, and a checkout of the current branch. Once verified, the copy is added to Explorer alongside the original and VS Code reloads. Finish any commands in embedded terminals before continuing: the reload closes those sessions. The original is not modified, and the copy does not configure a remote or push.

Use a clean checkout on a committed branch. Push the branch to a trusted remote or verify an independent backup before proceeding. The bare copy does not carry over untracked or ignored files, local Git configuration, or checked-out submodule files. Keep the original until you've verified the new workspace.

---

## Main commands

| Command                          | Purpose                                             |
| -------------------------------- | --------------------------------------------------- |
| **Clone Git Repository…**        | Create the bare-repo worktree layout from a remote. |
| **Add Existing Git Repository…** | Add a local checkout or bare repository.             |
| **Create Bare Copy…**            | Copy a regular checkout into a separate bare layout. |
| **Add Worktree…**                | Create a branch worktree.                           |
| **Select Worktree**              | Focus one worktree in its repository and hide its siblings. |
| **Open Terminal Here**           | Start a terminal scoped to that worktree.           |
| **Change Worktree Color…**       | Customize a worktree color.                         |
| **Remove Worktree**              | Run `git worktree remove`.                          |
| **Fetch / Prune Stale**          | Keep repository metadata current.                   |

## Terminal keyboard shortcuts

| Action | Linux / Windows | macOS |
| --- | --- | --- |
| Focus active embedded terminal | `Ctrl+Alt+Shift+T` | `Cmd+Option+Shift+T` |
| Select terminal above | `Ctrl+Alt+Shift+Up` | `Cmd+Option+Shift+Up` |
| Select terminal below | `Ctrl+Alt+Shift+Down` | `Cmd+Option+Shift+Down` |

Terminal selection follows the visible order and wraps at either end. These are
VS Code default keybindings rather than hard-coded listeners. Change or remove
them with **Preferences: Open Keyboard Shortcuts** or in `keybindings.json`.

Embedded terminals are not restored after the extension or VS Code stops. On
shutdown, running foreground commands are interrupted and their shells receive
a hangup signal. Detached commands such as `nohup` jobs may continue running.

### Validating terminal scrollback

Run the fixed clear-screen redraw fixture inside an embedded terminal:

```bash
npm run stress:terminal-scrollback
```

After screen 12 appears, scroll upward. Screens 1 through 11 should remain in
the terminal history even though each update clears and redraws the viewport.

---

## Settings

| Setting                                | Description                                           |
| -------------------------------------- | ----------------------------------------------------- |
| `worktreeManager.terminalShell`        | Optional shell path for extension terminals.          |
| `worktreeManager.terminalsLayoutOrder` | Order of terminal and selector in the terminal panel. |
| `worktreeManager.webviewRenderTelemetry` | Optional sampled/all webview render duration logs.  |
| `worktreeManager.profileMarkers`       | Enable performance marks/measures for hot paths.      |
| `worktreeManager.colors`               | Auto-managed worktree colors, editable from the UI.   |

---

## Profiling performance

1. Enable markers in VS Code settings:

   ```json
   "worktreeManager.profileMarkers": true,
   "worktreeManager.webviewRenderTelemetry": "sampled"
   ```

   You can also launch VS Code with `WTWM_PROFILE=1` to enable extension-host markers.
2. Run **Developer: Show Logs...** and open **Extension Host** or the **Terminals by Worktree** output channel. Look for `profile measure` entries such as `wtwm:terminal.renderSessions` and `wtwm:model.listAllWorktrees`.
3. For UI/render details, run **Developer: Open Webview Developer Tools**, select the Terminals by Worktree webview, use the Performance tab, and record while refreshing/selecting worktrees. Marks are named `wtwm.webview:*`.
4. Keep profiling off for normal use; markers are gated to avoid adding overhead during regular terminal output.

---

## Notes

- Focus mode requires a VS Code workspace, not just an open folder. If you opened a folder, choose **File → Save Workspace As…**. Each bare repository starts with one selected worktree if it has an available checkout. Selections are saved in the workspace file and restored on startup. Switching worktrees in one repository leaves the other repositories’ selections in place. VS Code’s first workspace folder stays open even if it is not selected. For worktrees nested under an open workspace folder, focus mode writes one relative `files.exclude` and `search.exclude` rule per hidden worktree to that folder’s `.vscode/settings.json`. The next focus change replaces recognized legacy workspace-level rules.
- Use **Worktree Manager: Reset Worktree Excludes** from the Command Palette or **Reset Worktree Excludes…** from the Worktree Manager menu to clear focus exclusions and the saved selection without changing workspace folders or unrelated exclusions.
- Git remains the source of truth; the extension does not maintain a separate worktree database.
- A single-folder window supports discovery and terminals; use a saved workspace to focus worktrees in Explorer.

## Test the extension locally

Open this repository folder in VS Code, run `npm ci`, then press **F5** with **Run Worktree Manager Extension** selected. VS Code builds the extension and opens a local fixture workspace in an Extension Development Host. No external repositories are needed.

Fixtures are generated under `.vscode/.dev-fixtures/`. Open `README.md` at either project root for quick-start commands and links:

- `be-project`: a bare repository with `be-1` and `be-2` worktrees. Run `node server.js` from either worktree and open `http://127.0.0.1:3000/`. Set `PORT=3001` for the second server if you want to run both at once.
- `fe-project`: a bare repository with `fe-1` and `fe-2` worktrees. Open `index.html` from either worktree in a browser; no server is needed.
- `main`: a standalone Git checkout on the `main` branch, with no bare repository.
- `test`: an empty folder with no Git metadata.

To run the unit tests from VS Code, choose **Tasks: Run Test Task**. To reset the fixtures or switch from an older fixture layout, close the Development Host and move `.vscode/.dev-fixtures/` and `.vscode/.worktree-manager-dev.code-workspace` aside (or delete them if you do not need any local changes), then press **F5** again.

### Validate regular and bare worktrees in the same workspace

In **Run and Debug**, select **Run Worktree Manager Extension (Mixed Worktrees)** and press **F5**. This opens a separate workspace with two regular checkouts, two bare worktrees, and a stable first Explorer folder. Open **Validation Guide (keep first) → README.md** for the checklist: switch Explorer roots, reconnect to a hidden checkout's existing terminal session, and optionally create a verified bare copy.

The launch preserves your fixture edits. To start over, close the Development Host and move `.vscode/.dev-fixtures/mixed-worktrees/` aside before pressing **F5** again.

### Open a fixture folder in Explorer

Close any existing Extension Development Host. Select **Run Worktree Manager Extension (Fixture Folder)** in **Run and Debug** and press **F5**. The host opens `.vscode/.dev-fixtures/be-project/` as its Explorer root, not as a standalone file or a `.code-workspace` file. Edits stay in the generated fixture.

### Test startup without a workspace

1. Close any existing Extension Development Host. In **Run and Debug**, select **Run Worktree Manager Extension (No Workspace)** and press **F5**. This separate configuration opens the generated `.vscode/.dev-fixtures/be-project/README.md` as a standalone file, with no folder or workspace open.
2. Check that the bottom-right notification explains why Worktree Focus needs a workspace. It should offer **Create & Open Workspace** and **Not Now** without blocking the editor. Select **Not Now** or dismiss it with **×**, then open **Terminals by Worktree** and confirm that **Create & Open Workspace** is still available.
3. Select **Create & Open Workspace**, pick `.vscode/.dev-fixtures/be-project`, and save a new `.code-workspace` file inside `.vscode/.dev-fixtures/` so it stays out of Git. The same window should open the new workspace without showing the startup notification again. If that filename already exists, choose **Open Existing Workspace** or **Choose Another Name**; the existing file is never overwritten.

### Reproduce the missing command name on Linux

1. Install zsh if `/bin/zsh` is missing (on Debian or Ubuntu, `sudo apt install zsh`).
2. In **Run and Debug**, select **Run Worktree Manager Extension (zsh Repro)** and press **F5**. This sets `SHELL=/bin/zsh` for the Extension Development Host without changing your login shell. If your VS Code settings override the shell, set `worktreeManager.terminalShell` to `/bin/zsh` in the development workspace.
3. Open a **Worktree Manager embedded terminal** (not VS Code’s integrated terminal) and run `sleep 5`. The terminal’s status should show `sleep` while the command is running. If it stays `idle`, the bug is reproduced.

## Feature plans

See the [feature plans](docs/plans/README.md) for proposed improvements and their suggested order.

## License

MIT
