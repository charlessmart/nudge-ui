import { duplicateFrame, showCanvas, waitForCanvasTransition } from "./canvasTransition.ts";
import { expect, test } from "@playwright/test";

test("every live page adds to one changes count and one prompt, which names the page shown", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { sessionStorage.setItem("copied-prompt", text); },
    } });
  });
  await page.goto("/playground");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const cards = page.locator(".canvas-card");
  const original = cards.first().locator("iframe").contentFrame();
  await original.locator("#hero-title").dblclick();
  await original.locator('[data-inline-editor="true"]').fill("Playground pending text");
  await original.locator('[data-inline-editor="true"]').press("Enter");
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("1");
  await original.locator("body").evaluate((body) => { body.dataset.transientState = "preserved"; });
  await duplicateFrame(page, cards.first());
  await expect(cards).toHaveCount(2);
  await expect(original.locator("body")).toHaveAttribute("data-transient-state", "preserved");
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("1");
  await duplicateFrame(page, cards.nth(1));
  await expect(cards).toHaveCount(3);
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("1");
  await expect(cards.nth(2).locator('[data-test^="canvas-card-loading-"]')).toHaveCount(0);
  await cards.nth(2).locator("iframe").contentFrame().locator("body").evaluate(() => { location.assign("/examples"); });
  await waitForCanvasTransition(page);
  const examples = cards.nth(2).locator("iframe").contentFrame();
  await examples.locator("h1").first().dblclick();
  await examples.locator('[data-inline-editor="true"]').fill("Examples pending text");
  await examples.locator('[data-inline-editor="true"]').press("Enter");
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("2");
  await page.locator('[data-test="copy-prompt"]').click();
  const examplesPrompt = await page.evaluate(() => sessionStorage.getItem("copied-prompt"));
  expect(examplesPrompt).toMatch(/The page I'm working on is \S+\/examples\./);
  expect(examplesPrompt).toContain("Examples pending text");
  expect(examplesPrompt).toMatch(/"Playground pending text" \(page: \S+\/playground\)\./);
  await cards.first().locator('[data-test^="canvas-card-focus-"]').dispatchEvent("click");
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("2");
  await page.locator('[data-test="copy-prompt"]').click();
  const playgroundPrompt = await page.evaluate(() => sessionStorage.getItem("copied-prompt"));
  expect(playgroundPrompt).toMatch(/The page I'm working on is \S+\/playground\./);
  expect(playgroundPrompt).toContain("Playground pending text");
  expect(playgroundPrompt).toMatch(/"Examples pending text" \(page: \S+\/examples\)\./);
  await page.reload();
  await expect(page.locator('[data-test="copy-prompt-change-count"]')).toHaveText("2");
});
