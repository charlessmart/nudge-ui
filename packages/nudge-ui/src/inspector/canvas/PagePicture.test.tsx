// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PagePicture } from "./PagePicture.tsx";
import { dropPagePicture, usePagePicture } from "./frameActivity.ts";

vi.mock("./frameActivity.ts", () => ({ usePagePicture: vi.fn(), dropPagePicture: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(dropPagePicture).mockReset();
  vi.mocked(usePagePicture).mockReset().mockReturnValue({ html: "<p>As it was</p>", scrolled: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

const picture = (): HTMLIFrameElement | null => host.querySelector('[data-test="canvas-card-picture-card-1"]');

it("covers the page until that has loaded again and come to rest", async () => {
  act(() => root.render(<PagePicture cardId="card-1" frame={null} />));
  expect(picture()!.srcdoc).toBe("<p>As it was</p>");
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(dropPagePicture, "The page is not there yet").not.toHaveBeenCalled();

  const page = document.createElement("iframe");
  document.body.append(page);
  page.contentWindow!.requestAnimationFrame = (callback) => { callback(0); return 1; };
  act(() => root.render(<PagePicture cardId="card-1" frame={page} />));
  expect(dropPagePicture).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(dropPagePicture).toHaveBeenCalledWith("card-1");
});

it("uncovers a page that loaded itself once more before it came to rest", async () => {
  const page = document.createElement("iframe");
  document.body.append(page);
  // The timers of a page end with it.
  page.contentWindow!.setTimeout = (() => 1) as unknown as typeof setTimeout;
  act(() => root.render(<PagePicture cardId="card-1" frame={page} />));
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(dropPagePicture).toHaveBeenCalledWith("card-1");
});

it("runs no code of the page, and is no part of the editor for the keyboard or a screen reader", () => {
  act(() => root.render(<PagePicture cardId="card-1" frame={null} />));
  expect(picture()!.getAttribute("sandbox")).toBe("allow-same-origin");
  expect(picture()!.tabIndex).toBe(-1);
  expect(picture()!.getAttribute("aria-hidden")).toBe("true");
});

it("shows nothing without a picture", () => {
  vi.mocked(usePagePicture).mockReturnValue(null);
  act(() => root.render(<PagePicture cardId="card-1" frame={null} />));
  expect(host.childElementCount).toBe(0);
});
