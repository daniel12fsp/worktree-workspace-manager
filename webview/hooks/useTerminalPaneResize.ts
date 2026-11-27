import { useCallback, useRef, useState } from "react";
import type { MouseEvent, RefObject } from "react";
import type { TerminalsLayoutOrder } from "../types";

export function useTerminalPaneResize(
  splitContainerRef: RefObject<HTMLDivElement | null>,
  layoutOrder: TerminalsLayoutOrder | undefined,
  resize: () => void,
) {
  const [terminalPanePercent, setTerminalPanePercent] = useState(65);
  const terminalPanePercentRef = useRef(terminalPanePercent);
  terminalPanePercentRef.current = terminalPanePercent;
  const handleResizeMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      const container = splitContainerRef.current;
      if (!container) return;

      let resizeFrame = 0;
      let pendingClientX = event.clientX;

      const updateWidth = (clientX: number) => {
        resizeFrame = 0;
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const rawPercent =
          layoutOrder !== "selectorFirst"
            ? ((clientX - rect.left) / rect.width) * 100
            : ((rect.right - clientX) / rect.width) * 100;
        const nextPercent = Math.min(85, Math.max(25, rawPercent));
        if (Math.abs(nextPercent - terminalPanePercentRef.current) < 0.1) {
          return;
        }
        terminalPanePercentRef.current = nextPercent;
        setTerminalPanePercent(nextPercent);
        resize();
      };

      const scheduleUpdateWidth = (clientX: number) => {
        pendingClientX = clientX;
        if (resizeFrame) return;
        resizeFrame = -1;
        const frame = requestAnimationFrame(() => {
          updateWidth(pendingClientX);
        });
        if (resizeFrame === -1) resizeFrame = frame;
      };

      const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
        scheduleUpdateWidth(moveEvent.clientX);
      };
      const handleMouseUp = (upEvent: globalThis.MouseEvent) => {
        document.body.classList.remove("resizingLayout");
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        if (resizeFrame > 0) cancelAnimationFrame(resizeFrame);
        updateWidth(upEvent.clientX);
        resize();
      };

      document.body.classList.add("resizingLayout");
      scheduleUpdateWidth(event.clientX);
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [splitContainerRef, layoutOrder, resize],
  );
  return { terminalPanePercent, handleResizeMouseDown };
}
