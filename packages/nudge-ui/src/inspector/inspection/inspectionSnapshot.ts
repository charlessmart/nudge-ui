import type { InteractionState } from "../shell/styleState.ts";
import type { InspectionSnapshot } from "./browserCssInspection.ts";

const snapshots = new WeakMap<HTMLElement, InspectionSnapshot>();
const listeners = new Set<() => void>();
let version = 0;

export function publishInspectionSnapshot(element: HTMLElement, snapshot: InspectionSnapshot): void {
  if (snapshots.get(element) === snapshot) return;
  snapshots.set(element, snapshot);
  version += 1;
  for (const listener of listeners) listener();
}

/** A snapshot arrives some frames after the page took an edit, so a field that reads one must read again then. */
export function subscribeInspectionSnapshots(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getInspectionSnapshotVersion(): number {
  return version;
}

export function readInspectionSnapshot(element: HTMLElement, state: InteractionState): InspectionSnapshot | undefined {
  const snapshot = snapshots.get(element);
  return snapshot?.requestedState === state ? snapshot : undefined;
}
