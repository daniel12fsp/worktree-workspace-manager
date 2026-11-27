#!/usr/bin/env node
"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

function count(raw, fallback, max) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < 1 || value > max) {
    throw new Error(`Expected an integer between 1 and ${max}, got ${raw}`);
  }
  return value;
}

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(
    "Usage: node scripts/prepare-perf-workspace.js [repos=10] [worktrees-per-repo=100]",
  );
  process.exit(0);
}
if (args.length > 2) throw new Error("Expected at most two arguments");
const repositories = count(args[0], 10, 50);
const worktreesPerRepo = count(args[1], 100, 200);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "wtwm-perf-"));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Worktree Manager Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Worktree Manager Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};
// Ignore inherited Git overrides (for example when invoked from a Git hook).
for (const key of Object.keys(env)) {
  if (
    key.startsWith("GIT_") &&
    !/^GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)$/.test(key)
  ) {
    delete env[key];
  }
}
env.GIT_CONFIG_NOSYSTEM = "1";
env.GIT_CONFIG_GLOBAL = "/dev/null";

function git(args, input) {
  return execFileSync("git", args, {
    cwd: root,
    env,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

const workspace = path.join(root, "benchmark.code-workspace");
const folders = [];
const started = performance.now();
let verifiedWorktrees = 0;
try {
  for (let i = 1; i <= repositories; i += 1) {
    const name = `repo-${String(i).padStart(2, "0")}`;
    const gitDir = path.join(root, name, ".bare");
    git(["init", "--bare", "--template=", "--initial-branch=main", gitDir]);
    const inRepo = (args, input) =>
      git([`--git-dir=${gitDir}`, ...args], input);
    const blob = inRepo(
      ["hash-object", "-w", "--stdin"],
      "Worktree performance fixture\n",
    );
    const tree = inRepo(["mktree"], `100644 blob ${blob}\tREADME.md\n`);
    const commit = inRepo([
      "commit-tree",
      tree,
      "-m",
      "Initial fixture commit",
    ]);
    inRepo(["update-ref", "refs/heads/main", commit]);
    for (let j = 1; j <= worktreesPerRepo; j += 1) {
      const branch = `worktree-${String(j).padStart(3, "0")}`;
      inRepo([
        "worktree",
        "add",
        "-q",
        "-b",
        branch,
        path.join(root, name, branch),
        "main",
      ]);
    }
    const entries = inRepo(["worktree", "list", "--porcelain"]).split("\n\n");
    const linkedCount = entries.filter((entry) =>
      entry.includes("\nbranch refs/heads/worktree-"),
    ).length;
    if (linkedCount !== worktreesPerRepo)
      throw new Error(`Unexpected worktree count in ${name}: ${linkedCount}`);
    verifiedWorktrees += linkedCount;
    folders.push({ name, path: name });
  }
  fs.writeFileSync(
    workspace,
    JSON.stringify(
      {
        folders,
        settings: {
          "files.exclude": { "**/.bare": true },
          "search.exclude": { "**/.bare": true },
          "worktreeManager.profileMarkers": true,
          "worktreeManager.webviewRenderTelemetry": "sampled",
        },
      },
      null,
      2,
    ) + "\n",
  );
} catch (error) {
  fs.rmSync(root, { recursive: true, force: true });
  throw error;
}
console.log(
  JSON.stringify(
    {
      workspace,
      repositories,
      linkedWorktrees: verifiedWorktrees,
      generationAndVerificationMs: Math.round(performance.now() - started),
    },
    null,
    2,
  ),
);
