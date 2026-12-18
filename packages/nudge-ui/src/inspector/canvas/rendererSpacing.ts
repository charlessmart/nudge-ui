import { NUDGE_UI_MOUNT_ID } from "../../transport/routes.ts";

export const SPACING_LAYER_ID = "nudge-ui-debug-spacing";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const MARGIN_FILL = "rgb(239 68 68 / 14%)";
const PADDING_FILL = "rgb(59 130 246 / 14%)";
const GAP_FILL = "rgb(236 72 153 / 14%)";
const MAX_SPACING_ELEMENTS = 2000;
const COLLECT_INTERVAL_MS = 500;
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD", "NOSCRIPT", "TEMPLATE", "BR"]);

export interface BoxSides {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface SpacingRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface SpacingSides {
  readonly margin: BoxSides;
  readonly padding: BoxSides;
  readonly border: BoxSides;
}

export interface ContainerGaps {
  readonly column: number;
  readonly row: number;
}

export interface SpacingPaths {
  readonly margin: string;
  readonly padding: string;
  readonly gap: string;
}

function rectPath(rect: SpacingRect): string {
  if (rect.right <= rect.left || rect.bottom <= rect.top) return "";
  return `M${rect.left} ${rect.top}H${rect.right}V${rect.bottom}H${rect.left}Z`;
}

function ringPath(outer: SpacingRect, inner: SpacingRect): string {
  const same = outer.left === inner.left && outer.top === inner.top && outer.right === inner.right && outer.bottom === inner.bottom;
  return same ? "" : `${rectPath(outer)}${rectPath(inner)}`;
}

function insetRect(rect: SpacingRect, sides: BoxSides): SpacingRect {
  return {
    left: rect.left + sides.left,
    top: rect.top + sides.top,
    right: rect.right - sides.right,
    bottom: rect.bottom - sides.bottom,
  };
}

function outsetSides(sides: BoxSides): BoxSides {
  return {
    top: -Math.max(0, sides.top),
    right: -Math.max(0, sides.right),
    bottom: -Math.max(0, sides.bottom),
    left: -Math.max(0, sides.left),
  };
}

export function spacingPaths(rect: SpacingRect, sides: SpacingSides): Pick<SpacingPaths, "margin" | "padding"> {
  const borderInner = insetRect(rect, sides.border);
  return {
    margin: ringPath(insetRect(rect, outsetSides(sides.margin)), rect),
    padding: ringPath(borderInner, insetRect(borderInner, sides.padding)),
  };
}

export function gapBetween(first: SpacingRect, second: SpacingRect, gaps: ContainerGaps): SpacingRect | null {
  const top = Math.max(first.top, second.top);
  const bottom = Math.min(first.bottom, second.bottom);
  const left = Math.max(first.left, second.left);
  const right = Math.min(first.right, second.right);
  if (gaps.column > 0 && bottom > top) {
    const [before, after] = first.right <= second.left ? [first, second] : [second, first];
    if (before.right <= after.left) return { left: before.right, top, right: after.left, bottom };
  }
  if (gaps.row > 0 && right > left) {
    const [above, below] = first.bottom <= second.top ? [first, second] : [second, first];
    if (above.bottom <= below.top) return { left, top: above.bottom, right, bottom: below.top };
  }
  return null;
}

export function gapPath(items: readonly SpacingRect[], gaps: ContainerGaps): string {
  let path = "";
  for (let index = 1; index < items.length; index += 1) {
    const gap = gapBetween(items[index - 1]!, items[index]!, gaps);
    if (gap) path += rectPath(gap);
  }
  return path;
}

function offsetRect(rect: SpacingRect, origin: { readonly left: number; readonly top: number }): SpacingRect {
  return { left: rect.left - origin.left, top: rect.top - origin.top, right: rect.right - origin.left, bottom: rect.bottom - origin.top };
}


interface BoxSpacing {
  readonly sides: SpacingSides;
  readonly gaps: ContainerGaps | null;
  readonly items: readonly Element[];
}

function readSides(style: CSSStyleDeclaration, name: (side: keyof BoxSides) => string): BoxSides {
  const edge = (side: keyof BoxSides): number => Number.parseFloat(style.getPropertyValue(name(side))) || 0;
  return { top: edge("top"), right: edge("right"), bottom: edge("bottom"), left: edge("left") };
}

function readGaps(style: CSSStyleDeclaration): ContainerGaps | null {
  if (!/flex|grid/.test(style.display)) return null;
  const column = Number.parseFloat(style.columnGap) || 0;
  const row = Number.parseFloat(style.rowGap) || 0;
  return column > 0 || row > 0 ? { column, row } : null;
}

function readSpacing(view: Window, element: Element, style: CSSStyleDeclaration): BoxSpacing {
  const gaps = readGaps(style);
  return {
    sides: {
      margin: readSides(style, (side) => `margin-${side}`),
      padding: readSides(style, (side) => `padding-${side}`),
      border: readSides(style, (side) => `border-${side}-width`),
    },
    gaps,
    items: gaps
      ? Array.from(element.children).filter((child) => !/^(absolute|fixed)$/.test(view.getComputedStyle(child).position))
      : [],
  };
}

function isDrawable(style: CSSStyleDeclaration): boolean {
  return style.display !== "none" && style.display !== "contents" && style.visibility !== "hidden";
}

function rectOf(element: Element): SpacingRect | null {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function boxPaths(rect: SpacingRect, spacing: BoxSpacing, measure: (element: Element) => SpacingRect | null): SpacingPaths {
  const { margin, padding } = spacingPaths(rect, spacing.sides);
  if (!spacing.gaps || spacing.items.length < 2) return { margin, padding, gap: "" };
  const items = spacing.items.map(measure).filter((item): item is SpacingRect => item !== null);
  return { margin, padding, gap: gapPath(items, spacing.gaps) };
}


function createSvgNode<K extends "path" | "svg">(document: Document, tag: K, attributes: Record<string, string>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

interface PathSet {
  readonly margin: SVGPathElement;
  readonly padding: SVGPathElement;
  readonly gap: SVGPathElement;
}

function createPathSet(document: Document, parent: SVGSVGElement): PathSet {
  const path = (fill: string): SVGPathElement => createSvgNode(document, "path", { fill, "fill-rule": "evenodd" });
  const set = { margin: path(MARGIN_FILL), padding: path(PADDING_FILL), gap: path(GAP_FILL) };
  parent.append(set.margin, set.padding, set.gap);
  return set;
}

function drawPaths(set: PathSet, paths: SpacingPaths | null): void {
  for (const kind of ["margin", "padding", "gap"] as const) {
    const data = paths?.[kind] ?? "";
    if (set[kind].getAttribute("d") !== data) set[kind].setAttribute("d", data);
  }
}

function setStyle(element: ElementCSSInlineStyle, property: "left" | "top" | "transform", value: string): void {
  if (element.style[property] !== value) element.style[property] = value;
}

interface SpacingEntry {
  element: Element | null;
  spacing: BoxSpacing | null;
  readonly paths: PathSet;
}

export interface SpacingExplosion {
  readonly root: Element;
  readonly layers: readonly { readonly element: Element; readonly depth: number }[];
}

interface ExplosionSnapshot {
  readonly root: Element;
  readonly width: number;
  readonly height: number;
  readonly leadLayer: Element | null;
  readonly planes: ReadonlyMap<number, SpacingPaths>;
}

interface ExplosionPlanes {
  readonly snapshot: ExplosionSnapshot;
  readonly stage: HTMLDivElement;
  readonly planes: readonly { readonly depth: number; readonly svg: SVGSVGElement }[];
}

export interface RendererSpacingView {
  apply(on: boolean): void;
  explode(explosion: SpacingExplosion | null): void;
  dispose(): void;
}

export function createRendererSpacingView(document: Document = globalThis.document): RendererSpacingView {
  const view = document.defaultView;
  let running = false;
  let layer: HTMLDivElement | null = null;
  let pageSvg: SVGSVGElement | null = null;
  let entries: SpacingEntry[] = [];
  let snapshot: ExplosionSnapshot | null = null;
  let explosionPlanes: ExplosionPlanes | null = null;
  let frame: number | undefined;
  let collectTimer: ReturnType<typeof setInterval> | undefined;

  function ensureLayer(): SVGSVGElement {
    if (layer?.isConnected && pageSvg) return pageSvg;
    layer = document.createElement("div");
    layer.id = SPACING_LAYER_ID;
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = "position:fixed;inset:0;overflow:visible;pointer-events:none;z-index:2147483646;";
    pageSvg = createSvgNode(document, "svg", { style: "position:absolute;inset:0;width:100%;height:100%;overflow:visible;" });
    layer.append(pageSvg);
    (document.body ?? document.documentElement).append(layer);
    return pageSvg;
  }

  function isOwnElement(element: Element, mount: Element | null): boolean {
    return element.namespaceURI !== XHTML_NAMESPACE
      || SKIPPED_TAGS.has(element.tagName)
      || element === layer
      || Boolean(layer?.contains(element))
      || Boolean(mount?.contains(element));
  }

  function collect(): void {
    if (!view) return;
    const svg = ensureLayer();
    const mount = document.getElementById(NUDGE_UI_MOUNT_ID);
    let count = 0;
    for (const element of document.body?.querySelectorAll("*") ?? []) {
      if (count >= MAX_SPACING_ELEMENTS) break;
      if (isOwnElement(element, mount)) continue;
      const style = view.getComputedStyle(element);
      if (!isDrawable(style)) continue;
      const entry = entries[count] ?? (entries[count] = { element: null, spacing: null, paths: createPathSet(document, svg) });
      entry.element = element;
      entry.spacing = readSpacing(view, element, style);
      count += 1;
    }
    for (const entry of entries.slice(count)) {
      entry.element = null;
      entry.spacing = null;
    }
  }

  function pagePaths(entry: SpacingEntry, viewportWidth: number, viewportHeight: number): SpacingPaths | null {
    const { element, spacing } = entry;
    if (!element?.isConnected || !spacing || snapshot?.root.contains(element)) return null;
    const rect = rectOf(element);
    if (!rect || rect.right <= 0 || rect.bottom <= 0 || rect.left >= viewportWidth || rect.top >= viewportHeight) return null;
    return boxPaths(rect, spacing, rectOf);
  }


  function measureExplosion(explosion: SpacingExplosion): ExplosionSnapshot | null {
    if (!view) return null;
    const rootRect = explosion.root.getBoundingClientRect();
    const local = (element: Element): SpacingRect | null => {
      const rect = rectOf(element);
      return rect && offsetRect(rect, rootRect);
    };
    const planes = new Map<number, SpacingPaths>();
    for (const { element, depth } of explosion.layers) {
      const style = view.getComputedStyle(element);
      const rect = isDrawable(style) ? local(element) : null;
      if (!rect) continue;
      const paths = boxPaths(rect, readSpacing(view, element, style), local);
      const plane = planes.get(depth);
      planes.set(depth, plane
        ? { margin: plane.margin + paths.margin, padding: plane.padding + paths.padding, gap: plane.gap + paths.gap }
        : paths);
    }
    return {
      root: explosion.root,
      width: rootRect.width,
      height: rootRect.height,
      leadLayer: explosion.layers.find((layer) => layer.depth > 0)?.element ?? null,
      planes,
    };
  }

  function buildExplosionPlanes(from: ExplosionSnapshot): ExplosionPlanes {
    const stage = document.createElement("div");
    stage.style.cssText = `position:absolute;width:${from.width}px;height:${from.height}px;transform-origin:50% 50%;transform-style:preserve-3d;`;
    const planes = Array.from(from.planes, ([depth, paths]) => {
      const svg = createSvgNode(document, "svg", { style: "position:absolute;inset:0;width:100%;height:100%;overflow:visible;" });
      drawPaths(createPathSet(document, svg), paths);
      stage.append(svg);
      return { depth, svg };
    });
    ensureLayer();
    layer?.append(stage);
    return { snapshot: from, stage, planes };
  }

  function clearExplosionPlanes(): void {
    explosionPlanes?.stage.remove();
    explosionPlanes = null;
  }

  function followExplosion(): void {
    if (!view || !explosionPlanes) return;
    const { snapshot: exploded, stage, planes } = explosionPlanes;
    const rect = exploded.root.getBoundingClientRect();
    setStyle(stage, "left", `${(rect.left + rect.right - exploded.width) / 2}px`);
    setStyle(stage, "top", `${(rect.top + rect.bottom - exploded.height) / 2}px`);
    setStyle(stage, "transform", view.getComputedStyle(exploded.root).transform);
    const leadTranslate = exploded.leadLayer ? view.getComputedStyle(exploded.leadLayer).translate : "";
    const layerGap = Number.parseFloat(leadTranslate.split(" ")[2] ?? "") || 0;
    for (const { depth, svg } of planes) setStyle(svg, "transform", `translateZ(${depth * layerGap}px)`);
  }


  function tick(): void {
    const width = view?.innerWidth ?? 0;
    const height = view?.innerHeight ?? 0;
    for (const entry of entries) drawPaths(entry.paths, pagePaths(entry, width, height));
    followExplosion();
    frame = view?.requestAnimationFrame(tick);
  }

  function start(): void {
    collect();
    if (snapshot) explosionPlanes = buildExplosionPlanes(snapshot);
    collectTimer = setInterval(collect, COLLECT_INTERVAL_MS);
    frame = view?.requestAnimationFrame(tick);
  }

  function stop(): void {
    clearInterval(collectTimer);
    collectTimer = undefined;
    if (frame !== undefined) view?.cancelAnimationFrame(frame);
    frame = undefined;
    explosionPlanes = null;
    layer?.remove();
    layer = null;
    pageSvg = null;
    entries = [];
  }

  return {
    apply(on) {
      if (on === running) return;
      running = on;
      if (on) start();
      else stop();
    },
    explode(explosion) {
      snapshot = explosion ? measureExplosion(explosion) : null;
      clearExplosionPlanes();
      if (running && snapshot) explosionPlanes = buildExplosionPlanes(snapshot);
    },
    dispose() {
      running = false;
      snapshot = null;
      stop();
    },
  };
}
