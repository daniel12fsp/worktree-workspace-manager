import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it, vi } from "vitest";
import { shellActivityWrapper } from "../terminalShellWrapper";

vi.mock("../logger", () => ({ log: vi.fn(), logError: vi.fn() }));

const zsh = "/bin/zsh";

it.skipIf(!fs.existsSync(zsh))(
  "tracks commands with the default zsh profile and leaves ZDOTDIR unset",
  () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-zsh-test-"));
    const wrapper = shellActivityWrapper(zsh);
    try {
      fs.writeFileSync(
        path.join(home, ".zshrc"),
        'print -r -- "zdotdir:${ZDOTDIR-unset}"\n',
      );
      const result = spawnSync(wrapper.shell, ["-i", ...wrapper.args], {
        env: {
          HOME: home,
          TERM: "dumb",
          PATH: "/usr/bin:/bin",
          ...wrapper.env,
        },
        input: "print hello\nexit 0\n",
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("zdotdir:unset\n");
      expect(result.stdout).toContain(
        "\x1b]777;wtwm;start;print hello\x07hello\n\x1b]777;wtwm;idle\x07",
      );
    } finally {
      for (const dir of [home, ...wrapper.cleanupPaths]) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);

it.skipIf(!fs.existsSync(zsh))(
  "tracks commands in interactive zsh without replacing the user's login files or hooks",
  () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-zsh-test-"));
    const dotfiles = path.join(home, "dotfiles with spaces");
    const loginDotfiles = path.join(home, "login dotfiles");
    const wrapper = shellActivityWrapper(zsh, ["-l", "-i"], dotfiles);
    try {
      fs.mkdirSync(dotfiles);
      fs.mkdirSync(loginDotfiles);
      fs.writeFileSync(
        path.join(dotfiles, ".zshenv"),
        'print -r -- "env:$ZDOTDIR"\n',
      );
      fs.writeFileSync(
        path.join(dotfiles, ".zprofile"),
        'print -r -- "profile:$ZDOTDIR"\nexport ZDOTDIR="$HOME/login dotfiles"\n',
      );
      fs.writeFileSync(
        path.join(loginDotfiles, ".zshrc"),
        'print -r -- "rc:$ZDOTDIR"\nHISTFILE="$ZDOTDIR/my-history"\npreexec() { print -r -- "user hook: $1"; }\nprecmd() { return 0; }\n',
      );
      fs.writeFileSync(path.join(loginDotfiles, ".zlogin"), "print login\n");
      fs.writeFileSync(path.join(loginDotfiles, ".zlogout"), "print logout\n");
      const result = spawnSync(wrapper.shell, wrapper.args, {
        env: {
          HOME: home,
          TERM: "dumb",
          PATH: "/usr/bin:/bin",
          ...wrapper.env,
        },
        input: 'print -r -- "$HISTFILE"\ntrue\nfalse\nexit 0\n',
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.split("\n").slice(0, 4)).toEqual([
        `env:${dotfiles}`,
        `profile:${dotfiles}`,
        `rc:${loginDotfiles}`,
        "login",
      ]);
      expect(result.stdout).toContain(`${loginDotfiles}/my-history\n`);
      expect(result.stdout).toContain("user hook: true\n");
      expect(result.stdout).toContain(
        "\x1b]777;wtwm;start;true\x07\x1b]777;wtwm;idle\x07",
      );
      expect(result.stdout).toContain(
        "\x1b]777;wtwm;start;false\x07\x1b]777;wtwm;error;1;false\x07",
      );
      expect(result.stdout).toContain("logout\n");
    } finally {
      for (const dir of [home, ...wrapper.cleanupPaths]) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);
