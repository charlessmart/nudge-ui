import { bootstrapNudgeUi, configureNudgeUiRuntime } from "./index.ts";
import {
  parseNudgeUiClientManifest,
  type NudgeUiClientManifest,
  type NudgeUiRuntimeConfig,
} from "./clientManifest.ts";
import { captureReactRenderers } from "./componentSemantics/react/rendererCaptureScript.ts";
import { createPackageOriginReader } from "./runtime/packageOrigin.ts";
import { installSourceMarks } from "./runtime/sourceMarks.ts";
import { installLazyRuntimeIdentity, installStaticHtmlRuntimeIdentity } from "./runtime/staticHtmlRuntimeIdentity.ts";
import { reconcileRuntimeWithDocumentStylesheets } from "./runtime/documentStylesheetOrder.ts";
import { pageRoute } from "./drafts/model.ts";
import { mountClosedNudge } from "./shell/closedNudge.tsx";
import { isCanvasRenderer } from "./canvas/roleDetection.ts";
import {
  hasNudgeUiDirectTabIntent,
  hasNudgeUiForcedTabIntent,
  isCapturedDocumentPath,
  readNudgeUiQuerySwitch,
  rememberNudgeUiTabSwitch,
  resolveNudgeUiClientEntry,
} from "../transport/editor.ts";
import { getActiveCanvasDocument } from "./canvas/activeCanvasDocument.ts";
import { NUDGE_UI_ARTIFACTS_PATH } from "../transport/routes.ts";
export { resolveNudgeUiClientEntry } from "../transport/editor.ts";

const DEFAULT_MANIFEST_PATH = "/__nudge_ui__/manifest";
const MOUNT_ID = "nudge-ui-root";
const identityPreparedDocuments = new WeakSet<Document>();

export async function bootstrapNudgeUiClient(): Promise<void> {
  const script = document.querySelector<HTMLScriptElement>(
    "script[data-nudge-ui-client]",
  );
  const editorDocument = document.documentElement.hasAttribute("data-nudge-ui-editor");
  const canvasRenderer = isCanvasRenderer();
  if (canvasRenderer) captureReactRenderers();
  const urlSwitch = readNudgeUiQuerySwitch(window.location.href);
  // Only the editor document proves the host honored `?nudge-ui=on`; a plain document must not remember it.
  if (urlSwitch === "off" || (urlSwitch === "on" && editorDocument)) rememberNudgeUiTabSwitch(urlSwitch);
  const entry = resolveNudgeUiClientEntry(window.location.href, {
    editorDocument,
    canvasRenderer,
    directTab: hasNudgeUiDirectTabIntent(),
    forcedTab: hasNudgeUiForcedTabIntent(),
    automated: navigator.webdriver === true,
  });
  const manifestUrl = script?.dataset.nudgeUiManifest ?? DEFAULT_MANIFEST_PATH;
  if (entry.kind === "direct") {
    // A direct page keeps one Nudge button. Artifact captures render inside a Canvas frame and must stay untouched.
    if (!isCapturedDocumentPath(window.location.pathname)) mountClosedNudge();
    return;
  }
  if (entry.kind === "automated") {
    if ((await fetchManifest(manifestUrl)).inspectAutomatedBrowsers === true) {
      window.location.replace(entry.href);
      return;
    }
    // Automated browsers start on the plain app too; the floating button and ?nudge-ui=on still open the editor.
    if (!isCapturedDocumentPath(window.location.pathname)) mountClosedNudge();
    console.info(
      "[nudge-ui] Automated browser detected; the inspector is off. "
        + "Use the Nudge button, add ?nudge-ui=on to the URL, or start the dev server with NUDGE_UI=1.",
    );
    return;
  }
  if (entry.kind === "redirect") {
    window.location.replace(entry.href);
    return;
  }
  const payload = await fetchManifest(manifestUrl);
  if (editorDocument && !canvasRenderer) {
    console.info(
      "[nudge-ui] Editor active. For the plain app, add ?nudge-ui=off to the URL "
        + "or start the dev server with NUDGE_UI=0.",
    );
  }

  const runtimeDocument = editorDocument ? findEditorPreviewDocument : () => document;
  if (canvasRenderer && payload.document?.runtimeIdentity !== "static-html") {
    installLazyRuntimeIdentity(document);
    installSourceMarks(document, { reader: createPackageOriginReader() });
  }
  configureNudgeUiRuntime(prepareRuntime(payload, runtimeDocument()));
  bootstrapNudgeUi(createMountElement());
  subscribeToManifestReloads(payload, manifestUrl, runtimeDocument);
}

async function fetchManifest(manifestUrl: string) {
  const response = await fetch(manifestUrl, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Nudge UI manifest request failed with HTTP ${response.status}.`);
  }
  const manifest = parseNudgeUiClientManifest(await response.json());
  if (!manifest) {
    throw new Error("Nudge UI manifest did not contain a valid runtime configuration.");
  }
  return manifest;
}

/** Subscribes to manifest revisions without retrying a failed revision in a loop. */
export function subscribeToManifestReloads(
  manifest: NudgeUiClientManifest,
  manifestUrl: string,
  runtimeDocument: () => Document | null = () => document,
): void {
  if (!manifest.reload || typeof EventSource === "undefined") return;
  const { endpoint, strategy } = manifest.reload;
  // HTTP/1.1 allows six connections per origin, shared by every tab. So only a top document that is on screen holds
  // the stream, and it relays revisions to its frames. A new stream starts with the current revision.
  const relay = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(`nudge-ui:reload:${endpoint}`);
  let source: EventSource | null = null;
  let seenRevision = manifest.revision;
  let latestObserved = seenRevision;
  let failedRevision = -1;
  let refreshInFlight = false;

  const reconcile = async (): Promise<void> => {
    if (refreshInFlight || latestObserved <= Math.max(seenRevision, failedRevision)) return;
    const requestedRevision = latestObserved;
    refreshInFlight = true;
    try {
      const refreshed = await fetchManifest(manifestUrl);
      configureNudgeUiRuntime(prepareRuntime(refreshed, runtimeDocument()));
      seenRevision = Math.max(seenRevision, refreshed.revision);
      if (refreshed.revision < requestedRevision) {
        failedRevision = Math.max(failedRevision, requestedRevision);
      }
    } catch (error) {
      failedRevision = Math.max(failedRevision, requestedRevision);
      console.warn("[nudge-ui] runtime manifest refresh failed:", error);
    } finally {
      refreshInFlight = false;
      if (latestObserved > Math.max(seenRevision, failedRevision)) void reconcile();
    }
  };

  const handleRevision = (event: Event): void => {
    const revision = parseReloadRevision(event);
    if (revision === null) return;
    latestObserved = Math.max(latestObserved, revision);
    if (strategy === "reload-document") {
      if (revision <= seenRevision) return;
      source?.close();
      relay?.close();
      window.location.reload();
      return;
    }
    void reconcile();
  };
  if (relay && isCanvasRenderer()) {
    relay.addEventListener("message", handleRevision);
    return;
  }
  const connect = (): void => {
    source?.close();
    source = null;
    if (document.visibilityState === "hidden") return;
    source = new EventSource(endpoint);
    source.addEventListener("message", (event) => {
      relay?.postMessage(event.data);
      handleRevision(event);
    });
  };
  document.addEventListener("visibilitychange", connect);
  connect();
}

function prepareRuntime(
  manifest: NudgeUiClientManifest,
  runtimeDocument: Document | null,
): NudgeUiRuntimeConfig {
  if (runtimeDocument?.location.pathname.startsWith(`${NUDGE_UI_ARTIFACTS_PATH}/`)) {
    if (!identityPreparedDocuments.has(runtimeDocument)) {
      // Older captures can contain IDs from another renderer's node registry.
      for (const element of runtimeDocument.querySelectorAll("[data-renderer-id]")) {
        element.removeAttribute("data-renderer-id");
      }
      installStaticHtmlRuntimeIdentity(runtimeDocument);
      identityPreparedDocuments.add(runtimeDocument);
    }
    return {
      ...manifest.runtime,
      framework: "HTML",
      capabilities: { ...manifest.runtime.capabilities, componentSemantics: false },
      // The editor lists the components of the project whatever is open in it.
      ...(runtimeDocument === document ? { componentContracts: [] } : {}),
    };
  }
  if (runtimeDocument && manifest.document?.runtimeIdentity === "static-html"
    && !identityPreparedDocuments.has(runtimeDocument)) {
    installStaticHtmlRuntimeIdentity(runtimeDocument, pageRoute(runtimeDocument.location.href));
    identityPreparedDocuments.add(runtimeDocument);
  }
  return runtimeDocument && manifest.document?.stylesheetOrder === "browser"
    ? reconcileRuntimeWithDocumentStylesheets(manifest.runtime, runtimeDocument)
    : manifest.runtime;
}

function findEditorPreviewDocument(): Document | null {
  return getActiveCanvasDocument();
}

function parseReloadRevision(event: Event): number | null {
  if (!(event instanceof MessageEvent) || typeof event.data !== "string") return null;
  try {
    const payload: unknown = JSON.parse(event.data);
    if (typeof payload !== "object" || payload === null || !("revision" in payload)) return null;
    const revision = payload.revision;
    return typeof revision === "number" && Number.isInteger(revision) && revision >= 0
      ? revision
      : null;
  } catch {
    return null;
  }
}

function createMountElement(): HTMLElement {
  const existing = document.getElementById(MOUNT_ID);
  if (existing !== null && existing.isConnected) return existing;
  const mount = existing ?? document.createElement("div");
  mount.id = MOUNT_ID;
  document.body.append(mount);
  return mount;
}

if (typeof document !== "undefined" && document.querySelector("script[data-nudge-ui-client]")) {
  void bootstrapNudgeUiClient().catch((error) => {
    console.error("Nudge UI client failed to start.", error);
  });
}
