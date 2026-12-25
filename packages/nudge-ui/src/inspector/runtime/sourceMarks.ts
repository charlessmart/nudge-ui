import { fileOf, movedPosition, sameText, type CodeChange, type CodeVersion, type FileText, type ShownCode } from "./codeVersions.ts";
import { packagePartCid } from "./packagePart.ts";
import type { FiberLookups } from "./reactFiberTree.ts";
import { createOriginReader, type ElementOrigin, type OriginReader } from "./reactOrigin.ts";
import { isClaimedIdentity } from "./runtimeIdentityClaims.ts";
import { isEligibleElement, isRuntimeGeneratedSource, sourceMarkOf, writeSourceMark, type ElementMark } from "./staticHtmlRuntimeIdentity.ts";

export interface SourceMarksOptions {
  readonly reader?: OriginReader;
  /** Until now it was unknown what these elements are called and where they come from. */
  readonly onMarked?: (elements: ReadonlySet<Element>) => void;
  /** This page shows newer code than the edits are about. The elements have their new positions when this runs, and nothing has been painted since. */
  readonly onChanged?: (files: readonly ShownCode[]) => void;
}

export interface SourceMarks {
  /** Which version of these files the page shows, for those that it shows anything of. */
  shown(paths: Iterable<string>): ShownCode[];
  /**
   * Tells the page which versions the edits are about. Whichever of the two is behind follows the other.
   * Returns whether elements got new positions, because another page has seen the code change before this one did.
   */
  meet(code: Iterable<readonly [path: string, version: CodeVersion]>): boolean;
  /** Some servers send new code in a way that a page cannot see. It gets saved in another window, though, so this is for when somebody returns. */
  lookAgain(): void;
  dispose(): void;
}

interface AppFile {
  /** What the marks of all its elements are about. */
  version: CodeVersion;
  /** What has reached the page since. */
  newer: CodeVersion | null;
}

/** How long a page may spend on marks before it paints. The other new elements follow in the background. */
const BEFORE_PAINT_MS = 8;
/** A hot update has rendered by then. */
const UPDATE_SETTLES_MS = 250;
/** How Vite, and the development servers built on webpack, name a file that replaces a loaded one. */
const HOT_UPDATE = /[?&]t=\d+|\.hot-update\.m?js/;

export function markFor({ position, component, inside }: ElementOrigin): ElementMark {
  const src = `${position.file}:${position.line}:${position.column}`;
  if (!inside) return { cid: component ?? "Anonymous", src };
  // Without the outermost element, and with a number only when there is something to count: "button:0>span:0>svg:1" becomes "span>svg:1".
  const part = inside.path.replace(/^[^:>]+:(?:0|key)(?:>|$)/, "").replace(/:(?:0|key)(?=>|$)/g, "");
  return { cid: packagePartCid({ component: inside.component, part: part || null }), src };
}

/** Where an element is in another version of its file. No element is ever on line 0, so an edit cannot mistake this one for its own. */
function srcIn(src: string, change: CodeChange): string {
  const moved = movedPosition(src, change);
  if (moved) return moved;
  const [line, column] = src.slice(fileOf(src).length + 1).split(":");
  return `${fileOf(src)}:0:${Number(line) * 1_000 + Number(column)}`;
}

function sameMark(one: ElementMark | null, other: ElementMark): boolean {
  return one !== null && one.cid === other.cid && one.src === other.src;
}

/**
 * Gives the elements of a React app in development the marks that the npm package's build step writes: the component,
 * and the exact place in the code. Everything that works with those marks then works without the package.
 */
export function installSourceMarks(
  doc: Document,
  { reader = createOriginReader(), onMarked, onChanged }: SourceMarksOptions = {},
): SourceMarks {
  const files = new Map<string, AppFile>();
  /** One text can come from several addresses. Each of those copies leads to one version. */
  const versions = new WeakMap<FileText, CodeVersion>();
  /** The version an element came from when it got its mark. */
  const markedFrom = new WeakMap<Element, CodeVersion>();
  let marked = new Set<Element>();
  let refreshing = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function canMark(element: Element): boolean {
    const src = element.getAttribute("data-src");
    const cid = element.getAttribute("data-cid");
    // What the build step wrote stays, and so does an id that an edit looks for.
    const free = (cid === null && src === null) || sourceMarkOf(element) !== null
      || (isRuntimeGeneratedSource(src) && !isClaimedIdentity(doc, cid));
    return free && element.isConnected && isEligibleElement(element);
  }

  function markedElements(): Element[] {
    return Array.from(doc.querySelectorAll("[data-src]")).filter(sourceMarkOf);
  }

  function versionOf({ position: { file: path }, lines }: ElementOrigin): CodeVersion | null {
    if (!lines) return null;
    const file = files.get(path);
    const newest = file && (file.newer ?? file.version);
    const known = versions.get(lines);
    const version = newest && (known === newest || sameText(newest.text, lines)) ? newest
      : known ?? { text: lines, since: Math.max(Date.now(), (newest?.since ?? 0) + 1) };
    versions.set(lines, version);
    if (!file) files.set(path, { version, newer: null });
    else if (version.since > newest!.since) {
      file.newer = version;
      refreshSoon(0);
    }
    return version;
  }

  /** All marks of a file are about the same version of it, also while the page still has or already has elements from another. */
  function markNow(origin: ElementOrigin, version: CodeVersion | null): ElementMark {
    const mark = markFor(origin);
    const current = files.get(origin.position.file)?.version;
    return !version || !current || version === current ? mark : { ...mark, src: srcIn(mark.src, { before: version.text, after: current.text }) };
  }

  function write(element: Element, mark: ElementMark): void {
    writeSourceMark(element, mark);
    if (marked.size === 0) queueMicrotask(() => {
      const elements = marked;
      marked = new Set();
      if (!disposed) onMarked?.(elements);
    });
    marked.add(element);
  }

  function mark(element: Element, origin: ElementOrigin | null): void {
    if (!origin || disposed || !canMark(element)) return;
    const version = versionOf(origin);
    const before = sourceMarkOf(element);
    const next = markNow(origin, version);
    const isCurrent = version !== null && version === files.get(origin.position.file)?.version;
    if (version && (isCurrent || !before)) markedFrom.set(element, version);
    if (sameMark(before, next)) return;
    // With the same code as before, the app reused the element for something else. Otherwise the rest of the page has to tell.
    if (isCurrent || !before || !version) write(element, next);
    else refreshSoon(0);
  }

  function visit(elements: Iterable<Element>): void {
    const known: FiberLookups = new Map();
    const until = performance.now() + BEFORE_PAINT_MS;
    for (const element of elements) {
      if (!canMark(element)) continue;
      const origin = performance.now() < until ? reader.peek(element, known) : undefined;
      if (origin === undefined) void reader.resolve(element).then((found) => mark(element, found));
      else mark(element, origin);
    }
  }

  function refreshSoon(delay: number): void {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refresh(), delay);
  }

  /** Looks at every marked element again. They outlive most changes of the code, so they show where its lines went. */
  async function refresh(): Promise<void> {
    if (refreshing) {
      refreshSoon(UPDATE_SETTLES_MS);
      return;
    }
    refreshing = true;
    const asked = new Map(await Promise.all(markedElements().map(async (element) => [element, await reader.resolve(element)] as const)));
    refreshing = false;
    if (disposed) return;

    const known: FiberLookups = new Map();
    const origins = new Map(markedElements().map((element) => [element, asked.get(element) ?? reader.peek(element, known) ?? null]));
    const seen = whereElementsWent(origins);
    const changes: ShownCode[] = [];
    for (const [path, file] of files) {
      if (!file.newer) continue;
      changes.push({ path, version: file.newer, replaced: { text: file.version.text, seen: [...seen].filter(([from]) => fileOf(from) === path) } });
      file.version = file.newer;
      file.newer = null;
    }

    const changed = new Map(changes.map(({ path, version, replaced }) => [path, { before: replaced!.text, after: version.text }]));
    for (const [element, origin] of origins) {
      const before = sourceMarkOf(element)!;
      const version = origin && versionOf(origin);
      const change = changed.get(fileOf(before.src));
      const next = origin ? markNow(origin, version) : change ? { ...before, src: srcIn(before.src, change) } : before;
      if (version) markedFrom.set(element, version);
      if (!sameMark(before, next)) write(element, next);
    }
    if (changes.length > 0) onChanged?.(changes);
  }

  /** What the elements that were there before and after a change of the code say about it. */
  function whereElementsWent(origins: ReadonlyMap<Element, ElementOrigin | null>): Map<string, string> {
    /** Null for a position whose elements went to different places. */
    const destinations = new Map<string, string | null>();
    for (const [element, origin] of origins) {
      const before = sourceMarkOf(element)!;
      const file = files.get(fileOf(before.src));
      const version = origin && versionOf(origin);
      if (!origin || !file?.newer || version !== file.newer || markedFrom.get(element) !== file.version) continue;
      const { cid, src } = markFor(origin);
      if (cid !== before.cid || fileOf(src) !== fileOf(before.src)) continue;
      const other = destinations.get(before.src);
      destinations.set(before.src, other === undefined || other === src ? src : null);
    }
    return new Map([...destinations].flatMap(([from, to]) => to === null ? [] : [[from, to] as const]));
  }

  function meet(code: Iterable<readonly [path: string, version: CodeVersion]>): boolean {
    if (disposed) return false;
    const behind: ShownCode[] = [];
    const ahead = new Map<string, CodeChange>();
    for (const [path, version] of code) {
      const file = files.get(path);
      if (!file) files.set(path, { version, newer: null });
      else if (sameText(file.version.text, version.text)) continue;
      else if (version.since < file.version.since) behind.push({ path, version: file.version, replaced: { text: version.text, seen: [] } });
      else {
        ahead.set(path, { before: file.version.text, after: version.text });
        const own = file.newer && sameText(file.newer.text, version.text) ? file.newer : version;
        files.set(path, { version: own, newer: file.newer && file.newer.since > own.since ? file.newer : null });
      }
    }
    if (ahead.size > 0) {
      for (const element of markedElements()) {
        const before = sourceMarkOf(element)!;
        const change = ahead.get(fileOf(before.src));
        const src = change ? srcIn(before.src, change) : before.src;
        if (src !== before.src) write(element, { ...before, src });
      }
    }
    if (behind.length > 0) onChanged?.(behind);
    return ahead.size > 0;
  }

  const observer = new MutationObserver((records) => {
    const elements = new Set<Element>();
    for (const { type, target, addedNodes } of records) {
      // SAFETY: only elements have attributes, and node type 1 is an element.
      if (type === "attributes") elements.add(target as Element);
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        elements.add(node as Element);
        for (const descendant of (node as Element).querySelectorAll("*")) elements.add(descendant);
      }
    }
    visit(elements);
  });
  // React reuses an element for other JSX of the same kind, and that nearly always changes its class.
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  const updates = typeof PerformanceObserver === "undefined" ? null : new PerformanceObserver((entries) => {
    if (entries.getEntries().some(({ name }) => HOT_UPDATE.test(name))) refreshSoon(UPDATE_SETTLES_MS);
  });
  updates?.observe({ type: "resource" });
  const unwatch = reader.watch?.(visit);
  for (const element of doc.body?.querySelectorAll("*") ?? []) {
    if (canMark(element)) void reader.resolve(element).then((origin) => mark(element, origin));
  }

  return {
    shown: (paths) => [...paths].flatMap((path) => {
      const file = files.get(path);
      return file ? [{ path, version: file.version }] : [];
    }),
    meet,
    lookAgain: () => refreshSoon(0),
    dispose() {
      disposed = true;
      clearTimeout(refreshTimer);
      observer.disconnect();
      updates?.disconnect();
      unwatch?.();
    },
  };
}
