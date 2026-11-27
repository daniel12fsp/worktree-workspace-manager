import { describe, expect, it } from "vitest";
import {
  TerminalControlSanitizer,
  sanitizeTerminalStream,
  stripEveryTerminalSequence,
  stripTerminalControlSequences,
} from "../terminalControl";

describe("terminalControl", () => {
  it("strips common terminal control sequences", () => {
    const input = [
      "A\x1b[31mB\x1b[0m",
      "C\x1b]2;title\x07D",
      "E\x1bP1$r0m\x1b\\F",
      "G\x1b^payload\x1b\\H",
      "I\x1bXpayload\x1b\\J",
      "K\x9d2;title\x9cL",
    ].join("");

    expect(stripTerminalControlSequences(input)).toBe("ABCDEFGHIJKL");
  });

  it("preserves sequences when predicate returns false", () => {
    const input = "A\x1b[31mB";
    expect(sanitizeTerminalStream(input, () => false)).toEqual({
      output: input,
      pending: "",
    });
  });

  it("keeps incomplete sequences pending across writes", () => {
    const sanitizer = new TerminalControlSanitizer(stripEveryTerminalSequence);
    const output = [
      sanitizer.write("A\x1b]"),
      sanitizer.write("2;title"),
      sanitizer.write("\x1b"),
      sanitizer.write("\\B"),
    ].join("");

    expect(output).toBe("AB");
    expect(sanitizer.flush()).toBe("");
  });

  it("flushes incomplete pending data", () => {
    const sanitizer = new TerminalControlSanitizer(stripEveryTerminalSequence);

    expect(sanitizer.write("A\x1b]")).toBe("A");
    expect(sanitizer.flush()).toBe("\x1b]");
  });

  it.each([
    "\x1b]0;title\x1b\\",
    "\x1bPdata\x07",
    "\x9d0;title\x9c",
    "\x9fdata\x1b\\",
    "\x1b[1234567890M",
    "\x9b1234567890M",
    "\x1b[Mxyz",
    "\x1b(B",
  ])("strips %j in preview at every pair of chunk boundaries", (control) => {
    const input = `before${control}after`;
    for (let first = 0; first < input.length; first += 1) {
      for (let second = first; second <= input.length; second += 1) {
        const preview = TerminalControlSanitizer.forPreview();
        const output =
          preview.write(input.slice(0, first)) +
          preview.write(input.slice(first, second)) +
          preview.write(input.slice(second));
        expect(output).toBe("beforeafter");
        expect(preview.flush()).toBe("");
      }
    }
  });

  it("discards large incomplete preview payloads and resumes at the terminator", () => {
    const preview = TerminalControlSanitizer.forPreview();
    expect(preview.write("before\x1b]0;")).toBe("before");
    for (let index = 0; index < 128; index += 1) {
      expect(preview.write("x".repeat(8192))).toBe("");
    }
    expect(preview.write("\x1b")).toBe("");
    expect(preview.write("\\after")).toBe("after");

    const incomplete = "\x1b]0;" + "x".repeat(200_000);
    preview.write(incomplete);
    expect(preview.flush()).toBe("\x1b]");
    const preserving = new TerminalControlSanitizer(() => false);
    expect(preserving.write(incomplete)).toBe("");
    expect(preserving.flush()).toBe(incomplete);
  });

  it("handles charset designation, single escape, c1 csi, and mouse csi", () => {
    const input = "A\x1b(B\x1b7B\x9b31mC\x1b[MxyzD";

    expect(stripTerminalControlSequences(input)).toBe("ABCD");
  });
});
