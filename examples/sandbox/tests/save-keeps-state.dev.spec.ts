import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { getAppFrame, openEditor } from "@nudge-ui/compatibility/playwright";
import { createServer, type ViteDevServer } from "vite";

const FIXTURE = fileURLToPath(new URL("./fixtures/stateful-app", import.meta.url));
const DEPENDENCIES = fileURLToPath(new URL("../node_modules", import.meta.url));

let root: string;
let server: ViteDevServer;

test.beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "nudge-ui-stateful-app-")));
  cpSync(FIXTURE, root, { recursive: true });
  symlinkSync(DEPENDENCIES, join(root, "node_modules"), "dir");
  server = await createServer({ root, configFile: join(root, "vite.config.mts"), logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
});

test.afterEach(async () => {
  await server?.close();
  rmSync(root, { recursive: true, force: true });
});

function edit(file: string, from: string, to: string): void {
  const path = join(root, "src", file);
  const source = readFileSync(path, "utf8");
  if (!source.includes(from)) throw new Error(`${file} does not contain ${from}`);
  writeFileSync(path, source.replace(from, to));
}

test("saving a file keeps the app's state and brings the open editor up to date", async ({ page }) => {
  const app = await openEditor(page, server.resolvedUrls!.local[0]!);
  const frame = await getAppFrame(page);
  let loads = 0;
  // The first start may still reload for dependencies Vite had to prepare; Nudge's own work is over after a moment without one.
  page.on("framenavigated", () => { loads += 1; });
  await expect.poll(async () => {
    const before = loads;
    await page.waitForTimeout(2_000);
    return loads - before;
  }, { timeout: 20_000 }).toBe(0);
  loads = 0;

  const counter = app.locator("button");
  await counter.evaluate((element: HTMLElement) => { element.click(); });
  await expect(counter).toHaveText("Count 1");
  await counter.evaluate((element: HTMLElement) => { element.click(); });
  await app.getByLabel("Note").evaluate((element: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, "typed text");
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const expectStateKept = async (): Promise<void> => {
    // Nudge does its own work after a save, so give a late reload the time to show up.
    await page.waitForTimeout(1_500);
    await expect(counter).toHaveText("Count 2");
    await expect(app.getByLabel("Note")).toHaveValue("typed text");
    expect(loads).toBe(0);
    expect(frame.isDetached()).toBe(false);
  };
  await expectStateKept();
  const badge = app.locator(".badge");
  await badge.click();
  await expect(page.locator('[data-test="component-prop-tone"]')).toBeVisible();

  await test.step("a text change", async () => {
    edit("App.tsx", "First title", "Second title");
    await expect(app.locator("h1")).toHaveText("Second title");
    await expectStateKept();
  });

  await test.step("a class change", async () => {
    edit("Badge.tsx", 'className="badge"', 'className="badge badge-roomy"');
    await expect(badge).toHaveCSS("padding-top", "19px");
    await expect(page.locator('[data-test="token-field"][data-property="padding-vertical"] [data-test="raw-input"]')).toHaveValue("19px");
    await expectStateKept();
  });

  await test.step("a new prop", async () => {
    edit("Badge.tsx", '{ tone }: { tone?: "calm" | "loud" }', '{ tone, size }: { tone?: "calm" | "loud"; size?: "small" | "large" }');
    edit("Badge.tsx", "data-tone={tone}", "data-tone={tone} data-size={size}");
    edit("App.tsx", '<Badge tone="calm" />', '<Badge tone="calm" size="small" />');
    await expect(badge).toHaveAttribute("data-size", "small");
    await badge.click();
    await expect(page.locator('[data-test="component-prop-size"]')).toBeVisible();
    await expectStateKept();
  });

  await test.step("a new component with typed props", async () => {
    writeFileSync(join(root, "src", "shape.ts"), 'export type Shape = "round" | "square";\n');
    writeFileSync(join(root, "src", "Chip.tsx"), [
      'import type { Shape } from "./shape";',
      'export function Chip({ shape = "round" }: { shape?: Shape }) { return <em className="chip">{shape}</em>; }',
      "",
    ].join("\n"));
    edit("App.tsx", 'import { Badge } from "./Badge";', 'import { Badge } from "./Badge";\nimport { Chip } from "./Chip";');
    edit("App.tsx", '<Badge tone="calm" size="small" />', '<Badge tone="calm" size="small" />\n      <Chip shape="square" />');
    const chip = app.locator(".chip");
    await expect(chip).toHaveText("square");
    await chip.click();
    // Only the type checker can follow `Shape` into the other file.
    await page.locator('[data-test="component-prop-shape"]').click();
    await page.locator('.select__item[data-value="round"]').click();
    await expect(chip).toHaveText("round");
    await expectStateKept();
  });

  await test.step("a changed CSS variable", async () => {
    await page.locator('[data-test="panel-view-tokens"]').click();
    const token = page.locator('[data-test="tokens-panel"] [data-token-name="--page-gap"] [data-test="raw-input"]');
    await expect(token).toHaveValue("11px");
    edit("styles.css", "--page-gap: 11px", "--page-gap: 23px");
    await expect(app.locator(".page")).toHaveCSS("row-gap", "23px");
    await expect(token).toHaveValue("23px");
    await expectStateKept();
  });
});
