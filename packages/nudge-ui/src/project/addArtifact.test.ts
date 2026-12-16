// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isHtmlArtifactId, isHtmlArtifactMetadata } from "../transport/artifacts.ts";
import { addHtmlArtifact, findProjectRoot, parseAddArguments, runAddCommand } from "./addArtifact.ts";

let root: string | null = null;

async function project(): Promise<string> {
  root = await realpath(await mkdtemp(join(tmpdir(), "nudge-add-")));
  await writeFile(join(root, "package.json"), "{}");
  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

describe("parseAddArguments", () => {

  it("reads a file and every option, in both spellings", () => {
    expect(parseAddArguments([
      "add", "design.html", "--title", "Pricing", "--size=1280x720", "--route", "http://localhost:3000/pricing?plan=pro", "--root=../web",
    ], "/app/src")).toEqual({
      file: "/app/src/design.html",
      title: "Pricing",
      viewport: { width: 1280, height: 720 },
      route: "/pricing?plan=pro",
      root: "/app/web",
    });
  });
});

describe("findProjectRoot", () => {
  it("prefers the nearest folder holding .nudge, then the nearest package", async () => {
    const app = await project();
    const nested = join(app, "packages", "web", "src");
    await mkdir(nested, { recursive: true });
    await writeFile(join(app, "packages", "web", "package.json"), "{}");
    expect(findProjectRoot(nested)).toBe(join(app, "packages", "web"));
    await mkdir(join(app, ".nudge"));
    expect(findProjectRoot(nested)).toBe(app);
  });
});

describe("addHtmlArtifact", () => {
  it("writes a folder the host lists, with the HTML as both document and preview", async () => {
    const app = await project();
    const added = await addHtmlArtifact({
      root: app, html: "<!doctype html><title>x</title>", title: "Pricing — Bold header", viewport: { width: 1024, height: 768 }, route: "/pricing", now: 42,
    });
    expect(added.metadata.id).toMatch(/^pricing-bold-header-[a-f0-9]{8}$/);
    expect(isHtmlArtifactId(added.metadata.id)).toBe(true);
    expect(added.directory).toBe(join(app, ".nudge", "artifacts", added.metadata.id));
    const metadata: unknown = JSON.parse(await readFile(join(added.directory, "metadata.json"), "utf8"));
    expect(isHtmlArtifactMetadata(metadata)).toBe(true);
    expect(metadata).toEqual({ id: added.metadata.id, sourceUrl: "/pricing", title: "Pricing — Bold header", capturedAt: 42, viewport: { width: 1024, height: 768 } });
    expect(await readFile(join(added.directory, "preview.html"), "utf8")).toBe("<!doctype html><title>x</title>");
    expect(await readFile(added.document, "utf8")).toBe("<!doctype html><title>x</title>");
  });
});

describe("runAddCommand", () => {
  it("names the frame from the page title, and moves a draft written inside .nudge", async () => {
    const app = await project();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const draft = join(app, ".nudge", "pricing.html");
    await mkdir(join(app, ".nudge"));
    await writeFile(draft, "<html><head><title>Pricing &amp; plans</title></head></html>");
    const added = await runAddCommand(parseAddArguments(["add", draft], app), app);
    expect(added.metadata.title).toBe("Pricing & plans");
    expect(existsSync(draft)).toBe(false);
    expect(await readFile(added.document, "utf8")).toContain("Pricing &amp; plans");
  });
});
