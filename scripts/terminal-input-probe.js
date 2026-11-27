#!/usr/bin/env node
"use strict";

const input = process.stdin;
if (process.argv.includes("--help")) {
  console.log(
    "Run in a development embedded terminal. Press j for a numbered echo, Ctrl+C to stop.",
  );
} else if (!input.isTTY || !process.stdout.isTTY) {
  console.error("The input probe requires a TTY on stdin and stdout.");
  process.exitCode = 1;
} else {
  const wasRaw = input.isRaw;
  let sequence = 0;
  const stop = () => {
    input.setRawMode(wasRaw);
    input.pause();
    input.removeListener("data", receive);
  };
  const receive = (data) => {
    for (const byte of data) {
      if (byte === 3) {
        stop();
        return;
      }
      if (byte === 0x6a) {
        process.stdout.write(
          `WTWM-PROBE:${String(++sequence).padStart(6, "0")}\r\n`,
        );
      }
    }
  };
  input.setRawMode(true);
  input.on("data", receive);
  console.log("Input probe ready (j: echo, Ctrl+C: stop)");
}
