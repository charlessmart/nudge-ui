// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { captureHtmlIteration } from "./capture.ts";

describe("HTML iteration capture", () => {
  it("keeps rendered text and input state while removing application scripts and navigation", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write('<!doctype html><html><head><style>main { color: red; }</style><script>window.app = true</script></head><body><main data-cid="html:main" data-renderer-id="r1"><a href="/elsewhere">Hello</a><input value="old"></main></body></html>');
    doc.close();
    doc.querySelector("input")!.value = "new";

    const html = await captureHtmlIteration(frame);
    expect(html).toContain('data-cid="html:main"');
    expect(html).not.toContain("data-renderer-id");
    expect(doc.querySelector("main")!.getAttribute("data-renderer-id")).toBe("r1");
    expect(html).toContain('value="new"');
    expect(html).toContain("Hello");
    expect(html).not.toContain("window.app");
    expect(html).not.toContain('href="/elsewhere"');
    expect(html).toContain("color: red");
    expect(html).not.toContain('style="color: red');
    frame.remove();
  });

  it("preserves authored responsive rules, inline values, and stylesheet media in their cascade order", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(`<html><head>
      <style>.layout { width: 100%; display: grid; grid-template-columns: 1fr 1fr; }</style>
      <style media="(max-width: 600px)">.layout { grid-template-columns: 1fr; }</style>
      <style id="nudge-ui-styles" data-nudge-ui="managed"></style>
    </head><body><main class="layout" style="padding: 2vw; width: calc(100% - 4vw)"></main>
      <picture><source media="(max-width: 600px)" srcset="/mobile.png"><img src="data:image/png;base64,AA==" srcset="/desktop.png 2x"></picture>
    </body></html>`);
    doc.close();
    doc.querySelector<HTMLStyleElement>("#nudge-ui-styles")!.sheet!.insertRule(".layout { color: purple; }");

    const html = await captureHtmlIteration(frame);
    const captured = new DOMParser().parseFromString(html, "text/html");
    const layout = captured.querySelector<HTMLElement>(".layout")!;
    expect(layout.style.width).toBe("calc(100% - 4vw)");
    expect(layout.style.padding).toBe("2vw");
    const styles = [...captured.querySelectorAll("style")];
    expect(styles[0]!.textContent).toContain("width: 100%");
    expect(styles[1]!.getAttribute("media")).toBe("(max-width: 600px)");
    expect(styles[1]!.textContent).toContain("grid-template-columns: 1fr");
    expect(styles[2]!.textContent).toContain("color: purple");
    expect(captured.querySelector("#nudge-ui-styles")).toBeNull();
    expect(captured.querySelector("source")!.getAttribute("srcset")).toBe("/mobile.png");
    expect(captured.querySelector("img")!.getAttribute("srcset")).toBe("/desktop.png 2x");
    frame.remove();
  });

  it("does not wait for a lazy image that was never near the view, which does not load", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const image = frame.contentDocument!.createElement("img");
    Object.defineProperties(image, {
      loading: { value: "lazy" }, complete: { value: false }, decode: { value: () => new Promise(() => undefined) },
    });
    frame.contentDocument!.body.append(image);
    await expect(captureHtmlIteration(frame, { inlineAssets: false })).resolves.toContain("<img");
    frame.remove();
  });

  it("links the assets that take most room when a page would be too large with all of them embedded", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(`<html><head><base href="http://localhost/"><style>.hero { background: url(/large.png); }</style></head><body>
      <img src="/large.png"><img src="/large.png"><img src="/large.png"><img src="/small.png"></body></html>`);
    doc.close();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const bytes = new Uint8Array(url.includes("large") ? 3_000_000 : 1000);
      return { ok: true, headers: new Headers(), blob: async () => ({ size: bytes.length, type: "image/png", arrayBuffer: async () => bytes.buffer }) };
    }));
    try {
      const html = await captureHtmlIteration(frame);
      expect(html.length).toBeLessThan(10_000_000);
      expect(html).toContain('url("http://localhost/large.png")');
      expect(html.split('src="http://localhost/large.png"')).toHaveLength(4);
      expect(html.split("base64,")).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      frame.remove();
    }
  });

  it("keeps identity attributes and leaves pending edits out of a flow snapshot, so previews project onto it live", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(`<html><head><style>.card { color: black; }</style>
      <style id="nudge-ui-styles" data-nudge-ui="managed">[data-cid="card-1"] { color: purple; }</style>
      <style data-nudge-ui="interaction-preview">.card { outline: 1px solid red; }</style>
    </head><body><section class="card" data-cid="card-1" data-src="src/Card.tsx:4:7" data-cprops='{"tone":"info"}' style="background: url(/bg.png)">Card</section>
      <img src="/logo.png"></body></html>`);
    doc.close();
    const fetch = vi.fn(async () => new Response("x"));
    vi.stubGlobal("fetch", fetch);
    try {
      const html = await captureHtmlIteration(frame, { inlineAssets: false, keepManagedStyles: false });
      const snapshot = new DOMParser().parseFromString(html, "text/html");
      const card = snapshot.querySelector<HTMLElement>("section")!;
      expect(card.getAttribute("data-cid")).toBe("card-1");
      expect(card.getAttribute("data-src")).toBe("src/Card.tsx:4:7");
      expect(card.getAttribute("data-cprops")).toBe('{"tone":"info"}');
      expect(html).not.toContain("purple");
      expect(html).not.toContain("outline");
      expect(html).toContain("color: black");
      expect(snapshot.querySelector("img")!.getAttribute("src")).toMatch(/\/logo\.png$/);
      expect(card.getAttribute("style")).toContain("bg.png");
      expect(html).not.toContain("data:");
      expect(fetch).not.toHaveBeenCalled();

      const view = document.createElement("iframe");
      document.body.append(view);
      const shown = view.contentDocument!;
      shown.open();
      shown.write(html);
      shown.close();
      const managed = shown.createElement("style");
      managed.id = "nudge-ui-styles";
      managed.textContent = '[data-cid="card-1"] { color: rgb(1, 2, 3); }';
      shown.head.append(managed);
      expect(view.contentWindow!.getComputedStyle(shown.querySelector("section")!).color).toBe("rgb(1, 2, 3)");
      view.remove();
    } finally {
      vi.unstubAllGlobals();
      frame.remove();
    }
  });
});
