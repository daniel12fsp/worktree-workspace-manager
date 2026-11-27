import { performance } from "node:perf_hooks";
import { EmbeddedTerminalStore } from "./embeddedTerminalStore";
import type {
  EmbeddedSession,
  PendingTerminalOutput,
} from "./embeddedTerminalTypes";

const TERMINAL_OUTPUT_BATCH_MS = 16;
const MAX_OUTPUT_MESSAGE_CHARS = 64_000;
const OUTPUT_PAUSE_HIGH_WATER_CHARS = 512_000;
const OUTPUT_RESUME_LOW_WATER_CHARS = 128_000;

export abstract class EmbeddedTerminalDelivery extends EmbeddedTerminalStore {
  protected abstract orderedSessions(
    sessions: EmbeddedSession[],
  ): EmbeddedSession[];

  protected postTerminalOutput(id: string, data: string): void {
    if (!this.view || !this.webviewReady) return;

    let pending = this.pendingOutputBySession.get(id);
    if (!pending) {
      const session = this.sessions.get(id);
      pending = {
        chunks: [],
        head: 0,
        charCount: 0,
        startOffset: (session?.outputEndOffset ?? data.length) - data.length,
      };
      this.pendingOutputBySession.set(id, pending);
    }
    pending.chunks.push(data);
    pending.charCount += data.length;

    if (
      pending.charCount >= OUTPUT_PAUSE_HIGH_WATER_CHARS &&
      !this.outputPausedSessionIds.has(id)
    ) {
      this.sessions.get(id)?.process.pause();
      this.outputPausedSessionIds.add(id);
    }
    if (!this.initialReplayPending) this.scheduleOutputFlush();
  }

  protected flushTerminalOutput(): void {
    if (!this.view) {
      for (const id of this.pendingOutputBySession.keys()) {
        this.clearOutputDelivery(id);
      }
      return;
    }
    if (this.initialReplayPending || this.outputInFlight) return;

    const id = this.nextOutputDeliverySessionId();
    if (!id) return;
    const pending = this.pendingOutputBySession.get(id);
    if (!pending) return;
    const output = dequeueOutput(pending, MAX_OUTPUT_MESSAGE_CHARS);
    if (pending.charCount === 0) this.pendingOutputBySession.delete(id);
    if (!output.data) return;

    const delivery = {
      id,
      chars: output.data.length,
      sentAt: performance.now(),
    };
    this.outputInFlight = delivery;
    this.lastOutputDeliverySessionId = id;
    const view = this.view;
    const reloadId = this.webviewReloadId;
    const dropFailedDelivery = () => {
      if (
        this.view === view &&
        this.webviewReloadId === reloadId &&
        this.outputInFlight === delivery
      ) {
        this.clearOutputDelivery(id);
      }
    };
    void view.webview
      .postMessage({
        type: "output",
        id,
        data: output.data,
        outputOffset: output.outputOffset,
      })
      .then((delivered) => {
        if (!delivered) dropFailedDelivery();
      }, dropFailedDelivery);
  }

  private nextOutputDeliverySessionId(): string | undefined {
    const orderedIds = this.orderedSessions([...this.sessions.values()]).map(
      (session) => session.id,
    );
    const lastIndex = this.lastOutputDeliverySessionId
      ? orderedIds.indexOf(this.lastOutputDeliverySessionId)
      : -1;
    const ids =
      lastIndex >= 0
        ? [
            ...orderedIds.slice(lastIndex + 1),
            ...orderedIds.slice(0, lastIndex + 1),
          ]
        : [
            ...(this.activeSessionId ? [this.activeSessionId] : []),
            ...orderedIds,
          ];
    return ids.find((candidate) =>
      Boolean(this.pendingOutputBySession.get(candidate)?.charCount),
    );
  }

  protected terminalOutputRendered(id: string): void {
    if (this.outputInFlight?.id !== id) return;
    this.outputInFlight = undefined;
    this.resumeOutputIfReady(id);
    this.scheduleOutputFlush(0);
  }

  private resumeOutputIfReady(id: string): void {
    const pendingChars = this.pendingOutputBySession.get(id)?.charCount ?? 0;
    if (
      pendingChars <= OUTPUT_RESUME_LOW_WATER_CHARS &&
      this.outputPausedSessionIds.delete(id)
    ) {
      this.sessions.get(id)?.process.resume();
    }
  }

  private scheduleOutputFlush(delay = TERMINAL_OUTPUT_BATCH_MS): void {
    if (this.outputFlushTimer || this.outputInFlight) return;
    this.outputFlushTimer = setTimeout(() => {
      this.outputFlushTimer = undefined;
      this.flushTerminalOutput();
    }, delay);
  }
}

function dequeueOutput(
  pending: PendingTerminalOutput,
  maximumChars: number,
): { data: string; outputOffset: number } {
  const parts: string[] = [];
  let remaining = maximumChars;

  while (pending.head < pending.chunks.length && remaining > 0) {
    const chunk = pending.chunks[pending.head];
    if (chunk.length <= remaining) {
      parts.push(chunk);
      remaining -= chunk.length;
      pending.charCount -= chunk.length;
      pending.head += 1;
      continue;
    }
    parts.push(chunk.slice(0, remaining));
    pending.chunks[pending.head] = chunk.slice(remaining);
    pending.charCount -= remaining;
    remaining = 0;
  }

  if (pending.head > 64 && pending.head * 2 >= pending.chunks.length) {
    pending.chunks.splice(0, pending.head);
    pending.head = 0;
  }
  const data = parts.join("");
  pending.startOffset += data.length;
  return { data, outputOffset: pending.startOffset };
}
