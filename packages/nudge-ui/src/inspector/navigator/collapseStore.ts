import { useSyncExternalStore } from "react";
import { inspectorStorage } from "../runtime/inspectorStorage.ts";

const STORAGE_KEY = "nudge-ui:collapsed";
/** Sections and folders stay as they were left. What is in them comes and goes. */
const isSaved = (key: string): boolean => key.startsWith("section:") || key.startsWith("folder:");

/** Navigator collapse choices kept outside React so switching the panel view preserves them. */
let choices: Map<string, boolean> | null = null;

function readChoices(): Map<string, boolean> {
  if (choices) return choices;
  choices = new Map();
  try {
    const saved: unknown = JSON.parse(inspectorStorage()?.getItem(STORAGE_KEY) ?? "{}");
    for (const [key, collapsed] of Object.entries(saved ?? {})) if (isSaved(key) && typeof collapsed === "boolean") choices.set(key, collapsed);
  } catch {
  }
  return choices;
}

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
  return readChoices().get(key) ?? collapsedByDefault;
}

export function toggleCollapsed(key: string, collapsedByDefault = false): void {
  readChoices().set(key, !isCollapsed(key, collapsedByDefault));
  if (isSaved(key)) {
    try { inspectorStorage()?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries([...readChoices()].filter(([saved]) => isSaved(saved))))); } catch {}
  }
  notify();
}

export function useCollapsed(key: string, collapsedByDefault = false): boolean {
  useSyncExternalStore(subscribe, () => version);
  return isCollapsed(key, collapsedByDefault);
}

export function resetCollapsed(): void {
  choices = new Map();
  notify();
}
