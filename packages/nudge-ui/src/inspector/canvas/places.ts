import type { FrameGeometry } from "./canvasStore.ts";
import { flowStateOf, iterationId, type FrameContent } from "./frameContent.ts";

/**
 * Where the frames of a file are while they are off the canvas, so that it can be shown again as it was. The canvas has
 * the places of the others.
 */
export interface FilePlace {
  /** By the name that a frame has in its file: that of a state for a flow. */
  readonly frames: Readonly<Record<string, FrameGeometry>>;
  /** Its frames went with its file, such as after changing branch, so they come back with it too. */
  readonly returns: boolean;
}

/** Enough for any project; the oldest go, since a file that was deleted never asks for its place. */
const KEPT_PLACES = 300;
const DESIGN_FRAME = "design";

let places = new Map<string, FilePlace>();

export const designFile = (artifactId: string): string => `design:${artifactId}`;
export const flowFile = (flowId: string): string => `flow:${flowId}`;

/** The file that a frame shows, and which part of it. The app itself is not a file. */
export function fileOf(content: FrameContent): { readonly file: string; readonly frame: string } | null {
  const artifactId = iterationId(content);
  if (artifactId) return { file: designFile(artifactId), frame: DESIGN_FRAME };
  const flow = flowStateOf(content);
  return flow ? { file: flowFile(flow.flowId), frame: flow.stateId } : null;
}

export function rememberPlace(cards: readonly (FrameGeometry & { readonly content: FrameContent })[], returns = false): void {
  const left = new Map<string, Record<string, FrameGeometry>>();
  for (const { content, x, y, width, height } of cards) {
    const shown = fileOf(content);
    if (!shown) continue;
    const frames = left.get(shown.file) ?? {};
    frames[shown.frame] = { x, y, width, height };
    left.set(shown.file, frames);
  }
  for (const [file, frames] of left) {
    places.delete(file);
    places.set(file, { frames, returns });
  }
  for (const file of places.keys()) {
    if (places.size <= KEPT_PLACES) break;
    places.delete(file);
  }
}

export function placeOf(file: string): FilePlace | undefined {
  return places.get(file);
}

export function designPlace(artifactId: string): FrameGeometry | undefined {
  return places.get(designFile(artifactId))?.frames[DESIGN_FRAME];
}

export function getPlaces(): ReadonlyMap<string, FilePlace> {
  return places;
}

export function hydratePlaces(next: ReadonlyMap<string, FilePlace>): void {
  places = new Map(next);
}
