import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { log, logError } from "./logger";

interface ShellActivityWrapper {
  shell: string;
  args: string[];
  env: Record<string, string>;
  cleanupPaths: string[];
}

export function shellActivityWrapper(
  shell: string,
  profileArgs: readonly string[] = [],
  userZdotdir?: string,
): ShellActivityWrapper {
  const base: ShellActivityWrapper = {
    shell,
    args: [...profileArgs],
    env: {},
    cleanupPaths: [],
  };

  if (process.platform === "win32") {
    return base;
  }

  const shellName = path.basename(shell);
  try {
    // Don't inject hooks into command/script profiles or profiles that skip startup files.
    if (shellName === "zsh" && profileArgs.every(isZshStartupArg)) {
      return wrapZsh(base, userZdotdir);
    }

    if (shellName === "bash") {
      const bashDir = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-bash-"));
      const bashrcPath = path.join(bashDir, "bashrc");
      fs.writeFileSync(bashrcPath, bashActivityRc(), { mode: 0o600 });
      log("created bash activity wrapper", { shell, bashrcPath });
      return {
        ...base,
        args: [...profileArgs, "--rcfile", bashrcPath, "-i"],
        cleanupPaths: [bashDir],
      };
    }

    if (shellName === "fish") {
      const fishDir = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-fish-"));
      const fishInitPath = path.join(fishDir, "activity.fish");
      fs.writeFileSync(fishInitPath, fishActivityRc(), { mode: 0o600 });
      return {
        ...base,
        args: [
          ...profileArgs,
          "--init-command",
          `source ${fishQuote(fishInitPath)}`,
        ],
        cleanupPaths: [fishDir],
      };
    }
  } catch (error) {
    logError(
      "failed to create shell activity wrapper; terminal will run without activity tracking",
      { shell, error },
    );
  }

  return base;
}

function wrapZsh(
  base: ShellActivityWrapper,
  userZdotdir?: string,
): ShellActivityWrapper {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-zsh-"));
  try {
    for (const file of [".zshenv", ".zprofile", ".zshrc"] as const) {
      fs.writeFileSync(path.join(tempDir, file), zshStartupFile(file), {
        mode: 0o600,
      });
    }
  } catch (error) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (cleanupError) {
      logError("failed to clean incomplete zsh activity wrapper", {
        tempDir,
        cleanupError,
      });
    }
    throw error;
  }
  return {
    ...base,
    env: {
      ZDOTDIR: tempDir,
      WTWM_ZSH_USER_ZDOTDIR: userZdotdir ?? "",
      WTWM_ZSH_USER_ZDOTDIR_SET: userZdotdir === undefined ? "0" : "1",
    },
    cleanupPaths: [tempDir],
  };
}

function isZshStartupArg(arg: string): boolean {
  return arg === "--login" || arg === "--interactive" || /^-[il]+$/.test(arg);
}

function zshStartupFile(file: ".zshenv" | ".zprofile" | ".zshrc"): string {
  // Forward startup files at top level so user declarations keep their usual scope.
  // Restore ZDOTDIR before handing control to the user's .zshrc and login/logout files.
  const restore = String.raw`unset ZDOTDIR
if (( __wtwm_zdotdir_set )); then
  ZDOTDIR=$__wtwm_zdotdir_user
  if (( __wtwm_zdotdir_exported )); then
    export ZDOTDIR
  fi
fi
`;
  const source = `if [[ -r "\${ZDOTDIR-$HOME}/${file}" ]]; then
  builtin source "\${ZDOTDIR-$HOME}/${file}"
fi
`;
  const redirect = `if [[ -o interactive && -o rcs ]]; then
  __wtwm_zdotdir_user=\${ZDOTDIR-}
  __wtwm_zdotdir_set=\${+ZDOTDIR}
  __wtwm_zdotdir_exported=0
  if [[ \${(t)ZDOTDIR} == *-export* ]]; then
    __wtwm_zdotdir_exported=1
  fi
  ZDOTDIR=$__wtwm_zdotdir_bootstrap
  typeset +x ZDOTDIR
fi
`;
  if (file === ".zshenv") {
    return `__wtwm_zdotdir_bootstrap=$ZDOTDIR
__wtwm_zdotdir_user=$WTWM_ZSH_USER_ZDOTDIR
__wtwm_zdotdir_set=$WTWM_ZSH_USER_ZDOTDIR_SET
__wtwm_zdotdir_exported=1
unset WTWM_ZSH_USER_ZDOTDIR WTWM_ZSH_USER_ZDOTDIR_SET
${restore}${source}${redirect}`;
  }
  if (file === ".zprofile") return `${restore}${source}${redirect}`;

  // macOS /etc/zshrc can choose its default history path before we restore ZDOTDIR.
  return `${restore}if [[ "$HISTFILE" == "$__wtwm_zdotdir_bootstrap/.zsh_history" ]]; then
  HISTFILE="\${ZDOTDIR-$HOME}/.zsh_history"
fi
unset __wtwm_zdotdir_bootstrap __wtwm_zdotdir_user __wtwm_zdotdir_set __wtwm_zdotdir_exported
${source}${zshActivityHooks()}`;
}

function zshActivityHooks(): string {
  return String.raw`typeset -g __wtwm_zsh_last_command=''

function __wtwm_zsh_preexec() {
  __wtwm_zsh_last_command=${"${1:-$2}"}
  builtin printf '\033]777;wtwm;start;%s\a' "$__wtwm_zsh_last_command"
}

function __wtwm_zsh_precmd() {
  local exit_code=$?
  if [[ -n "$__wtwm_zsh_last_command" && "$exit_code" -ne 0 ]]; then
    builtin printf '\033]777;wtwm;error;%s;%s\a' "$exit_code" "$__wtwm_zsh_last_command"
  else
    builtin printf '\033]777;wtwm;idle\a'
  fi
  __wtwm_zsh_last_command=''
}

autoload -Uz add-zsh-hook
add-zsh-hook preexec __wtwm_zsh_preexec
add-zsh-hook precmd __wtwm_zsh_precmd
`;
}

export function bashActivityRc(): string {
  return `# Generated by Worktree Workspace Manager. Detects command running/idle state.
if [[ -r "$HOME/.bashrc" ]]; then
  source "$HOME/.bashrc"
elif [[ -r "$HOME/.bash_profile" ]]; then
  source "$HOME/.bash_profile"
fi

__wtwm_in_prompt=0

__wtwm_command_from_history() {
  local command="$(HISTTIMEFORMAT= history 1)"
  command="\${command#\${command%%[![:space:]]*}}"
  command="\${command#\${command%%[!0-9]*}}"
  command="\${command#\${command%%[![:space:]]*}}"
  printf '%s' "$command"
}

__wtwm_debug() {
  local command="$BASH_COMMAND"
  [[ "$__wtwm_in_prompt" == 1 ]] && return 0
  [[ -z "$command" || "$command" == __wtwm_* || "$command" == trap\\ * || "$command" == PROMPT_COMMAND=* ]] && return 0
  printf '\\033]777;wtwm;start;%s\\a' "$command"
}

__wtwm_prompt_start() {
  local exit_code="$?"
  local command=""
  local git_branch=""
  __wtwm_in_prompt=1
  if [[ "$exit_code" -ne 0 ]]; then
    command="$(__wtwm_command_from_history)"
    printf '\\033]777;wtwm;error;%s;%s\\a' "$exit_code" "$command"
  else
    printf '\\033]777;wtwm;idle\\a'
  fi
  git_branch="$(command git -C "$WTWM_WORKTREE_PATH" symbolic-ref --quiet --short HEAD 2>/dev/null)"
  printf '\\033]777;wtwm;branch;%s\\a' "$git_branch"
  return "$exit_code"
}

__wtwm_prompt_end() {
  __wtwm_in_prompt=0
}

# Do not clobber an existing DEBUG trap (for example ble.sh/bash-preexec), since
# replacing it can break interactive line editing and make the terminal appear
# unable to accept typing. When another DEBUG trap exists we still report idle
# and error state from PROMPT_COMMAND, but skip start markers.
if [[ -z "$(trap -p DEBUG)" ]]; then
  trap '__wtwm_debug' DEBUG
fi

# Mark prompt rendering so DEBUG does not report prompt commands as running.
# Preserve both string and array PROMPT_COMMAND forms used by modern bash setups.
# Keep setup guarded too so shell startup helpers do not appear as commands.
__wtwm_in_prompt=1
__wtwm_prompt_decl="$(declare -p PROMPT_COMMAND 2>/dev/null || true)"
if [[ "$__wtwm_prompt_decl" =~ ^declare[[:space:]]+-[^[:space:]]*[aA] ]]; then
  PROMPT_COMMAND=(__wtwm_prompt_start "\${PROMPT_COMMAND[@]}" __wtwm_prompt_end)
else
  PROMPT_COMMAND="__wtwm_prompt_start\${PROMPT_COMMAND:+;$PROMPT_COMMAND};__wtwm_prompt_end"
fi
unset __wtwm_prompt_decl
__wtwm_in_prompt=0
`;
}

export function fishActivityRc(): string {
  return String.raw`# Generated by Worktree Workspace Manager. Detects command running/idle state.
function __wtwm_preexec --on-event fish_preexec
  printf '\033]777;wtwm;start;%s\a' "$argv"
end

function __wtwm_postexec --on-event fish_postexec
  printf '\033]777;wtwm;idle\a'
end
`;
}

export function fishQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
