/**
 * A budget of time the page is actually shown. Browsers throttle hidden tabs to a timer tick a second or slower, so a
 * wall-clock deadline expires while nothing could have run, and a replay reports a slow app that was only in the
 * background. Each check adds the time since the last one only when the document was visible at both ends.
 */
export interface VisibleDeadline {
  /** Whether the visible time spent has reached the budget. */
  expired(): boolean;
  /** Visible time spent so far, in milliseconds. */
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
