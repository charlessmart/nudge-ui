import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { openEditor } from "@nudge-ui/compatibility/playwright";
import { clickFrameAction, showCanvas } from "./canvasTransition.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const FLOWS = join(process.cwd(), "nudge/flows");
const ARTIFACTS = join(process.cwd(), ".nudge/artifacts");

async function openFrames(page: Page): Promise<void> {
  await page.locator('[data-test="panel-view-pages"]').click();
  await expect(page.locator('[data-test="navigator-frames"]')).toBeVisible();
  // They start closed, and stay as they were left.
  for (const id of ["unlinked", "flows"]) {
    const toggle = page.locator(`[data-test="navigator-folder-toggle-${id}"]`);
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  }
}

function fileRow(page: Page, file: string): Locator {
  return page.locator(`[data-test="navigator-file"][data-file="${file}"]`);
}

async function toggleEye(row: Locator): Promise<void> {
  await row.hover();
  await row.locator('[data-test="navigator-file-eye"]').click();
}

function cardPlace(card: Locator): Promise<{ left: string; top: string }> {
  return card.evaluate((element: HTMLElement) => ({ left: element.style.left, top: element.style.top }));
}

test.describe("Frames section", () => {
  test("copies agent instructions for making an unlinked design", async ({ page }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await openFrames(page);
    const folder = page.locator('[data-test="navigator-folder-unlinked"]');
    await folder.locator('[data-test="navigator-folder-toggle-unlinked"]').hover();
    await folder.locator('[data-test="unlinked-copy-prompt"]').click();

    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("npx nudge-ui add .nudge/");
    const instructions = await page.evaluate(() => navigator.clipboard.readText());
    expect(instructions).toContain("--route /pricing");
    expect(instructions).toContain("self-contained HTML file in the project's .nudge folder");
  });

  test("an unlinked frame joins the canvas, and follows its folder on disk", async ({ page, request }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await showCanvas(page);
    await openFrames(page);
    const cards = page.locator(".canvas-card");
    await clickFrameAction(page, cards.first().locator('[data-test^="canvas-card-create-iteration-"]'));
    await expect(cards).toHaveCount(2, { timeout: 15_000 });
    const unlinked = cards.nth(1);
    await expect(unlinked.locator(".canvas-card__kind")).toHaveText("Unlinked");
    const id = (await unlinked.locator("iframe").getAttribute("src"))!.split("/")[3]!;
    const row = fileRow(page, `.nudge/artifacts/${id}`);
    const aside = mkdtempSync(join(tmpdir(), "nudge-frames-"));
    try {
      await expect(row).toContainText("/playground");
      const place = await cardPlace(unlinked);

      await toggleEye(row);
      await expect(cards).toHaveCount(1);
      await expect(row).toHaveAttribute("data-hidden", "true");
      expect(existsSync(join(ARTIFACTS, id)), "Hiding leaves the file alone").toBe(true);
      await toggleEye(row);
      await expect(cards).toHaveCount(2);
      expect(await cardPlace(unlinked)).toEqual(place);

      renameSync(join(ARTIFACTS, id), join(aside, id));
      await expect(cards, "It goes with its folder").toHaveCount(1, { timeout: 10_000 });
      await expect(row).toHaveCount(0);
      renameSync(join(aside, id), join(ARTIFACTS, id));
      await expect(cards, "And comes back with it").toHaveCount(2, { timeout: 10_000 });
      expect(await cardPlace(unlinked)).toEqual(place);

      await row.hover();
      await row.locator('[data-test="navigator-file-delete"]').click();
      await row.locator('[data-test="navigator-file-delete-confirm"]').click();
      await expect(cards).toHaveCount(1);
      await expect(row).toHaveCount(0);
      expect(existsSync(join(ARTIFACTS, id))).toBe(false);
    } finally {
      await request.delete(`/__nudge_ui__/artifacts/${id}`);
      rmSync(aside, { recursive: true, force: true });
    }
  });

  test("a flow is listed when its file is written, shown with its eye, and goes with its file", async ({ page }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await showCanvas(page);
    await openFrames(page);
    const cards = page.locator(".canvas-card");
    await expect(cards).toHaveCount(1);
    const name = `browse-${Date.now()}`;
    const file = join(FLOWS, `${name}.json`);
    const row = fileRow(page, `nudge/flows/${name}.json`);
    mkdirSync(FLOWS, { recursive: true });
    const flow = JSON.stringify({
      version: 1, id: name, title: "Browse", viewport: { width: 900, height: 700 },
      states: [{ id: "play", label: "Playground", route: "/playground" }, { id: "examples", label: "Examples", route: "/examples" }],
      edges: [{ from: "play", to: "examples", label: "Examples" }],
    });
    try {
      writeFileSync(file, flow);
      await expect(row).toHaveAttribute("data-hidden", "true", { timeout: 10_000 });
      await expect(cards).toHaveCount(1);
      await toggleEye(row);
      await expect(cards).toHaveCount(3);
      const place = await cardPlace(cards.nth(1));
      rmSync(file);
      await expect(cards).toHaveCount(1, { timeout: 10_000 });
      await expect(row).toHaveCount(0);
      writeFileSync(file, flow);
      await expect(cards).toHaveCount(3, { timeout: 10_000 });
      expect(await cardPlace(cards.nth(1))).toEqual(place);
    } finally {
      rmSync(file, { force: true });
    }
  });

  test("places a page added with the CLI while the editor is open", async ({ page, request }) => {
    await openEditor(page, "/playground?nudge-ui=editor");
    await showCanvas(page);
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => {
      if (!/^nudge-ui:.+:v\d+$/.test(key)) return false;
      return Array.isArray(JSON.parse(localStorage.getItem(key) ?? "{}").knownArtifactIds);
    }))).toBe(true);
    const cards = page.locator(".canvas-card");
    const before = await cards.count();

    const source = mkdtempSync(join(tmpdir(), "nudge-frames-"));
    const file = join(source, "variant.html");
    writeFileSync(file, "<!doctype html><html><head><title>Pricing variant</title></head><body><h1>Variant A</h1></body></html>");
    const cli = fileURLToPath(new URL("../../../packages/nudge-ui/bin/nudge-ui.mjs", import.meta.url));
    const output = execFileSync(process.execPath, [cli, "add", file, "--size", "900x640", "--route", "/examples", "--root", process.cwd()], { encoding: "utf8" });
    rmSync(source, { recursive: true, force: true });
    const id = /\(([a-z0-9-]+)\)/.exec(output)?.[1];
    expect(id).toBeDefined();

    const toast = page.locator('[data-test="toast"]');
    await expect(toast).toContainText("Added “Pricing variant”", { timeout: 10_000 });
    await expect(cards).toHaveCount(before + 1);
    await toast.getByRole("button", { name: "Show" }).click();
    const added = page.locator(`.canvas-card:has(iframe[src*="/artifacts/${id}/preview"])`);
    await expect(added).toHaveCount(1);
    await expect(added.frameLocator("iframe").locator("h1")).toHaveText("Variant A");
    await request.delete(`/__nudge_ui__/artifacts/${id}`);
  });

  test("lists a saved design and shows it at its captured size", async ({ page, request }) => {
    const id = crypto.randomUUID();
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

    const item = fileRow(page, `.nudge/artifacts/${id}`);
    await expect(item).toContainText("Saved iteration");
    await item.locator('[data-test="navigator-file-open"]').click();

    const cards = page.locator(".canvas-card");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(1)).toHaveAttribute("aria-label", /Saved iteration/);
    await expect(cards.nth(1).locator("iframe")).toHaveAttribute("src", new RegExp(`/artifacts/${id}/preview`));
    await request.delete(`/__nudge_ui__/artifacts/${id}`);
  });
});
