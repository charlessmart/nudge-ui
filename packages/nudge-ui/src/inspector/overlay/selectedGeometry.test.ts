// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeSelectedGeometry } from "./selectedGeometry.ts";

describe("observeSelectedGeometry", () => {
  const originalRequestAnimationFrame = window.requestAnimationFrame;
  const originalCancelAnimationFrame = window.cancelAnimationFrame;

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
    document.body.replaceChildren();
  });

  it("notifies after a same-parent sibling reorder even when the selected element does not resize", async () => {
    const parent = document.createElement("div");
    const selected = document.createElement("div");
    const sibling = document.createElement("div");
    parent.append(selected, sibling);
    document.body.append(parent);

    const scheduled: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      scheduled.push(callback);
      return scheduled.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;

    let notifications = 0;
    const stop = observeSelectedGeometry(selected, () => {
      notifications += 1;
    });

    parent.insertBefore(sibling, selected);
    await Promise.resolve();

    expect(scheduled).toHaveLength(1);
    scheduled[0]?.(0);
    expect(notifications).toBe(1);

    stop();
  });

  it("follows a selected element when its parent changes", async () => {
    const firstParent = document.createElement("div");
    const secondParent = document.createElement("div");
    const selected = document.createElement("div");
    firstParent.append(selected);
    document.body.append(firstParent, secondParent);

    const scheduled: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      scheduled.push(callback);
      return scheduled.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;

    let notifications = 0;
    const stop = observeSelectedGeometry(selected, () => {
      notifications += 1;
    });

    secondParent.append(selected);
    await Promise.resolve();
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.(0);

    secondParent.append(document.createElement("span"));
    await Promise.resolve();
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.(0);
    expect(notifications).toBe(2);

    stop();
  });

  it("notifies when the selected element moves by itself, and watches its new place from then on", () => {
    const selected = document.createElement("div");
    document.body.append(selected);
    let top = 10.4;
    selected.getBoundingClientRect = () => new DOMRect(20, top, 100, 40);
    const scheduled: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => scheduled.push(callback)) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;
    const areas: string[] = [];
    let report: (intersectionRatio: number) => void = () => undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: { intersectionRatio: number }[]) => void, options: IntersectionObserverInit) {
        areas.push(options.rootMargin!);
        report = (intersectionRatio) => callback([{ intersectionRatio }]);
      }
      observe(): void {}
      disconnect(): void {}
    });

    let notifications = 0;
    const stop = observeSelectedGeometry(selected, () => {
      notifications += 1;
    });
    expect(areas).toEqual(["-10px 120px 51px -20px"]);
    report(1);
    expect(scheduled).toHaveLength(0);

    top = 60;
    report(0.2);
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.(0);
    expect(notifications).toBe(1);
    expect(areas.at(-1)).toBe("-60px 120px 100px -20px");

    stop();
    vi.unstubAllGlobals();
  });

  it("notifies when a scrollable ancestor moves the selected element", async () => {
    const scroller = document.createElement("div");
    const selected = document.createElement("div");
    scroller.append(selected);
    document.body.append(scroller);

    const scheduled: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      scheduled.push(callback);
      return scheduled.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;

    let notifications = 0;
    const stop = observeSelectedGeometry(selected, () => {
      notifications += 1;
    });

    scroller.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.(0);
    expect(notifications).toBe(1);

    stop();
    scroller.dispatchEvent(new Event("scroll"));
    expect(scheduled).toHaveLength(0);
  });
});
