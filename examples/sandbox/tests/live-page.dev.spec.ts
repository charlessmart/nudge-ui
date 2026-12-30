import { expect, test, type Page } from "@playwright/test";
import { openDesignSystemFolder } from "./componentLibrary.ts";

const LAYER = "#nudge-ui-canvas-layer";

// The test server opens the editor by itself for automated browsers.
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(navigator, "webdriver", { get: () => false })));

async function openOnPage(page: Page, path = "/app"): Promise<void> {
  await page.goto(path);
  await page.locator('[data-test="open-nudge"]').click();
  await expect(page.locator(".panel").first()).toBeVisible();
}

const canvas = (page: Page) => page.frameLocator(`${LAYER} > iframe`);
const copy = (page: Page) => canvas(page).locator("iframe.canvas-card__iframe").first().contentFrame();

async function zoomOut(page: Page): Promise<void> {
  await page.locator('[data-test="canvas-zoom-menu"]').click();
  await page.locator('[data-test="canvas-zoom-out"]').click();
  await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 30_000 });
}

async function fadeHeading(page: Page): Promise<void> {
  await page.locator("h1").first().click();
  const opacity = page.locator('[data-test="appearance-section"] input').first();
  await opacity.fill("40");
  await opacity.press("Enter");
  await expect(page.locator("h1").first()).toHaveCSS("opacity", "0.4");
}

test("Nudge opens on the running page, and an edit goes with it to the canvas and back", async ({ page }) => {
  await page.goto("/app");
  await page.evaluate(() => { (window as Window & { stillHere?: boolean }).stillHere = true; });
  await page.locator('[data-test="open-nudge"]').click();
  await expect(page.locator(".panel").first()).toBeVisible();
  await expect(page).toHaveURL(/\/app$/);
  await fadeHeading(page);

  await zoomOut(page);
  await expect(page).toHaveURL(/\/app\?nudge-ui=on$/);
  await expect(copy(page).locator("h1").first()).toHaveCSS("opacity", "0.4");
  await expect(canvas(page).locator(".panel").first()).toContainText("1 change");

  await canvas(page).locator('[data-test="close-nudge"]').click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator(LAYER)).toHaveCount(0);
  await expect(page.locator("h1").first()).toHaveCSS("opacity", "1");
  expect(await page.evaluate(() => (window as Window & { stillHere?: boolean }).stillHere)).toBe(true);

  await page.locator('[data-test="open-nudge"]').click();
  await expect(page.locator("h1").first()).toHaveCSS("opacity", "0.4");
  await expect(page.locator(LAYER)).toHaveCSS("opacity", "0", { timeout: 10_000 });
});

test("an edit made on the page can be undone in the canvas", async ({ page }) => {
  await openOnPage(page);
  await fadeHeading(page);
  await zoomOut(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(copy(page).locator("h1").first()).toHaveCSS("opacity", "1");
});

test("the copy that loads out of sight does not take the focus", async ({ page }) => {
  await page.addInitScript(() => {
    if (window.self === window.top) return;
    window.addEventListener("load", () => {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
    });
  });
  await openOnPage(page);
  await page.locator("h1").first().click();
  const field = page.locator('[data-test="appearance-section"] input').first();
  await field.focus();
  await expect(copy(page).locator("h1").first()).toBeAttached({ timeout: 20_000 });
  await page.waitForTimeout(1_000);
  await expect(field).toBeFocused();
});

test("the canvas follows the live page to another address", async ({ page }) => {
  await openOnPage(page);
  await page.waitForTimeout(4_000);
  await page.evaluate(() => history.pushState(null, "", "/app?tab=two"));
  await page.waitForTimeout(500);
  await zoomOut(page);
  await expect.poll(() => copy(page).locator("body").evaluate(() => location.search)).toBe("?tab=two");
});

test("Nudge is still open on the page after a reload", async ({ page }) => {
  await openOnPage(page);
  await page.reload();
  await expect(page.locator(".panel").first()).toBeVisible();
  await expect(page).toHaveURL(/\/app$/);
});

test("a component opens from the live page", async ({ page }) => {
  await openOnPage(page);
  await page.locator('[data-test="panel-view-components"]').click();
  await openDesignSystemFolder(page);
  await page.locator('[data-test="component-library-item"][data-component-id="src/ds/Button#Button"]').click();
  await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 20_000 });
  await expect(canvas(page).locator('[data-test="component-back"]')).toBeVisible();
});

for (const next of ["component", "zoom"] as const) {
  test(`the canvas takes over when a component was left open in it: ${next}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = '[data-test="component-library-item"][data-component-id="src/ds/Button#Button"]';
    await openOnPage(page);
    await page.locator('[data-test="panel-view-components"]').click();
    await openDesignSystemFolder(page);
    await page.locator(button).click();
    await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 20_000 });
    await expect(canvas(page).locator('[data-test="component-back"]')).toBeVisible();
    await canvas(page).locator('[data-test="close-nudge"]').click();
    await expect(page.locator(LAYER)).toHaveCount(0);

    await page.locator('[data-test="open-nudge"]').click();
    await expect(page.locator(".panel").first()).toBeVisible();
    if (next === "zoom") {
      await zoomOut(page);
    } else {
      await page.locator('[data-test="panel-view-components"]').click();
      await openDesignSystemFolder(page);
      await page.locator(button).click();
      await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 20_000 });
      await expect(canvas(page).locator('[data-test="component-back"]')).toBeVisible();
    }
    await expect(page).toHaveURL(/\/app\?nudge-ui=on$/);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    expect(errors).toEqual([]);
  });
}

test("an edit made while the canvas is still loading goes with it", async ({ page }) => {
  // Holds the copy of the app back.
  await page.route("**/app", async (route) => {
    if (route.request().frame().parentFrame()) await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  await openOnPage(page);
  await page.locator('[data-test="canvas-zoom-menu"]').click();
  await page.locator('[data-test="canvas-zoom-out"]').click();
  await fadeHeading(page);
  await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 20_000 });
  await expect(copy(page).locator("h1").first()).toHaveCSS("opacity", "0.4");
  await page.waitForTimeout(1_000);
  await expect(canvas(page).locator(".panel").first()).toContainText("1 change");
});

test("zooming right after the app changed its address shows the new page, and closing gives the page back its styles", async ({ page }) => {
  await openOnPage(page);
  await expect(copy(page).locator("h1").first()).toBeAttached({ timeout: 20_000 });
  await page.waitForTimeout(1_500);
  await page.evaluate(() => { document.documentElement.style.overflow = "clip"; });
  await page.locator('[data-test="canvas-zoom-menu"]').click();
  await page.evaluate(() => history.pushState(null, "", "/app?tab=two"));
  await page.locator('[data-test="canvas-zoom-out"]').click();
  await expect(page.locator(LAYER)).toHaveCSS("opacity", "1", { timeout: 20_000 });
  expect(await copy(page).locator("body").evaluate(() => location.search)).toBe("?tab=two");
  await canvas(page).locator('[data-test="close-nudge"]').click();
  await expect(page).toHaveURL(/tab=two$/);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("clip");
});
