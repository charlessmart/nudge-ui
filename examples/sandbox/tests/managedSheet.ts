import type { Page } from "@playwright/test";

export async function managedSheetText(page: Page): Promise<string> {
  const iframe = page.locator('[data-test^="canvas-card-iframe-"]').first();
  const frame = await iframe.count() > 0
    ? await (await iframe.elementHandle())?.contentFrame()
    : null;
  return (frame ?? page).evaluate(() => {
    const sheet = (document.getElementById("nudge-ui-styles") as HTMLStyleElement | null)?.sheet;
    return sheet ? Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n") : "";
  });
}
