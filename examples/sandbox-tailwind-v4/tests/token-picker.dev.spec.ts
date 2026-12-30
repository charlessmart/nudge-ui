import { expect, test } from "@playwright/test";
import { openEditor } from "@nudge-ui/compatibility/playwright";

test("dev: token picker stays bounded and supports selection", async ({ page }) => {
  const app = await openEditor(page, "/tailwind");
  await app.locator("#tailwind-title").click();

  const chip = page.locator('[data-test="token-field"][data-property="color"] [data-test="token-chip"]');
  await expect(chip).toHaveText("--color-stone-100");
  await chip.click();

  const popup = page.locator(".popover-listbox__popup");
  await expect(popup).toBeVisible();
  expect(await popup.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThanOrEqual(420);
  // "Detach token" and the current token come first.
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(chip).toBeVisible();
  await expect(chip).not.toHaveText("--color-stone-100");
});
