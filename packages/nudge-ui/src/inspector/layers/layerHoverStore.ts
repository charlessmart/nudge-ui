import { useSyncExternalStore } from "react";

let hoveredLayer: HTMLElement | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function getHoveredLayer(): HTMLElement | null {
  return hoveredLayer;
}

export function setHoveredLayer(element: HTMLElement | null): void {
  if (hoveredLayer === element) return;
  hoveredLayer = element;
  notify();
}

/** Clears the hover only while `element` still owns it, so moving into a sibling row wins. */
export function clearHoveredLayer(element: HTMLElement): void {
  if (hoveredLayer !== element) return;
  hoveredLayer = null;
  notify();
}

export function useHoveredLayer(): HTMLElement | null {
  return useSyncExternalStore(subscribe, getHoveredLayer, getHoveredLayer);
}
