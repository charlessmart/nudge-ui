import type { InteractionState } from "../shell/styleState.ts";
import type { InspectionSnapshot } from "./browserCssInspection.ts";

const snapshots = new WeakMap<HTMLElement, InspectionSnapshot>();

export function publishInspectionSnapshot(element: HTMLElement, snapshot: InspectionSnapshot): void {
  snapshots.set(element, snapshot);
}

export function readInspectionSnapshot(element: HTMLElement, state: InteractionState): InspectionSnapshot | undefined {
  const snapshot = snapshots.get(element);
  return snapshot?.requestedState === state ? snapshot : undefined;
}
