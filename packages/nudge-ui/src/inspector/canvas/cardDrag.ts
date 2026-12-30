import type { LayoutCard } from "./layout.ts";

export interface SnapFrame extends Omit<LayoutCard, "id"> {
  /** How far the URL bar reaches above the frame, in canvas units. */
  readonly header: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

type Side = "left" | "right" | "top" | "bottom";

export const SNAP_DISTANCE = 8;
export const EDGE_PAN_ZONE = 40;
/** Screen pixels per millisecond with the pointer at the edge or past it. */
export const EDGE_PAN_SPEED = 1;

function nearestOffset(pairs: readonly (readonly [from: number, to: number])[], distance: number): number {
  let nearest: number | null = null;
  for (const [from, to] of pairs) {
    const offset = to - from;
    if (Math.abs(offset) <= distance && (nearest === null || Math.abs(offset) < Math.abs(nearest))) nearest = offset;
  }
  return nearest ?? 0;
}

/** Moves a frame onto the nearest edges of the others. Frames that meet above one another leave room for the URL bar. */
export function snapToFrames(frame: SnapFrame, others: readonly SnapFrame[], distance: number): Point {
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const horizontal = others.flatMap((other) => {
    const otherRight = other.x + other.width;
    return [[frame.x, other.x], [right, otherRight], [frame.x, otherRight], [right, other.x]] as const;
  });
  const vertical = others.flatMap((other) => {
    const otherBottom = other.y + other.height;
    return [[frame.y, other.y], [bottom, otherBottom], [frame.y - frame.header, otherBottom], [bottom, other.y - other.header]] as const;
  });
  return { x: frame.x + nearestOffset(horizontal, distance), y: frame.y + nearestOffset(vertical, distance) };
}

/**
 * The speed at which the canvas moves under a pointer near its edge. A drag that starts near an edge
 * pans only once the pointer goes closer to it, so that taking hold of a frame there moves nothing.
 */
export function createEdgePan(start: Point, board: Pick<DOMRect, Side>): (pointer: Point) => Point {
  const distances = (point: Point): Record<Side, number> => ({
    left: point.x - board.left,
    right: board.right - point.x,
    top: point.y - board.top,
    bottom: board.bottom - point.y,
  });
  const zones = distances(start);
  return (pointer) => {
    const distance = distances(pointer);
    const speed = (side: Side): number => {
      const zone = Math.min(EDGE_PAN_ZONE, zones[side]);
      if (distance[side] > zones[side]) zones[side] = distance[side];
      return distance[side] >= zone ? 0 : Math.min(1, (zone - distance[side]) / EDGE_PAN_ZONE) * EDGE_PAN_SPEED;
    };
    return { x: speed("left") - speed("right"), y: speed("top") - speed("bottom") };
  };
}
