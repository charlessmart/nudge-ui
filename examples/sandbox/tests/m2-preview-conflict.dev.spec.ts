import { expect, test } from "@playwright/test";
import { managedSheetText } from "./managedSheet.ts";
import { openEditor } from "@nudge-ui/compatibility/playwright";

test("dev: a preview shows over the page's own !important rule", async ({ page }) => {
  const app = await openEditor(page, "/playground");
  await app.locator("head").evaluate((head) => {
    const style = document.createElement("style");
    style.textContent = ".btn { font-size: 13px !important; }";
    head.append(style);
  });
  await app.getByRole("button", { name: "Save" }).click();

  await expect(page.locator('[data-test="token-field"][data-property="font-size"] [data-test="raw-input"]')).toBeVisible();
  await page.evaluate(() => {
    const root = document.getElementById("nudge-ui-root")?.shadowRoot;
    const input = root?.querySelector(
      '[data-test="token-field"][data-property="font-size"] [data-test="raw-input"]',
    ) as HTMLInputElement | null;
    if (!input) throw new Error("Missing font-size editor");
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "22px");
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
  });

  await expect.poll(() => app.locator(".btn").evaluate((el) => getComputedStyle(el).fontSize)).toBe("22px");
  await expect(page.locator('[data-test="preview-conflict"]')).toHaveCount(0);

  await expect
    .poll(async () => managedSheetText(page), { timeout: 5000 })
    .toContain("font-size: 22px");
});
