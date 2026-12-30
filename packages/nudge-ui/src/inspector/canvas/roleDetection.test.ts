// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { CANVAS_RENDERER_ATTR, detectRole } from "./roleDetection.ts";

describe("detectRole", () => {
  afterEach(() => vi.restoreAllMocks());

  const inside = (frame: () => Element | null) => vi.spyOn(window, "frameElement", "get").mockImplementation(frame);

  it("is the controller in a page of its own", () => {
    expect(detectRole()).toBe("controller");
  });

  it("is a renderer only in a frame that the canvas made", () => {
    const frame = document.createElement("iframe");
    inside(() => frame);
    expect(detectRole()).toBe("controller");
    frame.setAttribute(CANVAS_RENDERER_ATTR, "");
    expect(detectRole()).toBe("renderer");
  });

  it("is the controller when another origin holds the frame", () => {
    inside(() => { throw new DOMException("cross-origin", "SecurityError"); });
    expect(detectRole()).toBe("controller");
  });
});
