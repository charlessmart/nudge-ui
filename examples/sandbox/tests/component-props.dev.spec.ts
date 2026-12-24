import { expect, test } from "@playwright/test";
import { revertChange } from "./inspector.ts";
import { managedSheetText } from "./managedSheet.ts";
import { openEditor } from "@nudge-ui/compatibility/playwright";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("edits typed React component props through the real component invocation", async ({ page }) => {
  const app = await openEditor(page, "/component-props");

  const button = app.getByRole("button", { name: "Publish changes" });
  await expect(button).toHaveAttribute("data-rendered-variant", "primary");
  await expect(button).toHaveAttribute("data-rendered-size", "small");
  await expect(button).toBeEnabled();

  await button.click();
  const componentSection = page.locator('[data-test="component-props-section"]');
  await expect(componentSection).toHaveAttribute("data-component", "SemanticButton");
  await expect(componentSection.locator('.component-props__source')).toHaveCount(0);
  const componentSelects = componentSection.locator('button[role="combobox"]');
  await expect(componentSelects).toHaveCount(2);
  for (const property of ["variant", "size"]) {
    await expect(page.locator(`[data-test="component-prop-${property}"]`)).not.toHaveClass(/select--compact/);
  }

  await page.locator('[data-test="component-prop-variant"]').click();
  await page.locator('.select__item[data-value="secondary"]').click();
  await expect(button).toHaveAttribute("data-rendered-variant", "secondary");
  await expect(button).toHaveClass(/semantic-button--secondary/);

  await page.locator('[data-test="component-prop-size"]').click();
  await page.locator('.select__item[data-value="large"]').click();
  await expect(button).toHaveAttribute("data-rendered-size", "large");
  await expect(button).toHaveClass(/semantic-button--large/);

  await page.locator(
    '[data-test="component-prop-boolean"][data-property="disabled"] button[aria-label="On"]',
  ).click();
  await expect(button).toBeDisabled();

  const changes = page.locator('[data-test="changes-log"]');
  await page.locator('[data-test="changes-toggle"]').click();
  await expect(changes.locator('[data-test="change-row"]')).toHaveCount(3);

  const managedCss = await managedSheetText(page);
  expect(managedCss).not.toContain("variant");
  expect(managedCss).not.toContain("component-callsite");

  await page.locator('[data-test="copy-prompt"]').click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("Every SemanticButton component rendered from src/ComponentPropsPage.tsx:");
  expect(prompt).toContain('Change the variant prop from "primary" to "secondary".');
  expect(prompt).toContain('Change the size prop from "small" to "large".');
  expect(prompt).toContain("Change the disabled prop from false to true.");

  await revertChange(page, "variant");
  await expect(button).toHaveAttribute("data-rendered-variant", "primary");
  await expect(changes.locator('[data-test="change-row"]')).toHaveCount(2);
});
