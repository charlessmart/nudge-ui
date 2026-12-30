import { expect } from "@playwright/test";
import type { Frame, FrameLocator, Locator, Page } from "@playwright/test";
import type {
  CompatibilityInspection,
  CompatibilityInvariant,
  CompatibilityManifest,
  CompatibilityScenario,
} from "./manifest.ts";
import { validateCompatibilityManifest } from "./manifest.ts";
import { CSS_LIBRARY_CORPUS_PROPERTIES } from "./manifest.ts";

export async function openEditor(page: Page, path: string): Promise<FrameLocator> {
  await page.goto(path);
  await expect(page).toHaveURL(/[?&]nudge-ui=(?:on|editor)(?:&|#|$)/);
  const app = page.frameLocator('[data-test^="canvas-card-iframe-"]').first();
  await expect(app.locator("body")).toBeVisible();
  return app;
}

export async function getAppFrame(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().find((frame) => frame !== page.mainFrame()
    && frame.url().startsWith("http")
    && !frame.url().includes("/__nudge_ui__/editor"))?.url() ?? "").not.toBe("");
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame()
    && candidate.url().startsWith("http")
    && !candidate.url().includes("/__nudge_ui__/editor"));
  if (!frame) throw new Error("Nudge UI preview frame did not become ready");
  return frame;
}

export function appLocator(page: Page, selector: string): Locator {
  return page.frameLocator('[data-test^="canvas-card-iframe-"]').first().locator(selector);
}

export async function ensureEditorOwnership(page: Page): Promise<void> {
  const workspace = page.locator('[data-test="canvas-workspace"]');
  const inactive = page.locator('[data-nudge-workspace="inactive"]');
  await expect.poll(async () => (await workspace.count()) + (await inactive.count())).toBeGreaterThan(0);
  if (await inactive.count()) await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(workspace).toBeVisible();
}

async function inspectionFor(app: Frame, selector: string): Promise<CompatibilityInspection | null> {
  return app.evaluate((target) => {
    const bridge = (window as Window & {
      __nudgeUi?: { inspect(value: string): CompatibilityInspection | null };
    }).__nudgeUi;
    return bridge?.inspect(target) ?? null;
  }, selector);
}

function propertyOf(inspection: CompatibilityInspection, property: string) {
  return inspection.properties.find((candidate) => candidate.property === property);
}

function controlOf(inspection: CompatibilityInspection, property: string) {
  return inspection.controls.find((candidate) => candidate.property === property);
}

async function callAction(app: Frame, action: CompatibilityScenario["beforeInspect"]): Promise<void> {
  if (!action) return;
  await app.evaluate((name) => {
    const hook = Reflect.get(window, name);
    if (typeof hook !== "function") throw new Error(`Compatibility hook ${name} is not a function`);
    hook();
  }, action.name);
}

async function selectToken(page: Page, property: string, token: string): Promise<void> {
  const field = page.locator(`[data-test="token-field"][data-property="${property}"]`);
  await expect(field).toBeAttached();
  await field.locator('[data-test="token-chip"]').click();
  await expect.poll(async () => page.evaluate((name) => {
    const root = document.getElementById("nudge-ui-root")?.shadowRoot;
    return Array.from(root?.querySelectorAll('[data-test="suggestion-item"]') ?? [])
      .some((item) => item.textContent?.includes(name));
  }, token)).toBe(true);
  await page.evaluate((name) => {
    const root = document.getElementById("nudge-ui-root")?.shadowRoot;
    const item = Array.from(root?.querySelectorAll<HTMLElement>('[data-test="suggestion-item"]') ?? [])
      .find((candidate) => candidate.textContent?.includes(name));
    if (!item) throw new Error(`Missing token suggestion ${name}`);
    item.click();
  }, token);
}

async function revertProperty(page: Page, property: string): Promise<void> {
  const toggle = page.locator('[data-test="changes-toggle"]');
  const open = await toggle.evaluate((element) => element.getAttribute("aria-expanded") === "true");
  if (!open) await toggle.click();
  const revert = page.locator(`[data-test="change-row"][data-property="${property}"] [data-test="change-revert"]`);
  await expect(revert).toBeAttached();
  await revert.click();
}

async function assertScenario(page: Page, scenario: CompatibilityScenario): Promise<CompatibilityInspection> {
  await openEditor(page, scenario.path ?? "/");
  const app = await getAppFrame(page);
  await expect(app.locator(scenario.selector)).toBeVisible();
  await expect.poll(() => app.evaluate(() => (window as Window & {
    __nudgeUi?: { version: number };
  }).__nudgeUi?.version ?? null)).toBe(1);
  await callAction(app, scenario.beforeInspect);
  await expect(app.locator(scenario.selector)).toBeVisible();

  let inspection: CompatibilityInspection | null = null;
  await expect.poll(async () => {
    inspection = await inspectionFor(app, scenario.selector);
    return inspection;
  }).not.toBeNull();
  const actual = inspection!;

  for (const expected of scenario.catalog ?? []) {
    const entry = actual.catalog.find((candidate) => candidate.name === expected.name);
    expect(
      entry,
      `${scenario.id}: catalog ${expected.name}; available: ${actual.catalog.map((candidate) => `${candidate.name}=${candidate.cssName}`).join(", ")}`,
    ).toBeDefined();
    if (expected.adapter !== undefined) expect(entry?.adapter).toBe(expected.adapter);
    if (expected.cssNamePattern !== undefined) expect(entry?.cssName).toMatch(new RegExp(expected.cssNamePattern));
    if (expected.declaration !== undefined) {
      const declaration = entry?.declarations.find((candidate) => candidate.value === expected.declaration!.value);
      expect(declaration, `${scenario.id}: declaration ${expected.name}=${expected.declaration.value}`).toBeDefined();
      if (expected.declaration.sourcePattern !== undefined) {
        expect(declaration?.source).toMatch(new RegExp(expected.declaration.sourcePattern));
      }
      if (expected.declaration.selectorPattern !== undefined) {
        expect(declaration?.context.selector).toMatch(new RegExp(expected.declaration.selectorPattern));
      }
    }
  }
  for (const expected of scenario.properties) {
    const property = propertyOf(actual, expected.property);
    expect(property, `${scenario.id}: property ${expected.property}`).toBeDefined();
    if (expected.authored !== undefined) expect(property?.authored).toBe(expected.authored);
    if (expected.authoredPattern !== undefined) expect(property?.authored).toMatch(new RegExp(expected.authoredPattern));
    if (expected.computed !== undefined) expect(property?.computed).toBe(expected.computed);
    if (expected.token !== undefined) expect(property?.tokenName).toBe(expected.token);
    if (expected.tokens !== undefined) expect(property?.tokens?.map((token) => token.name)).toEqual(expected.tokens);
    if (expected.capability !== undefined) expect(property?.capability).toBe(expected.capability);
    if (expected.confidence !== undefined) expect(property?.confidence).toBe(expected.confidence);
  }
  if (scenario.caseId) {
    const corpusProperty = propertyOf(actual, CSS_LIBRARY_CORPUS_PROPERTIES[scenario.caseId]);
    expect(corpusProperty?.authored, `${scenario.id}: corpus authored value`).toBeTruthy();
    expect(corpusProperty?.computed, `${scenario.id}: corpus computed value`).toBeTruthy();
  }
  for (const expected of scenario.controls ?? []) {
    const control = controlOf(actual, expected.property);
    expect(control, `${scenario.id}: control ${expected.property}`).toBeDefined();
    if (expected.kind !== undefined) expect(control?.kind).toBe(expected.kind);
    if (expected.activeToken !== undefined) expect(control?.activeToken).toBe(expected.activeToken);
    if (expected.suggestionsContain !== undefined) expect(control?.suggestions).toEqual(expect.arrayContaining(expected.suggestionsContain));
  }

  if (scenario.edit) {
    const before = getComputedStyleValue(actual, scenario.edit.property);
    const inlineStyleBefore = await app.locator(scenario.selector).getAttribute("style");
    await app.locator(scenario.selector).click();
    await selectToken(page, scenario.edit.property, scenario.edit.selectToken);
    await expect.poll(() => app.locator(scenario.selector).evaluate((element, property) =>
      getComputedStyle(element).getPropertyValue(property).trim(), scenario.edit!.property))
      .toBe(scenario.edit.computedAfter);
    const selectedToken = actual.catalog.find((entry) => entry.name === scenario.edit!.selectToken);
    expect(selectedToken, `${scenario.id}: selected token catalog entry`).toBeDefined();
    await expect.poll(() => app.evaluate(() => {
      const sheet = (document.getElementById("nudge-ui-styles") as HTMLStyleElement | null)?.sheet;
      return sheet ? Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n") : "";
    }), `${scenario.id}: preview names the selected token`).toContain(`${scenario.edit.property}: var(${selectedToken!.cssName})`);
    await page.context().grantPermissions(["clipboard-read"]);
    await page.locator('[data-test="copy-prompt"]').click();
    for (const text of scenario.edit.promptContains) {
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(text);
    }
    const inlineStyleAfter = await app.locator(scenario.selector).getAttribute("style");
    expect(inlineStyleAfter, `${scenario.id}: tracked element inline style`).toBe(inlineStyleBefore);
    const changeRow = page.locator(`[data-test="change-row"][data-property="${scenario.edit.property}"]`);
    await expect(changeRow).toHaveCount(1);
    await expect(changeRow).toContainText(scenario.edit.selectToken);
    await revertProperty(page, scenario.edit.property);
    await expect.poll(() => app.locator(scenario.selector).evaluate((element, property) =>
      getComputedStyle(element).getPropertyValue(property).trim(), scenario.edit!.property))
      .toBe(scenario.edit.revertTo || before);
    await expect(changeRow).toHaveCount(0);
  }

  return actual;
}

function getComputedStyleValue(inspection: CompatibilityInspection, property: string): string {
  return propertyOf(inspection, property)?.computed ?? "";
}

function assertInvariant(
  invariant: CompatibilityInvariant,
  inspections: Map<string, CompatibilityInspection>,
): void {
  const left = inspections.get(invariant.left);
  const right = inspections.get(invariant.right);
  expect(left, `${invariant.id}: left inspection`).toBeDefined();
  expect(right, `${invariant.id}: right inspection`).toBeDefined();
  const leftProperty = propertyOf(left!, invariant.property);
  const rightProperty = propertyOf(right!, invariant.property);
  for (const field of invariant.equal) {
    expect(rightProperty?.[field], `${invariant.id}: ${field}`).toEqual(leftProperty?.[field]);
  }
  if (invariant.equalSuggestions) {
    expect(controlOf(right!, invariant.property)?.suggestions).toEqual(controlOf(left!, invariant.property)?.suggestions);
  }
}

export async function runCompatibilityManifest(
  page: Page,
  manifest: CompatibilityManifest,
): Promise<void> {
  expect(validateCompatibilityManifest(manifest)).toEqual([]);
  const inspections = new Map<string, CompatibilityInspection>();
  for (const scenario of manifest.scenarios) {
    inspections.set(scenario.id, await assertScenario(page, scenario));
  }
  for (const invariant of manifest.invariants ?? []) assertInvariant(invariant, inspections);
}

export async function assertProductionContract(page: Page): Promise<void> {
  const facts = await page.evaluate(() => ({
    identityAttributes: document.querySelectorAll("[data-cid], [data-src], [data-cprops]").length,
    // The applications mark some of their own elements for tests.
    dataAttributes: Array.from(document.querySelectorAll("*")).flatMap((element) =>
      Array.from(element.attributes)
        .filter((attribute) => attribute.name.startsWith("data-") && attribute.name !== "data-test")
        .map((attribute) => `${attribute.name}=${attribute.value}`)),
    inspectorRoot: document.querySelectorAll("#nudge-ui-root").length,
    inspectorShell: document.querySelectorAll("[data-test^='inspector'], [data-test='canvas-host']").length,
    managedStylesheet: document.querySelectorAll("#nudge-ui-styles").length,
    runtimeState: ["__nudgeUi", "__designTokens", "__designTokenCatalog", "__designTokenDiagnostics"]
      .some((key) => key in window),
    html: document.documentElement.outerHTML,
    scripts: Array.from(document.scripts).map((script) => script.src),
  }));
  expect(facts.identityAttributes, "production identity attributes").toBe(0);
  expect(facts.dataAttributes, "production data attributes").toEqual([]);
  expect(facts.inspectorRoot, "production Inspector root").toBe(0);
  expect(facts.inspectorShell, "production Inspector/Canvas shell").toBe(0);
  expect(facts.managedStylesheet, "production managed stylesheet").toBe(0);
  expect(facts.runtimeState, "production Nudge UI runtime state").toBe(false);
  expect(facts.html).not.toContain("virtual:nudge-ui-inspector");
  expect(facts.html).not.toContain("virtual:design-tokens");
  expect(facts.html).not.toContain("__nudgeUi");
  expect(facts.scripts.some((src) => src.includes("/@id/") || src.includes("nudge-ui-inspector"))).toBe(false);
}
