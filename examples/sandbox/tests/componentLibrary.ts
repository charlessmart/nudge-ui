import { expect, type Page } from "@playwright/test";

/** Every folder in the component list starts closed. */
export async function openDesignSystemFolder(page: Page): Promise<void> {
  const folder = (id: string) => page.locator(`[data-test="component-library-group"][data-folder-id="${id}"]`);
  await expect(folder("src")).toHaveAttribute("aria-expanded", "false");
  await folder("src").click();
  await expect(folder("src/ds")).toHaveAttribute("aria-expanded", "false");
  await folder("src/ds").click();
}
