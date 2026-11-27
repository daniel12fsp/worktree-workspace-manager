import type { VsCodeApi } from "./useVsCode";

export function startTerminalReplayProfile(
  sessionCount: number,
  vscode: VsCodeApi,
): (id: string, success: boolean) => void {
  const completed = new Set<string>();
  let failedSessions = 0;

  function finish() {
    const parsed = performance.now();
    performance.measure("wtwm.webview:reload.replayParsed", {
      start: 0,
      end: parsed,
    });
    // rAF runs before paint. A second callback allows an intervening frame;
    // it is not confirmation that the compositor presented it to the user.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const frame = performance.now();
        performance.measure("wtwm.webview:reload.frameOpportunity", {
          start: 0,
          end: frame,
        });
        vscode.postMessage({
          type: "replayProfileResult",
          sessionCount,
          failedSessions,
          documentToParsedMs: Number(parsed.toFixed(2)),
          documentToFrameMs: Number(frame.toFixed(2)),
        });
      });
    });
  }

  if (sessionCount === 0) finish();
  return (id, success) => {
    if (completed.size >= sessionCount || completed.has(id)) return;
    completed.add(id);
    if (!success) failedSessions += 1;
    if (completed.size === sessionCount) finish();
  };
}
