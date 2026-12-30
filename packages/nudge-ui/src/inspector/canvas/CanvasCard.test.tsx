// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement, type ReactElement } from "react";
import { CanvasCard } from "./CanvasCard.tsx";
import { CanvasCardHeader } from "./CanvasCardHeader.tsx";
import { PROTOCOL_VERSION } from "./frameProtocol.ts";
import { activateIframeWorkspace, getCanvasCards, hydrateCanvasStore, navigateCard, resizeCard, selectCard, type CanvasCard as CanvasCardData, useCanvasCards } from "./canvasStore.ts";
import { configureNudgeUiRuntime } from "../runtime/runtimeConfig.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface PostedMessage {
  type: string;
  protocolVersion: number;
  cardId?: string;
}

describe("CanvasCard renderer handshake", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;
  let posted: PostedMessage[];
  let contentWindow: { postMessage: (msg: unknown, origin: string) => void };

  beforeEach(() => {
    configureNudgeUiRuntime({
      projectId: "test-project",
      host: "vite-react",
      framework: "React",
      stylingSystem: "CSS custom properties",
      stylingDialects: [],
      capabilities: { componentSemantics: true },
      tokenCatalog: [],
      tokens: [],
      tokenDiagnostics: [],
      tokenGeneration: "",
      componentContracts: [],
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    posted = [];
    contentWindow = {
      postMessage: (msg) => {
        posted.push(msg as PostedMessage);
      },
    };
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    host.remove();
  });

  function renderCard(card: CanvasCardData): void {
    root = createRoot(host);
    act(() => {
      root!.render(createElement(CanvasCard, { card }));
    });
  }

  function StoreBackedCard(): ReactElement | null {
    const card = useCanvasCards()[0];
    return card ? createElement(CanvasCard, { card }) : null;
  }

  function pointerEvent(type: string, clientX: number, clientY: number, pointerId = 1): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      clientX: { value: clientX },
      clientY: { value: clientY },
      pointerId: { value: pointerId },
    });
    return event;
  }

  function keyEvent(key: string, shiftKey = false): KeyboardEvent {
    return new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      shiftKey,
    });
  }

  function mockPointerCapture(element: HTMLElement): {
    setPointerCapture: ReturnType<typeof vi.fn>;
    releasePointerCapture: ReturnType<typeof vi.fn>;
  } {
    const captured = new Set<number>();
    const setPointerCapture = vi.fn((pointerId: number) => captured.add(pointerId));
    const releasePointerCapture = vi.fn((pointerId: number) => captured.delete(pointerId));
    Object.defineProperties(element, {
      setPointerCapture: { value: setPointerCapture },
      hasPointerCapture: { value: (pointerId: number) => captured.has(pointerId) },
      releasePointerCapture: { value: releasePointerCapture },
    });
    return { setPointerCapture, releasePointerCapture };
  }

  function mountCard(): HTMLElement {
    const iframe = document.createElement("iframe");
    Object.defineProperty(iframe, "contentWindow", { value: contentWindow });
    const originalCreateElement = document.createElement.bind(document);
    const card = {
      id: "card-7",
      content: { kind: "route" as const, url: window.location.href },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    root = createRoot(host);
    const rendered = createElement(CanvasCard, { card });
    act(() => {
      root!.render(rendered);
    });
    const actual = host.querySelector("iframe");
    if (!actual) throw new Error("card did not mount an iframe");
    Object.defineProperty(actual, "contentWindow", { value: contentWindow });
    void originalCreateElement;
    void iframe;
    return actual;
  }

  function messageFromFrame(data: unknown): MessageEvent {
    return new MessageEvent("message", {
      origin: window.location.origin,
      source: contentWindow as unknown as MessageEventSource,
      data,
    });
  }

  it("answers a renderer-hello solicitation with parent-ready identity", () => {
    const iframe = mountCard();

    act(() => {
      window.dispatchEvent(messageFromFrame({
        type: "renderer-hello",
        protocolVersion: PROTOCOL_VERSION,
      }));
    });

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      type: "parent-ready",
      protocolVersion: PROTOCOL_VERSION,
      cardId: "card-7",
    });
    void iframe;
  });

  it("ignores hello solicitations from other protocol versions", () => {
    mountCard();

    act(() => {
      window.dispatchEvent(messageFromFrame({
        type: "renderer-hello",
        protocolVersion: PROTOCOL_VERSION - 1,
      }));
    });

    expect(posted).toHaveLength(0);
  });

  it("ignores messages whose source is not this card's frame", () => {
    mountCard();

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        origin: window.location.origin,
        source: null,
        data: { type: "renderer-hello", protocolVersion: PROTOCOL_VERSION },
      }));
    });

    expect(posted).toHaveLength(0);
  });

  it("shows the frame URL in the header instead of its dimensions", () => {
    const card: CanvasCardData = {
      id: "card-dimensions",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 20,
      y: 30,
      width: 1440.4,
      height: 899.6,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    root = createRoot(host);
    act(() => {
      root!.render(createElement(StoreBackedCard));
    });

    const url = () => host.querySelector<HTMLInputElement>(
      `[data-test="canvas-card-url-${card.id}"]`,
    )?.value;
    const expectedPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;

    expect(url()).toBe(expectedPath);

    act(() => resizeCard(card.id, 1024, 768));

    expect(url()).toBe(expectedPath);
  });

  it("shows the full URL only while the URL field is being edited", () => {
    const card: CanvasCardData = {
      id: "card-url-editing",
      content: { kind: "route", url: new URL("/playground?tab=canvas", window.location.href).href },
      title: null,
      x: 20,
      y: 30,
      width: 1440,
      height: 900,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    root = createRoot(host);
    act(() => {
      root!.render(createElement(StoreBackedCard));
    });

    const input = host.querySelector<HTMLInputElement>(`[data-test="canvas-card-url-${card.id}"]`);
    if (!input) throw new Error("URL field did not mount");

    expect(input.value).toBe("/playground?tab=canvas");

    act(() => input.focus());
    expect(input.value).toBe(new URL("/playground?tab=canvas", window.location.href).href);

    act(() => input.blur());
    expect(input.value).toBe("/playground?tab=canvas");
  });

  it("loads an explicit restored fragment requested after the iframe mounts", () => {
    const previous = new URL("/playground#previous", window.location.href).href;
    const requested = new URL("/playground#requested", window.location.href).href;
    const card: CanvasCardData = {
      id: "card-restored-route",
      content: { kind: "route", url: previous },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    root = createRoot(host);
    act(() => {
      root!.render(createElement(StoreBackedCard));
    });

    const iframe = host.querySelector("iframe");
    expect(iframe?.getAttribute("src")).toBe(previous);

    act(() => {
      activateIframeWorkspace(requested, { width: 1200, height: 800 });
    });

    expect(iframe?.getAttribute("src")).toBe(requested);
  });

  it("has no frame until its page is near the view, and then opens the address it has by then", async () => {
    vi.useFakeTimers();
    try {
      const url = (path: string): string => window.location.origin + path;
      const near = { id: "card-1", content: { kind: "route" as const, url: url("/one") }, title: null, x: 0, y: 0, width: 800, height: 600 };
      const far = { ...near, id: "card-2", content: { kind: "route" as const, url: url("/two") }, x: 50_000 };
      hydrateCanvasStore([near, far], { x: 0, y: 0, zoom: 1 }, near.id, "canvas");
      const FarCard = (): ReactElement | null => {
        const card = useCanvasCards()[1];
        return card ? createElement(CanvasCard, { card }) : null;
      };
      root = createRoot(host);
      act(() => root!.render(createElement(FarCard)));
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(host.querySelector("iframe")).toBeNull();
      expect(host.querySelector('[data-test="canvas-card-error-card-2"]'), "A page that waits is not late").toBeNull();

      act(() => navigateCard("card-2", url("/three")));
      expect(host.querySelector("iframe")).toBeNull();
      act(() => selectCard("card-2"));
      expect(host.querySelector("iframe")!.src).toBe(url("/three"));
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(host.querySelector('[data-test="canvas-card-error-card-2"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the selected card to the focused preview", () => {
    const card: CanvasCardData = {
      id: "card-focus-preview",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    const onShowFocus = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(createElement(CanvasCard, { card, onShowFocus }));
    });

    const control = host.querySelector(`[data-test="canvas-card-focus-${card.id}"]`);
    if (!(control instanceof HTMLButtonElement)) throw new Error("Focus control did not mount");
    act(() => control.click());

    expect(control.getAttribute("aria-label")).toBe("Focus");
    expect(onShowFocus).toHaveBeenCalledWith(card.id);
  });

  it("opens focus view when the header is double-clicked, but not the URL field", () => {
    const card: CanvasCardData = {
      id: "card-focus-double-click",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    const onShowFocus = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(createElement(CanvasCard, { card, onShowFocus }));
    });

    const bar = host.querySelector(`[data-test="canvas-card-drag-${card.id}"]`);
    const url = host.querySelector(`[data-test="canvas-card-url-${card.id}"]`);
    if (!bar || !url) throw new Error("Card header did not mount");

    act(() => url.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(onShowFocus).not.toHaveBeenCalled();

    act(() => bar.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(onShowFocus).toHaveBeenCalledWith(card.id);
  });

  it("moves the card when dragging from the dimension surface", () => {
    const card: CanvasCardData = {
      id: "card-drag-surface",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 40,
      y: 60,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    renderCard(card);

    const dragSurface = host.querySelector(
      `[data-test="canvas-card-drag-${card.id}"]`,
    );
    if (!(dragSurface instanceof HTMLElement)) throw new Error("drag surface did not mount");
    Object.defineProperty(dragSurface, "setPointerCapture", { value: () => {} });

    act(() => {
      dragSurface.dispatchEvent(pointerEvent("pointerdown", 100, 200));
      window.dispatchEvent(pointerEvent("pointermove", 160, 260));
    });

    expect(getCanvasCards()[0]).toMatchObject({ x: 100, y: 120 });

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", 160, 260));
    });
  });

  it("moves only the dragged linked frame at canvas zoom", () => {
    const source: CanvasCardData = {
      id: "linked-source",
      content: { kind: "route", url: window.location.href }, title: null,
      x: 40, y: 60, width: 800, height: 600,
    };
    const linked = { ...source, id: "linked-copy", x: 900 };
    hydrateCanvasStore([source, linked], { x: 0, y: 0, zoom: 0.5 });
    renderCard(source);
    const label = host.querySelector<HTMLElement>(`[data-test="canvas-card-drag-${source.id}"]`)!;
    Object.defineProperty(label, "setPointerCapture", { value: () => {} });

    act(() => {
      label.dispatchEvent(pointerEvent("pointerdown", 100, 200));
      window.dispatchEvent(pointerEvent("pointermove", 160, 230));
      window.dispatchEvent(pointerEvent("pointermove", 180, 240));
      window.dispatchEvent(pointerEvent("pointerup", 180, 240));
    });

    expect(getCanvasCards()).toMatchObject([
      { id: source.id, x: 200, y: 140 },
      { id: linked.id, x: 900, y: 60 },
    ]);
  });

  it("resizes from every handle with direction-aware keyboard steps", () => {
    const card: CanvasCardData = {
      id: "card-keyboard-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 800,
      height: 600,
    };
    const cases = [
      { direction: "top-left", key: "ArrowLeft", expected: { x: 80, width: 820, y: 80, height: 600 } },
      { direction: "top", key: "ArrowUp", expected: { x: 100, width: 800, y: 60, height: 620 } },
      { direction: "top-right", key: "ArrowRight", expected: { x: 100, width: 820, y: 80, height: 600 } },
      { direction: "right", key: "ArrowRight", expected: { x: 100, width: 820, y: 80, height: 600 } },
      { direction: "bottom-right", key: "ArrowDown", shiftKey: true, expected: { x: 100, width: 800, y: 80, height: 640 } },
      { direction: "bottom", key: "ArrowDown", expected: { x: 100, width: 800, y: 80, height: 620 } },
      { direction: "bottom-left", key: "ArrowLeft", expected: { x: 80, width: 820, y: 80, height: 600 } },
      { direction: "left", key: "ArrowLeft", expected: { x: 80, width: 820, y: 80, height: 600 } },
    ];
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    root = createRoot(host);
    act(() => {
      root!.render(createElement(StoreBackedCard));
    });

    const globalKeydown = vi.fn();
    window.addEventListener("keydown", globalKeydown);
    try {
      for (const resizeCase of cases) {
        act(() => {
          hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
        });
        const resizeHandle = host.querySelector(
          `[data-resize-direction="${resizeCase.direction}"]`,
        );
        if (!(resizeHandle instanceof HTMLElement)) {
          throw new Error(`${resizeCase.direction} resize handle did not mount`);
        }

        act(() => {
          resizeHandle.dispatchEvent(keyEvent(resizeCase.key, resizeCase.shiftKey));
        });

        expect(getCanvasCards()[0]).toMatchObject(resizeCase.expected);
      }
    } finally {
      window.removeEventListener("keydown", globalKeydown);
    }
    expect(globalKeydown).not.toHaveBeenCalled();
  });

  it("resizes horizontally from the left edge and releases pointer capture", () => {
    const card: CanvasCardData = {
      id: "card-left-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    renderCard(card);

    const resizeHandle = host.querySelector(
      `[data-test="canvas-card-resize-${card.id}-left"]`,
    );
    if (!(resizeHandle instanceof HTMLElement)) throw new Error("left resize handle did not mount");
    const capture = mockPointerCapture(resizeHandle);

    act(() => {
      resizeHandle.dispatchEvent(pointerEvent("pointerdown", 100, 200));
      window.dispatchEvent(pointerEvent("pointermove", 60, 200));
    });

    expect(getCanvasCards()[0]).toMatchObject({ x: 60, y: 80, width: 840, height: 600 });
    expect(capture.setPointerCapture).toHaveBeenCalledWith(1);

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", 60, 200));
    });

    expect(capture.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("resizes vertically from the top edge while preserving the bottom edge", () => {
    const card: CanvasCardData = {
      id: "card-top-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    renderCard(card);

    const resizeHandle = host.querySelector(
      `[data-test="canvas-card-resize-${card.id}-top"]`,
    );
    if (!(resizeHandle instanceof HTMLElement)) throw new Error("top resize handle did not mount");
    mockPointerCapture(resizeHandle);

    act(() => {
      resizeHandle.dispatchEvent(pointerEvent("pointerdown", 400, 80));
      window.dispatchEvent(pointerEvent("pointermove", 400, 50));
      window.dispatchEvent(pointerEvent("pointerup", 400, 50));
    });

    expect(getCanvasCards()[0]).toMatchObject({ x: 100, y: 50, width: 800, height: 630 });
  });

  it("resizes both dimensions from a corner handle", () => {
    const card: CanvasCardData = {
      id: "card-corner-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    renderCard(card);

    const resizeHandle = host.querySelector(
      `[data-test="canvas-card-resize-${card.id}-top-left"]`,
    );
    if (!(resizeHandle instanceof HTMLElement)) throw new Error("top-left resize handle did not mount");
    mockPointerCapture(resizeHandle);

    act(() => {
      resizeHandle.dispatchEvent(pointerEvent("pointerdown", 100, 80));
      window.dispatchEvent(pointerEvent("pointermove", 60, 50));
      window.dispatchEvent(pointerEvent("pointerup", 60, 50));
    });

    expect(getCanvasCards()[0]).toMatchObject({ x: 60, y: 50, width: 840, height: 630 });
  });

  it("resizes a focused frame's width from either side while it stays centred", () => {
    const card: CanvasCardData = {
      id: "card-focus-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 600,
      height: 400,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 0.5 });
    root = createRoot(host);
    act(() => {
      root!.render(createElement(CanvasCard, { card, presentation: "focus" }));
    });

    const handles = [...host.querySelectorAll<HTMLElement>("[data-resize-direction]")].map((handle) => handle.dataset.resizeDirection);
    expect(handles).toEqual(["right", "left"]);
    const cardElement = host.querySelector<HTMLElement>(`[data-card-id="${card.id}"]`);
    const right = host.querySelector<HTMLElement>(`[data-test="canvas-card-resize-${card.id}-right"]`);
    if (!cardElement || !right) throw new Error("focus resize handles did not mount");
    Object.defineProperty(cardElement, "offsetWidth", { configurable: true, value: 600 });
    Object.defineProperty(host, "clientWidth", { configurable: true, value: 1200 });
    mockPointerCapture(right);

    act(() => {
      right.dispatchEvent(pointerEvent("pointerdown", 900, 200));
      window.dispatchEvent(pointerEvent("pointermove", 950, 200));
      window.dispatchEvent(pointerEvent("pointerup", 950, 200));
    });
    expect(getCanvasCards()[0]).toMatchObject({ x: 100, y: 80, width: 700, height: 400 });

    act(() => {
      right.dispatchEvent(pointerEvent("pointerdown", 900, 200, 2));
      window.dispatchEvent(pointerEvent("pointermove", 1_190, 200, 2));
      window.dispatchEvent(pointerEvent("pointerup", 1_190, 200, 2));
    });
    expect(getCanvasCards()[0]).toMatchObject({ width: 1200 });
  });

  it("stops a resize on pointer cancel and keeps the minimum dimensions", () => {
    const card: CanvasCardData = {
      id: "card-cancel-resize",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 100,
      y: 80,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    renderCard(card);

    const resizeHandle = host.querySelector(
      `[data-test="canvas-card-resize-${card.id}-left"]`,
    );
    if (!(resizeHandle instanceof HTMLElement)) throw new Error("left resize handle did not mount");
    const capture = mockPointerCapture(resizeHandle);

    act(() => {
      resizeHandle.dispatchEvent(pointerEvent("pointerdown", 100, 200));
      window.dispatchEvent(pointerEvent("pointermove", 1_000, 200));
      window.dispatchEvent(pointerEvent("pointercancel", 1_000, 200));
      window.dispatchEvent(pointerEvent("pointermove", 900, 200));
    });

    expect(getCanvasCards()[0]).toMatchObject({ x: 700, width: 200 });
    expect(capture.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("leaves zoom scaling of its chrome to the board", () => {
    const card: CanvasCardData = {
      id: "card-resize-scale",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 0.5 });
    renderCard(card);

    const cardElement = host.querySelector<HTMLElement>(`[data-card-id="${card.id}"]`);
    const resizeHandle = host.querySelector<HTMLElement>(`[data-test="canvas-card-resize-${card.id}"]`);
    if (!cardElement || !resizeHandle) throw new Error("card did not mount");

    expect(cardElement.style.getPropertyValue("--canvas-toolbar-scale")).toBe("");
    expect(resizeHandle.style.transform).toBe("");
    expect(resizeHandle.style.transformOrigin).toBe("right bottom");
  });

  it("takes the requested frame off the canvas from its more menu", async () => {
    const removed: CanvasCardData = {
      id: "card-to-delete",
      content: { kind: "route", url: window.location.href },
      title: "Remove this frame",
      x: 0, y: 0, width: 800, height: 600,
    };
    const remaining = { ...removed, id: "card-to-keep", title: "Keep this frame", x: 840 };
    hydrateCanvasStore([removed, remaining], { x: 0, y: 0, zoom: 1 });
    renderCard(removed);
    const more = host.querySelector<HTMLButtonElement>(`[data-test="canvas-card-more-${removed.id}"]`);
    if (!more) throw new Error("More frame actions control did not mount");
    await act(async () => more.click());
    const control = document.querySelector<HTMLElement>(`[data-test="canvas-card-remove-${removed.id}"]`);
    if (!control) throw new Error("Remove frame control did not mount");
    expect(document.querySelector(`[data-test="canvas-card-delete-${removed.id}"]`), "It has no file to delete").toBeNull();

    await act(async () => control.click());

    expect(getCanvasCards().map((card) => card.id)).toEqual(["card-to-keep"]);
  });

  it("duplicates an unlinked frame as another HTML copy from its more menu", async () => {
    const card: CanvasCardData = {
      id: "card-unlinked",
      content: { kind: "iteration", artifactId: "artifact-1", sourceUrl: window.location.href },
      title: "Unlinked frame",
      x: 0, y: 0, width: 800, height: 600,
    };
    const onCreateIteration = vi.fn();
    const onDuplicate = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(createElement(CanvasCardHeader, {
        card, label: "Unlinked frame", canRemove: true, iterationBusy: false, iterationDisabled: false, iterationError: null,
        onDuplicate, onCreateIteration, onRemove: () => undefined, onNavigate: () => undefined, onPointerDown: () => undefined,
      }));
    });

    expect(host.querySelector(`[data-test="canvas-card-create-iteration-${card.id}"]`)).toBeNull();
    const more = host.querySelector<HTMLButtonElement>(`[data-test="canvas-card-more-${card.id}"]`);
    if (!more) throw new Error("More frame actions control did not mount");
    await act(async () => more.click());
    const duplicate = document.querySelector<HTMLElement>(`[data-test="canvas-card-duplicate-${card.id}"]`);
    if (!duplicate) throw new Error("Duplicate control did not mount");
    await act(async () => duplicate.click());

    expect(onCreateIteration).toHaveBeenCalledTimes(1);
    expect(onDuplicate).not.toHaveBeenCalled();
  });

  it("omits frame actions that have no handler", () => {
    const card: CanvasCardData = {
      id: "card-actions-removed",
      content: { kind: "route", url: window.location.href },
      title: null,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    renderCard(card);

    expect(host.querySelector(`[data-test="canvas-card-focus-${card.id}"]`)).toBeNull();
    expect(host.querySelector(`[data-test="canvas-card-duplicate-${card.id}"]`)).toBeNull();
    expect(host.querySelector(`[data-test="canvas-card-create-iteration-${card.id}"]`)).toBeNull();
  });

});
