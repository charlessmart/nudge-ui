/** Document-local identity for runtime-created elements; intentionally not a file:line:column source claim. */
export const RUNTIME_UNKNOWN_SOURCE_PREFIX = "nudge-ui:unknown:";
export const RUNTIME_ELEMENT_CID_PREFIX = "nudge-ui-runtime-";
export const RUNTIME_EVIDENCE_MAX_LENGTH = 120;

/** Static pages number their elements from 1, so each page needs its own prefix to share one list of edits. */
export function pageIdentityScope(page: string): string {
  let hash = 0;
  for (const character of page) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) | 0;
  return `p${(hash >>> 0).toString(36)}-`;
}

/** Rewrites ids saved before pages had their own prefix. */
export function scopeRuntimeIds<T>(value: T, page: string): T {
  const unscoped = new RegExp(`(${RUNTIME_ELEMENT_CID_PREFIX}|${RUNTIME_UNKNOWN_SOURCE_PREFIX})(\\d+)(?![\\w-])`, "g");
  return JSON.parse(JSON.stringify(value).replace(unscoped, `$1${pageIdentityScope(page)}$2`)) as T;
}

export function boundRuntimeEvidence(value: string | null): string | null {
  return value === null ? null : value.slice(0, RUNTIME_EVIDENCE_MAX_LENGTH);
}

const DOM_PATH_MAX_LENGTH = 240;
const DOM_PATH_MAX_DEPTH = 4;
const DOM_PATH_MAX_CLASSES = 3;
export const TEST_ID_ATTRIBUTES = ["data-testid", "data-test", "data-qa", "data-cy"];

function domPathSegment(element: Element): string {
  let segment = element.localName;
  if (element.id) segment += `#${element.id}`;
  const testAttribute = TEST_ID_ATTRIBUTES.find((name) => element.hasAttribute(name));
  if (testAttribute) segment += `[${testAttribute}="${element.getAttribute(testAttribute)}"]`;
  const classes = Array.from(element.classList).slice(0, DOM_PATH_MAX_CLASSES);
  if (classes.length > 0) segment += `.${classes.join(".")}`;
  return segment;
}

export function runtimeDomPathElements(element: Element): Element[] {
  const elements: Element[] = [];
  let current: Element | null = element;
  while (current && elements.length < DOM_PATH_MAX_DEPTH && !DOCUMENT_STRUCTURE_TAGS.has(current.tagName)) {
    elements.unshift(current);
    if (current.id) break;
    current = current.parentElement;
  }
  return elements;
}

export function runtimeDomPath(element: Element): string | null {
  const segments = runtimeDomPathElements(element).map(domPathSegment);
  if (segments.length === 0) return null;
  const path = segments.join(" > ");
  return path.length > DOM_PATH_MAX_LENGTH ? `…${path.slice(-DOM_PATH_MAX_LENGTH)}` : path;
}

export function normalizeRuntimeText(value: string | null): string | null {
  if (value === null) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized ? boundRuntimeEvidence(normalized) : null;
}

export function normalizeRuntimeTag(value: string): string {
  return boundRuntimeEvidence(value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "")) ?? "";
}

/** The stand-in that Nudge draws for text that was edited to nothing. It is not an element of the page. */
export const EMPTY_TEXT_PROJECTION_ATTR = "data-empty-text";

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
/** Never pointer or structural edit targets. */
const DOCUMENT_STRUCTURE_TAGS = new Set(["HTML", "HEAD", "BODY"]);
const EXCLUDED_SUBTREE_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "NOSCRIPT",
]);

const runtimeCreatedElements = new WeakSet<Element>();
const sourceMarks = new WeakMap<Element, ElementMark>();

/** What `data-cid` and `data-src` say about an element. */
export interface ElementMark {
  readonly cid: string;
  readonly src: string;
}

/** A place in the code that was found while the page runs, as opposed to one that its build step wrote. */
export function sourceMarkOf(element: Element): ElementMark | null {
  const mark = sourceMarks.get(element);
  return mark && element.getAttribute("data-cid") === mark.cid && element.getAttribute("data-src") === mark.src ? mark : null;
}

export function writeSourceMark(element: Element, mark: ElementMark): void {
  sourceMarks.set(element, mark);
  runtimeCreatedElements.delete(element);
  element.setAttribute("data-cid", mark.cid);
  element.setAttribute("data-src", mark.src);
}

export function isRuntimeGeneratedSource(src: string | null | undefined): boolean {
  return typeof src === "string" && src.startsWith(RUNTIME_UNKNOWN_SOURCE_PREFIX);
}

export function isRuntimeCreatedElement(element: Element | null | undefined): boolean {
  return element !== null && element !== undefined && runtimeCreatedElements.has(element);
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

/** SVG roots join the identity map so an icon can be selected and inspected as one element; its paths stay part of it. */
export function isEligibleElement(element: Element): boolean {
  const svgRoot = element.namespaceURI === SVG_NAMESPACE && element.localName === "svg";
  if (!svgRoot && element.namespaceURI !== HTML_NAMESPACE) return false;
  if (DOCUMENT_STRUCTURE_TAGS.has(element.tagName) || EXCLUDED_SUBTREE_TAGS.has(element.tagName)) return false;
  if (element.id === "nudge-ui-root" || element.hasAttribute(EMPTY_TEXT_PROJECTION_ATTR)) return false;
  let current: Element | null = element.parentElement;
  while (current) {
    if (current.namespaceURI !== HTML_NAMESPACE) return false;
    if (EXCLUDED_SUBTREE_TAGS.has(current.tagName)) return false;
    if (current.id === "nudge-ui-root") return false;
    current = current.parentElement;
  }
  return true;
}

function existingAttributeValues(doc: Document, name: string): Set<string> {
  return new Set(
    Array.from(doc.querySelectorAll(`[${name}]`))
      .map((element) => element.getAttribute(name))
      .filter((value): value is string => value !== null),
  );
}

export function installStaticHtmlRuntimeIdentity(doc: Document = document, page?: string): () => void {
  const ensureIdentity = createIdentityAllocator(doc, page === undefined ? "" : pageIdentityScope(page));
  let disposed = false;

  function scanSubtree(node: Node): void {
    if (disposed) return;
    if (isElement(node)) {
      ensureIdentity(node);
      for (const descendant of Array.from(node.querySelectorAll("*"))) {
        ensureIdentity(descendant);
      }
      return;
    }
    if (node.nodeType === 11) {
      // SAFETY: nodeType 11 is DOCUMENT_FRAGMENT_NODE, so the node is a DocumentFragment by the DOM spec.
      for (const descendant of Array.from((node as DocumentFragment).querySelectorAll("*"))) {
        ensureIdentity(descendant);
      }
    }
  }

  const scanRoot = doc.body ?? doc.documentElement;
  if (scanRoot) scanSubtree(scanRoot);

  const MutationObserverConstructor = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  if (!MutationObserverConstructor || !doc.documentElement) {
    return () => {
      disposed = true;
    };
  }

  const observer = new MutationObserverConstructor((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) scanSubtree(node);
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });

  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
  };
}

const LAZY_IDENTITY_EVENTS = ["pointerover", "pointerdown", "mousedown", "click", "dblclick"] as const;
const LAZY_DESCENDANT_DEPTH = 2;

type IdentityAllocator = (element: Element) => void;

const lazyAllocators = new WeakMap<Document, IdentityAllocator>();

export function canTagRuntimeSubtree(element: Element): boolean {
  return lazyAllocators.has(element.ownerDocument);
}

export function tagRuntimeChildren(root: Element, depth = 1): void {
  const ensureIdentity = lazyAllocators.get(root.ownerDocument);
  if (!ensureIdentity) return;
  tagDescendants(ensureIdentity, root, depth);
}

function tagDescendants(ensureIdentity: IdentityAllocator, element: Element, depth: number): void {
  if (depth === 0) return;
  for (const child of Array.from(element.children)) {
    ensureIdentity(child);
    tagDescendants(ensureIdentity, child, depth - 1);
  }
}

/** Install before the inspector so its capture listeners run first. */
export function installLazyRuntimeIdentity(doc: Document = document): () => void {
  // Per-install scope keeps fresh identities distinct from saved ones, which `runtimeIdentityClaims` re-attaches by evidence.
  const ensureIdentity = createIdentityAllocator(doc, `${Math.random().toString(36).slice(2, 8)}-`);
  lazyAllocators.set(doc, ensureIdentity);

  function onPointer(event: Event): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Clicking any path of an icon targets the icon root, which is the element the app styles and animates.
    const eligible = target.namespaceURI === SVG_NAMESPACE ? target.closest("svg") : target;
    if (!eligible || !isEligibleElement(eligible)) return;
    for (let current: Element | null = eligible; current; current = current.parentElement) {
      // Ancestors of a tagged element were tagged with it.
      if (current.hasAttribute("data-cid") && current !== eligible) break;
      ensureIdentity(current);
    }
    tagDescendants(ensureIdentity, eligible, LAZY_DESCENDANT_DEPTH);
    if (eligible.parentElement) tagDescendants(ensureIdentity, eligible.parentElement, 1);
  }

  // Ahead of the page hold, which keeps pointer events from the document.
  const target = doc.defaultView ?? doc;
  for (const type of LAZY_IDENTITY_EVENTS) target.addEventListener(type, onPointer, true);
  return () => {
    for (const type of LAZY_IDENTITY_EVENTS) target.removeEventListener(type, onPointer, true);
    if (lazyAllocators.get(doc) === ensureIdentity) lazyAllocators.delete(doc);
  };
}

function createIdentityAllocator(doc: Document, scope = ""): (element: Element) => void {
  const usedCids = existingAttributeValues(doc, "data-cid");
  const usedSources = existingAttributeValues(doc, "data-src");
  let nextId = 1;

  function nextIdentity(): ElementMark {
    while (true) {
      const id = nextId++;
      const cid = `${RUNTIME_ELEMENT_CID_PREFIX}${scope}${id}`;
      const src = `${RUNTIME_UNKNOWN_SOURCE_PREFIX}${scope}${id}`;
      if (usedCids.has(cid) || usedSources.has(src)) continue;
      usedCids.add(cid);
      usedSources.add(src);
      return { cid, src };
    }
  }

  function ensureIdentity(element: Element): void {
    if (!isEligibleElement(element)) return;
    const needsCid = element.getAttribute("data-cid") === null;
    const needsSource = element.getAttribute("data-src") === null;
    if (!needsCid && !needsSource) return;

    const identity = nextIdentity();
    if (needsCid) element.setAttribute("data-cid", identity.cid);
    if (needsSource) element.setAttribute("data-src", identity.src);
    runtimeCreatedElements.add(element);
  }

  return ensureIdentity;
}
