import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { showCanvas, waitForCanvasTransition } from "./canvasTransition.ts";
import { openDesignSystemFolder } from "./componentLibrary.ts";
import { openEditor } from "@nudge-ui/compatibility/playwright";

const BUTTON_ID = "src/ds/Button#Button";
/** Every component is shown in this one frame. */
const SHEET = 'iframe[src*="/__nudge_ui__/components#"]';
const APP = '[data-test^="canvas-card-iframe-"]:not([src*="/__nudge_ui__/components"])';

function appFrame(page: Page): FrameLocator {
  return page.frameLocator(APP).first();
}

function sheetFrame(page: Page): FrameLocator {
  return page.frameLocator(SHEET).first();
}

async function openButtonSheet(page: Page): Promise<void> {
  await openEditor(page, "/app?nudge-ui=editor");
  await showCanvas(page);
  await page.locator('[data-test="panel-view-components"]').click();
  await openDesignSystemFolder(page);
  const item = page.locator(`[data-test="component-library-item"][data-component-id="${BUTTON_ID}"]`);
  await item.click();
  await expect(page.locator(SHEET)).toHaveCount(1);
  await expect(sheetFrame(page).locator("[data-nudge-ui-sheet-cell]").first()).toBeVisible({ timeout: 20000 });
}

async function setInput(page: Page, property: string, value: string): Promise<void> {
  await page.evaluate(({ property, value }) => {
    const root = document.getElementById("nudge-ui-root")?.shadowRoot;
    const input = root?.querySelector(
      `[data-test="token-field"][data-property="${property}"] [data-test="raw-input"]`,
    ) as HTMLInputElement | null;
    if (!input) throw new Error(`Missing inspector input for ${property}`);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
  }, { property, value });
}

async function setPadding(page: Page, value: string): Promise<void> {
  const add = page.locator('[data-test="spacing-padding"] [data-test="add-value"]');
  if (await add.count()) await add.click();
  await setInput(page, "padding-horizontal", value);
}

const paddingLeft = (frame: FrameLocator, selector: string) =>
  frame.locator(selector).first().evaluate((el) => getComputedStyle(el).paddingLeft);

test("library panel lists Button under src/ds, opens components in one frame, and goes back to the canvas", async ({ page }) => {
  await openEditor(page, "/app?nudge-ui=editor");
  await showCanvas(page);
  await page.locator('[data-test="panel-view-components"]').click();
  const panel = page.locator('[data-test="component-library"]');
  await expect(panel).toBeVisible();
  await openDesignSystemFolder(page);
  const item = panel.locator(`[data-test="component-library-item"][data-component-id="${BUTTON_ID}"]`);
  await expect(item).toContainText("Button");
  await expect(item).toHaveAttribute("title", /src\/ds\/Button/);
  await expect(panel.locator('[data-test="component-library-group"][data-folder-id="src/ds"]')).toBeVisible();

  await item.click();
  await expect(item).toHaveAttribute("data-active", "true");
  await expect(sheetFrame(page).locator(".nudge-sheet-title")).toHaveText("Button", { timeout: 20000 });
  await expect(page.locator(APP), "The component is by itself").not.toBeInViewport();

  await panel.locator('[data-test="component-library-item"][data-component-id="src/ds/Switch#Switch"]').click();
  await expect(sheetFrame(page).locator(".nudge-sheet-title")).toHaveText("Switch");
  await expect(page.locator(SHEET), "All components use one frame").toHaveCount(1);

  await page.locator('[data-test="component-back"]').click();
  await expect(page.locator(APP)).toBeInViewport();
  await expect(page.locator(SHEET), "No component stays on the canvas").not.toBeInViewport();
});

test("edits to one button can go to the component, and its sheet shows them", async ({ page }) => {
  await openEditor(page, "/app?nudge-ui=editor");
  const app = appFrame(page);
  const button = app.locator("button.ds-button--primary").first();
  await button.click();
  const push = page.locator('[data-test="push-to-component"]');
  await expect(page.locator('[data-test="edit-main-component"]')).toBeVisible();
  await expect(push, "There is nothing to push yet").toHaveCount(0);

  await setPadding(page, "28px");
  await expect.poll(() => paddingLeft(app, ".ds-button--primary")).toBe("28px");
  const secondary = ".ds-button--secondary.ds-button--sm";
  expect(await paddingLeft(app, secondary)).toBe("12px");
  await push.click();
  await page.locator('[data-test="push-to-component-choice"]').first().click();
  await expect.poll(() => paddingLeft(app, secondary)).toBe("28px");
  await expect(push).toHaveCount(0);

  await page.locator('[data-test="edit-main-component"]').click();
  await expect(sheetFrame(page).locator(secondary).first()).toBeVisible({ timeout: 20000 });
  await expect.poll(() => paddingLeft(sheetFrame(page), secondary)).toBe("28px");
  await page.locator('[data-test="component-back"]').click();
  await expect(page.locator('[data-test="selection"]'), "The button is still selected").toContainText("Button");
});

test("sheet renders state cells with variant tokens and forces the hover state", async ({ page }) => {
  await openButtonSheet(page);
  const sheet = sheetFrame(page);

  const states = await sheet.locator("[data-nudge-ui-sheet-cell]")
    .evaluateAll((cells) => [...new Set(cells.map((c) => c.getAttribute("data-nudge-ui-sheet-state")))]);
  expect(states).toEqual(expect.arrayContaining(["base", "hover", "disabled"]));

  const cellButton = (state: string) => sheet
    .locator(`[data-nudge-ui-sheet-cell][data-nudge-ui-sheet-state="${state}"][data-nudge-ui-variant*="Button.variant=primary"]`)
    .first().locator("button.ds-button--primary");
  const base = cellButton("base");
  const hover = cellButton("hover");
  await expect(base).toBeAttached();
  await expect(hover).toBeAttached();

  const bg = (loc: ReturnType<FrameLocator["locator"]>) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect.poll(async () => (await bg(hover)) !== (await bg(base))).toBe(true);
});

test("live /app buttons carry variant markers", async ({ page }) => {
  await openEditor(page, "/app?nudge-ui=editor");
  const primary = appFrame(page).locator("button.ds-button--primary").first();
  await expect(primary).toHaveAttribute("data-nudge-ui-variant", /Button\.variant=primary/);
  await expect(appFrame(page).locator("button.ds-button--secondary").first())
    .toHaveAttribute("data-nudge-ui-variant", /Button\.variant=secondary/);
});

test("variant-scoped padding edit in the sheet reaches only primary buttons in both frames", async ({ page }) => {
  await openButtonSheet(page);
  const sheet = sheetFrame(page);
  const app = appFrame(page);
  await expect(app.locator("button.ds-button--primary").first()).toBeAttached();

  const secondary = ".ds-button--secondary.ds-button--sm";
  const secondaryAppBefore = await paddingLeft(app, secondary);
  const secondarySheetBefore = await paddingLeft(sheet, secondary);

  const cell = sheet
    .locator('[data-nudge-ui-sheet-cell][data-nudge-ui-sheet-state="base"][data-nudge-ui-variant*="Button.variant=primary"]')
    .first().locator("button.ds-button--primary");
  await expect(cell).toBeVisible();
  await waitForCanvasTransition(page);
  await cell.click();
  await page.locator('[data-test="panel-view-styles"]').click();

  await expect(page.locator('[data-test="style-editors"]')).toBeVisible({ timeout: 10000 });
  const scope = page.locator('[data-test="variant-scope-select"]');
  await expect(scope).toBeVisible();
  await expect(scope).toContainText("primary · ");
  await scope.click();
  await page.locator('[data-value="prop:variant"]').click();
  await expect(scope).toContainText("variant: primary");

  await setPadding(page, "28px");

  await expect.poll(() => paddingLeft(sheet, ".ds-button--primary")).toBe("28px");
  await expect.poll(() => paddingLeft(app, ".ds-button--primary")).toBe("28px");
  expect(await paddingLeft(sheet, secondary)).toBe(secondarySheetBefore);
  expect(await paddingLeft(app, secondary)).toBe(secondaryAppBefore);
  expect(secondaryAppBefore).toBe("12px");
});

test("a base background edit in the sheet leaves states with their own background alone", async ({ page }) => {
  await openButtonSheet(page);
  const sheet = sheetFrame(page);
  const criticalSm = '[data-nudge-ui-variant~="Button.variant=critical"][data-nudge-ui-variant~="Button.size=sm"]';
  const cellButton = (state: string, extra = "") => sheet
    .locator(`[data-nudge-ui-sheet-cell][data-nudge-ui-sheet-state="${state}"]${criticalSm}${extra}`)
    .first().locator("button");
  const background = (state: string, extra = "") => cellButton(state, extra)
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  const notLoading = ':not([data-nudge-ui-variant~="Button.loading=true"])';
  const hoverBefore = await background("hover");
  const disabledBefore = await background("disabled");

  const base = cellButton("base", notLoading);
  await expect(base).toBeVisible();
  await waitForCanvasTransition(page);
  await base.click();
  await page.locator('[data-test="panel-view-styles"]').click();
  await expect(page.locator('[data-test="variant-scope-select"]')).toContainText("critical · sm");

  const fill = page.locator('[data-test="token-field"][aria-label="Background Color"]');
  const delink = fill.locator('[data-test="delink-btn"]');
  if (await delink.count()) await delink.click();
  const raw = fill.locator('[data-test="raw-input"]');
  await raw.fill("rgb(1, 2, 3)");
  await raw.press("Enter");

  await expect.poll(() => background("base", notLoading)).toBe("rgb(1, 2, 3)");
  await expect.poll(() => background("active")).toBe("rgb(1, 2, 3)");
  await expect.poll(() => background("loading")).toBe("rgb(1, 2, 3)");
  expect(await background("hover")).toBe(hoverBefore);
  expect(await background("disabled")).toBe(disabledBefore);
  expect(hoverBefore).not.toBe("rgb(1, 2, 3)");
});
