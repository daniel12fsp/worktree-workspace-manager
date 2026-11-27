import { TerminalControlSanitizer } from "./terminalControl";
import type {
  EmbeddedSession,
  OutputPreviewState,
} from "./embeddedTerminalTypes";

const MAX_SESSION_OUTPUT_CHARS = 200_000;
const COMPACTED_SESSION_OUTPUT_CHARS = 150_000;
const MAX_PREVIEW_LINE_CHARS = 140;

export function outputPreview(output: string[]): string {
  return buildOutputPreviewState(output).preview;
}

export function appendOutputChunk(
  session: EmbeddedSession,
  chunk: string,
): void {
  session.output.push(chunk);
  session.outputCharCount += chunk.length;
  session.outputEndOffset += chunk.length;
  const previewState = updateOutputPreviewState(session, chunk);
  session.preview = previewState.preview;
  if (session.outputCharCount > MAX_SESSION_OUTPUT_CHARS) {
    compactOutputHistory(session);
  }
}

function updateOutputPreviewState(
  session: EmbeddedSession,
  chunk: string,
): OutputPreviewState {
  const sanitizedChunk = session.previewSanitizer.write(chunk);
  const state = applyPreviewChunk(
    sanitizedChunk,
    session.preview,
    session.previewLineRemainder,
    session.previewPendingCarriageReturn,
  );
  session.previewLineRemainder = state.lineRemainder;
  session.previewPendingCarriageReturn = state.pendingCarriageReturn;
  return {
    preview: state.preview,
    lineRemainder: state.lineRemainder,
    pendingCarriageReturn: state.pendingCarriageReturn,
    sanitizer: session.previewSanitizer,
  };
}

function buildOutputPreviewState(output: string[]): OutputPreviewState {
  const sanitizer = TerminalControlSanitizer.forPreview();
  let preview = "";
  let lineRemainder = "";
  let pendingCarriageReturn = false;

  for (const chunk of output) {
    const state = applyPreviewChunk(
      sanitizer.write(chunk),
      preview,
      lineRemainder,
      pendingCarriageReturn,
    );
    preview = state.preview;
    lineRemainder = state.lineRemainder;
    pendingCarriageReturn = state.pendingCarriageReturn;
  }

  return { preview, lineRemainder, pendingCarriageReturn, sanitizer };
}

function applyPreviewChunk(
  chunk: string,
  previousPreview: string,
  previousLineRemainder: string,
  previousPendingCarriageReturn: boolean,
): {
  preview: string;
  lineRemainder: string;
  pendingCarriageReturn: boolean;
} {
  let preview = previousPreview;
  let lineRemainder = previousLineRemainder;
  let pendingCarriageReturn = previousPendingCarriageReturn;

  // eslint-disable-next-line no-control-regex -- Preview treats C0 controls (except tab) and DEL specially.
  const controls = /[\x00-\x08\x0a-\x1f\x7f]/g;
  let start = 0;
  for (;;) {
    const match = controls.exec(chunk);
    const end = match?.index ?? chunk.length;
    if (end > start) {
      pendingCarriageReturn = false;
      const available = MAX_PREVIEW_LINE_CHARS - lineRemainder.length;
      if (available > 0) {
        lineRemainder += cappedPreviewSpan(chunk, start, end, available);
      }
    }
    if (!match) break;

    const control = match[0];
    if (control === "\r" || (control === "\n" && !pendingCarriageReturn)) {
      preview = finalizePreviewLine(lineRemainder, preview);
      lineRemainder = "";
    }
    pendingCarriageReturn = control === "\r";
    start = end + 1;
  }

  preview = finalizePreviewLine(lineRemainder, preview);
  return { preview, lineRemainder, pendingCarriageReturn };
}

function cappedPreviewSpan(
  chunk: string,
  start: number,
  end: number,
  available: number,
): string {
  let cappedEnd = Math.min(end, start + available);
  // Match code-point iteration when the final permitted character is
  // a surrogate pair. finalizePreviewLine still caps the display text.
  if (cappedEnd < end && (chunk.codePointAt(cappedEnd - 1) ?? 0) > 0xffff) {
    cappedEnd += 1;
  }
  return chunk.slice(start, cappedEnd);
}

function compactOutputHistory(session: EmbeddedSession): void {
  let charsToRemove = session.outputCharCount - COMPACTED_SESSION_OUTPUT_CHARS;
  const originalCharsToRemove = charsToRemove;
  let removeCount = 0;

  while (
    removeCount < session.output.length &&
    charsToRemove >= session.output[removeCount].length
  ) {
    charsToRemove -= session.output[removeCount].length;
    removeCount += 1;
  }

  if (removeCount > 0) session.output.splice(0, removeCount);
  if (charsToRemove > 0 && session.output.length > 0) {
    session.output[0] = session.output[0].slice(charsToRemove);
  }
  session.outputCharCount = session.output.reduce(
    (total, output) => total + output.length,
    0,
  );
  session.outputStartOffset += originalCharsToRemove;
}

function finalizePreviewLine(line: string, previousPreview: string): string {
  const trimmed = line.trim();
  return trimmed ? trimmed.slice(0, 140) : previousPreview;
}
