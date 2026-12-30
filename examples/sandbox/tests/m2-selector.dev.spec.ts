import { test, expect } from "@playwright/test";
import { appLocator, getAppFrame, openEditor } from "@nudge-ui/compatibility/playwright";

test("dev: hover overlay highlights and click selects a host element", async ({ page }) => {
  await openEditor(page, "/playground");
  await expect(appLocator(page, ".site-shell")).toBeVisible();

  const hasMount = await page.evaluate(() => {
    return document.getElementById("nudge-ui-root") !== null;
  });
  expect(hasMount).toBe(true);

  await appLocator(page, "button.btn").first().hover();

  await page.waitForTimeout(200);

  const hoverOutline = page.locator('[data-test="canvas-hover-outline"]');
  await expect(hoverOutline).toBeVisible();
  const hoverOverlay = await hoverOutline.boundingBox();
  expect(hoverOverlay).not.toBeNull();
  expect(hoverOverlay!.width).toBeGreaterThan(0);
  expect(hoverOverlay!.height).toBeGreaterThan(0);
  await expect(hoverOutline).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  const selectionBefore = await page.evaluate(() => {
    const sr = document.getElementById("nudge-ui-root")?.shadowRoot;
    return sr?.querySelector('[data-test="selection"]') ?? null;
  });
  expect(selectionBefore).toBeNull();

  await appLocator(page, "button.btn").first().click();
  await expect(page.locator('[data-test="style-editors"]')).toBeVisible();

  const panelText = await page.evaluate(() => {
    const sr = document.getElementById("nudge-ui-root")?.shadowRoot;
    return sr?.textContent ?? "";
  });
  expect(panelText).not.toContain("Button.tsx");

  const hasSelection = await page.evaluate(() => {
    const sr = document.getElementById("nudge-ui-root")?.shadowRoot;
    const labels = [...(sr?.querySelectorAll(".field-row__label, .side-values__label, .editor__title") ?? [])]
      .map((node) => node.textContent?.trim() ?? "");
    return {
      hasStyleEditors: sr?.querySelector('[data-test="style-editors"]') !== null,
      hasMetadataRows: sr?.querySelectorAll(".selection__row").length ?? 0,
      legacyGroupTitleCount: sr?.querySelectorAll(".layout__group-title").length ?? 0,
      labels,
    };
  });
  expect(hasSelection.hasStyleEditors).toBe(true);
  expect(hasSelection.hasMetadataRows).toBe(0);
  expect(hasSelection.legacyGroupTitleCount).toBe(0);
  expect(hasSelection.labels).toEqual(expect.arrayContaining(["Layout", "Appearance", "Text"]));
  expect(hasSelection.labels.every((label) => !/[a-z]-[a-z]/.test(label))).toBe(true);

});

test("dev: primary demo button sizes to its label", async ({ page }) => {
  await openEditor(page, "/playground");
  await expect(appLocator(page, ".site-shell")).toBeVisible();

  const buttonMetrics = await (await getAppFrame(page)).evaluate(() => {
    const button = document.querySelector("button.btn");
    const label = button?.querySelector<HTMLElement>(".btn__label");
    if (!button || !label) return null;
    const buttonRect = button.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    return {
      buttonWidth: buttonRect.width,
      labelWidth: labelRect.width,
      labelPosition: getComputedStyle(label).position,
    };
  });

  expect(buttonMetrics).not.toBeNull();
  expect(buttonMetrics!.buttonWidth).toBeGreaterThan(buttonMetrics!.labelWidth);
  expect(buttonMetrics!.labelPosition).toBe("static");
});

test("dev: selection shares one stylesheet snapshot across inspector fields", async ({ page }) => {
  await openEditor(page, "/playground");
  await expect(appLocator(page, ".site-shell")).toBeVisible();
  const appFrame = await getAppFrame(page);

  const stylesheetCount = await appFrame.evaluate(() => document.styleSheets.length);
  await appFrame.evaluate(() => {
    const descriptor = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, "cssRules");
    if (!descriptor?.get) throw new Error("CSSStyleSheet.cssRules getter is unavailable");
    const state = { reads: 0, descriptor };
    Object.defineProperty(CSSStyleSheet.prototype, "cssRules", {
      configurable: true,
      get() {
        state.reads++;
        return descriptor.get!.call(this);
      },
    });
    (window as Window & { __nudgeCssRuleReadState?: typeof state }).__nudgeCssRuleReadState = state;
  });

  let reads = 0;
  try {
    await appLocator(page, "#hero-title").click();
    await expect(page.locator('[data-test="style-editors"]')).toBeVisible();
    await page.waitForTimeout(100);
  } finally {
    reads = await appFrame.evaluate(() => {
      const state = (window as Window & { __nudgeCssRuleReadState?: { reads: number } }).__nudgeCssRuleReadState;
      return state?.reads ?? 0;
    });
    await appFrame.evaluate(() => {
      const state = (window as Window & { __nudgeCssRuleReadState?: { reads: number; descriptor: PropertyDescriptor } }).__nudgeCssRuleReadState;
      if (!state) return;
      Object.defineProperty(CSSStyleSheet.prototype, "cssRules", state.descriptor);
      (window as Window & { __nudgeCssRuleReadState?: unknown }).__nudgeCssRuleReadState = undefined;
    });
  }

  // A few reads each for the whole selection; reading them for every field would take hundreds.
  expect(reads).toBeLessThanOrEqual(stylesheetCount * 10);
});

test("dev: ordinary clicks choose a button wrapper and Command-click chooses its child", async ({ page }) => {
  await openEditor(page, "/playground");
  await expect(appLocator(page, ".site-shell")).toBeVisible();

  const button = appLocator(page, "button.btn").first();
  const label = button.locator(".btn__label");
  const buttonSrc = await button.getAttribute("data-src");
  const labelSrc = await label.getAttribute("data-src");
  if (!buttonSrc || !labelSrc) throw new Error("Expected source identities for the selection fixture");
  expect(labelSrc).not.toBe(buttonSrc);

  await label.click();
  await expect(page.locator('[data-test="style-editors"]')).toBeVisible();
  await expect(page.locator('[data-test="canvas-selected-outline"]')).toHaveAttribute("data-selected-src", buttonSrc);

  await label.click({ modifiers: ["Meta"] });
  await expect(page.locator('[data-test="style-editors"]')).toBeVisible();
  await expect(page.locator('[data-test="canvas-selected-outline"]')).toHaveAttribute("data-selected-src", labelSrc);
});
