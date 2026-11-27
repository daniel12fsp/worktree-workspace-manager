#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const { performance } = require("node:perf_hooks");

if (!global.gc)
  throw new Error("Run with node --expose-gc after npm run compile");

// Load the compiled host store without starting a VS Code extension host.
const load = Module._load;
let EmbeddedTerminalStore;
try {
  Module._load = function (id, ...args) {
    if (id === "vscode") return { EventEmitter: class {} };
    return load.call(this, id, ...args);
  };
  ({ EmbeddedTerminalStore } = require("../out/embeddedTerminalStore"));
} finally {
  Module._load = load;
}

const chunkChars = 8_000;
const historyChars = 24 * chunkChars;
const deltaChars = 31_600;
const snapshotChars = 100_000;

function makeSession(index, mode) {
  const id = `session-${index}`;
  const output = Array.from({ length: historyChars / chunkChars }, (_, n) => {
    const text = Buffer.alloc(chunkChars, "log line\r\n");
    text.write(`${id} chunk-${n} `);
    return text.toString("latin1");
  });
  const outputStartOffset = historyChars * 2;
  const outputEndOffset = outputStartOffset + historyChars;
  const terminalSnapshot =
    mode === "snapshot"
      ? {
          data: Buffer.alloc(snapshotChars, `${id} screen\r\n`).toString(
            "latin1",
          ),
          outputOffset: outputEndOffset - deltaChars,
        }
      : undefined;
  return { id, output, outputStartOffset, outputEndOffset, terminalSnapshot };
}

function retainedHeap() {
  global.gc();
  return process.memoryUsage().heapUsed;
}

async function benchmark(liveSessions, mode, sampleHeap) {
  const store = new EmbeddedTerminalStore();
  const sessions = Array.from({ length: liveSessions }, (_, i) =>
    makeSession(i, mode),
  );
  for (const session of sessions) store.sessions.set(session.id, session);

  let posted = 0;
  let postedChars = 0;
  let firstPostHeap;
  let firstPostMs;
  let started;
  store.view = {
    webview: {
      async postMessage(replay) {
        if (posted === 0) {
          firstPostMs = performance.now() - started;
          if (sampleHeap) firstPostHeap = retainedHeap();
        }
        // Validate offsets and payloads without building or retaining a second
        // copy of history. The mock does not serialize or enqueue the message.
        const session = sessions[posted++];
        assert.equal(replay.type, "replay");
        assert.equal(replay.id, session.id);
        assert.equal(replay.outputOffset, session.outputEndOffset);
        const snapshot = session.terminalSnapshot;
        const raw = snapshot ? replay.delta : replay.data;
        assert.equal(
          replay.data.length,
          snapshot ? snapshotChars : historyChars,
        );
        assert.equal(replay.delta.length, snapshot ? deltaChars : 0);
        if (snapshot) assert.equal(replay.data, snapshot.data);
        let offset = raw.length;
        for (let i = session.output.length - 1; offset > 0; i -= 1) {
          const take = Math.min(chunkChars, offset);
          offset -= take;
          assert.ok(raw.startsWith(session.output[i].slice(-take), offset));
        }
        postedChars += replay.data.length + replay.delta.length;
        return true;
      },
    },
  };
  const baselineHeap = sampleHeap ? retainedHeap() : 0;
  started = performance.now();
  await store.postSessionReplays();
  assert.equal(posted, liveSessions);
  return {
    postedChars,
    ...(sampleHeap
      ? {
          firstPostHeapDeltaBytes: firstPostHeap - baselineHeap,
          afterReplayHeapDeltaBytes: retainedHeap() - baselineHeap,
        }
      : { firstPostMs: Number(firstPostMs.toFixed(3)) }),
  };
}

async function main() {
  console.log(
    JSON.stringify({
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      unit: "chars = UTF-16 code units",
      historyChars,
      deltaChars,
      snapshotChars,
    }),
  );
  await benchmark(1, "history", true);
  await benchmark(1, "snapshot", true);
  for (const liveSessions of [1, 10, 30]) {
    for (const mode of ["history", "snapshot"]) {
      const timing = await benchmark(liveSessions, mode, false);
      const memory = await benchmark(liveSessions, mode, true);
      console.log(JSON.stringify({ liveSessions, mode, ...timing, ...memory }));
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
