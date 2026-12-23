import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type FrameLocator } from "@playwright/test";
import { duplicateFrame, showCanvas, waitForCanvasTransition, waitForFrameReady } from "./canvasTransition.ts";
import { expandSpacing, setInput, waitForEditors } from "./inspector.ts";

const SOURCE = fileURLToPath(new URL("../src/threads/PromptBox.tsx", import.meta.url));

const promptBox = (frame: FrameLocator) => frame.locator('[data-test="thread-prompt"]');

async function expectEdited(frame: FrameLocator, heading: string): Promise<void> {
  await expect(frame.locator("h1")).toHaveText(heading);
  await expect(promptBox(frame)).toHaveCSS("padding-top", "37px");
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
  });
});
