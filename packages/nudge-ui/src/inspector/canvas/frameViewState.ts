import { useSyncExternalStore } from "react";

/** Explode phase is tracked per card so one frame collapsing never shows controller chrome over another frame still apart. */
let explodedCards: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setFrameExploded(cardId: string, exploded: boolean): void {
  if (explodedCards.has(cardId) === exploded) return;
  const next = new Set(explodedCards);
  if (exploded) next.add(cardId);
  else next.delete(cardId);
  explodedCards = next;
  notify();
}

export function clearFramesExploded(): void {
  if (explodedCards.size === 0) return;
  explodedCards = new Set();
  notify();
}

export function isFrameExploded(cardId: string | null): boolean {
  return cardId !== null && explodedCards.has(cardId);
}

export function useFrameExploded(cardId: string | null): boolean {
  return useSyncExternalStore(subscribe, () => isFrameExploded(cardId), () => isFrameExploded(cardId));
}
