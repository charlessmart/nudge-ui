import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { installExtensionStorage } from "../../sandbox/tests/extensionStorage.ts";
import { clickWithPointer, openWhileHoldingA, restyleItem, useAppElsewhere } from "./overlays.ts";

// The production build has no Nudge of its own, so the extension's panel can share its document.
const extension = new URL("../../../packages/chrome-extension/", import.meta.url);
let scripts: string[];

test.beforeAll(async () => {
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL("scripts/build.mjs", extension))]);
  scripts = await Promise.all(["storage-bridge.js", "nudge-ui.js"].map((name) =>
    readFile(new URL(`dist/${name}`, extension), "utf8")));
});

async function openExtension(page: Page): Promise<void> {
  await installExtensionStorage(page);
  await page.goto("/overlays");
  await page.evaluate(() => Object.assign(window, { __NUDGE_UI_EXTENSION__: { storage: {} } }));
  for (const content of scripts) await page.addScriptTag({ content });
  await expect(page.locator('[data-test="collapse-inspector"]')).toBeVisible();
}

// Base UI listens for outside presses in the capture phase on the document, ahead of anything the panel can stop.
for (const kind of ["menu", "select", "popover", "dialog", "hover-card", "suggestions"]) {
  test(`extension: an open ${kind} stays open while it is restyled, and closes normally afterwards`, async ({ page }) => {
    await openExtension(page);
    await openWhileHoldingA(page, page, kind);
    await restyleItem(page, page, kind);

    await clickWithPointer(page, page.locator('[data-test="canvas-tool-select"]'));
    await expect(page.getByTestId(`${kind}-item`)).toBeVisible();
    await useAppElsewhere(page, page, kind);
  });
}
