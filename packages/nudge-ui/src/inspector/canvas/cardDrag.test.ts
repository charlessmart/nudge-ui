import { describe, expect, it } from "vitest";
import { createEdgePan, EDGE_PAN_SPEED, snapToFrames } from "./cardDrag.ts";

const other = { x: 1000, y: 500, width: 400, height: 300, header: 40 };
const frame = { x: 0, y: 0, width: 200, height: 100, header: 40 };

describe("snapToFrames", () => {
  it.each([
    ["left to left", { x: 1006, y: 0 }, { x: 1000, y: 0 }],
    ["right to right", { x: 1195, y: 0 }, { x: 1200, y: 0 }],
    ["left to right", { x: 1407, y: 0 }, { x: 1400, y: 0 }],
    ["right to left", { x: 793, y: 0 }, { x: 800, y: 0 }],
    ["top to top", { x: 0, y: 494 }, { x: 0, y: 500 }],
    ["bottom to bottom", { x: 0, y: 703 }, { x: 0, y: 700 }],
    ["URL bar to bottom", { x: 0, y: 845 }, { x: 0, y: 840 }],
    ["bottom to URL bar", { x: 0, y: 355 }, { x: 0, y: 360 }],
  ])("aligns %s", (_name, from, to) => {
    expect(snapToFrames({ ...frame, ...from }, [other], 8)).toEqual(to);
  });

  it("leaves a frame that is farther away where it is", () => {
    expect(snapToFrames({ ...frame, x: 1009, y: 491 }, [other], 8)).toEqual({ x: 1009, y: 491 });
  });

  it("takes the nearest of several edges", () => {
    expect(snapToFrames({ ...frame, x: 1005 }, [other, { ...other, x: 1007 }], 8).x).toBe(1007);
  });
});

describe("createEdgePan", () => {
  const board = { left: 0, top: 0, right: 1000, bottom: 800 };

  it("moves the canvas away from the edge the pointer reaches, and faster closer to it", () => {
    const pan = createEdgePan({ x: 500, y: 400 }, board);
    expect(pan({ x: 500, y: 400 })).toEqual({ x: 0, y: 0 });
    expect(pan({ x: 980, y: 400 })).toEqual({ x: -EDGE_PAN_SPEED / 2, y: 0 });
    expect(pan({ x: 1200, y: 400 })).toEqual({ x: -EDGE_PAN_SPEED, y: 0 });
    expect(pan({ x: 0, y: 0 })).toEqual({ x: EDGE_PAN_SPEED, y: EDGE_PAN_SPEED });
  });

  it("does not pan along an edge that the drag started at, until the pointer goes closer to it or comes back", () => {
    const pan = createEdgePan({ x: 500, y: 20 }, board);
    expect(pan({ x: 600, y: 20 }).y).toBe(0);
    expect(pan({ x: 600, y: 10 }).y).toBeGreaterThan(0);
    expect(pan({ x: 600, y: 200 }).y).toBe(0);
    expect(pan({ x: 600, y: 20 }).y).toBe(EDGE_PAN_SPEED / 2);
  });
});
