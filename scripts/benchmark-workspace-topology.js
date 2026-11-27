#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { setImmediate: idle } = require("node:timers/promises");

const [workspaceArg, countArg] = process.argv.slice(2);
const expectedWorktrees = Number(countArg);
if (
  !workspaceArg ||
  !Number.isSafeInteger(expectedWorktrees) ||
  expectedWorktrees < 1
) {
  throw new Error(
    "Usage: node [--expose-gc] scripts/benchmark-workspace-topology.js <generated.code-workspace> <expected-worktrees>",
  );
}
const workspaceFile = path.resolve(workspaceArg);
const { folders, settings: fixtureSettings } = JSON.parse(
  fs.readFileSync(workspaceFile, "utf8"),
);
const settings = new Map(Object.entries(fixtureSettings ?? {}));
const settingKey = (section, key) => (section ? `${section}.${key}` : key);
const workspace = {
  workspaceFile: { fsPath: workspaceFile },
  workspaceFolders: folders.map(({ name, path: folder }) => ({
    name,
    uri: { fsPath: path.resolve(path.dirname(workspaceFile), folder) },
  })),
  getConfiguration: (section) => ({
    get: (key, fallback) => settings.get(settingKey(section, key)) ?? fallback,
    inspect: (key) => ({
      workspaceValue: settings.get(settingKey(section, key)),
    }),
    update: async (key, value) => {
      settings.set(settingKey(section, key), value);
    },
  }),
};

// Run compiled production Git, workspace-state and render paths. Replace only
// VS Code and logging; the receiver counts the payload without retaining it.
const load = Module._load;
const errors = [];
let EmbeddedTerminalRender;
let invalidateModelCache;
try {
  Module._load = function (id, ...args) {
    if (id === "vscode")
      return {
        workspace,
        EventEmitter: class {},
        window: {
          showErrorMessage: (message) => errors.push(message),
          showWarningMessage: (message) => errors.push(message),
        },
        ConfigurationTarget: { Workspace: 2 },
      };
    if (id === "./logger")
      return { log() {}, logError: (...args) => errors.push(args) };
    return load.call(this, id, ...args);
  };
  ({ EmbeddedTerminalRender } = require("../out/embeddedTerminalRender"));
  ({ invalidateModelCache } = require("../out/model"));
} finally {
  Module._load = load;
}

async function main() {
  const provider = new EmbeddedTerminalRender();
  provider.webviewReady = true;
  let posts = 0;
  provider.view = {
    webview: {
      async postMessage({ type, repos }) {
        assert.equal(type, "state");
        assert.equal(repos.length, folders.length);
        let worktreeRows = 0;
        for (const repo of repos) {
          worktreeRows += repo.worktrees.length;
          for (const worktree of repo.worktrees)
            assert.equal(worktree.sessions.length, 0);
        }
        assert.equal(worktreeRows, expectedWorktrees);
        posts += 1;
        return true;
      },
    },
  };
  const warmup = global.gc ? 30 : 5;
  const cycles = 10;
  const samples = [];
  let baseline;
  console.log(
    JSON.stringify({
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      repoRows: folders.length,
      worktreeRows: expectedWorktrees,
      sessions: 0,
      mode: global.gc ? "retained-heap" : "timing",
      warmup,
      cycles,
    }),
  );
  for (let i = 1; i <= warmup + cycles; i += 1) {
    invalidateModelCache();
    provider.invalidateWorkspaceStateCache();
    const started = performance.now();
    await provider.renderSessions();
    const elapsed = performance.now() - started;
    await idle();
    if (errors.length) throw new Error(JSON.stringify(errors));
    assert.equal(posts, i);
    assert.equal(provider.sessions.size, 0);
    if (i < warmup) continue;
    if (global.gc) {
      global.gc();
      const heap = process.memoryUsage().heapUsed;
      baseline ??= heap;
      samples.push(heap - baseline);
    } else if (i > warmup) {
      samples.push(Number(elapsed.toFixed(2)));
    }
  }
  for (const [index, value] of samples.entries()) {
    console.log(
      JSON.stringify(
        global.gc
          ? { cycle: index, postGcHeapDeltaBytes: value }
          : { cycle: index + 1, scanAndRenderMs: value },
      ),
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
