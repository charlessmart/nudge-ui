import { useSyncExternalStore } from "react";

let active = false;
let openedByKeyboard = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
    }
  }
}

function setActive(next: boolean): void {
  if (active === next) return;
  active = next;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isSketchInteractionActive(): boolean {
  return active;
}

export function useSketchInteractionActive(): boolean {
  return useSyncExternalStore(subscribe, isSketchInteractionActive, isSketchInteractionActive);
}

export function sketchOpenedByKeyboard(): boolean {
  return openedByKeyboard;
}

export function openSketchInteraction({ viaKeyboard = false }: { readonly viaKeyboard?: boolean } = {}): void {
  if (!active) openedByKeyboard = viaKeyboard;
  setActive(true);
}

export function cancelSketchInteraction(): void {
  setActive(false);
}
