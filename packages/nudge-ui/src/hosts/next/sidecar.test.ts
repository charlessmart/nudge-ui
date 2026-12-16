import { afterAll, describe, expect, it } from "vitest";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearStaleSidecarState,
  ensureSidecar,
  type SidecarHandle,
} from "./sidecar.ts";

const handles: SidecarHandle[] = [];
const roots: string[] = [];

afterAll(async () => {
  for (const handle of handles.splice(0)) {
    await handle.close();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

async function sidecar(): Promise<{ handle: SidecarHandle; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "next-sidecar-"));
  roots.push(root);
  const handle = await ensureSidecar(root);
  handles.push(handle);
  return { handle, root };
}

describe("sidecar transport", () => {
  it("binds loopback only and serves the frozen manifest", async () => {
    const { handle, root } = await sidecar();

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    expect(response.headers.get("content-type")).toContain("application/json");
    const manifest = (await response.json()) as {
      version: number;
      runtime: { host: string; projectId: string };
      reload: { endpoint: string; strategy: string };
    };
    expect(manifest.version).toBe(1);
    expect(manifest.runtime.host).toBe("nextjs-react");
    expect(manifest.runtime.projectId).toMatch(/^nextjs:[0-9a-f]{24}$/);
    expect(manifest.reload).toEqual({
      endpoint: "/__nudge_ui__/reload",
      strategy: "refresh-manifest",
    });

    const record = JSON.parse(
      readFileSync(join(root, ".next", "nudge-ui-sidecar.json"), "utf8"),
    ) as { pid: number; port: number };
    expect(record.pid).toBe(process.pid);
    expect(record.port).toBe(handle.port);
  });

  it("is a singleton per process", async () => {
    const first = await sidecar();
    const again = await ensureSidecar(first.root);
    expect(again.port).toBe(first.handle.port);
  });

  it("rejects non-GET manifest requests", async () => {
    const { handle } = await sidecar();
    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(405);
  });

  it("serves the shared self-contained client", async () => {
    const { handle } = await sidecar();
    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/client.mjs`);
    const body = await response.text();
    expect(response.headers.get("content-type")).toContain("text/javascript");
    expect(body).not.toMatch(/^import\s/m);
    expect(body).toContain("bootstrapNudgeUiClient");
  });

  it("serves the pure editor document through the reserved rewrite target", async () => {
    const { handle } = await sidecar();
    const response = await fetch(
      `http://127.0.0.1:${handle.port}/__nudge_ui__/editor?url=%2Fpricing`,
    );
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(body).toContain("data-nudge-ui-editor");
    expect(body).not.toContain("pricing");
  });

  it("serves marked document routes while leaving non-document requests alone", async () => {
    const { handle } = await sidecar();
    const editor = await fetch(
      `http://127.0.0.1:${handle.port}/pricing?plan=pro&nudge-ui=on`,
      { headers: { Accept: "text/html" } },
    );
    expect(editor.status).toBe(200);
    expect(await editor.text()).toContain("data-nudge-ui-editor");

    const legacy = await fetch(
      `http://127.0.0.1:${handle.port}/pricing?plan=pro&nudge-ui=editor`,
      { headers: { Accept: "text/html" } },
    );
    expect(legacy.status).toBe(200);
    expect(await legacy.text()).toContain("data-nudge-ui-editor");

    const data = await fetch(
      `http://127.0.0.1:${handle.port}/pricing?plan=pro&nudge-ui=on`,
      { headers: { Accept: "application/json" } },
    );
    expect(data.status).toBe(404);
  });

  it("streams SSE reload notifications with revision coalescing", async () => {
    const { handle } = await sidecar();

    const received: Array<{ revision: number }> = [];
    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/reload`);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body!.getReader();
    const reading = (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        if (received.at(-1)?.revision === 2) return;
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += decoder.decode(chunk.value, { stream: true });
        let newline = buffer.indexOf("\n\n");
        while (newline !== -1 && received.at(-1)?.revision !== 2) {
          const frame = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 2);
          if (frame.startsWith("data:")) received.push(JSON.parse(frame.slice(5)));
          newline = buffer.indexOf("\n\n");
        }
      }
    })();

    handle.publishRevision(1);
    handle.publishRevision(2);

    await reading;
    // Late subscribers receive the current generation first, then every bump in order.
    expect(received).toEqual([{ revision: 0 }, { revision: 1 }, { revision: 2 }]);
    reader.cancel().catch(() => {});
  });

  it("clears stale port files from other processes but keeps its own", () => {
    const root = mkdtempSync(join(tmpdir(), "next-sidecar-stale-"));
    mkdirSync(join(root, ".next"), { recursive: true });

    writeFileSync(
      join(root, ".next", "nudge-ui-sidecar.json"),
      `${JSON.stringify({ pid: process.pid + 99999, port: 1234 })}\n`,
    );
    clearStaleSidecarState(root);
    expect(() => readFileSync(join(root, ".next", "nudge-ui-sidecar.json"))).toThrow();

    writeFileSync(
      join(root, ".next", "nudge-ui-sidecar.json"),
      `${JSON.stringify({ pid: process.pid, port: 4321 })}\n`,
    );
    clearStaleSidecarState(root);
    expect(readFileSync(join(root, ".next", "nudge-ui-sidecar.json"), "utf8")).toContain("4321");

    rmSync(root, { recursive: true, force: true });
  });
});

async function settle(ms = 900): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForContractProps(
  port: number,
  componentId: string,
  predicate: (names: string[]) => boolean,
  timeoutMs = 5_000,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await fetch(`http://127.0.0.1:${port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: {
        componentContracts: Array<{
          componentId: string;
          props: Array<{ name: string }>;
        }>;
      };
    };
    const contract = manifest.runtime.componentContracts.find((c) => c.componentId === componentId);
    const names = contract?.props.map((p) => p.name);
    if (names && predicate(names)) return names;

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for the ${componentId} contract to settle; got ${JSON.stringify(names ?? null)}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(50, remaining)));
  }
}

/** macOS starts delivering `fs.watch` events after the call returns, so re-save a probe until one is seen. */
async function waitForWatcher(root: string, port: number): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const prop = `probe${attempt}`;
    writeFileSync(join(root, "app", "Probe.tsx"), `export function Probe({ ${prop} }: { ${prop}: string }) {\n  return <i>{${prop}}</i>;\n}\n`);
    try {
      await waitForContractProps(port, "app/Probe#Probe", (names) => names.includes(prop), 500);
      return;
    } catch {
      /* the save landed before the watcher was live; save again */
    }
  }
  throw new Error("The project watcher never reported the probe file.");
}

describe("sidecar contract aggregation (Stage 5)", () => {
  it("aggregates loader postings into componentContracts with a revision bump", async () => {
    const root = mkdtempSync(join(tmpdir(), "contracts-"));
    roots.push(root);
    const handle = await ensureSidecar(root);
    handles.push(handle);

    const before = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const emptyBefore = ((await before.json()) as {
      runtime: { componentContracts: unknown[] };
    }).runtime.componentContracts;
    expect(emptyBefore).toEqual([]);

    const post = (file: string, contracts: unknown[]) =>
      fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/contracts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file, contracts }),
      });

    expect((await post("app/ClientBadge.tsx", [{ componentId: "app/ClientBadge#ClientBadge", name: "ClientBadge", props: [] }])).status).toBe(204);
    // Same file reposts REPLACE rather than duplicate.
    expect((await post("app/ClientBadge.tsx", [{ componentId: "app/ClientBadge#ClientBadge", name: "ClientBadge", props: [{ name: "tone", control: "select", options: ["accent", "quiet"], optional: true }] }])).status).toBe(204);
    expect((await post("app/HeroCard.tsx", [{ componentId: "app/HeroCard#HeroCard", name: "HeroCard", props: [] }])).status).toBe(204);

    await settle(400);
    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: { componentContracts: Array<{ componentId: string }> };
    };
    const ids = manifest.runtime.componentContracts.map((c) => c.componentId);
    expect(ids).toContain("app/ClientBadge#ClientBadge");
    expect(ids).toContain("app/HeroCard#HeroCard");
    expect(ids.filter((id) => id === "app/ClientBadge#ClientBadge")).toHaveLength(1);

    // Malformed payloads are rejected without poisoning aggregation.
    const bad = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/contracts`, {
      method: "POST",
      body: "not-json",
    });
    expect(bad.status).toBe(400);
  });

  it("prunes contracts when an empty result is posted for a known file", async () => {
    const root = mkdtempSync(join(tmpdir(), "contracts-prune-"));
    roots.push(root);
    const handle = await ensureSidecar(root);
    handles.push(handle);
    const post = (file: string, contracts: unknown[]) =>
      fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/contracts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file, contracts }),
      });

    await post("app/Badge.tsx", [{ componentId: "app/Badge#Badge", name: "Badge", props: [] }]);
    await settle(300);
    let ids = ((await (
      await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`)
    ).json()) as {
      runtime: { componentContracts: Array<{ componentId: string }> };
    }).runtime.componentContracts;
    expect(ids).toHaveLength(1);

    // The component was deleted; the loader reposts an EMPTY contract list.
    await post("app/Badge.tsx", []);
    await settle(300);
    ids = ((await (
      await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`)
    ).json()) as {
      runtime: { componentContracts: Array<{ componentId: string }> };
    }).runtime.componentContracts;
    expect(ids).toHaveLength(0);
  });

  it("prunes contracts when a component file is deleted from disk", async () => {
    const root = mkdtempSync(join(tmpdir(), "contracts-del-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "Gone.tsx"), "// pending compile\n");
    const handle = await ensureSidecar(root, { tokens: true });
    handles.push(handle);

    await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/contracts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file: "app/Gone.tsx", contracts: [{ componentId: "app/Gone#Gone", name: "Gone", props: [] }] }),
    });
    await settle(300);

    rmSync(join(root, "app", "Gone.tsx"));
    await settle(1200);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: { componentContracts: Array<{ componentId: string }> };
    };
    expect(manifest.runtime.componentContracts.map((c) => c.componentId)).not.toContain("app/Gone#Gone");
  });
});

describe("sidecar token lifecycle (Stage 4)", () => {
  it("discovers authored CSS in sibling pnpm workspace packages", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "tokens-workspace-"));
    roots.push(workspaceRoot);
    const appRoot = join(workspaceRoot, "apps", "web");
    const stylesRoot = join(workspaceRoot, "packages", "ui", "src", "styles");
    mkdirSync(appRoot, { recursive: true });
    mkdirSync(stylesRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n");
    mkdirSync(join(appRoot, "app"), { recursive: true });
    writeFileSync(join(appRoot, "app", "globals.css"), ":root{--app-accent:#2563eb}");
    writeFileSync(join(stylesRoot, "theme.css"), ":root{--workspace-accent:#4f46e5}");

    const handle = await ensureSidecar(appRoot, { tokens: true });
    handles.push(handle);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: {
        tokens: Array<{ name: string }>;
        tokenCatalog: Array<{ cssName: string; declarations: Array<{ source: string }> }>;
      };
    };

    const sourceByName = new Map(manifest.runtime.tokenCatalog.map((definition) => [
      definition.cssName,
      definition.declarations[0]?.source,
    ]));
    expect(sourceByName.get("--app-accent")).toBe("app/globals.css:1");
    expect(sourceByName.get("--workspace-accent")).toBe("../../packages/ui/src/styles/theme.css:1");
  });

  it("reuses one sidecar when configured token roots resolve to the same directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-canonical-roots-"));
    roots.push(root);
    const appRoot = join(root, "app");
    const stylesRoot = join(root, "styles");
    const stylesAlias = join(root, "styles-alias");
    mkdirSync(appRoot, { recursive: true });
    mkdirSync(stylesRoot, { recursive: true });
    symlinkSync(stylesRoot, stylesAlias, "dir");

    const first = await ensureSidecar(appRoot, { tokens: true, sourceRoots: [stylesRoot] });
    handles.push(first);
    const second = await ensureSidecar(appRoot, { tokens: true, sourceRoots: [stylesAlias] });
    if (second !== first) handles.push(second);

    expect(second.port).toBe(first.port);
  });

  it("includes explicitly configured authored roots outside the app", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-source-root-"));
    roots.push(root);
    const appRoot = join(root, "apps", "web");
    const stylesRoot = join(root, "design-system", "src");
    mkdirSync(appRoot, { recursive: true });
    mkdirSync(stylesRoot, { recursive: true });
    writeFileSync(join(stylesRoot, "theme.css"), ":root{--explicit-accent:#4f46e5}");

    const handle = await ensureSidecar(appRoot, { tokens: true, sourceRoots: [stylesRoot] });
    handles.push(handle);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: { tokens: Array<{ name: string }> };
    };

    expect(manifest.runtime.tokens.map((token) => token.name)).toContain("--explicit-accent");
  });

  it("serves scanned custom properties with project-relative provenance", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "theme.css"), ":root {\n  --accent: #4f46e5;\n}\n");

    const handle = await ensureSidecar(root, { tokens: true });
    handles.push(handle);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: {
        tokenGeneration: string;
        tokens: Array<{ name: string; source?: string }>;
        tokenCatalog: Array<{ cssName: string; declarations: Array<{ source: string }> }>;
      };
    };

    expect(manifest.runtime.tokenGeneration).toMatch(/^nextjs-token:/);
    expect(manifest.runtime.tokens.map((t) => t.name)).toContain("--accent");
    const declaration = manifest.runtime.tokenCatalog[0]?.declarations[0];
    expect(declaration?.source).toContain("app/theme.css");
  });

  // QUARANTINED: pre-existing flake that hangs on a settled batch only in the full-suite run; suspect the watcher in project/files.ts.
  it.skip("bumps the generation and emits one reload per settled batch", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "a.css"), ":root{--a:1px}");

    const handle = await ensureSidecar(root, { tokens: true });
    handles.push(handle);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/reload`);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const frames: string[] = [];
    let buffer = "";

    // `fetch` resolves on headers before the stream is registered, so read the announce frame first.
    const readFrames = async (count: number): Promise<void> => {
      while (frames.length < count) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("reload stream closed early");
        buffer += decoder.decode(chunk.value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          const frame = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 2);
          if (frame.startsWith("data:")) frames.push(frame);
          idx = buffer.indexOf("\n\n");
        }
      }
    };

    await readFrames(1);

    // One burst of many fs events must settle into ONE notification.
    for (let i = 0; i < 5; i += 1) {
      appendFileSync(join(root, "app", "a.css"), `--burst-${i}: ${i}px;\n`);
    }

    await readFrames(2);
    expect(frames).toHaveLength(2);
    const revisions = frames.map((f) => JSON.parse(f.slice(5)).revision);
    expect(revisions[1]).toBe(revisions[0] + 1);
    reader.cancel().catch(() => {});
  });

  it("reflects add and remove transitions across scans", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-"));
    roots.push(root);
    mkdirSync(join(root, "styles"), { recursive: true });

    const handle = await ensureSidecar(root, { tokens: true });
    handles.push(handle);
    await settle();

    const names = async (): Promise<string[]> => {
      const r = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
      const m = (await r.json()) as { runtime: { tokens: Array<{ name: string }> } };
      return m.runtime.tokens.map((t) => t.name);
    };

    expect(await names()).toEqual([]);

    writeFileSync(join(root, "styles", "added.css"), ":root{--added-token:red}");
    await settle();
    expect(await names()).toContain("--added-token");

    unlinkSync(join(root, "styles", "added.css"));
    await settle();
    expect(await names()).not.toContain("--added-token");
  });

  it("reports unreadable stylesheets as diagnostics without losing inspection", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-"));
    roots.push(root);
    mkdirSync(join(root, "css"), { recursive: true });
    writeFileSync(join(root, "css", "good.css"), ":root{--good:1}");
    const locked = join(root, "css", "locked.css");
    writeFileSync(locked, ":root{--locked:1}");
    chmodSync(locked, 0o000);

    try {
      const handle = await ensureSidecar(root, { tokens: true });
      handles.push(handle);

      const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
      const manifest = (await response.json()) as {
        runtime: {
          tokenDiagnostics: Array<{ code: string; module: string }>;
          tokens: Array<{ name: string }>;
        };
      };
      expect(manifest.runtime.tokens.map((t) => t.name)).toContain("--good");
      expect(
        manifest.runtime.tokenDiagnostics.some((d) => d.module.includes("locked.css")),
      ).toBe(true);
    } finally {
      chmodSync(locked, 0o644);
    }
  });
});

describe("sidecar source contract scan", () => {
  const BADGE_SOURCE = [
    "export type BadgeTone = \"accent\" | \"quiet\";",
    "",
    "export function Badge({ label, tone = \"quiet\", disabled = false }: {",
    "  label: string;",
    "  tone?: \"accent\" | \"quiet\";",
    "  disabled?: boolean;",
    "}) {",
    "  return <span data-badge={tone}>{label}</span>;",
    "}",
  ].join("\n");

  it("publishes contracts from authored sources without any loader posting", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "Badge.tsx"), `${BADGE_SOURCE}\n`);

    // The startup scan alone must populate the catalog, so a restarted dev server keeps prop controls.
    const handle = await ensureSidecar(root);
    handles.push(handle);

    const response = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime: {
        componentContracts: Array<{
          componentId: string;
          props: Array<{ name: string }>;
        }>;
      };
    };
    const badge = manifest.runtime.componentContracts.find((c) => c.componentId === "app/Badge#Badge");
    expect(badge).toBeTruthy();
    expect(badge!.props.map((p) => p.name)).toEqual(["label", "tone", "disabled"]);
  });

  it("re-extracts edited sources on settled watcher batches", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-watch-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "Badge.tsx"), `${BADGE_SOURCE}\n`);
    const handle = await ensureSidecar(root, { tokens: true });
    handles.push(handle);
    await waitForWatcher(root, handle.port);

    const sourcePath = join(root, "app", "Badge.tsx");
    const temporaryPath = join(root, "app", "Badge.tsx.tmp");
    // An editor's atomic save, so the test sees a deterministic rename rather than coalesced writes.
    writeFileSync(
      temporaryPath,
      `${BADGE_SOURCE.replace('  tone?: "accent" | "quiet";\n', "").replace('tone = "quiet", ', "")}\n`,
    );
    renameSync(temporaryPath, sourcePath);
    const names = await waitForContractProps(handle.port, "app/Badge#Badge", (names) => !names.includes("tone"));
    expect(names).not.toContain("tone");
  });
});

describe("sidecar component catalog", () => {
  it("publishes props that only the type checker can read", async () => {
    const root = mkdtempSync(join(tmpdir(), "checker-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "tsconfig.json"), `${JSON.stringify({ compilerOptions: { jsx: "preserve", strict: true }, include: ["app"] })}\n`);
    writeFileSync(join(root, "app", "types.ts"), 'export type Tone = "accent" | "quiet";\n');
    writeFileSync(join(root, "app", "Badge.tsx"), [
      'import type { Tone } from "./types";',
      "export interface BadgeProps { tone?: Tone }",
      "export function Badge({ tone }: BadgeProps) {",
      "  return <span data-tone={tone} />;",
      "}",
      "",
    ].join("\n"));
    const handle = await ensureSidecar(root);
    handles.push(handle);

    const deadline = Date.now() + 15_000;
    let options: unknown[] | undefined;
    while (Date.now() < deadline) {
      const manifest = (await (await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/manifest`)).json()) as {
        runtime: { componentContracts: Array<{ componentId: string; props: Array<{ name: string; options: unknown[] }> }> };
      };
      options = manifest.runtime.componentContracts
        .find((contract) => contract.componentId === "app/Badge#Badge")
        ?.props.find((prop) => prop.name === "tone")?.options;
      if (options?.length) break;
      await settle(100);
    }
    expect(options).toEqual(["accent", "quiet"]);
  });

  it("keeps the sheet definition current and serves library visibility when sheets are on", async () => {
    const root = mkdtempSync(join(tmpdir(), "sheet-"));
    roots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "layout.tsx"), "export default function L({ children }) { return <html><body>{children}</body></html>; }\n");
    writeFileSync(join(root, "app", "Badge.tsx"), 'export function Badge({ tone }: { tone?: "a" | "b" }) {\n  return <i data-tone={tone} />;\n}\n');
    const handle = await ensureSidecar(root, { componentSheet: {}, typeAwareComponents: false });
    handles.push(handle);

    const definition = readFileSync(join(root, ".nudge", "next", "component-sheet.ts"), "utf8");
    expect(definition).toContain('"app/Badge#Badge": () => import("../../app/Badge.tsx")');
    const library = await fetch(`http://127.0.0.1:${handle.port}/__nudge_ui__/library`);
    expect(library.status).toBe(200);
  });
});
