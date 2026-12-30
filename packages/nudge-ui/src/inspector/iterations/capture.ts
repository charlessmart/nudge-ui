import { PROBE_ROOT } from "../tokens/resolution/paintedValueProbe.ts";
import type { CanvasFrame } from "../canvas/canvasFrame.ts";
import { HTML_ARTIFACT_REVISION_ATTRIBUTE } from "../../transport/artifacts.ts";
import { FRAME_SCROLLBAR_STYLE_ID } from "../canvas/frameScrollbarStyles.ts";

export interface HtmlCaptureOptions {
  /** Embeds `url()` assets as data URLs; flow snapshots keep absolute URLs for smaller files and cached assets. */
  readonly inlineAssets?: boolean;
  /** Keeps the managed preview stylesheet as plain CSS so pending edits join an unlinked frame's base; flow snapshots drop it. */
  readonly keepManagedStyles?: boolean;
  /** For a copy that is only looked at: animations are at their end, and links keep the address that can decide how they look. */
  readonly still?: boolean;
}

/** Past this, the assets that take most room are linked instead of embedded. */
const EMBED_TARGET_LENGTH = 10_000_000;

interface CapturedAsset {
  readonly value: Promise<string>;
  uses: number;
}

type CapturedAssets = Map<string, CapturedAsset>;

const STILL_CSS = `*, ::before, ::after {
  animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition: none !important;
}`;

export async function captureHtmlIteration(frame: CanvasFrame, options: HtmlCaptureOptions = {}): Promise<string> {
  const inline = options.inlineAssets !== false;
  const keepManaged = options.keepManagedStyles !== false;
  const source = frame.contentDocument;
  const view = frame.contentWindow;
  if (!source || !view?.document.documentElement) throw new Error("The frame is not ready to capture.");
  await Promise.all([
    source.fonts?.ready,
    // A lazy image that was never near the view does not load, and would keep the copy waiting for ever.
    ...[...source.images].filter((image) => image.complete || image.loading !== "lazy")
      .map((image) => image.decode?.().catch(() => undefined)),
  ]);
  const original = source.documentElement;
  const copy = original.cloneNode(true) as HTMLElement;
  copy.removeAttribute(HTML_ARTIFACT_REVISION_ATTRIBUTE);
  const sourceElements = [original, ...original.querySelectorAll("*")];
  const copiedElements = [copy, ...copy.querySelectorAll("*")];
  const assets: CapturedAssets = new Map();
  // Keyed by the copied node, so a stylesheet owner copies its resolved attributes before it is replaced.
  const inlineStyles = new Map<Element, Promise<void>>();
  for (let index = 0; index < sourceElements.length; index += 1) {
    const sourceElement = sourceElements[index]!;
    const copied = copiedElements[index]!;
    if (sourceElement.nodeType !== 1 || copied.nodeType !== 1) continue;
    // Renderer IDs belong to the source iframe's registry; the iteration's fresh registry can reuse them for different nodes.
    copied.removeAttribute("data-renderer-id");
    if (sourceElement.tagName === "INPUT" && copied.tagName === "INPUT") {
      const input = sourceElement as HTMLInputElement;
      copied.setAttribute("value", input.value);
      if (input.checked) copied.setAttribute("checked", "");
      else copied.removeAttribute("checked");
    }
    if (sourceElement.tagName === "TEXTAREA" && copied.tagName === "TEXTAREA") copied.textContent = (sourceElement as HTMLTextAreaElement).value;
    let captured: Element = copied;
    if (sourceElement.tagName === "CANVAS" && copied.tagName === "CANVAS") {
      try {
        const image = source.createElement("img");
        image.src = (sourceElement as HTMLCanvasElement).toDataURL();
        for (const attribute of [...copied.attributes]) image.setAttribute(attribute.name, attribute.value);
        copied.replaceWith(image);
        captured = image;
      } catch {}
    }
    const authored = captured.getAttribute("style");
    if (authored) {
      inlineStyles.set(captured, resolveCssUrls(authored, source.baseURI, assets, inline).then((resolved) => {
        captured.setAttribute("style", resolved);
      }));
    }
  }
  const base = source.createElement("base");
  base.href = source.querySelector("base")?.href ?? source.location.href;
  copy.querySelectorAll("base").forEach((element) => element.remove());
  (copy.querySelector("head") ?? copy).prepend(base);
  copy.querySelectorAll('script, iframe, object, embed, meta[http-equiv="refresh"], meta[http-equiv="Content-Security-Policy"], link[rel=modulepreload], link[rel=preload]').forEach((element) => element.remove());
  copy.querySelectorAll(`[data-nudge-ui-mount], #nudge-ui-root, #${FRAME_SCROLLBAR_STYLE_ID}, [data-nudge-ui="${PROBE_ROOT}"]`).forEach((element) => element.remove());
  if (options.still) {
    copy.querySelectorAll("noscript").forEach((element) => element.remove());
    const style = source.createElement("style");
    style.textContent = STILL_CSS;
    (copy.querySelector("head") ?? copy).append(style);
  } else {
    copy.querySelectorAll("a, form").forEach((element) => {
      element.removeAttribute("href");
      element.removeAttribute("action");
    });
  }
  copy.querySelectorAll("*").forEach((element) => {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
    }
  });
  const images = [...copy.querySelectorAll("img")].map(async (image) => {
    const url = image.getAttribute("src");
    if (url) image.src = await inlineAsset(url, base.href, assets, inline);
  });
  await Promise.all([
    ...inlineStyles.values(),
    ...images,
    captureStylesheets(source, copy, sourceElements, copiedElements, assets, inlineStyles, inline, keepManaged),
  ]);
  return linkLargestAssets(`<!doctype html>\n${copy.outerHTML}`, assets);
}

async function linkLargestAssets(html: string, assets: CapturedAssets): Promise<string> {
  if (html.length <= EMBED_TARGET_LENGTH) return html;
  const embedded = await Promise.all([...assets].map(async ([url, asset]) => {
    const value = await asset.value;
    return { url, value, saved: (value.length - url.length) * asset.uses };
  }));
  embedded.sort((left, right) => right.saved - left.saved);
  for (const { url, value, saved } of embedded) {
    if (html.length <= EMBED_TARGET_LENGTH || saved <= 0) break;
    html = html.replaceAll(value, () => url);
  }
  return html;
}

async function captureStylesheets(
  document: Document,
  copy: HTMLElement,
  sourceElements: Element[],
  copiedElements: Element[],
  assets: CapturedAssets,
  inlineStyles: ReadonlyMap<Element, Promise<void>>,
  inline: boolean,
  keepManaged: boolean,
): Promise<void> {
  const owned = [...document.styleSheets].map(async (sheet) => {
    const owner = sheet.ownerNode;
    // Some DOM implementations do not expose ownerNode.
    const sourceNode = owner ?? sourceElements.find((element) => "sheet" in element && element.sheet === sheet);
    const index = sourceNode ? sourceElements.indexOf(sourceNode as Element) : -1;
    const copiedNode = index >= 0 ? copiedElements[index] : undefined;
    if (!copiedNode?.parentNode) return;
    // Without managed styles, every stylesheet the inspector owns goes: its previews are projected again on load.
    if (sheet.disabled || (!keepManaged && copiedNode.nodeType === 1 && (copiedNode as Element).hasAttribute("data-nudge-ui"))) {
      copiedNode.remove();
      return;
    }
    let css: string;
    try {
      css = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
    } catch {
      if (!sheet.href) return;
      try {
        const response = await fetch(sheet.href);
        if (!response.ok) return;
        css = await response.text();
      } catch {
        // Keep the stylesheet link when CORS prevents embedding it; its URL still resolves against the original base.
        return;
      }
    }
    const style = document.createElement("style");
    const [text] = await Promise.all([
      resolveCssUrls(css, sheet.href ?? document.baseURI, assets, inline),
      inlineStyles.get(copiedNode),
    ]);
    for (const attribute of [...copiedNode.attributes]) {
      if (!["href", "rel", "integrity", "crossorigin"].includes(attribute.name)) {
        style.setAttribute(attribute.name, attribute.value);
      }
    }
    style.textContent = text;
    // Captured edits become the iteration's base; the renderer must create its own managed stylesheet for new edits.
    if (style.id === "nudge-ui-styles") {
      style.removeAttribute("id");
      style.removeAttribute("data-nudge-ui");
      style.setAttribute("data-nudge-capture-overrides", "");
    }
    copiedNode.replaceWith(style);
  });
  // Appended now, in adoption order; only their text waits on assets.
  const adopted = (document.adoptedStyleSheets ?? []).filter((sheet) => !sheet.disabled).map(async (sheet) => {
    const style = document.createElement("style");
    (copy.querySelector("head") ?? copy).append(style);
    style.textContent = await resolveCssUrls(
      [...sheet.cssRules].map((rule) => rule.cssText).join("\n"), document.baseURI, assets, inline,
    );
  });
  await Promise.all([...owned, ...adopted]);
}

async function resolveCssUrls(css: string, base: string, assets: CapturedAssets, inline: boolean): Promise<string> {
  const matches = [...css.matchAll(/url\(\s*(["']?)([^)"']+)\1\s*\)/g)];
  const values = await Promise.all(matches.map((match) => inlineAsset(match[2]!, base, assets, inline)));
  let index = 0;
  return css.replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/g, () => `url("${values[index++]}")`);
}

async function inlineAsset(path: string, base: string, assets: CapturedAssets, inline: boolean): Promise<string> {
  if (path.trim().startsWith("#")) return path;
  let url: string;
  try { url = new URL(path, base).href; }
  catch { return path; }
  if (!inline || !/^https?:/.test(url)) return url;
  const existing = assets.get(url);
  if (existing) {
    existing.uses += 1;
    return existing.value;
  }
  const value = (async () => {
    try {
      const response = await fetch(url);
      if (!response.ok || Number(response.headers.get("content-length")) > 4_000_000) return url;
      const blob = await response.blob();
      if (blob.size > 4_000_000) return url;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
    } catch { return url; }
  })();
  assets.set(url, { value, uses: 1 });
  return value;
}
