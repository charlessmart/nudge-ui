import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Frame, type Page } from "@playwright/test";

const temporaryProjectRoot = process.env.NUDGE_UI_STANDALONE_E2E_ROOT ?? "";

const FLOW_FILE = join(temporaryProjectRoot, "nudge/flows/checkout.json");
const STATUS_FILE = join(temporaryProjectRoot, ".nudge/flows-status.json");

function stateFrames(page: Page): Frame[] {
  return page.frames().filter((frame) => frame.url().includes("/__nudge_ui__/flows/snapshots/"));
}

function snapshotOf(page: Page, stateId: string): Frame | undefined {
  return stateFrames(page).find((frame) => new URL(frame.url()).pathname.endsWith(`/checkout/${stateId}`));
}

async function screens(page: Page): Promise<string[]> {
  const texts = await Promise.all(stateFrames(page).map((frame) => frame.locator("#app").innerText().catch(() => "")));
  return texts.map((text) => text.replace(/\s+/g, " ").trim()).sort();
}

async function openFlowsView(page: Page): Promise<void> {
  await page.locator('[data-test="panel-view-pages"]').click();
  await expect(page.locator('[data-test="navigator-pages"]')).toBeVisible();
}

async function openFlow(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator('[data-test="canvas-workspace"]')).toBeVisible({ timeout: 30_000 });
  await openFlowsView(page);
  await page.locator('[data-page="flow:checkout"] [data-test="navigator-page-open"]').click();
}

test("a flow shows every state of one URL side by side without touching the app or its data", async ({ page }) => {
  const payRequests: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/pay")) payRequests.push(request.method()); });
  await openFlow(page);

  await expect.poll(() => screens(page), { timeout: 30_000 }).toEqual([
    "Checkout 0 items Name Pay Payment failed",
    "Checkout 1 items Name Pay",
    "Checkout 2 items Name Pay Card declined",
    "Get started",
    "Get started",
    "Order placed",
    "Processing",
  ]);

  expect(payRequests).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("cart"))).toBeNull();
  expect(page.frames().filter((frame) => frame.name().startsWith("nudge-ui-flow-state:"))).toHaveLength(0);

  await expect(page.locator('[data-test="flow-board-title"]')).toHaveText("Checkout");
  await expect(page.locator('[data-test="flow-board-edge"]')).toHaveCount(4);
  await expect(page.locator('[data-test="flow-board-label"]')).toHaveText(["Get started", "Pay", "402", "200"]);
  for (const d of await page.locator('[data-test="flow-board-edge"] path').evaluateAll((paths) => paths.map((path) => path.getAttribute("d") ?? ""))) {
    expect(d).toMatch(/^M [\d. -]+( L [\d. -]+)+$/);
  }

  const panel = page.locator('[data-page="flow:checkout"]');
  await expect(panel.getByRole("alert")).toContainText('Couldn\'t find a button named "Not on this page"');
  await expect(panel.getByRole("alert")).toContainText("The flow may be out of date.");
  await expect(panel.locator('[data-test="flows-blocked"]')).toHaveText("Blocked 1 write");
  await expect(panel.locator('[data-test="flows-unused"]')).toHaveText("1 mock matched no request");
  await expect(page.locator('[data-test="flow-frame-error"]')).toHaveCount(1);

  await page.locator('[data-test="navigator-add-page"]').click();
  await expect(page.locator('[data-test="navigator-add-page-menu"]')).toContainText("Ask your agent to map screen states as flows.");
  await expect(page.locator('[data-test="navigator-add-page-menu"] [data-test="flows-copy-prompt"]')).toBeVisible();
  await page.keyboard.press("Escape");

  await expect.poll(() => {
    try { return (JSON.parse(readFileSync(STATUS_FILE, "utf8")) as unknown[]).length; } catch { return 0; }
  }, { timeout: 15_000 }).toBe(7);
  const status = JSON.parse(readFileSync(STATUS_FILE, "utf8")) as { stateId: string; ok: boolean; failedStep?: number; blocked: string[]; unusedRules?: string[] }[];
  expect(status.find((item) => item.stateId === "processing")?.unusedRules).toEqual(["GET /api/never-called"]);
  expect(status.find((item) => item.stateId === "placed")?.unusedRules).toBeUndefined();
  expect(status.find((item) => item.stateId === "broken")).toMatchObject({ ok: false, failedStep: 0 });
  expect(status.find((item) => item.stateId === "unmocked")?.blocked).toEqual([expect.stringMatching(/^POST .*\/api\/pay$/)]);
  expect(status.find((item) => item.stateId === "placed")).toMatchObject({ ok: true, blocked: [] });
});

test("an edited recipe recaptures only its own state, and a reload shows every snapshot again", async ({ page }) => {
  await openFlow(page);
  await expect.poll(() => screens(page), { timeout: 30_000 }).toContain("Checkout 2 items Name Pay Card declined");
  await expect.poll(() => snapshotOf(page, "processing")?.url(), { timeout: 30_000 }).toBeTruthy();
  const processingCapture = snapshotOf(page, "processing")?.url();

  const source = readFileSync(FLOW_FILE, "utf8");
  try {
    writeFileSync(FLOW_FILE, source.replace('"Card declined"', '"Card expired"'));
    await expect.poll(() => screens(page), { timeout: 30_000 }).toContain("Checkout 2 items Name Pay Card expired");
    expect(snapshotOf(page, "processing")?.url()).toBe(processingCapture);
  } finally {
    writeFileSync(FLOW_FILE, source);
  }
  await expect.poll(() => screens(page), { timeout: 30_000 }).toContain("Checkout 2 items Name Pay Card declined");

  await page.reload();
  await expect.poll(() => screens(page), { timeout: 30_000 }).toEqual(expect.arrayContaining(["Processing", "Order placed", "Checkout 2 items Name Pay Card declined"]));
});

test("a file the schema refuses is explained in the tab", async ({ page }) => {
  const broken = join(temporaryProjectRoot, "nudge/flows/broken.json");
  writeFileSync(broken, JSON.stringify({ version: 2 }));
  try {
    await page.goto("/");
    await openFlowsView(page);
    await expect(page.locator('[data-test="flows-file-error"]')).toContainText("nudge/flows/broken.json");
    await expect(page.locator('[data-test="flows-file-error"]')).toContainText("version");
  } finally {
    rmSync(broken);
  }
});

test("a snapshot frame goes live to be used, and returns to its snapshot when done", async ({ page }) => {
  await openFlow(page);
  await expect.poll(() => snapshotOf(page, "declined")?.url(), { timeout: 30_000 }).toBeTruthy();
  const cardId = await page.locator("[data-card-id]").filter({ has: page.locator('iframe[src*="/checkout/declined"]') }).getAttribute("data-card-id");
  const declined = page.locator(`[data-card-id="${cardId}"]`);
  await declined.locator('[data-test="flow-frame-live"]').click();
  await expect(declined.locator('[data-test="flow-frame-mode"]')).toHaveAttribute("data-mode", "live");
  await expect.poll(async () => {
    const live = page.frames().find((frame) => frame.name().startsWith("nudge-ui-flow-state:") && frame.parentFrame() === page.mainFrame());
    return live ? (await live.locator("#app").innerText().catch(() => "")).replace(/\s+/g, " ").trim() : "";
  }, { timeout: 30_000 }).toContain("Card declined");
  await page.locator('[data-test="flow-frame-done"]').click();
  await expect(page.locator('[data-test="flow-frame-mode"][data-mode="live"]')).toHaveCount(0);
});
