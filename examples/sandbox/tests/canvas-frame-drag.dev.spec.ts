import { expect, test, type Locator, type Page } from "@playwright/test";
import { duplicateFrame, showCanvas, waitForCanvasTransition } from "./canvasTransition.ts";

async function twoFrames(page: Page): Promise<{ first: Locator; second: Locator }> {
  await page.goto("/playground");
  await showCanvas(page);
  await waitForCanvasTransition(page);
  await duplicateFrame(page);
  const cards = page.locator(".canvas-card");
  await expect(cards).toHaveCount(2);
  await waitForCanvasTransition(page);
  return { first: cards.nth(0), second: cards.nth(1) };
}

async function place(card: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  return card.evaluate((element: HTMLElement) => ({
    x: parseFloat(element.style.left), y: parseFloat(element.style.top), width: element.offsetWidth, height: element.offsetHeight,
  }));
}

function zoomOf(page: Page): Promise<number> {
  return page.locator('[data-test="canvas-board-content"]').evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);
}

async function hold(page: Page, card: Locator): Promise<{ x: number; y: number }> {
  const box = (await card.locator('[data-test^="canvas-card-drag-"]').boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  return point;
}

test("a dragged frame snaps to the edges of another, and lies over it with its URL bar", async ({ page }) => {
  const { first, second } = await twoFrames(page);
  // Small enough that no part of the drag reaches the edge of the canvas, where it would pan.
  for (let step = 0; step < 2; step++) await page.keyboard.press("ControlOrMeta+Minus");
  await waitForCanvasTransition(page);
  const target = (await place(first)).x + (await place(first)).width;
  const start = await place(second);
  const zoom = await zoomOf(page);
  const grip = await hold(page, second);
  const overlap = (await place(first)).width / 3;
  const toEdge = (target - start.x) * zoom;
  // Five screen pixels short of the right edge of the first frame, and well below its top.
  await page.mouse.move(grip.x + toEdge + 5, grip.y + 60, { steps: 6 });
  await expect.poll(async () => (await place(second)).x).toBeCloseTo(target, 1);
  expect((await place(second)).y).toBeCloseTo(start.y + 60 / zoom, 0);
  await page.mouse.move(grip.x + toEdge - overlap * zoom, grip.y + 60, { steps: 6 });
  await expect.poll(async () => (await place(second)).x).toBeCloseTo(target - overlap, 0);
  await page.mouse.up();

  const frameAt = (point: { x: number; y: number }) => page.evaluate(({ x, y }) => {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot?.elementFromPoint(x, y) && element.shadowRoot.elementFromPoint(x, y) !== element) element = element.shadowRoot.elementFromPoint(x, y);
    return element?.closest("[data-card-id]")?.getAttribute("data-card-id");
  }, point);
  const covered = async (card: Locator, other: Locator): Promise<void> => {
    const box = (await card.boundingBox())!;
    const header = (await other.locator(".canvas-card__header").boundingBox())!;
    const x = Math.max(box.x, header.x) + 20;
    const id = await card.getAttribute("data-card-id");
    expect(await frameAt({ x, y: box.y + box.height / 3 })).toBe(id);
    if (header.y > box.y) expect(await frameAt({ x, y: header.y + header.height / 2 })).toBe(id);
  };
  await covered(second, first);
  // The first frame comes to the front with its own bar, and then covers the bar of the second.
  const box = (await first.locator(".canvas-card__header").boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 4);
  await expect(first).toHaveClass(/is-selected/);
  await covered(first, second);
});

test("the canvas pans while a frame is held at its edge, with the frame under the pointer", async ({ page }) => {
  const { second } = await twoFrames(page);
  const content = page.locator('[data-test="canvas-board-content"]');
  const cameraX = () => content.evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).e);
  const board = (await page.locator('[data-test="canvas-board"]').boundingBox())!;
  const before = { camera: await cameraX(), card: await place(second) };
  const grip = await hold(page, second);
  await page.mouse.move(board.x + board.width - 2, grip.y, { steps: 6 });
  await expect.poll(cameraX).toBeLessThan(before.camera - 300);
  await page.mouse.move(board.x + board.width / 2, grip.y, { steps: 3 });
  const stopped = await cameraX();
  await page.waitForTimeout(150);
  expect(await cameraX()).toBe(stopped);

  const handle = (await second.locator('[data-test^="canvas-card-drag-"]').boundingBox())!;
  expect(Math.abs(handle.x + handle.width / 2 - (board.x + board.width / 2))).toBeLessThan(10);
  expect((await place(second)).x).toBeGreaterThan(before.card.x);
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await place(second)).x).toBeCloseTo(before.card.x, 1);
});
