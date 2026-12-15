import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { openEditor } from "@nudge-ui/compatibility/playwright";
import { showCanvas } from "./canvasTransition.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function openFrames(page: Page): Promise<void> {
  await page.locator('[data-test="panel-view-pages"]').click();
  await expect(page.locator('[data-test="navigator-frames"]')).toBeVisible();
}

async function openAddPage(page: Page): Promise<void> {
  await page.locator('[data-test="navigator-add-page"]').click();
  await expect(page.locator('[data-test="navigator-add-page-menu"]')).toBeVisible();
}

test.describe("Add page", () => {
  test("copies agent instructions for adding HTML pages", async ({ page }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await openFrames(page);
    await openAddPage(page);
    await page.locator('[data-test="navigator-copy-agent-instructions"]').click();

    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("npx nudge-ui add .nudge/");
    const instructions = await page.evaluate(() => navigator.clipboard.readText());
    expect(instructions).toContain("--route /pricing");
    expect(instructions).toContain("self-contained HTML file in the project's .nudge folder");
  });

  test("places a page added with the CLI while the editor is open", async ({ page, request }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await showCanvas(page);
    // The first listing of a new session counts what is already there as seen; a page added after it is new.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => {
      if (!/^nudge-ui:.+:v\d+$/.test(key)) return false;
      return Array.isArray(JSON.parse(localStorage.getItem(key) ?? "{}").knownArtifactIds);
    }))).toBe(true);
    const cards = page.locator(".canvas-card");
    const before = await cards.count();

    const source = mkdtempSync(join(tmpdir(), "nudge-add-page-"));
    const file = join(source, "variant.html");
    writeFileSync(file, "<!doctype html><html><head><title>Pricing variant</title></head><body><h1>Variant A</h1></body></html>");
    const cli = fileURLToPath(new URL("../../../packages/nudge-ui/bin/nudge-ui.mjs", import.meta.url));
    const output = execFileSync(process.execPath, [cli, "add", file, "--size", "900x640", "--route", "/examples", "--root", process.cwd()], { encoding: "utf8" });
    rmSync(source, { recursive: true, force: true });
    const id = /\(([a-z0-9-]+)\)/.exec(output)?.[1];
    expect(id).toBeDefined();

    await expect(cards).toHaveCount(before + 1, { timeout: 10_000 });
    const added = page.locator(`.canvas-card:has(iframe[src*="/artifacts/${id}/preview"])`);
    await expect(added).toHaveCount(1);
    await expect(page.locator('[data-test="toast"]')).toContainText("Added “Pricing variant” to the Canvas");
    await expect(added.frameLocator("iframe").locator("h1")).toHaveText("Variant A");
    await request.delete(`/__nudge_ui__/artifacts/${id}`);
  });

  test("lists a saved iteration and adds it at its captured size", async ({ page, request }) => {
    const id = crypto.randomUUID();
    // Saved before this browser's first session, so it is already there rather than new, and waits in Add page.
    const created = await request.post("/__nudge_ui__/artifacts", {
      data: {
        id,
        html: "<!doctype html><html><body><h1>Saved iteration</h1></body></html>",
        sourceUrl: "/examples",
        title: "Saved iteration",
        viewport: { width: 900, height: 640 },
      },
    });
    expect(created.status()).toBe(201);

    await openEditor(page, "/playground?nudge-ui=editor");
    await showCanvas(page);
    await openFrames(page);
    await openAddPage(page);

    const item = page.locator(`[data-test="navigator-iteration-${id}"]`);
    await expect(item).toContainText("Saved iteration");
    await item.click();

    const cards = page.locator(".canvas-card");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(1)).toHaveAttribute("aria-label", /Unlinked frame 1/);
    await expect(cards.nth(1).locator("iframe")).toHaveAttribute("src", new RegExp(`/artifacts/${id}/preview`));
    await request.delete(`/__nudge_ui__/artifacts/${id}`);
  });
});
