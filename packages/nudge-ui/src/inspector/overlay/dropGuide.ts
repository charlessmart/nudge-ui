import { useSyncExternalStore } from "react";
import { dropTargetRect, type DropLocation } from "./structuralGestures.ts";

export type DropGuideOwner = "inspect" | "canvas";

export interface DropGuideRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A document-local guide. Visual adapters are responsible for projecting it. */
export interface DropGuide {
  owner: DropGuideOwner;
  document: Document;
  orientation: DropLocation["orientation"];
  line: DropGuideRect;
  target: DropGuideRect;
  /** The box the dropped element would fill, when a drag preview reflows the page around it; the line then runs across it. */
  slot?: DropGuideRect;
}

let currentGuide: DropGuide | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshotFor(owner: DropGuideOwner): DropGuide | null {
  return currentGuide?.owner === owner ? currentGuide : null;
}

function sameRect(left: DropGuideRect, right: DropGuideRect): boolean {
  return left.left === right.left
    && left.top === right.top
    && left.width === right.width
    && left.height === right.height;
}

const LINE_THICKNESS = 4;

/**
 * The insertion line drawn in the gap a drag preview opens: centred along the flow and spanning the gap across it, so
 * it marks where the element slots in. A slot with no extent across the flow keeps the drop's own span.
 */
function lineAcrossSlot(drop: DropLocation, slot: DropGuideRect): DropGuideRect {
  if (drop.orientation === "vertical") {
    const [top, height] = slot.height > 0 ? [slot.top, slot.height] : [drop.top, drop.height];
    return { left: slot.left + (slot.width - LINE_THICKNESS) / 2, top, width: LINE_THICKNESS, height };
  }
  const [left, width] = slot.width > 0 ? [slot.left, slot.width] : [drop.left, drop.width];
  return { left, top: slot.top + (slot.height - LINE_THICKNESS) / 2, width, height: LINE_THICKNESS };
}

export function showDropGuide(owner: DropGuideOwner, document: Document, drop: DropLocation, slot?: DropGuideRect | null): void {
  const target = dropTargetRect(drop.parent);
  const slotBox = slot && (slot.width > 0 || slot.height > 0)
    ? { left: slot.left, top: slot.top, width: slot.width, height: slot.height }
    : undefined;
  const nextGuide: DropGuide = {
    owner,
    document,
    orientation: drop.orientation,
    line: slotBox ? lineAcrossSlot(drop, slotBox) : { left: drop.left, top: drop.top, width: drop.width, height: drop.height },
    target: { left: target.left, top: target.top, width: target.width, height: target.height },
    ...(slotBox ? { slot: slotBox } : {}),
  };
  if (currentGuide?.owner === owner
    && currentGuide.document === document
    && sameRect(currentGuide.line, nextGuide.line)
    && sameRect(currentGuide.target, nextGuide.target)
    && (currentGuide.slot && nextGuide.slot ? sameRect(currentGuide.slot, nextGuide.slot) : currentGuide.slot === nextGuide.slot)) return;
  currentGuide = nextGuide;
  notify();
}

export function clearDropGuide(owner: DropGuideOwner): void {
  if (currentGuide?.owner !== owner) return;
  currentGuide = null;
  notify();
}

export function useDropGuide(owner: DropGuideOwner): DropGuide | null {
  return useSyncExternalStore(subscribe, () => snapshotFor(owner), () => null);
}
