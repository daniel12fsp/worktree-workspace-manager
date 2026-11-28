const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const vscodeDir = path.resolve(__dirname, "../.vscode");
const fixtures = path.join(vscodeDir, ".dev-fixtures");
const seeds = path.join(__dirname, "dev-fixtures");
const fixtureIdentity = {
  ...process.env,
  GIT_AUTHOR_NAME: "Worktree Manager Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Worktree Manager Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

function git(args) {
  return execFileSync(
    "git",
    ["-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      encoding: "utf8",
      env: fixtureIdentity,
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();
}

function commitSeed(inRepo) {
  const tree = inRepo(["write-tree"]);
  const commit = inRepo(["commit-tree", tree, "-m", "Initial fixture commit"]);
  inRepo(["update-ref", "refs/heads/main", commit]);
}

function prepareBareRepository(project, prefix, base = fixtures) {
  const repo = path.join(base, project);
  const gitDir = path.join(repo, ".bare");
  const guide = path.join(repo, "README.md");
  const writeGuide = () => {
    if (!fs.existsSync(guide)) {
      fs.copyFileSync(
        path.join(seeds, `${project}.md`),
        guide,
        fs.constants.COPYFILE_EXCL,
      );
    }
  };
  if (fs.existsSync(gitDir)) {
    writeGuide();
    return;
  }
  if (fs.existsSync(repo)) {
    console.warn(
      `Keeping existing fixture at ${repo}. Move it aside and relaunch to recreate it with a hidden .bare directory.`,
    );
    return;
  }

  try {
    git(["init", "--bare", "--template=", "--initial-branch=main", gitDir]);
    const inRepo = (args) => git([`--git-dir=${gitDir}`, ...args]);
    const seed = path.join(seeds, project);
    git([
      "-C",
      seed,
      `--git-dir=${gitDir}`,
      "--work-tree=.",
      "add",
      "-f",
      "--",
      ".",
    ]);
    commitSeed(inRepo);
    fs.unlinkSync(path.join(gitDir, "index"));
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
    writeGuide();
  } catch (error) {
    fs.rmSync(repo, { recursive: true, force: true });
    throw error;
  }
}

function prepareMainRepository() {
  const repo = path.join(fixtures, "main");
  const gitDir = path.join(repo, ".git");
  if (fs.existsSync(repo)) {
    if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) {
      console.warn(
        `Keeping existing fixture at ${repo}. Move it aside and relaunch to create a standalone Git checkout.`,
      );
    }
    return;
  }

  try {
    initializeRegularRepository(repo);
  } catch (error) {
    fs.rmSync(repo, { recursive: true, force: true });
    throw error;
  }
}

function initializeRegularRepository(repo, seed = "main") {
  fs.cpSync(path.join(seeds, seed), repo, { recursive: true });
  const inRepo = (args) => git(["-C", repo, ...args]);
  inRepo(["init", "--template=", "--initial-branch=main"]);
  inRepo(["add", "-f", "--", "."]);
  commitSeed(inRepo);
  return inRepo;
}

function prepareRegularWorktrees(base) {
  const primary = path.join(base, "regular-project");
  const feature = path.join(base, "regular-feature");
  if (fs.existsSync(primary) || fs.existsSync(feature)) return;
  try {
    const inRepo = initializeRegularRepository(primary, "mixed-regular");
    inRepo(["branch", "local-only"]);
    inRepo(["tag", "--no-sign", "fixture-v1"]);
    inRepo(["worktree", "add", "-b", "feature", feature, "main"]);
  } catch (error) {
    fs.rmSync(feature, { recursive: true, force: true });
    fs.rmSync(primary, { recursive: true, force: true });
    throw error;
  }
}

function prepareMixedWorkspace() {
  const base = path.join(fixtures, "mixed-worktrees");
  const anchor = path.join(base, "anchor");
  fs.mkdirSync(anchor, { recursive: true });
  const guide = path.join(anchor, "README.md");
  if (!fs.existsSync(guide)) {
    fs.copyFileSync(
      path.join(seeds, "mixed-worktrees.md"),
      guide,
      fs.constants.COPYFILE_EXCL,
    );
  }
  prepareRegularWorktrees(base);
  prepareBareRepository("be-project", "be", base);
  // Explorer focus updates this generated file; don't overwrite it on relaunch.
  const workspace = path.join(base, "mixed-worktrees.code-workspace");
  if (!fs.existsSync(workspace)) {
    const folders = [
      { path: "anchor", name: "Validation Guide (keep first)" },
      { path: "regular-project" },
      { path: "regular-feature" },
      { path: "be-project" },
    ];
    fs.writeFileSync(workspace, `${JSON.stringify({ folders }, null, 2)}\n`, {
      flag: "wx",
    });
  }
}

function prepareDefaultWorkspace() {
  fs.mkdirSync(path.join(fixtures, "test"), { recursive: true });
  prepareBareRepository("fe-project", "fe");
  prepareBareRepository("be-project", "be");
  prepareMainRepository();

  // The extension can update the workspace file. Keep that state out of Git.
  const workspace = path.join(
    vscodeDir,
    ".worktree-manager-dev.code-workspace",
  );
  if (!fs.existsSync(workspace)) {
    fs.copyFileSync(
      path.join(vscodeDir, "worktree-manager-dev.code-workspace"),
      workspace,
    );
  }
}

if (process.argv.includes("--mixed-worktrees")) prepareMixedWorkspace();
else prepareDefaultWorkspace();
