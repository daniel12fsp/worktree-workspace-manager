import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const generator = resolve("scripts/terminal-output-stress.js");

function runGenerator(workers: number, lines: number): string {
  return execFileSync(
    process.execPath,
    [generator, "--workers", String(workers), "--lines", String(lines)],
    { encoding: "utf8", timeout: 5_000 },
  );
}

describe("terminal output stress generator", () => {
  it("stops after the requested number of lines in every worker", () => {
    const output = runGenerator(2, 3);
    expect(output.match(/line=\d{8}/g)).toHaveLength(6);
    expect(output.match(/lines=3 durationMs=/g)).toHaveLength(2);
    expect(output).toContain("all workers completed");
  });

  it("exits without writing payload lines for a zero-line run", () => {
    const output = runGenerator(1, 0);
    expect(output).not.toMatch(/line=\d{8}/);
    expect(output).toContain("lines=0 durationMs=");
  });
});
