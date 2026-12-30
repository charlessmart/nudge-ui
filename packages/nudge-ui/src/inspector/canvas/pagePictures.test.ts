// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { restoreScroll, takePagePicture } from "./pagePictures.ts";

const opened: HTMLIFrameElement[] = [];

function open(html: string): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  opened.push(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  return frame;
}

afterEach(() => {
  for (const frame of opened.splice(0)) frame.remove();
});

it("scrolls the parts of a page to where they were, also when its scripts and styles are others", async () => {
  const before = open('<html><head><style></style></head><body><script></script><header></header><main><ul></ul><ol></ol></main></body></html>');
  before.contentDocument!.querySelector("ol")!.scrollTop = 120;
  const picture = await takePagePicture(before);
  expect(picture!.scrolled).toHaveLength(1);

  const after = open('<html><head></head><body><header></header><noscript></noscript><main><script></script><ul></ul><ol></ol></main></body></html>');
  const scrolled = vi.fn();
  for (const element of after.contentDocument!.querySelectorAll("*")) element.scrollTo = (options) => { scrolled(element.tagName, options); };
  restoreScroll(after.contentDocument!, picture!);
  expect(scrolled.mock.calls).toEqual([["OL", { left: 0, top: 120, behavior: "instant" }]]);
});

it("leaves a page alone that no longer has the part that was scrolled", async () => {
  const before = open("<html><body><main><ul></ul></main></body></html>");
  before.contentDocument!.querySelector("ul")!.scrollLeft = 40;
  const picture = await takePagePicture(before);
  expect(() => restoreScroll(open("<html><body></body></html>").contentDocument!, picture!)).not.toThrow();
});

it("takes a picture that runs no code, looks like a page with scripts, and stands still", async () => {
  const page = open('<html><body onload="window.started = 1"><noscript>Turn on JavaScript</noscript><a href="/next">Next</a><input><script>window.started = 2</script></body></html>');
  page.contentDocument!.querySelector("input")!.value = "typed";
  const { html } = (await takePagePicture(page))!;
  const copy = new DOMParser().parseFromString(html, "text/html");
  expect(html).not.toContain("window.started");
  expect(copy.querySelector("noscript")).toBeNull();
  expect(copy.querySelector("a")!.getAttribute("href")).toBe("/next");
  expect(copy.querySelector("input")!.getAttribute("value")).toBe("typed");
  expect(html).toContain("animation-duration: 0s !important");
});

it("takes no picture of a page whose security policy leaves a copy without its styles", async () => {
  const page = open("<html><head></head><body></body></html>");
  const sheet = vi.spyOn(page.contentDocument!.defaultView!.HTMLStyleElement.prototype, "sheet", "get").mockReturnValue(null);
  expect(await takePagePicture(page)).toBeNull();
  sheet.mockRestore();
});
