const MAX_WAIT_MS = 2_000;

/**
 * After a save, a page shows the previous version of the file, with its previous positions, until its own update arrives.
 * Calls `ready` when the page shows the new version, before it paints, or after a while if no update comes.
 * Returns null when there is nothing to wait for: no element on the page moved, the page already shows the new version,
 * or the elements only traded places, so their positions would look the same afterwards.
 */
export function afterCodeUpdate(doc: Document, moves: ReadonlyMap<string, string>, ready: () => void): (() => void) | null {
  const destinations = new Set(moves.values());
  const movedPositions = (): string[] => Array.from(doc.querySelectorAll("[data-src]"), (element) => element.getAttribute("data-src") ?? "")
    .filter((position) => moves.has(position) || destinations.has(position));
  const before = movedPositions();
  const shown = new Set(before);
  if (before.some((position) => !moves.has(position)) || before.every((position) => shown.has(moves.get(position)!))) return null;

  const finish = (): void => {
    stop();
    ready();
  };
  const observer = new MutationObserver(() => {
    if (movedPositions().join() !== before.join()) finish();
  });
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-src"], childList: true, subtree: true });
  const timer = setTimeout(finish, MAX_WAIT_MS);
  const stop = (): void => {
    observer.disconnect();
    clearTimeout(timer);
  };
  return stop;
}
