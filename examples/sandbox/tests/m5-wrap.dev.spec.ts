import { expect, test, type Locator, type Page } from "@playwright/test";
import { appLocator } from "@nudge-ui/compatibility/playwright";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const WRAPPER = '[data-cid="nudge-ui-wrapper"]';

/** The demo's flex items lift and grow under the pointer, so measure them with the pointer elsewhere and settled. */
async function settledBoxes(page: Page, first: Locator, second: Locator) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  const box = async (item: Locator) => {
    const rect = await item.boundingBox();
    if (!rect) throw new Error("Expected a visible flex item");
    return rect;
  };
  return [await box(first), await box(second)] as const;
}

test("dev: the wrap shortcut puts two flex siblings in one wrapper that keeps their row, and hands it off", async ({ page }) => {
  await page.goto("/playground");
  const container = appLocator(page, '[data-test="flex-container"]');
  const a = appLocator(page, '[data-test="flex-child-a"]');
  const b = appLocator(page, '[data-test="flex-child-b"]');
  await a.click();
  await b.click({ modifiers: ["Shift"] });
  await expect(page.locator('[data-test="selection"]')).toHaveAttribute("data-selected-count", "2");
  const [aBefore, bBefore] = await settledBoxes(page, a, b);

  await b.press("Control+Alt+KeyG");

  const wrapper = container.locator(WRAPPER);
  await expect(wrapper).toHaveCount(1);
  await expect(wrapper.locator("[data-test^='flex-child-']")).toHaveText(["A", "B"]);
  await expect.poll(() => container.evaluate((element) => element.textContent)).toBe("ABC");
  // The wrapper continues the parent's row, so the wrapped items stay side by side.
  await expect.poll(() => wrapper.evaluate((element) => getComputedStyle(element).display)).toBe("flex");
  const [aAfter, bAfter] = await settledBoxes(page, a, b);
  expect(Math.abs(aAfter.y - aBefore.y)).toBeLessThan(1);
  expect(Math.abs(bAfter.y - bBefore.y)).toBeLessThan(1);
  expect(bAfter.x).toBeGreaterThan(aAfter.x);
  await expect(page.locator('[data-test="selection"]')).toHaveAttribute("data-selected-cid", "nudge-ui-wrapper");
  await expect(page.locator('[data-test="selection-name"]')).toContainText("New wrapper");

  await page.locator('[data-test="copy-prompt"]').click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toMatch(
    /A new wrapper:\n- Wrap the <span> at line \d+ through the <span> at line \d+ in a new wrapper, inside the <div> \(src\/playground\/PlaygroundPage\.tsx:\d+:\d+\)\.\n- Style the new wrapper: display: flex/,
  );
  expect(prompt).not.toContain("nudge-ui");
  // The agent picks the wrapper's markup, such as the project's own layout component.
  expect(prompt).not.toMatch(/new <div|<div> wrapper/);

  await a.press("Control+z");
  await expect(container.locator(WRAPPER)).toHaveCount(0);
  await expect.poll(() => container.evaluate((element) => Array.from(element.children).map((child) => child.textContent))).toEqual(["A", "B", "C"]);
});

test("dev: the Add wrapper button wraps one element, removes it again, and reverting the wrap removes it with its styles", async ({ page }) => {
  await page.goto("/playground");
  await appLocator(page, '[data-test="flex-child-c"]').click();
  await page.locator('[data-test="wrap-selection"]').click();
  const wrapped = appLocator(page, `[data-test="flex-container"] > ${WRAPPER} > [data-test="flex-child-c"]`);
  await expect(wrapped).toHaveCount(1);

  // On the new wrapper the same control removes it and selects what it held.
  await page.locator('[data-test="remove-wrapper"]').click();
  await expect(appLocator(page, WRAPPER)).toHaveCount(0);
  await expect(page.locator('[data-test="selection-name"]')).not.toContainText("New wrapper");
  await page.locator('[data-test="wrap-selection"]').click();
  await expect(wrapped).toHaveCount(1);
  await page.locator('[data-test="changes-toggle"]').click();
  const wrapRow = page.locator('[data-test="dom-change-row"][data-action="wrap"]');
  await expect(wrapRow).toBeVisible();
  await expect(wrapRow.locator('[data-test="structural-target"]')).toHaveText("New wrapper");
  await expect(wrapRow.locator('[data-test="structural-diagnostic"][data-status="applied"]').first()).toBeAttached();

  // The revert control appears when its row is hovered.
  await wrapRow.hover();
  await wrapRow.locator('[data-test="dom-change-revert"]').click();

  await expect(appLocator(page, WRAPPER)).toHaveCount(0);
  await expect(page.locator('[data-test="changes-toggle"]')).toBeDisabled();
});

test("dev: removing an element the page renders keeps its contents in its parent, where two of them can be wrapped again", async ({ page }) => {
  await page.goto("/playground");
  const container = appLocator(page, '[data-test="flex-container"]');
  const [a, b, c] = ["a", "b", "c"].map((id) => appLocator(page, `[data-test="flex-child-${id}"]`));
  const box = await container.boundingBox();
  if (!box) throw new Error("Expected the flex container to be visible");
  await container.click({ position: { x: box.width - 2, y: box.height / 2 } });
  await expect(page.locator('[data-test="selection"]')).toHaveAttribute("data-selected-count", "1");

  await page.locator('[data-test="remove-wrapper"]').click();
  await expect(container).toBeHidden();
  const panel = appLocator(page, ".layout-panel");
  await expect.poll(() => panel.evaluate((element) => Array.from(element.children)
    .filter((child) => getComputedStyle(child).display !== "none").map((child) => child.textContent?.trim()).slice(2, 5))).toEqual(["A", "B", "C"]);
  // What it held stays selected.
  await expect(page.locator('[data-test="selection"]')).toHaveAttribute("data-selected-count", "3");

  await b!.click();
  await c!.click({ modifiers: ["Shift"] });
  await page.locator('[data-test="wrap-selection"]').click();
  await expect(panel.locator(`:scope > ${WRAPPER} > span`)).toHaveText(["B", "C"]);
  await expect(a!).toBeVisible();

  await page.locator('[data-test="copy-prompt"]').click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toMatch(/- Remove it but keep what's inside: the 3 elements it holds take its place, directly inside the <div> \(src\/playground\/PlaygroundPage\.tsx:\d+:\d+\)\./);
  expect(prompt).toMatch(/- Wrap the <span> at line \d+ through the <span> at line \d+ in a new wrapper/);
});

test("dev: wrapping elements that are not next to each other explains why nothing happened", async ({ page }) => {
  await page.goto("/playground");
  await appLocator(page, '[data-test="flex-child-a"]').click();
  const c = appLocator(page, '[data-test="flex-child-c"]');
  await c.click({ modifiers: ["Shift"] });
  await expect(page.locator('[data-test="wrap-selection"]')).toBeDisabled();
  await expect(page.locator('[data-test="wrap-selection"]')).toHaveAttribute("data-rejection", "Select elements that sit next to each other to wrap them");

  await c.press("Control+Alt+KeyG");

  await expect(page.locator('[data-test="toast"]')).toContainText("Select elements that sit next to each other to wrap them");
  await expect(appLocator(page, WRAPPER)).toHaveCount(0);
});

async function nextFrames(page: Page): Promise<void> {
  const twoFrames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await Promise.all(page.frames().map((frame) => frame.evaluate(twoFrames).catch(() => undefined)));
}

test("dev: an element dragged into a new wrapper stays there and is handed off as a move into it", async ({ page }) => {
  await page.goto("/playground");
  const container = appLocator(page, '[data-test="flex-container"]');
  const a = appLocator(page, '[data-test="flex-child-a"]');
  const b = appLocator(page, '[data-test="flex-child-b"]');
  const c = appLocator(page, '[data-test="flex-child-c"]');
  await a.click();
  await b.click({ modifiers: ["Shift"] });
  await b.press("Control+Alt+KeyG");
  const wrapper = container.locator(WRAPPER);
  await expect(wrapper).toHaveCount(1);

  // Drop C just after B, inside the wrapper. Lifting C reflows the row, so aim at B again until it holds still.
  const start = await c.boundingBox();
  if (!start) throw new Error("Expected C to be visible");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  let previous: { x: number; y: number } | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const box = await b.boundingBox();
    if (!box) throw new Error("Expected B to be visible");
    const point = { x: box.x + box.width - 4, y: box.y + box.height / 2 };
    if (previous && Math.abs(point.x - previous.x) < 1 && Math.abs(point.y - previous.y) < 1) break;
    await page.mouse.move(point.x, point.y, { steps: 3 });
    await nextFrames(page);
    previous = point;
  }
  const dropLine = page.locator('[data-test="canvas-dom-drop-line"]');
  await expect(dropLine).toBeVisible();
  await page.mouse.up();
  await expect(dropLine).toHaveCount(0);

  await expect.poll(() => wrapper.evaluate((element) => Array.from(element.children).map((child) => child.textContent))).toEqual(["A", "B", "C"]);
  await page.locator('[data-test="changes-toggle"]').click();
  const wrapRow = page.locator('[data-test="dom-change-row"][data-action="wrap"]');
  await expect(wrapRow.locator('[data-test="structural-diagnostic"][data-status="applied"]').first()).toBeAttached();
  await expect(wrapRow.locator('[data-test="structural-diagnostic"][data-status="overridden"]')).toHaveCount(0);

  await page.locator('[data-test="copy-prompt"]').click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toMatch(/- Move it before .*, inside the new wrapper\.|- Move it from .* into the new wrapper/);
});
