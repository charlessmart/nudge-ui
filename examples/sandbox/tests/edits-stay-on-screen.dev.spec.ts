import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type FrameLocator } from "@playwright/test";
import { duplicateFrame, showCanvas, waitForCanvasTransition, waitForFrameReady } from "./canvasTransition.ts";
import { expandSpacing, setInput, waitForEditors } from "./inspector.ts";

const SOURCE = fileURLToPath(new URL("../src/threads/PromptBox.tsx", import.meta.url));
const PAGE_SOURCE = fileURLToPath(new URL("../src/threads/ThreadsPage.tsx", import.meta.url));

const promptBox = (frame: FrameLocator) => frame.locator('[data-test="thread-prompt"]');

async function expectEdited(frame: FrameLocator, heading: string): Promise<void> {
  await expect(frame.locator("h1")).toHaveText(heading);
  await expect(promptBox(frame)).toHaveCSS("padding-top", "37px");
}

/** Collects on every painted frame what the edited elements say, because an edit that slips during a save is back before an assertion could look. */
async function watchEdit(frame: FrameLocator): Promise<() => Promise<readonly string[]>> {
  const body = frame.locator("body");
  await body.evaluate((element) => {
    const seen = new Set<string>();
    const read = (): void => {
      const edited = [...element.querySelectorAll("form, p")].filter((candidate) => getComputedStyle(candidate).paddingTop === "37px");
      seen.add(edited.map((candidate) => candidate.textContent).join(" | "));
      element.dataset.editSeen = JSON.stringify([...seen]);
      requestAnimationFrame(read);
    };
    read();
  });
  return async () => JSON.parse(await body.getAttribute("data-edit-seen") ?? "[]") as readonly string[];
}

test("an edit to a shared component stays on screen across pages, frames, page loads and code changes", async ({ page }) => {
  await page.goto("/threads/one");
  const cards = page.locator(".canvas-card");
  await waitForFrameReady(cards.first());
  const first = cards.first().locator("iframe").contentFrame();
  await promptBox(first).click();
  await waitForEditors(page);
  await expandSpacing(page);
  await setInput(page, "padding-top", "37px");
  await expectEdited(first, "First thread");

  await test.step("in-app navigation", async () => {
    await first.locator("body").evaluate(() => {
      document.body.dataset.sameDocument = "true";
      history.pushState(null, "", "/threads/two");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expectEdited(first, "Second thread");
    await expect(first.locator("body")).toHaveAttribute("data-same-document", "true");
  });

  await test.step("a full load of the other route", async () => {
    await first.locator("body").evaluate(() => { location.assign("/threads/one"); });
    await expectEdited(first, "First thread");
    await expect(first.locator("body")).not.toHaveAttribute("data-same-document");
  });

  await showCanvas(page);
  await waitForCanvasTransition(page);
  await duplicateFrame(page, cards.first());
  await expect(cards).toHaveCount(2);
  await waitForFrameReady(cards.nth(1));
  const second = cards.nth(1).locator("iframe").contentFrame();
  await test.step("a second frame on the other route", async () => {
    await second.locator("body").evaluate(() => { location.assign("/threads/two"); });
    await expectEdited(second, "Second thread");
    await expectEdited(first, "First thread");
  });

  await test.step("a line added above the element in its file", async () => {
    const source = readFileSync(SOURCE, "utf8");
    const before = await promptBox(first).getAttribute("data-src");
    const editsSeen = await Promise.all([first, second].map(watchEdit));
    try {
      writeFileSync(SOURCE, `// A line above the component.\n${source}`);
      for (const [frame, heading] of [[first, "First thread"], [second, "Second thread"]] as const) {
        await expect(promptBox(frame)).not.toHaveAttribute("data-src", before!);
        await expectEdited(frame, heading);
      }
    } finally {
      writeFileSync(SOURCE, source);
    }
    await expect(promptBox(first)).toHaveAttribute("data-src", before!);
    await expectEdited(first, "First thread");
    for (const read of editsSeen) expect(await read()).toEqual(["Ask for changes"]);
  });
});

test("an edit stays on its element while another of the same type is added above it and removed again", async ({ page }) => {
  await page.goto("/threads/two");
  const card = page.locator(".canvas-card").first();
  await waitForFrameReady(card);
  const frame = card.locator("iframe").contentFrame();
  const message = frame.getByText("An earlier message");
  const added = frame.getByText("The first message");
  await message.click();
  await waitForEditors(page);
  await expandSpacing(page);
  await setInput(page, "padding-top", "37px");
  await expect(message).toHaveCSS("padding-top", "37px");

  const editSeen = await watchEdit(frame);
  const source = readFileSync(PAGE_SOURCE, "utf8");
  try {
    writeFileSync(PAGE_SOURCE, source.replace("<p>An earlier message</p>", "<p>The first message</p>\n        <p>An earlier message</p>"));
    await expect(added).toBeVisible();
    await expect(message).toHaveCSS("padding-top", "37px");
  } finally {
    writeFileSync(PAGE_SOURCE, source);
  }
  await expect(added).toHaveCount(0);
  await expect(message).toHaveCSS("padding-top", "37px");
  expect(await editSeen()).toEqual(["An earlier message"]);
});
