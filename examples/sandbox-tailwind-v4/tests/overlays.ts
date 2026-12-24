import { expect, type Frame, type Locator, type Page } from "@playwright/test";

type App = Page | Frame;

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  await expect(locator).toBeVisible();
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element has no box.");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function movePointerTo(page: Page, locator: Locator): Promise<void> {
  const { x, y } = await centerOf(locator);
  await page.mouse.move(x, y, { steps: 4 });
}

export async function clickWithPointer(page: Page, locator: Locator): Promise<void> {
  const { x, y } = await centerOf(locator);
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.click(x, y);
}

export async function open(page: Page, app: App, kind: string): Promise<void> {
  if (kind === "hover-card") await movePointerTo(page, app.getByTestId(kind));
  else await clickWithPointer(page, app.getByTestId(kind));
  await expect(app.getByTestId(`${kind}-item`)).toBeVisible();
}

export async function openWhileHoldingA(page: Page, app: App, kind: string): Promise<void> {
  await movePointerTo(page, app.getByTestId(kind));
  await page.keyboard.down("a");
  await page.waitForTimeout(150);
  await open(page, app, kind);
  await page.keyboard.up("a");
  await page.waitForTimeout(150);
}

/** Selects the item inside what is open and types a font size for it in the panel. */
export async function restyleItem(page: Page, app: App, kind: string): Promise<void> {
  const item = app.getByTestId(`${kind}-item`);
  await clickWithPointer(page, item);
  const field = page.locator('[data-test="token-field"][data-property="font-size"]');
  const raw = field.locator('[data-test="raw-input"]');
  await expect(field).toBeVisible();
  if (!await raw.count()) await clickWithPointer(page, field.locator('[data-test="delink-btn"]'));
  await clickWithPointer(page, raw);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("23px");
  await page.keyboard.press("Enter");
  await expect(item).toHaveCSS("font-size", "23px");
  // Long enough for a closing animation or a hover delay to have ended.
  await page.waitForTimeout(400);
  await expect(item).toBeVisible();
}

export async function useAppElsewhere(page: Page, app: App, kind: string): Promise<void> {
  const frame = await page.locator('[data-test^="canvas-card-iframe-"]').first().boundingBox({ timeout: 500 }).catch(() => null);
  const spot = { x: (frame?.x ?? 0) + 500, y: (frame?.y ?? 0) + 30 };
  await page.mouse.move(spot.x, spot.y, { steps: 4 });
  await page.waitForTimeout(100);
  if (kind !== "hover-card") await page.mouse.click(spot.x, spot.y);
  await expect(app.getByTestId(`${kind}-item`)).toBeHidden();
}
