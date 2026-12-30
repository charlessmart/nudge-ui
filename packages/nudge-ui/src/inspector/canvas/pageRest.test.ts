// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasFrame } from "./canvasFrame.ts";

const frames = new Map<string, CanvasFrame>();
let active = "one";
const listeners = { cards: () => {}, messages: (_: unknown) => {} };

vi.mock("./projection.ts", () => ({ getRegisteredFrames: () => frames, subscribeFrameRegistry: () => () => {} }));
vi.mock("./canvasStore.ts", () => ({ subscribeCanvasCards: (cb: () => void) => { listeners.cards = cb; return () => {}; } }));
vi.mock("./frameActivity.ts", () => ({ getActiveCardId: () => active }));
vi.mock("./rendererMessageRouter.ts", () => ({
  subscribeCanvasRendererMessages: (cb: (event: unknown) => void) => { listeners.messages = cb; return () => {}; },
}));
const posted: Array<[string, boolean]> = [];
vi.mock("./frameConnection.ts", () => ({
  connectFrame: (id: string) => ({ post: (message: { resting: boolean }) => posted.push([id, message.resting]) }),
}));

import { startPageRest } from "./pageRest.ts";
import { setBoardCamera } from "./viewStore.ts";

describe("page rest", () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    active = "one";
    // SAFETY: only the ids are read, since the connection is mocked.
    for (const id of ["one", "two"]) frames.set(id, {} as CanvasFrame);
    stop = startPageRest();
  });

  afterEach(() => {
    stop();
    posted.length = 0;
    vi.useRealTimers();
  });

  const taken = () => posted.splice(0);

  it("rests every page but the one that is worked on", () => {
    expect(taken()).toEqual([["one", false], ["two", true]]);
    active = "two";
    listeners.cards();
    expect(taken()).toEqual([["one", true], ["two", false]]);
  });

  it("rests that page too while the canvas moves", () => {
    taken();
    setBoardCamera({ x: 10, y: 0, zoom: 1 });
    setBoardCamera({ x: 20, y: 0, zoom: 1 });
    expect(taken()).toEqual([["one", true]]);
    vi.advanceTimersByTime(300);
    expect(taken()).toEqual([["one", false]]);
  });

  it("tells a page again once it has loaded, and lets all go when it stops", () => {
    taken();
    listeners.messages({ frame: { cardId: "two" }, message: { type: "frame-ready" } });
    expect(taken()).toEqual([["two", true]]);
    stop();
    expect(taken()).toEqual([["one", false], ["two", false]]);
  });
});
