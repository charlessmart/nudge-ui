import { expect, type Locator, type Page } from "@playwright/test";

export async function waitForCanvasTransition(page: Page): Promise<void> {
  await expect(page.locator('[data-test="canvas-workspace"]')).not.toHaveClass(/is-presentation-transitioning/);
  await page.locator('[data-test="canvas-board-content"]').evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => undefined)));
  });
}

export async function showCanvas(page: Page): Promise<void> {
  await page.locator('[data-test="canvas-zoom-menu"]').click();
  await page.locator('[data-test="canvas-zoom-focus"]').click();
}

/** The same menu item goes both ways. */
export const showFocus = showCanvas;

/** The design tool selects a link; the app follows it only while it is used normally. */
export async function followLink(page: Page, link: Locator): Promise<void> {
  await page.locator('[data-test="canvas-tool-select"]').click();
  await link.click();
  await page.locator('[data-test="canvas-tool-design"]').click();
}

export async function clickFrameAction(page: Page, action: Locator): Promise<void> {
  await waitForCanvasTransition(page);
  await expect(action).toBeEnabled();
  const cardId = await action.evaluate((element) => element.closest(".canvas-card")?.getAttribute("data-card-id"));
  if (!cardId) throw new Error("Frame action has no owning frame");
  await page.locator(`[data-card-id="${cardId}"]`).hover();
  await action.click();
}

export async function duplicateFrame(page: Page, card: Locator = page.locator(".canvas-card").first()): Promise<void> {
  await waitForCanvasTransition(page);
  await card.hover();
  await card.locator('[data-test^="canvas-card-more-"]').click();
  await page.locator('[data-test^="canvas-card-duplicate-"]').click();
}

export async function waitForFrameReady(card: Locator): Promise<void> {
  await expect(card.locator("iframe")).toBeAttached();
  await expect(card.locator('[data-test^="canvas-card-loading-"], [data-test^="canvas-card-error-"]')).toHaveCount(0);
}

/** Reloads the first frame, as saving the code or the browser does; frames have no button for it. */
export async function reloadFrame(page: Page): Promise<void> {
  const iframe = page.locator(".canvas-card__iframe").first();
  await iframe.evaluate((element) => {
    const frameWindow = (element as HTMLIFrameElement).contentWindow as (Window & { __beforeReload?: boolean }) | null;
    if (!frameWindow) throw new Error("Canvas card has no document to reload");
    frameWindow.__beforeReload = true;
    frameWindow.location.reload();
  });
  await expect.poll(() => iframe.evaluate((element) => (
    (element as HTMLIFrameElement).contentWindow as (Window & { __beforeReload?: boolean }) | null
  )?.__beforeReload)).toBeUndefined();
}
