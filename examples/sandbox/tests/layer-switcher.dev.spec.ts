import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { getAppFrame, openEditor } from "@nudge-ui/compatibility/playwright";
import { installExtensionStorage } from "./extensionStorage.ts";

test("the selection label opens a layer switcher", async ({ page }, testInfo) => {
  await openEditor(page, "/playground?nudge-ui=editor");
  const app = await getAppFrame(page);
  const heading = app.locator("h1").first();
  const top = { position: { x: 60, y: 20 } };
  await heading.click(top);

  const label = page.locator('[data-test="selection-label"]');
  const trigger = page.locator('[data-test="layer-switcher"]');
  const menu = page.locator('[data-test="layer-switcher-popover"]');
  const rows = page.locator('[data-test="layer-switcher-item"]');
  await expect(label).toContainText("h1");

  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-current="true"]')).toContainText("h1");
  await expect(menu.locator('[data-current="true"]')).toBeFocused();

  await rows.nth(0).hover();
  await expect(page.locator('[data-layer-hover="true"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("open.png") });

  // Pressing the page closes the menu, even on the element that is already selected.
  await heading.click(top);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-layer-hover="true"]')).toHaveCount(0);
  await expect(label).toContainText("h1");

  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(label).toContainText("h1");

  await trigger.click();
  const parent = rows.nth(await menu.locator('[data-current="true"]').evaluate((row) =>
    Array.from(row.closest('[role="tree"]')!.querySelectorAll('[data-test="layer-switcher-item"]')).indexOf(row)) - 1);
  const parentCid = await parent.getAttribute("data-cid");
  await parent.click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-test="canvas-selected-outline"]')).toHaveAttribute("data-selected-cid", parentCid!);
});

test("the layer switcher works on a page inspected in place", async ({ page }, testInfo) => {
  const extension = new URL("../../../packages/chrome-extension/", import.meta.url);
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL("scripts/build.mjs", extension))]);
  await installExtensionStorage(page);
  await page.route("**/layer-switcher-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body><main><section class="card"><p id="copy">Copy <b>bold <i>nested</i></b></p></section></main></body></html>`,
  }));
  await page.goto("/layer-switcher-fixture");
  await page.evaluate(() => {
    Object.assign(window, { __NUDGE_UI_EXTENSION__: { storage: {} } });
  });
  await page.addScriptTag({ content: await readFile(new URL("dist/storage-bridge.js", extension), "utf8") });
  await page.addScriptTag({ content: await readFile(new URL("dist/nudge-ui.js", extension), "utf8") });
  await expect(page.locator('[data-test="collapse-inspector"]')).toBeVisible();
  await page.locator("#copy").click({ position: { x: 5, y: 5 } });

  const trigger = page.locator('[data-test="layer-switcher"]');
  const rows = page.locator('[data-test="layer-switcher-item"]');
  await trigger.click();
  await expect(rows).toHaveText(["body", "main", "section.card", "p#copy", "b"]);
  await page.locator('[data-test="layer-switcher-expander"]').click();
  await expect(rows).toHaveText(["body", "main", "section.card", "p#copy", "b", "i"]);
  await page.screenshot({ path: testInfo.outputPath("in-place.png") });

  await page.locator("#copy").click({ position: { x: 5, y: 5 } });
  await expect(rows).toHaveCount(0);
  await trigger.click();
  await rows.filter({ hasText: "section.card" }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.locator('[data-test="selection-label"]')).toContainText("section");
  await trigger.click();
  await rows.filter({ hasText: "p#copy" }).click();
  await expect(page.locator('[data-test="selection-label"]')).toHaveText(/^p\d/);
});
