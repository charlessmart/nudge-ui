// @vitest-environment jsdom
import { CANVAS_RENDERER_ATTR } from "./canvas/roleDetection.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveNudgeUiClientEntry,
  subscribeToManifestReloads,
} from "./client.ts";
import type { NudgeUiClientManifest } from "./clientManifest.ts";
import { getNudgeUiRuntimeConfig } from "./runtime/runtimeConfig.ts";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, EventListener>();
  readonly close = vi.fn();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: EventListener): void {
    this.listeners.set(name, listener);
  }

  emitRevision(revision: number): void {
    this.listeners.get("message")?.(new MessageEvent("message", {
      data: JSON.stringify({ revision }),
    }));
  }
}

const manifest: NudgeUiClientManifest = {
  version: 1,
  revision: 0,
  runtime: {
    projectId: "reload-test",
    host: "nextjs-react",
    framework: "React",
    stylingSystem: "CSS custom properties",
    stylingDialects: [],
    capabilities: { componentSemantics: true },
    tokenCatalog: [],
    tokens: [],
    tokenDiagnostics: [],
    tokenGeneration: "initial",
    componentContracts: [],
  },
  reload: {
    endpoint: "/__nudge_ui__/reload",
    strategy: "refresh-manifest",
  },
};

// Node's real BroadcastChannel would carry messages between tests and cannot build jsdom's MessageEvent on Node 22.
beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined);
});

afterEach(() => {
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("subscribeToManifestReloads", () => {
  it("prepares missing element identities in an HTML iteration using a React host manifest", async () => {
    const previousUrl = window.location.href;
    window.history.replaceState(null, "", "/__nudge_ui__/artifacts/550e8400-e29b-41d4-a716-446655440000/preview");
    const parent = document.createElement("section");
    parent.innerHTML = '<p data-cid="Captured" data-src="src/App.tsx:4:1" data-renderer-id="r1">Captured element</p>';
    document.body.append(parent);
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(manifestResponse(1)));
    try {
      subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest", () => document);
      FakeEventSource.instances[0]!.emitRevision(1);
      await vi.waitFor(() => expect(parent.dataset.cid).toMatch(/^nudge-ui-runtime-/));
      expect(parent.firstElementChild?.getAttribute("data-cid")).toBe("Captured");
      expect(parent.firstElementChild?.getAttribute("data-src")).toBe("src/App.tsx:4:1");
      expect(parent.firstElementChild?.hasAttribute("data-renderer-id")).toBe(false);
    } finally {
      parent.remove();
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("keeps the components of the project in an editor that has a design open", async () => {
    const location = new URL("http://localhost/__nudge_ui__/artifacts/550e8400-e29b-41d4-a716-446655440000/preview");
    const design = new Proxy(document.implementation.createHTMLDocument(), {
      get: (target, key) => {
        if (key === "location") return location;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const componentContracts = [{ componentId: "src/Button.tsx#Button", name: "Button", file: "src/Button.tsx", props: [], provenance: "typescript" as const }];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...manifest, revision: 1, runtime: { ...manifest.runtime, componentContracts } }))));
    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest", () => design);
    FakeEventSource.instances[0]!.emitRevision(1);
    await vi.waitFor(() => expect(getNudgeUiRuntimeConfig().componentContracts).toHaveLength(1));
    expect(getNudgeUiRuntimeConfig().capabilities.componentSemantics).toBe(false);
  });

  it("has one stream per Canvas: the top document relays revisions to its renderers", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(manifestResponse(1)));
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", fetch);
    const channels: FakeChannel[] = [];
    // Calls its listeners directly: Node 22's EventTarget rejects jsdom's MessageEvent.
    class FakeChannel {
      readonly listeners = new Set<(event: Event) => void>();
      constructor() { channels.push(this); }
      addEventListener(_type: string, listener: (event: Event) => void): void { this.listeners.add(listener); }
      removeEventListener(_type: string, listener: (event: Event) => void): void { this.listeners.delete(listener); }
      postMessage(data: unknown): void {
        for (const channel of channels) {
          if (channel === this) continue;
          for (const listener of channel.listeners) listener(new MessageEvent("message", { data }));
        }
      }
      close(): void {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);

    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest");
    expect(FakeEventSource.instances).toHaveLength(1);
    const frame = document.createElement("iframe");
    frame.setAttribute(CANVAS_RENDERER_ATTR, "");
    vi.spyOn(window, "frameElement", "get").mockReturnValue(frame);
    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest");
    expect(FakeEventSource.instances).toHaveLength(1);

    FakeEventSource.instances[0]!.emitRevision(1);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("holds no stream while its tab is hidden, and catches up when it is shown again", async () => {
    const fetch = vi.fn().mockResolvedValue(manifestResponse(1));
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", fetch);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const show = (state: DocumentVisibilityState): void => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    // The other tests' subscriptions listen to this document too.
    const endpoint = "/__nudge_ui__/reload?hidden";
    const streams = (): FakeEventSource[] => FakeEventSource.instances.filter(({ url }) => url === endpoint);

    subscribeToManifestReloads({ ...manifest, reload: { endpoint, strategy: "refresh-manifest" } }, "/__nudge_ui__/manifest");
    show("hidden");
    expect(streams()).toHaveLength(1);
    expect(streams()[0]!.close).toHaveBeenCalled();

    show("visible");
    expect(streams()).toHaveLength(2);
    streams()[1]!.emitRevision(1);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });

  it("keeps the stream open and waits for a later revision after a refresh failure", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("temporary failure"));
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest");
    const source = FakeEventSource.instances[0]!;
    source.emitRevision(1);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(source.close).not.toHaveBeenCalled();

    source.emitRevision(1);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);

    source.emitRevision(2);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("fetches a trailing revision announced during an in-flight refresh", async () => {
    let resolveFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const fetch = vi.fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(manifestResponse(2));
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", fetch);

    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest");
    const source = FakeEventSource.instances[0]!;
    source.emitRevision(1);
    source.emitRevision(2);
    expect(fetch).toHaveBeenCalledTimes(1);

    resolveFirst(manifestResponse(1));

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("applies document preparation from a refreshed manifest", async () => {
    const button = document.createElement("button");
    document.body.append(button);
    const refreshed: NudgeUiClientManifest = {
      ...manifest,
      revision: 1,
      runtime: {
        ...manifest.runtime,
        host: "static-html",
        framework: "HTML",
        capabilities: { componentSemantics: false },
      },
      document: { runtimeIdentity: "static-html" },
    };
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(refreshed))));

    subscribeToManifestReloads(manifest, "/__nudge_ui__/manifest");
    FakeEventSource.instances[0]!.emitRevision(1);

    await vi.waitFor(() => expect(button.dataset.cid).toMatch(/^nudge-ui-runtime-/));
    button.remove();
  });
});

describe("resolveNudgeUiClientEntry", () => {
  const application = { editorDocument: false, canvasRenderer: false };

  it("leaves a plain application on the app and bootstraps shell and renderer documents", () => {
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?category=chairs#oak",
      application,
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/__nudge_ui__/editor?url=%2Fcatalog",
      { editorDocument: true, canvasRenderer: false },
    )).toEqual({ kind: "bootstrap" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog",
      { editorDocument: false, canvasRenderer: true },
    )).toEqual({ kind: "bootstrap" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?__nudge_ui_direct=1",
      { editorDocument: false, canvasRenderer: true, automated: true },
    )).toEqual({ kind: "bootstrap" });
  });

  it("treats the editor URL and every direct view as already resolved", () => {
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?nudge-ui=on",
      application,
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?nudge-ui=editor",
      application,
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?__nudge_ui_direct=1",
      application,
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?nudge-ui=off",
      application,
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/another-route",
      { ...application, directTab: true },
    )).toEqual({ kind: "direct" });
  });

  it("follows a tab that already opened the editor", () => {
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog",
      { ...application, forcedTab: true },
    )).toEqual({ kind: "redirect", href: createExpectedEditorUrl("/catalog") });
  });

  it("keeps automated browsers on the plain app unless the host opts in", () => {
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog",
      { ...application, automated: true },
    )).toEqual({ kind: "automated", href: createExpectedEditorUrl("/catalog") });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog?nudge-ui=on",
      { ...application, automated: true, directTab: true },
    )).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(
      "https://example.test/catalog",
      { ...application, automated: true, forcedTab: true },
    )).toEqual({ kind: "redirect", href: createExpectedEditorUrl("/catalog") });
  });
});

function createExpectedEditorUrl(target: string): string {
  const url = new URL(target, "https://example.test");
  url.searchParams.append("nudge-ui", "on");
  return url.href;
}

function manifestResponse(revision: number): Response {
  return new Response(JSON.stringify({
    ...manifest,
    revision,
    runtime: { ...manifest.runtime, tokenGeneration: `revision-${revision}` },
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
