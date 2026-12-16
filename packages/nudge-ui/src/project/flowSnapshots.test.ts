import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleFlowsRequest } from "./flows.ts";
import { createSourceRevision } from "./sourceRevision.ts";

let root: string;
let server: Server | null = null;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "nudge-flow-snapshots-")); });
afterEach(async () => {
  await new Promise((resolve) => { if (server) server.close(resolve); else resolve(null); });
  server = null;
  await rm(root, { recursive: true, force: true });
});

const flow = { version: 1, id: "checkout", title: "Checkout", states: [{ id: "cart", label: "Cart", route: "/cart" }, { id: "paid", label: "Paid", route: "/paid" }], edges: [] };
const capture = '<!doctype html><html><head><base href="http://app.test/cart"></head><body><main data-cid="c1" data-src="src/Cart.tsx:3:5">Cart</main></body></html>';

async function serve(options: Parameters<typeof handleFlowsRequest>[3] = {}): Promise<string> {
  await mkdir(join(root, "nudge/flows"), { recursive: true });
  await writeFile(join(root, "nudge/flows/checkout.json"), JSON.stringify(flow));
  server = createServer((request, response) => {
    void handleFlowsRequest(request, response, root, options).then((handled) => { if (!handled) { response.statusCode = 404; response.end(); } });
  });
  await new Promise<void>((resolve) => { server?.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

const put = (base: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/__nudge_ui__/flows/snapshots/${path}`, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("flow snapshots", () => {
  it("stores a capture beside its metadata and lists it with the flows and the source revision", async () => {
    const base = await serve({ sourceRevision: () => "boot:3" });
    const response = await put(base, "checkout/cart", { html: capture, recipe: "abc", sourceRevision: "boot:3", ok: true, viewport: { width: 390, height: 844 } });
    expect(response.status).toBe(200);
    const stored = await response.json() as { capturedAt: number };
    expect(stored).toMatchObject({ flowId: "checkout", stateId: "cart", recipe: "abc", sourceRevision: "boot:3", ok: true, viewport: { width: 390, height: 844 } });

    expect(await readFile(join(root, ".nudge/flows-snapshots/checkout/cart.html"), "utf8")).toBe(capture);
    const listed = await (await fetch(`${base}/__nudge_ui__/flows`)).json() as { snapshots: unknown[]; sourceRevision: string };
    expect(listed.sourceRevision).toBe("boot:3");
    expect(listed.snapshots).toEqual([expect.objectContaining({ flowId: "checkout", stateId: "cart", capturedAt: stored.capturedAt })]);
  });

  it("serves a snapshot as an inspectable document that keeps identity attributes and runs no application code", async () => {
    const base = await serve({ transformHtml: async (html) => html.replace("</head>", "<script data-host-transform></script></head>") });
    await put(base, "checkout/cart", { html: capture, recipe: "abc", sourceRevision: "", ok: true });
    const response = await fetch(`${base}/__nudge_ui__/flows/snapshots/checkout/cart?captured=1`);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain('data-cid="c1"');
    expect(html).toContain('data-src="src/Cart.tsx:3:5"');
    // The inspector's renderer boots in the snapshot so selection and previews work; the host's transform still applies.
    expect(html).toContain("data-nudge-ui-client");
    expect(html).toContain("data-host-transform");
    expect(html).toContain("data-nudge-snapshot-guard");
  });

  it("lists nothing for a state the flow no longer defines, and 404s a snapshot never taken", async () => {
    const base = await serve();
    await mkdir(join(root, ".nudge/flows-snapshots/checkout"), { recursive: true });
    await writeFile(join(root, ".nudge/flows-snapshots/checkout/gone.json"), JSON.stringify({ flowId: "checkout", stateId: "gone", recipe: "x", sourceRevision: "", capturedAt: 1, ok: true }));
    const listed = await (await fetch(`${base}/__nudge_ui__/flows`)).json() as { snapshots: unknown[] };
    expect(listed.snapshots).toEqual([]);
    expect((await fetch(`${base}/__nudge_ui__/flows/snapshots/checkout/paid`)).status).toBe(404);
  });

  it("refuses unsafe ids, invalid bodies and cross-origin writes", async () => {
    const base = await serve();
    expect((await fetch(`${base}/__nudge_ui__/flows/snapshots/..%2Fescape/cart`)).status).toBe(404);
    expect((await fetch(`${base}/__nudge_ui__/flows/snapshots/checkout/cart/extra`)).status).toBe(404);
    expect((await put(base, "checkout/cart", { html: "", recipe: "abc", sourceRevision: "", ok: true })).status).toBe(400);
    expect((await put(base, "checkout/cart", { html: capture, sourceRevision: "", ok: true })).status).toBe(400);
    expect((await put(base, "checkout/cart", { html: capture, recipe: "abc", sourceRevision: "", ok: true }, { origin: "http://evil.test" })).status).toBe(403);
  });
});

describe("source revision", () => {
  it("counts application changes and ignores Nudge's own files, flow files, dependencies and build output", () => {
    const revision = createSourceRevision(() => root);
    const first = revision.value();
    expect(revision.observe(join(root, ".nudge/flows-snapshots/checkout/cart.html"))).toBe(false);
    expect(revision.observe(join(root, "nudge/flows/checkout.json"))).toBe(false);
    expect(revision.observe(join(root, "node_modules/react/index.js"))).toBe(false);
    expect(revision.observe(join(root, "dist/index.js"))).toBe(false);
    expect(revision.observe(join(tmpdir(), "elsewhere.ts"))).toBe(false);
    expect(revision.value()).toBe(first);
    expect(revision.observe(join(root, "src/App.tsx"))).toBe(true);
    expect(revision.value()).not.toBe(first);
  });

  it("differs between server processes, so a restart counts as a change", () => {
    expect(createSourceRevision(() => root).value()).not.toBe(createSourceRevision(() => root).value());
  });
});
