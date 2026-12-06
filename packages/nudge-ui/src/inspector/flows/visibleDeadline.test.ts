import { describe, expect, it } from "vitest";
import { createVisibleDeadline } from "./visibleDeadline.ts";

describe("createVisibleDeadline", () => {
  it("spends only time the document is shown", () => {
    const page = { hidden: false };
    let now = 0;
    const deadline = createVisibleDeadline(page, 1000, () => now);
    now = 600;
    expect(deadline.expired()).toBe(false);
    page.hidden = true;
    now = 650;
    deadline.elapsed();
    // A background tab sits for minutes; none of it counts.
    now = 120_000;
    expect(deadline.expired()).toBe(false);
    page.hidden = false;
    now = 120_100;
    // The interval that ended the hidden stretch is not counted either.
    expect(deadline.elapsed()).toBe(600);
    now = 120_600;
    expect(deadline.expired()).toBe(true);
  });
});
