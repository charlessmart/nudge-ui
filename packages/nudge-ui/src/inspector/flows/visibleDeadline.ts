/** Visible-time budget; hidden tabs throttle timers, so wall-clock deadlines would report slow apps. */
export interface VisibleDeadline {
  expired(): boolean;
  elapsed(): number;
}

export function createVisibleDeadline(
  document: Pick<Document, "hidden">,
  budgetMs: number,
  now: () => number = () => Date.now(),
): VisibleDeadline {
  let spent = 0;
  let last = now();
  let wasHidden = document.hidden;
  const tick = (): number => {
    const current = now();
    const hidden = document.hidden;
    if (!hidden && !wasHidden) spent += Math.max(0, current - last);
    last = current;
    wasHidden = hidden;
    return spent;
  };
  return {
    expired: () => tick() >= budgetMs,
    elapsed: tick,
  };
}
