import { expect, test, type Frame, type Page } from "@playwright/test";
import { getAppFrame, openEditor } from "@nudge-ui/compatibility/playwright";
import { clickWithPointer, movePointerTo, open, openWhileHoldingA, restyleItem, useAppElsewhere } from "./overlays.ts";

async function openOverlays(page: Page): Promise<Frame> {
  await openEditor(page, "/overlays");
  const app = await getAppFrame(page);
  await expect(app.locator("html")).toHaveAttribute("data-nudge-ui-panel", "open");
  return app;
}

for (const kind of ["menu", "select", "popover", "dialog", "combobox", "hover-card", "suggestions"]) {
  test(`dev: an open ${kind} stays open while it is restyled, and closes normally afterwards`, async ({ page }) => {
    const app = await openOverlays(page);
    await openWhileHoldingA(page, app, kind);
    await restyleItem(page, app, kind);

    await clickWithPointer(page, page.locator('[data-test="canvas-tool-select"]'));
    await expect(app.getByTestId(`${kind}-item`)).toBeVisible();
    await useAppElsewhere(page, app, kind);
    await open(page, app, kind);
  });
}

test("dev: a menu survives the toolbar click that leaves the app, and closes on Escape once the app is used", async ({ page }) => {
  const app = await openOverlays(page);
  const useApp = page.locator('[data-test="canvas-tool-select"]');
  await clickWithPointer(page, useApp);
  await open(page, app, "menu");
  await clickWithPointer(page, page.locator('[data-test="canvas-tool-design"]'));
  await restyleItem(page, app, "menu");

  await clickWithPointer(page, app.getByTestId("saved-value"));
  await expect(app.getByTestId("menu-item")).toBeVisible();
  await page.keyboard.down("a");
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await page.keyboard.up("a");
  await expect(app.getByTestId("menu-item")).toBeHidden();
});

test("dev: an input saves on blur once the app is used again, also after the frame reloads", async ({ page }) => {
  const app = await openOverlays(page);
  const useApp = page.locator('[data-test="canvas-tool-select"]');
  const design = page.locator('[data-test="canvas-tool-design"]');
  const saved = app.getByTestId("saved-value");
  for (const name of ["Ada", "Grace"]) {
    await clickWithPointer(page, useApp);
    await clickWithPointer(page, app.getByTestId("saved"));
    await page.keyboard.type(name);
    await clickWithPointer(page, design);
    await clickWithPointer(page, app.getByRole("heading", { name: "Overlays" }));
    await expect(saved).toHaveText("nothing");
    await clickWithPointer(page, useApp);
    await movePointerTo(page, app.getByTestId("saved"));
    await expect(saved).toHaveText("nothing");
    await clickWithPointer(page, app.getByRole("heading", { name: "Overlays" }));
    await expect(saved).toHaveText(name);

    await clickWithPointer(page, design);
    await app.evaluate(() => window.location.reload());
    await expect(saved).toHaveText("nothing");
    await expect(app.locator("html")).toHaveAttribute("data-nudge-ui-panel", "open");
  }
});
