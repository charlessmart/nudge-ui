import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { expandSpacing, setInput, waitForInspector } from "./inspector.ts";

const FRAMES = 10;

const card = (page: Page, id: number): Locator => page.locator(`[data-card-id="card-${id}"]`);
const livePage = (page: Page, id: number): Locator => card(page, id).locator(".canvas-card__iframe");
const app = (page: Page, id: number): FrameLocator => livePage(page, id).contentFrame();
const pausedFrames = (page: Page): Locator => page.locator(".canvas-card__frame.is-paused");

/** Opens a saved canvas with ten frames in a row, of which two fit in the view. */
async function openCanvas(page: Page): Promise<void> {
  await page.goto("/threads/one?nudge-ui=on");
  await waitForInspector(page);
  const isSession = (key: string): boolean => /^nudge-ui:sandbox:v\d+$/.test(key);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage))).toContainEqual(expect.stringMatching(/^nudge-ui:sandbox:v\d+$/));
  const key = (await page.evaluate(() => Object.keys(localStorage))).find(isSession)!;
  await page.addInitScript(({ key, frames }) => {
    if (window !== window.top || sessionStorage.getItem("canvas-is-set")) return;
    sessionStorage.setItem("canvas-is-set", "yes");
    const paths = ["/threads/one", "/app", "/threads/two", "/examples"];
    localStorage.setItem(key, JSON.stringify({
      ...JSON.parse(localStorage.getItem(key)!),
      presentation: "canvas",
      camera: { x: 40, y: 150, zoom: 0.5 },
      focusedCardId: "card-1",
      cards: Array.from({ length: frames }, (_, index) => ({
        id: `card-${index + 1}`,
        content: { kind: "route", url: location.origin + paths[index % paths.length] },
        title: null, x: index * 900, y: 0, width: 860, height: 400,
      })),
    }));
  }, { key, frames: FRAMES });
  await page.goto("/threads/one?nudge-ui=on");
  await expectReady(page, 1);
}

async function expectReady(page: Page, id: number): Promise<void> {
  await expect(livePage(page, id)).toBeAttached();
  await expect(card(page, id).locator('[data-test^="canvas-card-loading-"], .canvas-card__picture')).toHaveCount(0);
}

/** Pans until a frame is at the left of the view. */
async function panTo(page: Page, id: number): Promise<void> {
  await page.mouse.move(400, 60);
  await expect.poll(async () => {
    const { x } = (await card(page, id).boundingBox())!;
    if (Math.abs(x - 40) > 30) await page.mouse.wheel(Math.max(-300, Math.min(300, (x - 40) / 2)), 0);
    return Math.abs(x - 40);
  }, { intervals: [20] }).toBeLessThanOrEqual(30);
}

/** Goes past the frames, and gives each the time to load. */
async function visit(page: Page, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    await panTo(page, id);
    await expectReady(page, id);
  }
}

/** Lets a minute go by, after which eight pages are left. */
async function waitForRoom(page: Page): Promise<void> {
  // Pages that have just loaded get a few seconds before they pause, and only paused ones go.
  await page.clock.runFor(5_000);
  await page.clock.fastForward(60_000);
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return page.locator(".canvas-card__iframe").count();
  }).toBe(8);
}

function animationFrames(page: Page, id: number): Promise<number> {
  return app(page, id).locator("body").evaluate(() => new Promise<number>((resolve) => {
    let count = 0;
    const tick = (): void => { count += 1; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    setTimeout(() => resolve(count), 300);
  }));
}

test("pages load when their frame comes near the view, and stand still while it is out of view", async ({ page }) => {
  await openCanvas(page);
  await expectReady(page, 2);
  await expect(livePage(page, FRAMES)).toHaveCount(0);

  await app(page, 2).getByPlaceholder("Ada Lovelace").evaluate((input: HTMLInputElement) => {
    input.value = "Half a name";
    document.scrollingElement!.scrollTo(0, 120);
  });
  await app(page, 1).locator('[data-test="thread-prompt"]').click();
  await expandSpacing(page);
  await setInput(page, "padding-top", "37px");
  await expect(app(page, 1).locator('[data-test="thread-prompt"]')).toHaveCSS("padding-top", "37px");

  await panTo(page, 9);
  await expectReady(page, 9);
  await expect(app(page, 9).locator('[data-test="thread-prompt"]'), "A page that loads later has the edits").toHaveCSS("padding-top", "37px");
  await expect(pausedFrames(page)).not.toHaveCount(0);
  expect(await card(page, 2).locator(".is-paused").count()).toBe(1);
  expect(await animationFrames(page, 2)).toBe(0);
  expect(await animationFrames(page, 9)).toBeGreaterThan(0);

  await panTo(page, 2);
  await expect(card(page, 2).locator(".is-paused")).toHaveCount(0);
  expect(await animationFrames(page, 2)).toBeGreaterThan(0);
  await expect(app(page, 2).getByPlaceholder("Ada Lovelace")).toHaveValue("Half a name");
  expect(await app(page, 2).locator("body").evaluate(() => document.scrollingElement!.scrollTop)).toBe(120);
});

test("a page that was not looked at for a minute makes room, and comes back as it was", async ({ page }) => {
  await page.clock.install();
  await openCanvas(page);
  await visit(page, [1, 2]);
  await app(page, 2).locator("body").evaluate(() => document.scrollingElement!.scrollTo(0, 120));
  await visit(page, [3, 4, 5, 6, 7, 8, 9, 10]);
  await expect(page.locator(".canvas-card__iframe")).toHaveCount(FRAMES);
  await waitForRoom(page);
  await expect(livePage(page, 2)).toHaveCount(0);

  await panTo(page, 2);
  await expectReady(page, 2);
  await expect(app(page, 2).getByRole("heading", { name: "Workspace settings" })).toBeVisible();
  expect(await app(page, 2).locator("body").evaluate(() => document.scrollingElement!.scrollTop)).toBe(120);
});

test("a page that somebody typed in stays open", async ({ page }) => {
  await page.clock.install();
  await openCanvas(page);
  await visit(page, [2]);
  const name = app(page, 2).getByPlaceholder("Ada Lovelace");
  // The Inspection tool leaves the pointer and the keyboard to the app, just as the one that is made for using it.
  await page.locator('[data-test="canvas-tool-debug"]').click();
  await name.click();
  await name.pressSequentially("Half a name");
  await page.locator('[data-test="canvas-tool-design"]').click();
  await page.locator('[data-test="canvas-card-drag-card-3"]').click();
  await visit(page, [3, 4, 5, 6, 7, 8, 9, 10]);
  await waitForRoom(page);
  await expect(livePage(page, 1)).toHaveCount(0);
  await expect(name).toHaveValue("Half a name");
});
