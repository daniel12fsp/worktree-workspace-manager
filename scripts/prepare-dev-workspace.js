const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const vscodeDir = path.resolve(__dirname, "../.vscode");
const fixtures = path.join(vscodeDir, ".dev-fixtures");
const fixtureIdentity = {
  ...process.env,
  GIT_AUTHOR_NAME: "Worktree Manager Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Worktree Manager Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

function git(args, input) {
  return execFileSync("git", args, {
    input,
    encoding: "utf8",
    env: fixtureIdentity,
    stdio: ["pipe", "pipe", "inherit"],
  }).trim();
}

function prepareRepository(project, prefix) {
  const repo = path.join(fixtures, `${project}.git`);
  const gitDir = path.join(repo, ".bare");
  if (fs.existsSync(gitDir)) return;
  if (fs.existsSync(repo)) {
    console.warn(
      `Keeping existing fixture at ${repo}. Move it aside and relaunch to recreate it with a hidden .bare directory.`,
    );
    return;
  }

  try {
    git(["init", "--bare", "--template=", "--initial-branch=main", gitDir]);
    const inRepo = (args, input) =>
      git([`--git-dir=${gitDir}`, ...args], input);
    const tree = inRepo(["mktree"], "");
    const commit = inRepo([
      "-c",
      "commit.gpgSign=false",
      "commit-tree",
      tree,
      "-m",
      "Initial fixture commit",
    ]);
    inRepo(["update-ref", "refs/heads/main", commit]);
    for (const branch of [`${prefix}-1`, `${prefix}-2`]) {
      inRepo([
        "worktree",
        "add",
        "-b",
        branch,
        path.join(repo, branch),
        "main",
      ]);
    }
  } catch (error) {
    fs.rmSync(repo, { recursive: true, force: true });
    throw error;
  }
}

fs.mkdirSync(path.join(fixtures, "test"), { recursive: true });
prepareRepository("fe-project", "fe");
prepareRepository("be-project", "be");

// The extension can update the workspace file. Keep that state out of Git.
const workspace = path.join(vscodeDir, ".worktree-manager-dev.code-workspace");
if (!fs.existsSync(workspace)) {
  fs.copyFileSync(
    path.join(vscodeDir, "worktree-manager-dev.code-workspace"),
    workspace,
  );
}
