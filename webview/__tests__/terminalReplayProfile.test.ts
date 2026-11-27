import { afterEach, describe, expect, it, vi } from "vitest";
import { startTerminalReplayProfile } from "../hooks/terminalReplayProfile";

function setup() {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
    frames.push(callback),
  );
  const measure = vi
    .spyOn(performance, "measure")
    .mockReturnValue(undefined as never);
  vi.spyOn(performance, "now").mockReturnValueOnce(16).mockReturnValue(48);
  const vscode = { postMessage: vi.fn(), getState: vi.fn(), setState: vi.fn() };
  const tick = () => frames.shift()?.(0);
  return { frames, measure, vscode, tick };
}

afterEach(() => vi.restoreAllMocks());

describe("terminal reload profiling", () => {
  it("waits for distinct replay completions and two animation frames", () => {
    const { frames, measure, vscode, tick } = setup();
    const complete = startTerminalReplayProfile(2, vscode);
    complete("s1", true);
    complete("s1", true);
    expect(frames).toHaveLength(0);
    complete("s2", false);
    expect(measure).toHaveBeenCalledWith("wtwm.webview:reload.replayParsed", {
      start: 0,
      end: 16,
    });
    tick();
    expect(vscode.postMessage).not.toHaveBeenCalled();
    tick();
    expect(vscode.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "replayProfileResult",
      sessionCount: 2,
      failedSessions: 1,
      documentToParsedMs: 16,
      documentToFrameMs: 48,
    });
  });

  it("reports a frame for an empty replay batch", () => {
    const { vscode, tick } = setup();
    startTerminalReplayProfile(0, vscode);
    tick();
    tick();
    expect(vscode.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionCount: 0,
        failedSessions: 0,
      }),
    );
  });
});
