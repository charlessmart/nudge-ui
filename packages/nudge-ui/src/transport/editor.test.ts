import { describe, expect, it } from "vitest";
import {
  createNudgeUiDirectUrl,
  createNudgeUiEditorDocument,
  createNudgeUiEditorUrl,
  hasNudgeUiDirectTabIntent,
  hasNudgeUiForcedTabIntent,
  isNudgeUiDirectUrl,
  isNudgeUiEditorDocumentRequest,
  readNudgeUiQuerySwitch,
  rememberNudgeUiTabSwitch,
  readNudgeUiEditorTarget,
  resolveNudgeUiClientEntry,
} from "./editor.ts";

describe("editor transport", () => {
  it("round-trips the complete same-origin application location", () => {
    const application = "https://example.test/products?q=linen%20shirt#details";
    const editor = createNudgeUiEditorUrl(application);

    expect(editor).toBe("https://example.test/products?q=linen%20shirt&nudge-ui=on#details");
    expect(readNudgeUiEditorTarget(editor)).toBe(application);
  });

  it("removes only the owned marker and retains legacy editor links", () => {
    expect(createNudgeUiEditorUrl("https://example.test/products?")).toBe(
      "https://example.test/products?nudge-ui=on",
    );
    expect(readNudgeUiEditorTarget(
      "https://example.test/products?nudge-ui=app&q=linen&nudge-ui=on#details",
    )).toBe("https://example.test/products?nudge-ui=app&q=linen#details");
    expect(readNudgeUiEditorTarget(
      "https://example.test/products?nudge-ui=app&q=linen&nudge-ui=editor#details",
    )).toBe("https://example.test/products?nudge-ui=app&q=linen#details");
    expect(readNudgeUiEditorTarget(
      "https://example.test/__nudge_ui__/editor?url=%2Fproducts%3Fq%3Dlinen%23details",
    )).toBe("https://example.test/products?q=linen#details");
  });

  it("replaces the direct-view marker without rewriting application parameters", () => {
    expect(createNudgeUiEditorUrl(
      "https://example.test/products?q=linen%20shirt&__nudge_ui_direct=1&flag=%2F#details",
    )).toBe("https://example.test/products?q=linen%20shirt&flag=%2F&nudge-ui=on#details");
  });

  it("drops the public on/off switch from editor URLs", () => {
    expect(createNudgeUiEditorUrl("https://example.test/products?nudge-ui=on&q=linen")).toBe(
      "https://example.test/products?q=linen&nudge-ui=on",
    );
    expect(createNudgeUiEditorUrl("https://example.test/products?nudge-ui=off")).toBe(
      "https://example.test/products?nudge-ui=on",
    );
    expect(createNudgeUiEditorUrl("https://example.test/products?nudge-ui=editor")).toBe(
      "https://example.test/products?nudge-ui=on",
    );
  });

  it("reads the public switch and treats legacy editor links as on", () => {
    expect(readNudgeUiQuerySwitch("https://example.test/?nudge-ui=off")).toBe("off");
    expect(readNudgeUiQuerySwitch("https://example.test/?__nudge_ui_direct=1")).toBe("off");
    expect(readNudgeUiQuerySwitch("https://example.test/?nudge-ui=on")).toBe("on");
    expect(readNudgeUiQuerySwitch("https://example.test/?nudge-ui=editor")).toBe("on");
    expect(readNudgeUiQuerySwitch("https://example.test/?nudge-ui=app")).toBeNull();
  });

  it("recognizes only marked document GET and HEAD requests", () => {
    const url = "/products?q=linen&nudge-ui=on";
    expect(isNudgeUiEditorDocumentRequest(url, "GET", { accept: "text/html" })).toBe(true);
    expect(isNudgeUiEditorDocumentRequest(url, "HEAD", { "sec-fetch-dest": "document" })).toBe(true);
    expect(isNudgeUiEditorDocumentRequest(url, "GET", { accept: "application/json" })).toBe(false);
    expect(isNudgeUiEditorDocumentRequest(url, "POST", { accept: "text/html" })).toBe(false);
    expect(isNudgeUiEditorDocumentRequest("/products?q=linen&nudge-ui=editor", "GET", { accept: "text/html" })).toBe(true);
    expect(isNudgeUiEditorDocumentRequest("/products?nudge-ui=on&nudge-ui=off", "GET", { accept: "text/html" })).toBe(false);
    expect(isNudgeUiEditorDocumentRequest("/products?nudge-ui=on&__nudge_ui_direct=1", "GET", { accept: "text/html" })).toBe(false);
    expect(isNudgeUiEditorDocumentRequest("/__nudge_ui__/editor?url=%2Fproducts", "GET", undefined)).toBe(true);
  });

  it("rejects targets that could recurse into or escape the editor host", () => {
    expect(readNudgeUiEditorTarget(
      "https://example.test/__nudge_ui__/editor?url=https%3A%2F%2Fevil.test%2F",
    )).toBeNull();
    expect(readNudgeUiEditorTarget(
      "https://example.test/__nudge_ui__/editor?url=%2F__nudge_ui__%2Feditor",
    )).toBeNull();
    expect(() => createNudgeUiEditorUrl("file:///tmp/index.html")).toThrow(TypeError);
  });

  it("views an artifact directly in a tab and bootstraps it inside Canvas", () => {
    const url = "https://example.test/__nudge_ui__/artifacts/550e8400-e29b-41d4-a716-446655440000/preview";
    expect(resolveNudgeUiClientEntry(url, { editorDocument: false, canvasRenderer: false })).toEqual({ kind: "direct" });
    expect(resolveNudgeUiClientEntry(url, { editorDocument: false, canvasRenderer: true })).toEqual({ kind: "bootstrap" });
  });

  it("serves a pure shell and keeps direct application views direct across refresh", () => {
    const html = createNudgeUiEditorDocument();
    const direct = createNudgeUiDirectUrl("https://example.test/products?sort=price#details");

    expect(html).toContain("<html lang=\"en\" data-nudge-ui-editor ");
    expect(html).toContain('<div id="nudge-ui-root" style="width:100%;height:100%;margin:0"></div>');
    // Vite would serve an inline stylesheet as a module named after the page path (see the Vite host tests).
    expect(html).not.toContain("<style");
    expect(html).toContain('src="/__nudge_ui__/client.mjs"');
    expect(html).not.toContain("products");
    expect(isNudgeUiDirectUrl(direct)).toBe(true);
    expect(new URL(direct).hash).toBe("#details");
  });

  it("keeps a direct application tab direct after its URL marker is removed", () => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    expect(hasNudgeUiDirectTabIntent()).toBe(false);
    rememberNudgeUiTabSwitch("off");
    expect(hasNudgeUiDirectTabIntent()).toBe(true);
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });

  it("lets a later switch in the same tab replace the earlier one", () => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    rememberNudgeUiTabSwitch("off");
    rememberNudgeUiTabSwitch("on");
    expect(hasNudgeUiDirectTabIntent()).toBe(false);
    expect(hasNudgeUiForcedTabIntent()).toBe(true);
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });
});
