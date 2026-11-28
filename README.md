<div align="center">

# 🌳 Worktree Workspace Manager

**Switch worktrees in Explorer without losing your terminal sessions.**

Keep a feature, a hotfix, and a review checked out side by side. Worktree Workspace Manager organizes them in one VS Code workspace, whether you use regular Git clones, bare repositories, or both.

**For Explorer focus, [open or create a `.code-workspace`](#start-with-a-vs-code-workspace).**

![Worktree Workspace Manager in action](assets/action.gif)

</div>

---

## Start with a VS Code workspace

**Worktree Focus requires a VS Code workspace (`.code-workspace`).** Opening a project folder by itself lets you find worktrees and open terminals, but it does not let the extension switch which worktrees are shown in Explorer or save your focus selections.

- **Already have a workspace file?** Open it with **File → Open Workspace from File…**.
- **Already have a project folder open?** Choose **File → Save Workspace As…** and save a `.code-workspace` file.
- **Starting from an empty window?** Choose **Create & Open Workspace** in the startup notification or in **Terminals by Worktree**, pick a project folder, and save the workspace file.

You also need VS Code 1.90+ and Git on your `PATH`.

## Why use it?

- **Switch context, not windows.** Focus a frontend feature in Explorer while keeping your backend worktree selected. Worktrees are grouped by repository and color-coded so you can tell them apart at a glance.
- **Keep your shells where they belong.** Start terminals inside a checkout and find them under that worktree later. Hiding a checkout does not stop its embedded terminals while the extension is running. Switching terminals does not change Explorer focus.
- **Manage worktrees from VS Code.** Discover repositories from workspace folders, add or remove worktrees, and fetch or prune without leaving the editor.

## Quick start

1. Open or create a `.code-workspace` using the steps above.
2. Open the Command Palette and run **Worktree Manager: Show Menu**. Choose **Add Existing Git Repository…** for a local Git checkout or bare repository, or **Clone Git Repository…** to set up a bare layout from a remote. Repositories already in the workspace are discovered automatically.
3. Use **Add Worktree…** to check out another branch in its own folder. In **Terminals by Worktree**, right-click that worktree and choose **Select Worktree** to focus it in Explorer. Use the **+** button on its row to start a shell in that checkout.

## Regular and bare repositories

**Regular (non-bare) repository:** A normal `git clone` or `git init` has a checked-out project folder, usually with a `.git` directory. Keep using it as-is. The extension recognizes the main checkout and linked worktrees, even if you add a linked worktree instead of the main checkout. No conversion is required.

**Bare repository:** A bare repo stores Git history, branches, tags, and other Git data but has no checked-out files of its own. Add linked worktrees to get editable project files, one folder per checkout. The extension supports direct bare repos such as `my-project.git` and a layout where `.bare` and the checkouts live under one project folder:

```text
my-project/   # add this stable folder to your workspace
  .bare/      # Git repository data; no checked-out source here
  .git        # pointer to .bare in this layout
  main/       # checkout of main
  feature-x/  # checkout of feature-x
  bugfix-y/   # checkout of bugfix-y
```

**Why use the bare layout with this extension?** You can keep one stable Explorer root for the whole project. Each branch checkout is a sibling folder, including `main`, so the extension can hide inactive checkouts with scoped Explorer and Search exclusions instead of replacing the workspace root. The Git data stays out of the way and all checkouts still share the same repository. This is especially handy when you switch branches often or keep several repositories in one workspace.

### What happens when you select a worktree?

- **One selection per repository.** Each bare repository starts with one selected worktree if it has an available checkout. Selections are restored from the workspace file, and switching one repository leaves the others’ selections in place. Older settings with several selections in the same repository are reduced to one valid choice.
- **Explorer and Search follow your selection.** The extension hides nested siblings with workspace-folder exclusions or switches checkouts that are open as workspace roots. It does not delete checkout files. For regular repositories that need root switching, put a stable folder (such as a parent directory or a separate notes folder) first in the workspace. The extension leaves the first folder untouched because replacing it can restart the extension host and stop terminals.
- **Regular workspace folder names follow Git.** An open, selected regular worktree root shows the project and branch, for example `main (feature/login)`. The label updates when the extension detects a branch change, without moving or reselecting the folder. If you switched branches externally, right-click the worktree and choose **Refresh Branch Info** to read the current branch from local Git without fetching or pulling. The first workspace folder keeps its original name.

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
| **Refresh Branch Info**          | Read the current branch from local Git.             |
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

## Settings

| Setting                                | Description                                           |
| -------------------------------------- | ----------------------------------------------------- |
| `worktreeManager.terminalShell`        | Optional shell path for extension terminals.          |
| `worktreeManager.terminalsLayoutOrder` | Order of terminal and selector in the terminal panel. |
| `worktreeManager.colors`               | Auto-managed worktree colors, editable from the UI.   |

---

## Reset Explorer focus

Use **Worktree Manager: Reset Worktree Excludes** from the Command Palette to clear focus exclusions and saved selections without changing workspace folders or unrelated exclusions.

For local development, testing, and profiling, see [AGENTS.md](AGENTS.md).

## License

MIT
