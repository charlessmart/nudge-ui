import { expect, test } from "@playwright/test";

interface NudgeUiWindow extends Window {
  __nudgeUi?: { version?: number };
}

const adapter = process.env.NUDGE_UI_PACKED_ADAPTER;
const url = process.env.NUDGE_UI_PACKED_URL;
const expectedApplicationText = process.env.NUDGE_UI_PACKED_EXPECTED_TEXT;
const expectedComponent = process.env.NUDGE_UI_PACKED_EXPECTED_COMPONENT;

if (!adapter || !url) {
  throw new Error("The packed-consumer harness must provide an Adapter name and URL.");
}

test(`${adapter}: the packed Adapter mounts the versioned browser bridge`, async ({ page }) => {
  const diagnostics: string[] = [];
  const reactIdentityDiagnostics: string[] = [];
  page.on("console", (message) => {
    if (/invalid hook call|more than one copy of react|different versions of react/i.test(message.text())) {
      reactIdentityDiagnostics.push(`console: ${message.text()}`);
    }
    if (message.type() === "error") diagnostics.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => {
    if (/invalid hook call|more than one copy of react|different versions of react/i.test(error.message)) {
      reactIdentityDiagnostics.push(`pageerror: ${error.message}`);
    }
    diagnostics.push(`pageerror: ${error.message}`);
  });

  await page.goto(url);
  try {
    await expect(page).toHaveURL(/[?&]nudge-ui=(?:on|editor)(?:&|#|$)/);
    await expect.poll(() => page.evaluate(() => {
      const host = document.getElementById("nudge-ui-root");
      const bridge = (window as NudgeUiWindow).__nudgeUi;
      return {
        hasShadowRoot: Boolean(host?.shadowRoot),
        bridgeVersion: bridge?.version ?? null,
      };
    }), { timeout: 30_000 }).toEqual({
      hasShadowRoot: true,
      bridgeVersion: 1,
    });
    await expect.poll(() => page.frames().find((frame) => frame !== page.mainFrame()
      && frame.url().startsWith("http")
      && !frame.url().includes("/__nudge_ui__/editor"))?.url() ?? "", { timeout: 30_000 })
      .not.toBe("");
    if (expectedApplicationText) {
      const preview = page.frames().find((frame) => frame !== page.mainFrame()
        && frame.url().startsWith("http")
        && !frame.url().includes("/__nudge_ui__/editor"));
      if (!preview) throw new Error("Packed Adapter preview frame did not become ready.");
      await expect(preview.locator("body")).toContainText(expectedApplicationText);
      await expect.poll(() => preview.evaluate(() => (window as NudgeUiWindow).__nudgeUi?.version ?? null)).toBe(1);
      // Component props can only be edited when this ran before React did.
      await expect(preview.locator("script[data-nudge-ui-head]")).toHaveCount(1);
    }
    if (expectedComponent) {
      await page.goto(new URL(`/__nudge_ui__/components?component=${encodeURIComponent(expectedComponent)}`, url).href);
      await expect(page.locator(`[data-cid="${expectedComponent.split("#")[1]}"]`).first()).toBeVisible({ timeout: 20_000 });
    }
    expect(reactIdentityDiagnostics, reactIdentityDiagnostics.join("\n")).toEqual([]);
  } catch (error) {
    throw new Error(
      `Packed Adapter did not mount.\n${diagnostics.length > 0 ? diagnostics.join("\n") : "No browser errors were reported."}`,
      { cause: error },
    );
  }
});
