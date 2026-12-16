import {
  NUDGE_UI_CLIENT_PATH,
  NUDGE_UI_ARTIFACTS_PATH,
  NUDGE_UI_FLOW_SNAPSHOTS_PATH,
  NUDGE_UI_DIRECT_QUERY_PARAM,
  NUDGE_UI_EDITOR_QUERY_PARAM,
  NUDGE_UI_EDITOR_QUERY_VALUE,
  NUDGE_UI_EDITOR_PATH,
  NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE,
  NUDGE_UI_MANIFEST_PATH,
  NUDGE_UI_MOUNT_ID,
  NUDGE_UI_OFF_QUERY_VALUE,
  NUDGE_UI_ON_QUERY_VALUE,
  isReservedNudgeUiRoute,
} from "./routes.ts";

const TARGET_QUERY_PARAM = "url";
const DIRECT_TAB_SESSION_KEY = "nudge-ui:direct-tab";
const FORCED_TAB_SESSION_KEY = "nudge-ui:forced-tab";

export function createNudgeUiEditorUrl(applicationHref: string): string {
  const applicationUrl = new URL(applicationHref);
  assertApplicationUrl(applicationUrl);
  const retainedSegments = applicationUrl.search.slice(1).split("&").filter((segment) => {
    const entry = new URLSearchParams(segment);
    const value = entry.get(NUDGE_UI_EDITOR_QUERY_PARAM);
    return entry.get(NUDGE_UI_DIRECT_QUERY_PARAM) !== "1"
      && value !== NUDGE_UI_OFF_QUERY_VALUE
      && value !== NUDGE_UI_ON_QUERY_VALUE
      && value !== NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE;
  });
  applicationUrl.search = retainedSegments.join("&");
  const hash = applicationUrl.hash;
  applicationUrl.hash = "";
  applicationUrl.search = `${applicationUrl.search}${applicationUrl.search ? "&" : "?"}${NUDGE_UI_EDITOR_QUERY_PARAM}=${NUDGE_UI_EDITOR_QUERY_VALUE}`;
  applicationUrl.hash = hash;
  return applicationUrl.href;
}

export function readNudgeUiEditorTarget(editorHref: string): string | null {
  const editorUrl = new URL(editorHref);
  if (editorUrl.pathname !== NUDGE_UI_EDITOR_PATH) {
    if (!hasNudgeUiEditorMarker(editorUrl)) return null;
    const retainedSegments = editorUrl.search.slice(1).split("&").filter((segment) => {
      const value = new URLSearchParams(segment).get(NUDGE_UI_EDITOR_QUERY_PARAM);
      return value !== NUDGE_UI_ON_QUERY_VALUE && value !== NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE;
    });
    editorUrl.search = retainedSegments.join("&");
    return isApplicationUrl(editorUrl) ? editorUrl.href : null;
  }
  const target = editorUrl.searchParams.get(TARGET_QUERY_PARAM);
  if (!target) return null;
  try {
    const targetUrl = new URL(target, editorUrl.origin);
    return targetUrl.origin === editorUrl.origin && isApplicationUrl(targetUrl)
      ? targetUrl.href
      : null;
  } catch {
    return null;
  }
}

type RequestHeaderValue = string | readonly string[] | undefined;

export function isNudgeUiEditorDocumentRequest(
  requestHref: string,
  method: string | undefined,
  headers: Record<string, RequestHeaderValue> | undefined,
): boolean {
  const normalizedMethod = (method ?? "GET").toUpperCase();
  if (normalizedMethod !== "GET" && normalizedMethod !== "HEAD") return false;
  const url = new URL(requestHref, "http://nudge-ui.local");
  if (url.pathname === NUDGE_UI_EDITOR_PATH) return true;
  if (!isApplicationUrl(url)) return false;
  if (!hasNudgeUiEditorMarker(url)) return false;
  const header = (name: string): string => {
    const value = headers?.[name] ?? headers?.[name.toLowerCase()];
    return typeof value === "string" ? value : value?.join(",") ?? "";
  };
  return header("sec-fetch-dest").toLowerCase() === "document"
    || header("accept").toLowerCase().includes("text/html");
}

export function createNudgeUiDirectUrl(applicationHref: string): string {
  const url = new URL(applicationHref);
  assertApplicationUrl(url);
  url.searchParams.set(NUDGE_UI_DIRECT_QUERY_PARAM, "1");
  return url.href;
}

export function readNudgeUiQuerySwitch(href: string): "off" | "on" | null {
  const url = new URL(href);
  const values = url.searchParams.getAll(NUDGE_UI_EDITOR_QUERY_PARAM);
  if (values.includes(NUDGE_UI_OFF_QUERY_VALUE) || url.searchParams.get(NUDGE_UI_DIRECT_QUERY_PARAM) === "1") {
    return "off";
  }
  return values.includes(NUDGE_UI_ON_QUERY_VALUE) || values.includes(NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE)
    ? "on"
    : null;
}

function hasNudgeUiEditorMarker(url: URL): boolean {
  const values = url.searchParams.getAll(NUDGE_UI_EDITOR_QUERY_PARAM);
  if (values.includes(NUDGE_UI_OFF_QUERY_VALUE) || url.searchParams.get(NUDGE_UI_DIRECT_QUERY_PARAM) === "1") {
    return false;
  }
  return values.includes(NUDGE_UI_ON_QUERY_VALUE) || values.includes(NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE);
}

export function isNudgeUiDirectUrl(href: string): boolean {
  return readNudgeUiQuerySwitch(href) === "off";
}

export function rememberNudgeUiTabSwitch(value: "off" | "on"): void {
  try {
    sessionStorage.setItem(value === "off" ? DIRECT_TAB_SESSION_KEY : FORCED_TAB_SESSION_KEY, "1");
    sessionStorage.removeItem(value === "off" ? FORCED_TAB_SESSION_KEY : DIRECT_TAB_SESSION_KEY);
  } catch {
    // Storage denial must not prevent the current page from honoring the switch.
  }
}

/** Leaves the plain page for the editor. `rememberTab` also keeps this tab in the editor when it later loads a plain page. */
export function openNudgeUi(options: { readonly rememberTab?: boolean } = {}): void {
  if (options.rememberTab) rememberNudgeUiTabSwitch("on");
  window.location.assign(createNudgeUiEditorUrl(window.location.href));
}

export function hasNudgeUiDirectTabIntent(): boolean {
  return readTabFlag(DIRECT_TAB_SESSION_KEY);
}

export function hasNudgeUiForcedTabIntent(): boolean {
  return readTabFlag(FORCED_TAB_SESSION_KEY);
}

function readTabFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export type NudgeUiClientEntry =
  | { readonly kind: "bootstrap" }
  | { readonly kind: "direct" }
  | { readonly kind: "redirect"; readonly href: string }
  /** An automated browser that enters the editor only when the host opts in. */
  | { readonly kind: "automated"; readonly href: string };

export interface NudgeUiClientEntryContext {
  readonly editorDocument: boolean;
  readonly canvasRenderer: boolean;
  readonly directTab?: boolean;
  readonly forcedTab?: boolean;
  /** `navigator.webdriver`: Playwright, Puppeteer, Selenium, and headless Chrome. */
  readonly automated?: boolean;
}

/** Unlinked frames and flow snapshots are captured HTML that only a Canvas frame inspects. */
export function isCapturedDocumentPath(pathname: string): boolean {
  return pathname.startsWith(`${NUDGE_UI_ARTIFACTS_PATH}/`) || pathname.startsWith(`${NUDGE_UI_FLOW_SNAPSHOTS_PATH}/`);
}

/** Resolved before any runtime manifest is fetched. */
export function resolveNudgeUiClientEntry(
  href: string,
  context: NudgeUiClientEntryContext,
): NudgeUiClientEntry {
  if (context.editorDocument || context.canvasRenderer) return { kind: "bootstrap" };
  if (isCapturedDocumentPath(new URL(href).pathname)) return { kind: "direct" };
  const urlSwitch = readNudgeUiQuerySwitch(href);
  if (urlSwitch === "off") return { kind: "direct" };
  // `?nudge-ui=on` is the editor document's own URL. A development host serves it; a plain document here means
  // the host ignored the marker, and reloading the same URL would only repeat that document.
  if (urlSwitch === "on") return { kind: "direct" };
  if (context.directTab === true) return { kind: "direct" };
  const editorHref = createNudgeUiEditorUrl(href);
  if (context.forcedTab === true) return { kind: "redirect", href: editorHref };
  if (context.automated === true) return { kind: "automated", href: editorHref };
  return { kind: "direct" };
}

function isApplicationUrl(url: URL): boolean {
  return (url.protocol === "http:" || url.protocol === "https:")
    && url.username === ""
    && url.password === ""
    && !isReservedNudgeUiRoute(url.pathname);
}

function assertApplicationUrl(url: URL): void {
  if (!isApplicationUrl(url)) {
    throw new TypeError("Nudge UI application URLs must be HTTP(S) URLs outside its reserved route namespace.");
  }
}

const EDITOR_FILL = "width:100%;height:100%;margin:0";

/**
 * The editor is served at the application's own URL. Its layout is in style attributes, not a `<style>` element:
 * Vite's dev HTML transform turns an inline stylesheet into an `html-proxy` module named after the page path, which
 * resolves to a source file when that path is also a directory with an `index.tsx`, and a JSX plugin then parses
 * the CSS as script.
 */
export function createNudgeUiEditorDocument(): string {
  return `<!doctype html>
<html lang="en" data-nudge-ui-editor style="${EDITOR_FILL}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title></title>
</head>
<body style="${EDITOR_FILL};overflow:hidden">
  <div id="${NUDGE_UI_MOUNT_ID}" style="${EDITOR_FILL}"></div>
  <script type="module" src="${NUDGE_UI_CLIENT_PATH}" data-nudge-ui-client data-nudge-ui-manifest="${NUDGE_UI_MANIFEST_PATH}"></script>
</body>
</html>`;
}
