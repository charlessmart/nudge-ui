/** Cross-origin sheet rules are hidden from page scripts, so fetch and parse a constructed copy. */

export type StylesheetText = { readonly text: string } | { readonly error: string };

interface FetchedStylesheet {
  readonly text: Promise<StylesheetText>;
  /** Parsed copy once fetched; never adopted, so it cannot style the page. */
  copy: CSSStyleSheet | null;
}

const fetchedSheets = new WeakMap<CSSStyleSheet, FetchedStylesheet>();
const copyListeners = new WeakMap<Document, Set<() => void>>();

function hidesRules(sheet: CSSStyleSheet): boolean {
  try {
    void sheet.cssRules;
    return false;
  } catch {
    return true;
  }
}

async function fetchText(view: Window, href: string): Promise<StylesheetText> {
  try {
    const response = await view.fetch(href, { mode: "cors", credentials: "omit" });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    return { text: await response.text() };
  } catch {
    return { error: "cross-origin stylesheet without CORS access" };
  }
}

function parseCopy(view: Window & typeof globalThis, href: string, text: string): CSSStyleSheet | null {
  try {
    const copy = new view.CSSStyleSheet({ baseURL: href });
    // Constructed sheets skip `@import`; an imported cross-origin sheet stays hidden, as it would without the copy.
    copy.replaceSync(text);
    return copy;
  } catch {
    return null;
  }
}

function fetchSheet(sheet: CSSStyleSheet, doc: Document): FetchedStylesheet | null {
  const existing = fetchedSheets.get(sheet);
  if (existing) return existing;
  const view = doc.defaultView;
  const href = sheet.href;
  if (!view || !href) return null;
  const entry: FetchedStylesheet = { text: fetchText(view, href), copy: null };
  fetchedSheets.set(sheet, entry);
  void entry.text.then((result) => {
    if (!("text" in result)) return;
    entry.copy = parseCopy(view, href, result.text);
    if (entry.copy) copyListeners.get(doc)?.forEach((listener) => listener());
  });
  return entry;
}

/** Readable sheet or its fetched copy; null while loading or when CORS is refused. */
export function readableStylesheet(sheet: CSSStyleSheet, doc: Document): CSSStyleSheet | null {
  if (!hidesRules(sheet)) return sheet;
  return fetchSheet(sheet, doc)?.copy ?? null;
}

export function stylesheetText(sheet: CSSStyleSheet, doc: Document): Promise<StylesheetText> {
  return fetchSheet(sheet, doc)?.text ?? Promise.resolve({ error: "stylesheet rules are not readable" });
}

export function subscribeStylesheetCopies(doc: Document, listener: () => void): () => void {
  let listeners = copyListeners.get(doc);
  if (!listeners) {
    listeners = new Set();
    copyListeners.set(doc, listeners);
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}
