export interface TerminalSequence {
  readonly value: string;
  readonly end: number;
  readonly complete: boolean;
}

export class TerminalControlSanitizer {
  private pending = "";
  private discardIncompletePayload = false;

  constructor(private readonly shouldStrip: (sequence: string) => boolean) {}

  static forPreview(): TerminalControlSanitizer {
    const sanitizer = new TerminalControlSanitizer(stripEveryTerminalSequence);
    sanitizer.discardIncompletePayload = true;
    return sanitizer;
  }

  write(data: string): string {
    const result = sanitizeTerminalStream(
      this.pending + data,
      this.shouldStrip,
    );
    this.pending = this.discardIncompletePayload
      ? previewContinuation(result.pending)
      : result.pending;
    return result.output;
  }

  // Preview mode returns only the bounded continuation, not the raw payload.
  flush(): string {
    const pending = this.pending;
    this.pending = "";
    return pending;
  }
}

export function sanitizeTerminalStream(
  data: string,
  shouldStrip: (sequence: string) => boolean,
): { output: string; pending: string } {
  let output = "";
  let index = 0;
  // eslint-disable-next-line no-control-regex -- Match terminal control introducers, including ESC.
  const introducers = /[\x1b\x90\x9b\x9d-\x9f]/g;

  for (
    let match = introducers.exec(data);
    match;
    match = introducers.exec(data)
  ) {
    const start = match.index;
    output += data.slice(index, start);
    const sequence = readTerminalSequence(data, start);
    if (!sequence.complete) {
      return { output, pending: sequence.value };
    }
    if (!shouldStrip(sequence.value)) output += sequence.value;
    index = sequence.end;
    introducers.lastIndex = index;
  }

  return { output: output + data.slice(index), pending: "" };
}

export function stripEveryTerminalSequence(sequence: string): boolean {
  return (
    sequence.startsWith("\x1b") ||
    sequence.startsWith("\x90") ||
    sequence.startsWith("\x9b") ||
    sequence.startsWith("\x9d") ||
    sequence.startsWith("\x9e") ||
    sequence.startsWith("\x9f")
  );
}

export function stripTerminalControlSequences(data: string): string {
  const sanitizer = new TerminalControlSanitizer(stripEveryTerminalSequence);
  return sanitizer.write(data);
}

// The preview never emits these controls. Keep only the information needed
// to recognize the end of an incomplete control in a subsequent write.
function previewContinuation(pending: string): string {
  if (pending.length <= 2) return pending;

  const first = pending[0];
  const intro = stringControlPrefix(pending);
  if (intro) {
    return pending.endsWith("\x1b") ? `${intro}\x1b` : intro;
  }

  if (first === "\x9b") return "\x9b0";
  if (pending.startsWith("\x1b[") && !pending.startsWith("\x1b[M")) {
    // Distinguish parameterized CSI ... M from the parameterless mouse
    // report, which consumes three extra characters after the M.
    return "\x1b[0";
  }
  return pending;
}

function stringControlPrefix(pending: string): string | undefined {
  const first = pending[0];
  if (first === "\x1b" && isStringControlIntro(pending[1])) {
    return pending.slice(0, 2);
  }
  return "\x90\x9d\x9e\x9f".includes(first) ? first : undefined;
}

function readTerminalSequence(data: string, start: number): TerminalSequence {
  const code = data.charCodeAt(start);
  if (code === 0x1b) return readEscSequence(data, start);
  if (code === 0x9b) return readCsiSequence(data, start, start + 1);
  // All other matched introducers start C1 control strings.
  return readStringControl(data, start, start + 1, true);
}

function isStringControlIntro(value: string): boolean {
  return "]P_^X".includes(value);
}

function isCharsetIntro(value: string): boolean {
  return "()*+,-./".includes(value);
}

function readEscSequence(data: string, start: number): TerminalSequence {
  if (start + 1 >= data.length) {
    return { value: data.slice(start), end: data.length, complete: false };
  }

  const next = data[start + 1];
  if (next === "[") return readCsiSequence(data, start, start + 2);
  if (isStringControlIntro(next)) {
    return readStringControl(data, start, start + 2, false);
  }
  if (isCharsetIntro(next)) {
    const end = start + 3;
    return {
      value: data.slice(start, Math.min(end, data.length)),
      end: Math.min(end, data.length),
      complete: end <= data.length,
    };
  }

  return {
    value: data.slice(start, start + 2),
    end: start + 2,
    complete: true,
  };
}

function readCsiSequence(
  data: string,
  start: number,
  startIndex: number,
): TerminalSequence {
  let cursor = startIndex;
  while (cursor < data.length) {
    const code = data.charCodeAt(cursor);
    if (code >= 0x40 && code <= 0x7e) {
      const end =
        code === 0x4d && data.slice(start, cursor + 1) === "\x1b[M"
          ? cursor + 4
          : cursor + 1;
      return {
        value: data.slice(start, Math.min(end, data.length)),
        end: Math.min(end, data.length),
        complete: end <= data.length,
      };
    }
    cursor += 1;
  }
  return { value: data.slice(start), end: data.length, complete: false };
}

function readStringControl(
  data: string,
  start: number,
  startIndex: number,
  allowC1Terminator: boolean,
): TerminalSequence {
  let cursor = startIndex;
  while (cursor < data.length) {
    const code = data.charCodeAt(cursor);
    if (code === 0x07 || (allowC1Terminator && code === 0x9c)) {
      return {
        value: data.slice(start, cursor + 1),
        end: cursor + 1,
        complete: true,
      };
    }
    if (code === 0x1b && data[cursor + 1] === "\\") {
      return {
        value: data.slice(start, cursor + 2),
        end: cursor + 2,
        complete: true,
      };
    }
    cursor += 1;
  }
  return { value: data.slice(start), end: data.length, complete: false };
}
