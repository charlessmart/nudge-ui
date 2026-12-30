import { expect, test } from "@playwright/test";
import { duplicateFrame, showCanvas, waitForCanvasTransition } from "./canvasTransition.ts";

test("frame toolbar exposes the URL and actions without hovering", async ({ page }) => {
  await page.goto("/playground?nudge-ui=on");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const cards = page.locator(".canvas-card");
  const original = cards.first();
  const actions = original.getByRole("toolbar", { name: "Frame actions" });
  await page.mouse.move(1200, 600);
  await expect(actions).toBeVisible();
  await expect(original.locator('[data-test^="canvas-card-url-"]')).toBeVisible();
  await original.locator('[data-test^="canvas-card-more-"]').click();
  await expect(page.locator('[data-test^="canvas-card-remove-"]')).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await actions.getByRole("button", { name: "Focus", exact: true }).click();
  await waitForCanvasTransition(page);
  await expect(page.locator('[data-test="canvas-workspace"]')).toHaveAttribute("data-presentation", "focus");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  await duplicateFrame(page, original);
  await expect(cards).toHaveCount(2);
  await waitForCanvasTransition(page);
  const duplicate = cards.nth(1);
  await duplicate.hover();
  await duplicate.locator('[data-test^="canvas-card-more-"]').click();
  await page.locator('[data-test^="canvas-card-remove-"]').click();
  await expect(cards).toHaveCount(1);
});

test("keyboard focus reaches the frame actions", async ({ page }) => {
  await page.goto("/playground?nudge-ui=on");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  await page.mouse.move(1200, 600);
  const card = page.locator(".canvas-card").first();
  const actions = card.getByRole("toolbar", { name: "Frame actions" });
  await card.focus();
  await expect(actions).toBeVisible();
  const focus = actions.getByRole("button", { name: "Focus", exact: true });
  for (let step = 0; step < 8 && !await focus.evaluate((button) => button.matches(":focus")); step++) {
    await page.keyboard.press("Tab");
  }
  await expect(focus).toBeFocused();
  await page.locator('[data-test="canvas-tool-design"]').focus();
  await expect(actions).toBeVisible();
  await expect(card.locator('[data-test^="canvas-card-url-"]')).toBeVisible();
});

test("changes a live frame URL with the same-origin rules", async ({ page }) => {
  await page.goto("/playground?nudge-ui=on");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const card = page.locator(".canvas-card").first();
  const input = card.locator('[data-test^="canvas-card-url-"]');
  const frame = card.locator("iframe");

  await input.fill("/examples");
  await input.press("Enter");
  await expect(frame).toHaveAttribute("src", /\/examples$/);

  const before = await frame.getAttribute("src");
  await input.fill("https://example.com/pricing");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(frame).toHaveAttribute("src", before!);

  await input.fill("/__nudge_ui__/editor");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(frame).toHaveAttribute("src", before!);
});

test("Delete after selecting a nested layer removes the icon and undo restores it", async ({ page }) => {
  await page.goto("/playground?nudge-ui=on");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const cards = page.locator(".canvas-card");
  await duplicateFrame(page, cards.first());
  await expect(cards).toHaveCount(2);
  await waitForCanvasTransition(page);
  await cards.nth(1).hover();
  await cards.nth(1).getByRole("button", { name: "Focus", exact: true }).click();
  await waitForCanvasTransition(page);
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const selectedFrameId = await cards.nth(1).getAttribute("data-card-id");
  await expect(page.locator('[data-test^="canvas-card-loading-"]')).toHaveCount(0);
  const frame = cards.nth(1).locator("iframe").contentFrame();
  const link = frame.getByRole("link", { name: "See how it works", exact: true });
  const icon = link.locator("span");
  // A click on a link that still slides in scrolls the page about, and can end up on a resize handle at the edge of the frame.
  await link.click({ trial: true });
  await link.evaluate((element) => element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }));
  await link.click();
  await page.locator('[data-test="panel-view-pages"]').click();
  const expander = page.locator('.layer-row:has([data-test="layer-tree-item"][data-current="true"]) [data-test="layer-tree-expander"]');
  await expect(expander).toHaveAttribute("aria-expanded", "false");
  await expander.click();
  const spanLayer = page.locator('[data-test="layer-tree-item"]').filter({ hasText: /^span$/ });
  await expect(spanLayer).toBeVisible();
  await spanLayer.click();
  await expect(spanLayer).toHaveAttribute("data-current", "true");

  await page.keyboard.press("Delete");

  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toHaveAttribute("data-card-id", selectedFrameId!);
  await expect(icon).toBeHidden();
  await expect(link).toBeVisible();
  await page.keyboard.press("Meta+z");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toHaveAttribute("data-card-id", selectedFrameId!);
  await expect(icon).toBeVisible();
});

test("keyboard frame deletion supports undo and redo and keeps the final frame", async ({ page }) => {
  await page.goto("/playground?nudge-ui=on");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  const cards = page.locator(".canvas-card");
  await duplicateFrame(page, cards.first());
  await expect(cards).toHaveCount(2);
  await waitForCanvasTransition(page);
  const removedId = await cards.nth(1).getAttribute("data-card-id");
  await cards.nth(1).focus();

  await page.keyboard.press("Backspace");
  await expect(cards).toHaveCount(1);
  await page.keyboard.press("Meta+z");
  await expect(cards).toHaveCount(2);
  await expect(page.locator(`[data-card-id="${removedId}"]`)).toHaveClass(/is-selected/);
  await page.keyboard.press("Meta+Shift+z");
  await expect(cards).toHaveCount(1);
  await cards.first().focus();
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(1);
});
