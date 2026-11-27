import { createContext, useContext } from "react";
import type { ContextMenuItem } from "../types";

export interface VsCodeApi {
  postMessage(message: Record<string, unknown>): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export const VsCodeContext = createContext<VsCodeApi | null>(null);

export function useVsCode(): VsCodeApi {
  const api = useContext(VsCodeContext);
  if (!api) throw new Error("useVsCode must be used within VsCodeContext");
  return api;
}

export function postMessage(api: VsCodeApi, message: Record<string, unknown>) {
  api.postMessage(message);
}

let closeCurrentContextMenu: (() => void) | undefined;

function contextMenuOffset(anchor: number, size: number, viewport: number) {
  const preferred =
    anchor + size > viewport && anchor >= size ? anchor - size : anchor;
  return Math.max(0, Math.min(preferred, viewport - size));
}

export function showContextMenu(
  event: React.MouseEvent,
  items: ContextMenuItem[],
  onAction: (message: Record<string, unknown>) => void,
) {
  event.preventDefault();
  event.stopPropagation();
  closeCurrentContextMenu?.();

  const menu = document.createElement("div");
  menu.className = "contextMenu";
  const { clientX, clientY } = event;
  const positionMenu = () => {
    const { clientWidth, clientHeight } = document.documentElement;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${String(contextMenuOffset(clientX, width, clientWidth))}px`;
    menu.style.top = `${String(contextMenuOffset(clientY, height, clientHeight))}px`;
  };

  const close = () => {
    menu.remove();
    window.removeEventListener("resize", positionMenu);
    document.removeEventListener("click", handleOutsideMouse);
    document.removeEventListener("contextmenu", handleOutsideMouse);
    if (closeCurrentContextMenu === close) {
      closeCurrentContextMenu = undefined;
    }
  };

  const handleOutsideMouse = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) {
      close();
    }
  };

  for (const item of items) {
    const btn = document.createElement("button");
    btn.textContent = item.label;
    btn.onclick = (e) => {
      e.stopPropagation();
      close();
      onAction(item.message);
    };
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);
  positionMenu();
  window.addEventListener("resize", positionMenu);
  closeCurrentContextMenu = close;

  setTimeout(() => {
    if (closeCurrentContextMenu === close) {
      document.addEventListener("click", handleOutsideMouse);
      document.addEventListener("contextmenu", handleOutsideMouse);
    }
  }, 0);
}
