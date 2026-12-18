import { useSyncExternalStore } from "react";

/** Navigator section and flow collapse choices kept outside React so switching the panel view preserves them. */
const choices = new Map<string, boolean>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function isCollapsed(key: string, collapsedByDefault = false): boolean {
  return choices.get(key) ?? collapsedByDefault;
}

export function toggleCollapsed(key: string, collapsedByDefault = false): void {
  choices.set(key, !isCollapsed(key, collapsedByDefault));
  notify();
}

export function useCollapsed(key: string, collapsedByDefault = false): boolean {
  useSyncExternalStore(subscribe, () => version);
  return isCollapsed(key, collapsedByDefault);
}

export function useCollapseState(): typeof isCollapsed {
  useSyncExternalStore(subscribe, () => version);
  return isCollapsed;
}

export function resetCollapsed(): void {
  choices.clear();
  notify();
}
