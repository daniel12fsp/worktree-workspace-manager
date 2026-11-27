# Memory and performance investigation

## Stress test results after the preview optimization

The PTY benchmark ran the existing mixed-output generator (ANSI, Unicode, progress updates, long lines, and stderr) inside real `node-pty` sessions, with 5,000 generator iterations per session. It fed the output into the compiled history and preview path and checked that each writer completed and its tail was drained. The same fixture checkout was used before and after. The generator now respects `--lines`; only `--forever` runs indefinitely.

| Concurrent PTYs | Input (million UTF-16 code units) | Median append time, before → after | Median wall time, before → after |
| --- | ---: | ---: | ---: |
| 1 | 11.7 | 493 ms → 39 ms | 660 ms → 170 ms |
| 10 | 116.6 | 4.82 s → 0.41 s | 5.82 s → 1.16 s |
| 30 | 349.9 | 14.71 s → 1.24 s | 17.48 s → 3.44 s |

Medians of three runs per build on Linux x64, Node 22.19.0. Append time measures only the calls to `appendOutputChunk`; wall time includes writer startup, PTY delivery and the drain handshake. This does not measure VS Code messaging, xterm, React, or the Git topology scan. In the separate synthetic memory benchmark, an unterminated 1 Mi code-unit control left **2 code units** of preview continuation instead of **1,048,576**, and total append time fell from ~335 ms to ~8 ms. Normal 30-session retained heap was still bounded; the sampled first pass was +5.91 MiB above baseline after the change vs +5.73 MiB before it.

The preview now scans printable runs at once and retains only enough state to recognize the end of split controls. Raw PTY output, history limits, delivery, focus, and xterm screen state are unchanged.

## Host-side replay measurement

The replay benchmark runs the compiled `postSessionReplays` with a stub `postMessage` that checks message order, offsets, and exact payloads. Each session starts with 192,000 code units of one-byte raw history. The snapshot case also starts with a synthetic 100,000-code-unit snapshot that is already in memory, with 31,600 code units of raw output after it. The heap delta is the live V8 heap above the loaded-session baseline after forced GC at the first post, when the entire replay batch has been built. Time to first post is sampled in a separate run without forced GC. These are medians of three invocations per build on Linux x64, Node 22.19.0.

| Replay path | Sessions | Extra heap at first post, before → after | Time to first post, before → after |
| --- | ---: | ---: | ---: |
| Snapshot + delta | 1 | 0.18 → 0.03 MiB | 0.167 → 0.041 ms |
| Snapshot + delta | 10 | 1.83 → 0.30 MiB | 1.540 → 0.254 ms |
| Snapshot + delta | 30 | 5.50 → 0.91 MiB | 4.545 → 0.687 ms |
| Raw history only (control) | 30 | 5.50 → 5.50 MiB | 4.504 → 4.223 ms |

The original snapshot path joined all retained history and then sliced it. On this V8 build those slices kept the full joined strings alive until the batch was released. Joining only the raw chunks after the snapshot offset eliminated about 4.6 MiB of transient host heap at 30 sessions. The median post-GC delta after replay returned to within 2 KiB of baseline in every scenario. The raw-history control still joins the full batch by design. Replay message ordering, offsets, history limits, output delivery, and xterm-owned state are unchanged.

This checkpoint is not a full-process peak or a reload latency measurement. The stub does not serialize or queue messages. Use the desktop procedures below to collect reload and input latencies across the real VS Code host and webview.

## No-terminal host topology measurement

The topology benchmark runs the compiled Git scan, workspace-state caching, and terminal-view state render against real Git fixtures. It invalidates both host caches before each cycle and asserts that exactly one state payload was posted with the expected repo/worktree counts and zero sessions. VS Code settings and `postMessage` are stubbed in-process; logging is suppressed and the receiver does not retain the payload. This does **not** measure VS Code indexing, messaging, DOM retention, or frame time.

Linux x64, Node 22.19.0, Git 2.49.0. Timing medians over 30 cycles (three runs of ten after five warmup cycles). Separate heap runs sampled ten cycles after 30 warmup cycles; deltas are relative to the post-GC heap at the end of warmup.

| Fixture (repos / worktrees, 0 sessions) | Median scan + state render, before → after | Final post-GC deltas across runs, before → after |
| --- | ---: | ---: |
| 2 / 20 | 9.9 → 9.8 ms | −1 to −1 → −1 to −1 KiB |
| 10 / 1,000 | 548.4 → 61.8 ms | −6 to +3 → −11 to +37 KiB |

A separate large-fixture CPU sample attributed about 6.1 s of self time to `configuredColors` across 15 refreshes. Each parsed worktree was normalizing the full workspace color map again. Reading it once per repository parse (with no cross-scan cache) reduced that sample to about 0.11 s. Row and session counts were unchanged. The large fixture's post-GC heap fluctuated in both builds but did not rise cycle over cycle; this was a CPU fix, not a retained-heap fix. No evidence here justifies coalescing or virtualizing rows. Desktop heap retainers and detached nodes remain unmeasured.

## Original measured baseline

Linux x64, Node 22.19.0, Git 2.49.0. The benchmark runs the **compiled production output-history and preview code** in isolation with synthetic input. It does not measure node-pty, VS Code messaging, xterm, React, or Git scanning. Figures below are byte deltas from the warmed-up baseline after forced GC (MiB = 1,048,576 bytes). Two runs gave effectively the same retained heap.

| Workload | Observed retained heap above baseline |
| --- | ---: |
| Normal output, 1 / 10 / 30 live sessions after first pass (1 Mi UTF-16 code units per session) | +0.20 / +1.91 / +5.73 MiB |
| 30 sessions, after a second 30 Mi code-unit pass | +4.59 MiB |
| After dropping all 30 session objects | +0.09 MiB |
| One session, 256 Ki code units of unterminated OSC | +0.33 MiB |
| Same session, 1 Mi code units of unterminated OSC | +1.09 MiB |

- **Normal output was bounded in this test.** Host history compacts from 200,000 to 150,000 code units per session (`src/terminalOutput.ts`). The two passes ended at different points in that cycle. Total append time for each 30-session pass was about 1.11–1.14 s; that is cumulative CPU-path time, not frame time. RSS stayed around 114–116 MiB after dropping the sessions, even though live heap returned near baseline. RSS alone is not evidence of a leak.
- **Confirmed growth outside the history cap:** `TerminalControlSanitizer` (`src/terminalControl.ts`) retained the full 1,048,576 code units as pending preview input, while tracked history held only 190,960. Each append rescans the accumulated incomplete control. The first 256 Ki took ~21 ms total; the next 768 Ki took ~301 ms, about 4.7× as much time per input unit. This is an edge-case reproducer, not evidence that typical logs trigger it.
- **Verified Git dataset:** 10 real bare repositories with 1,000 linked worktrees, counted via `git worktree list --porcelain`. Generation and verification took ~20 s (not VS Code load time). Each checkout has one file, so this stresses topology, not indexing a large source tree.

## Reproduce

```sh
npm run compile
node --expose-gc scripts/benchmark-terminal-memory.js > terminal-memory.jsonl
node --expose-gc scripts/benchmark-terminal-replay.js > terminal-replay.jsonl
node scripts/prepare-perf-workspace.js 2 10    # small control
node scripts/prepare-perf-workspace.js 10 100  # large comparison
node scripts/benchmark-terminal-pty.js /path/to/generated/repo-01/worktree-001
node scripts/benchmark-workspace-topology.js /path/to/small.code-workspace 20
node --expose-gc scripts/benchmark-workspace-topology.js /path/to/small.code-workspace 20
# Repeat both topology commands with the large generated workspace and 1000.
```

The workspace generator prints a `.code-workspace` path under a new `wtwm-perf-*` temp directory. It does not modify your existing repositories. Remove the generated directory when done. On desktop VS Code, launch the compiled extension against that workspace (or point the extension-host launch configuration at the generated file):

```sh
code --new-window --extensionDevelopmentPath="$PWD" /path/to/benchmark.code-workspace
```

For a realistic comparison, repeat with a representative local workspace of your own. Record repository, worktree, and checked folder counts; do not share private paths, terminal output, or heap snapshots without reviewing them.

## Measure reload and input in desktop VS Code

Use a development window opened on a generated workspace. Keep **Terminals by Worktree** visible; background tabs and hidden windows throttle animation frames. Record the VS Code version, OS, hardware, whether the extension host is local or remote, and the active/background PTY counts for each run. Desktop timings have not been collected in the remote-only development container.

### Webview reload

1. Open 0, 1, 10, or 30 embedded terminals. For the loaded cases, fill them with the stress fixture below, then wait for output to drain. Run a separate comparison while streaming.
2. From the Command Palette, run **Terminals by Worktree: Profile Webview Reload**. It replaces the webview document but keeps the extension host and PTYs alive. This is not **Developer: Reload Window**, which restarts the extension host and is a cold-start scenario.
3. In the **Terminals by Worktree** output channel, match `terminal webview replay batch` to `terminal webview reload profile` by `reloadId`. The batch reports session and snapshot counts plus the raw-history, serialized snapshot, and delta payload sizes. The result reports `sessionCount`, `failedSessions`, `documentToParsedMs` (all replay writes completed in xterm; for 0 sessions, the batch announcement arrived), `documentToFrameMs` (a frame opportunity after that), and `commandToFrameReportMs` (host command start to receipt of the frame report, including the return message). Record missing reports, session count mismatches, and failures separately rather than averaging them into successful runs. Confirm the active terminal still works and that background terminals still have their scrollback.
4. Capture separate DevTools Performance trace runs and look for `wtwm.webview:reload.replayParsed` and `wtwm.webview:reload.frameOpportunity`. The second animation-frame callback allows an intervening paint; it does not prove compositor presentation. Use the trace to inspect actual frames and scripting/layout cost.

### Keystroke to terminal output

1. In a fresh embedded terminal, run `node /absolute/path/to/scripts/terminal-input-probe.js`. The probe disables local echo and returns a numbered marker for each lowercase `j` received through the PTY. Keep this terminal selected; use other embedded terminals to generate background load. Press Ctrl+C to stop the probe.
2. Open **Developer: Toggle Developer Tools**, select the terminal webview's **inner frame** in the Console context selector (check that `document.querySelector(".terminalSession .xterm-rows")` matches), then run [`profile-terminal-input.devtools.js`](../scripts/profile-terminal-input.devtools.js) as a DevTools snippet. Reinstall it after reloading the webview. Run `window.stopWtwmInputProfile()` in that frame to remove it.
3. Focus the terminal and press `j` once. Wait for `WTWM input profile` before pressing again. `keyToDomMs` covers the real key event, webview/host transport, PTY round trip, and xterm DOM update; `keyToFrameOpportunityMs` adds a frame opportunity. Both use the webview clock. The observer is passive, watches only the active xterm during a sample, and relies on xterm's default DOM renderer. Timeouts are missing echoes, not latency samples. If an echo arrives late or a key was pressed during another sample, restart in a fresh probe terminal before taking more measurements.
4. Repeat after moving focus to a non-editable control **inside the webview** (for example, tab to a worktree disclosure button); the first key should still echo and be reported as `outside-terminal`. Then type `j` in the extension's **Find in terminal** input: the field should receive `j`, and the probe should time out without an echo. Also type `j` in a VS Code editor and a regular VS Code terminal: the key should stay there, with no probe output. Repeat after the profiled reload to check recovery.
5. Take at least 20 non-overlapping samples per input condition. Report median, p95, and timeout count for idle and background-streaming runs separately, with and without xterm focus. Capture timing and DevTools traces in separate runs; the trace includes `wtwm.webview:input.dom` and `wtwm.webview:input.frameOpportunity`.

## Full-extension measurement plan

Run three times per scenario on the same VS Code version and hardware, with other extensions disabled or held constant. Use a fresh development window for each run. Capture extension host and webview separately; renderer or editor activity can make process totals noisy.

| Scenario | Checkpoints | What to collect |
| --- | --- | --- |
| Topology only, no terminals | Open small/large fixtures, wait for indexing to settle, run **Terminals by Worktree: Profile Topology Refresh** ten times, and expand/collapse the same repositories | Extension-host RSS/heap, webview retained heap and DOM nodes, repo/refresh timings. Compare with the same workspace without this extension to identify VS Code's own indexing cost. |
| Terminal load | At 0/1/10/30 idle terminals, while streaming, and after drain | Heap by process, PTY child RSS separately, output queue/history/snapshot sizes, frame trace and input responsiveness. |
| Churn and recovery | Repeat open/stream/close three times; hide/show the terminal view and repeat with a reload separately | Heap after GC at the same idle points, live terminal/DOM counts, replay latency, detached hosts or session retainers. Verify both input fallback after DOM focus loss and editable-control isolation. |

In each embedded terminal under load, run the existing generator with one worker; 30 subprocess writers on one tab are **not** 30 xterm sessions:

```sh
node /absolute/path/to/scripts/terminal-output-stress.js --workers 1 --lines 100000 --profile mixed --stderr-every 7
```

- Use VS Code's **Developer: Open Process Explorer** for process RSS, and **Developer: Toggle Developer Tools** (select the webview frame) for Memory snapshots and Performance traces. For host heap snapshots in a local development window, launch with `--inspect-extensions=9333` and attach a Node inspector. Compare post-GC heap at idle checkpoints; use separate trace runs for timing to avoid profiler and snapshot overhead bias.
- The generated workspace enables existing timing markers and sampled render telemetry; inspect the **Terminals by Worktree** output channel. The render duration is not total frame cost. Measure extension UI scripting/layout in traces against the 1–2 ms UI budget and look for frames over 16.67 ms during interaction.
### On-demand checkpoints

Run **Terminals by Worktree: Capture Performance Checkpoint** while the terminal view is visible. Pair `performance checkpoint host` and `performance checkpoint webview` by `checkpointId`. They sample at different times (host before the request, webview on receipt); use repeated samples under steady load rather than interpreting a single pair as atomic. Missing replies are not zero counts. No output, paths, or session IDs are recorded by these checkpoints.

- **Streaming:** sample during sustained output and after drain. Compare `pendingChars`, `maxSessionPendingChars`, `pausedSessions`, `inFlightChars`, and `ackAgeMs` across samples. ACK age is time since the sole outstanding live post, or `null` when none is outstanding. The host pauses a session at 512,000 pending code units and resumes at or below 128,000 after an ACK; a PTY callback can overshoot the high watermark. Compare `historyChars` and `snapshotChars` separately from delivery. All `*Chars` fields count UTF-16 code units, not allocated bytes; strings can share backing storage. Webview `queuedWrites`/`queuedChars` exclude the writes already submitted to xterm (`activeWrites`). Do not infer memory from these queues alone.
- **Drain and reload:** capture a pair before reload and again after the reload report and drain. Compare equal host and xterm session counts and verify inactive scrollback. `initialReplayPending` describes host posting, not xterm parsing; the reload report covers xterm write completion. Use allocation traces to attribute transient peak memory to replay or snapshots; the batch counters only describe logical payload sizes. Keep timing runs separate from heap snapshots and manual checkpoints.
- **Topology only:** use **Profile Topology Refresh** (rescans and re-renders the terminal view without reloading its document). Wait for the new state and the UI to settle after each refresh. Sample in the same expanded state, with `renderPending` false and zero host sessions and xterms. Compare connected `repoRows`, `worktreeRows`, and `terminalRows` for each fixture and build; use heap snapshot retainers to identify any *detached* nodes or obsolete workspace state. Reject comparisons with unequal row/session counts or cycle-over-cycle post-GC growth after warmup.

## What to improve, in order

1. **Done: fix the measured preview edge case.** Keep the benchmarks and split-sequence regression tests as a guard for bounded pending state and normal-stream performance. Do not change the raw PTY stream or implement terminal screen state outside xterm.
2. **Done: reduce host-side snapshot replay allocation.** The replay benchmark confirmed that slicing a full history join kept more host heap alive than needed; snapshot replay now joins only its delta. Raw-history replay still materializes a batch. Measure its contribution in a desktop reload trace before changing batching or limits.
3. **Pending desktop measurement: live terminals and end-to-end replay.** Use the checkpoints to establish the ACK and queue plateau before changing delivery. If replay or snapshots dominate, reduce simultaneous transient payloads while retaining xterm-owned state, scrollback, and output ordering. Do not infer a leak from intentionally retained hidden terminals.
4. **Host topology measured separately; desktop retainers still pending.** The large no-terminal fixture exposed repeated color-map normalization, not cycle-over-cycle host heap growth. Confirm the desktop row counts and retainers before considering batching or virtualization.
