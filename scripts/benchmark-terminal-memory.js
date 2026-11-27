#!/usr/bin/env node
"use strict";

const { performance } = require("node:perf_hooks");
const { appendOutputChunk } = require("../out/terminalOutput");
const {
  TerminalControlSanitizer,
  stripEveryTerminalSequence,
} = require("../out/terminalControl");

if (!global.gc)
  throw new Error("Run with node --expose-gc after npm run compile");

function session() {
  return {
    output: [],
    outputCharCount: 0,
    outputStartOffset: 0,
    outputEndOffset: 0,
    preview: "",
    previewLineRemainder: "",
    previewPendingCarriageReturn: false,
    previewSanitizer:
      TerminalControlSanitizer.forPreview?.() ??
      new TerminalControlSanitizer(stripEveryTerminalSequence),
  };
}

const sessions = [];
const chunkChars = 8_192;
let baselineHeap;

function normalChunk(id, round) {
  const line = `\x1b[32msession=${id} chunk=${round}\x1b[0m build step complete é\r\n`;
  return line.repeat(Math.ceil(chunkChars / line.length)).slice(0, chunkChars);
}

function sample(phase, inputChars, appendMs, extra = {}) {
  const heapBeforeGcBytes = process.memoryUsage().heapUsed;
  global.gc();
  const { heapUsed, rss, external } = process.memoryUsage();
  baselineHeap ??= heapUsed;
  console.log(
    JSON.stringify({
      phase,
      liveSessions: sessions.length,
      inputChars,
      retainedHistoryChars: sessions.reduce(
        (sum, item) => sum + item.outputCharCount,
        0,
      ),
      heapBeforeGcBytes,
      heapAfterGcBytes: heapUsed,
      heapDeltaFromBaselineBytes: heapUsed - baselineHeap,
      rssAfterGcBytes: rss,
      externalAfterGcBytes: external,
      appendMs: Number(appendMs.toFixed(2)),
      ...extra,
    }),
  );
}

function feed(chunksPerSession, startRound, makeChunk) {
  let appendMs = 0;
  for (let chunk = 0; chunk < chunksPerSession; chunk += 1) {
    for (let id = 0; id < sessions.length; id += 1) {
      const data = makeChunk(id, startRound + chunk);
      const started = performance.now();
      appendOutputChunk(sessions[id], data);
      appendMs += performance.now() - started;
    }
  }
  return appendMs;
}

console.log(
  JSON.stringify({
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    unit: "chars = UTF-16 code units",
  }),
);
sessions.push(session());
feed(128, 0, normalChunk);
sessions.length = 0;
sample("baseline", 0, 0);

for (const size of [1, 10, 30]) {
  for (let i = 0; i < size; i += 1) sessions.push(session());
  const rounds = 128;
  const inputCharsPerPass = rounds * chunkChars * size;
  sample("normal-fill", inputCharsPerPass, feed(rounds, 0, normalChunk));
  sample("normal-repeat", inputCharsPerPass, feed(rounds, rounds, normalChunk));
  sessions.length = 0;
  sample("normal-close", 0, 0, { closedSessions: size });
}

// A cut-off OSC sequence models output interrupted before a string terminator.
// Keep it separate from ordinary logs; use one session and at most 1 Mi code units.
sessions.push(session());
function partialControlChunk(_id, round) {
  const prefix = round === 0 ? "\x1b]0;" : "";
  return (
    prefix +
    String(round)
      .padStart(4, "0")
      .repeat(chunkChars / 4)
      .slice(0, chunkChars - prefix.length)
  );
}
const first = feed(32, 0, partialControlChunk);
sample("partial-control-256k", 32 * chunkChars, first);
const next = feed(96, 32, partialControlChunk);
sample("partial-control-1m", 96 * chunkChars, next, {
  cumulativeInputChars: 128 * chunkChars,
});
const previewPendingChars = sessions[0].previewSanitizer.flush().length;
sample("partial-control-preview-flushed", 0, 0, { previewPendingChars });
sessions.length = 0;
sample("partial-control-close", 0, 0);
