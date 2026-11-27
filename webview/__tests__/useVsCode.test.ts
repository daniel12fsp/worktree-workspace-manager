import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { showContextMenu, postMessage, VsCodeApi } from "../hooks/useVsCode";

describe("useVsCode", () => {
  it("exports postMessage function", () => {
    expect(typeof postMessage).toBe("function");
  });

  it("exports showContextMenu function", () => {
    expect(typeof showContextMenu).toBe("function");
  });
});

describe("postMessage", () => {
  it("calls api.postMessage with the message", () => {
    const mockApi: VsCodeApi = {
      postMessage: vi.fn(),
      getState: vi.fn(),
      setState: vi.fn(),
    };
    const message = { type: "test", data: "hello" };
    postMessage(mockApi, message);
    expect(mockApi.postMessage).toHaveBeenCalledWith(message);
  });
});

describe("showContextMenu", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    document.body.click();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("creates a menu element on right-click", () => {
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 100,
      clientY: 200,
    } as unknown as React.MouseEvent;

    const items = [{ label: "Action 1", message: { type: "action1" } }];
    const onAction = vi.fn();

    showContextMenu(event, items, onAction);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();

    const menu = document.querySelector(".contextMenu");
    expect(menu).toBeTruthy();
    expect(menu?.querySelector("button")?.textContent).toBe("Action 1");
  });

  it.each([
    { x: 20, y: 30, width: 180, height: 120, left: 20, top: 30 },
    { x: 315, y: 195, width: 180, height: 120, left: 135, top: 75 },
    { x: 160, y: 90, width: 180, height: 120, left: 140, top: 80 },
    { x: 160, y: 90, width: 320, height: 200, left: 0, top: 0 },
  ])(
    "fits the popup at ($x, $y) inside the webview",
    ({ x, y, width, height, left, top }) => {
      vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
        320,
      );
      vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
        200,
      );
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, width, height),
      );
      const event = {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        clientX: x,
        clientY: y,
      } as unknown as React.MouseEvent;
      showContextMenu(event, [{ label: "Action", message: {} }], vi.fn());

      const menu = document.querySelector<HTMLElement>(".contextMenu");
      expect(menu?.style.left).toBe(`${String(left)}px`);
      expect(menu?.style.top).toBe(`${String(top)}px`);
    },
  );

  it("repositions the open popup when the webview shrinks", () => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      400,
    );
    const viewportHeight = vi
      .spyOn(document.documentElement, "clientHeight", "get")
      .mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 180, 120),
    );
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 20,
      clientY: 150,
    } as unknown as React.MouseEvent;
    showContextMenu(event, [{ label: "Action", message: {} }], vi.fn());

    const menu = document.querySelector<HTMLElement>(".contextMenu");
    expect(menu?.style.top).toBe("150px");
    viewportHeight.mockReturnValue(200);
    window.dispatchEvent(new Event("resize"));
    expect(menu?.style.top).toBe("30px");
  });

  it("calls onAction when button is clicked", () => {
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 100,
      clientY: 200,
    } as unknown as React.MouseEvent;

    const items = [{ label: "Do Thing", message: { type: "doThing" } }];
    const onAction = vi.fn();

    showContextMenu(event, items, onAction);

    const button = document.querySelector(
      ".contextMenu button",
    ) as HTMLButtonElement;
    button.click();

    expect(onAction).toHaveBeenCalledWith({ type: "doThing" });
  });

  it("removes menu on outside click", () => {
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 100,
      clientY: 200,
    } as unknown as React.MouseEvent;

    showContextMenu(event, [{ label: "X", message: {} }], vi.fn());

    expect(document.querySelector(".contextMenu")).toBeTruthy();

    vi.advanceTimersByTime(10);
    document.body.click();

    expect(document.querySelector(".contextMenu")).toBeFalsy();
  });

  it("removes menu on outside right click", () => {
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 100,
      clientY: 200,
    } as unknown as React.MouseEvent;

    showContextMenu(event, [{ label: "X", message: {} }], vi.fn());

    vi.advanceTimersByTime(10);
    document.body.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true }),
    );

    expect(document.querySelector(".contextMenu")).toBeFalsy();
  });

  it("replaces an existing menu when opening another menu", () => {
    const firstEvent = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 100,
      clientY: 200,
    } as unknown as React.MouseEvent;
    const secondEvent = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 300,
      clientY: 400,
    } as unknown as React.MouseEvent;

    showContextMenu(firstEvent, [{ label: "First", message: {} }], vi.fn());
    showContextMenu(secondEvent, [{ label: "Second", message: {} }], vi.fn());

    const menus = document.querySelectorAll(".contextMenu");
    expect(menus).toHaveLength(1);
    expect(menus[0].querySelector("button")?.textContent).toBe("Second");
  });
});
