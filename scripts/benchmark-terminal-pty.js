#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { spawn } = require("node-pty");
const { appendOutputChunk } = require("../out/terminalOutput");
const {
  TerminalControlSanitizer,
  stripEveryTerminalSequence,
} = require("../out/terminalControl");

const cwd = process.argv[2] ?? process.cwd();
const generator = path.join(__dirname, "terminal-output-stress.js");

async function run(sessions, lines) {
  let appendMs = 0;
  let callbacks = 0;
  let maxAppendMs = 0;
  const started = performance.now();
  const results = await Promise.all(
    Array.from(
      { length: sessions },
      (_, id) =>
        new Promise((resolve, reject) => {
          const session = {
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
          // Wait for the reader before closing the PTY, so a busy reader gets the tail.
          const marker = "[benchmark-pty-drained]";
          const pty = spawn(
            "/bin/sh",
            [
              "-c",
              '"$@"; status=$?; printf "\\n[benchmark-pty-drained]\\n"; IFS= read -r ack; exit "$status"',
              "benchmark",
              process.execPath,
              generator,
              "--workers",
              "1",
              "--lines",
              String(lines),
              "--profile",
              "mixed",
              "--stderr-every",
              "7",
              "--label",
              `stress-${id}`,
            ],
            { cwd, cols: 80, rows: 24 },
          );
          let tail = "";
          let drained = false;
          const timeout = setTimeout(() => pty.kill(), 60_000);
          const data = pty.onData((chunk) => {
            const before = performance.now();
            appendOutputChunk(session, chunk);
            const elapsed = performance.now() - before;
            appendMs += elapsed;
            maxAppendMs = Math.max(maxAppendMs, elapsed);
            callbacks += 1;
            if (!drained) {
              const text = tail + chunk;
              drained = text.includes(marker);
              tail = text.slice(1 - marker.length);
              if (drained) pty.write("\n");
            }
          });
          pty.onExit(({ exitCode, signal }) => {
            clearTimeout(timeout);
            data.dispose();
            if (
              exitCode ||
              signal ||
              !drained ||
              !session.output.join("").includes(`lines=${lines} durationMs=`)
            ) {
              reject(
                new Error(
                  `Incomplete writer ${id}: exitCode=${exitCode} signal=${signal}, chars=${session.outputEndOffset}`,
                ),
              );
              return;
            }
            resolve({
              inputChars: session.outputEndOffset,
              retainedChars: session.outputCharCount,
            });
          });
        }),
    ),
  );
  return {
    sessions,
    linesPerSession: lines,
    inputChars: results.reduce((sum, result) => sum + result.inputChars, 0),
    retainedChars: results.reduce(
      (sum, result) => sum + result.retainedChars,
      0,
    ),
    callbacks,
    appendMs: Number(appendMs.toFixed(1)),
    maxAppendMs: Number(maxAppendMs.toFixed(2)),
    wallMs: Math.round(performance.now() - started),
  };
}

async function main() {
  await run(1, 2_000);
  for (const sessions of [1, 10, 30])
    console.log(JSON.stringify(await run(sessions, 5_000)));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
