// Run as a Chromium DevTools snippet in the terminal webview's inner frame.
(() => {
  const sampleTimeoutMs = 5_000;
  const marker = /WTWM-PROBE:(\d{6})/g;
  let stopSample;
  window.stopWtwmInputProfile?.();

  function latestMarker(rows) {
    let latest = 0;
    for (const match of rows.textContent.matchAll(marker)) {
      latest = Math.max(latest, Number(match[1]));
    }
    return latest;
  }

  function handleKey(event) {
    if (
      stopSample ||
      !event.isTrusted ||
      event.repeat ||
      event.isComposing ||
      event.key !== "j" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      document.visibilityState !== "visible"
    )
      return;

    const host = [...document.querySelectorAll(".terminalSession")].find(
      (element) => element.style.display === "block",
    );
    const rows = host?.querySelector(".xterm-rows");
    if (!rows) return;
    const source = host.contains(event.target)
      ? "terminal"
      : "outside-terminal";
    const start = event.timeStamp;
    const previous = latestMarker(rows);
    const observer = new MutationObserver(() => {
      if (latestMarker(rows) <= previous) return;
      observer.disconnect();
      clearTimeout(timeout);
      const rendered = performance.now();
      measure("dom", start, rendered);
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => {
          const frame = performance.now();
          stopSample();
          if (
            !rows.isConnected ||
            host.style.display === "none" ||
            document.visibilityState !== "visible"
          )
            return;
          measure("frameOpportunity", start, frame);
          console.info("WTWM input profile", {
            source,
            keyToDomMs: Number((rendered - start).toFixed(2)),
            keyToFrameOpportunityMs: Number((frame - start).toFixed(2)),
          });
        });
      });
    });
    let firstFrame = 0;
    let secondFrame = 0;
    const timeout = setTimeout(() => {
      stopSample();
      console.warn("WTWM input profile: no echo observed", {
        source,
        timeoutMs: sampleTimeoutMs,
      });
    }, sampleTimeoutMs);
    stopSample = () => {
      observer.disconnect();
      clearTimeout(timeout);
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      stopSample = undefined;
    };
    observer.observe(rows, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }

  function measure(suffix, start, end) {
    const name = `wtwm.webview:input.${suffix}`;
    performance.measure(name, { start, end });
    performance.clearMeasures(name);
  }

  window.addEventListener("keydown", handleKey, {
    capture: true,
    passive: true,
  });
  window.stopWtwmInputProfile = () => {
    window.removeEventListener("keydown", handleKey, true);
    stopSample?.();
    delete window.stopWtwmInputProfile;
  };
  console.info(
    "WTWM input profile armed; focus the probe terminal and press j.",
  );
})();
