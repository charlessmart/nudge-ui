import { isNudgeUiDirectUrl, openNudgeUi, readNudgeUiEditorTarget } from "../transport/editor.ts";
import { isCanvasRenderer } from "./canvas/roleDetection.ts";

const OPEN_PANEL_SESSION_KEY = "nudge-ui:demo-open-panel";

function isEditorDocument(): boolean {
  const href = window.location.href;
  return !isNudgeUiDirectUrl(href) && readNudgeUiEditorTarget(href) !== null;
}

export function openDemoEditor(navigate: () => void = openNudgeUi): void {
  if (isCanvasRenderer() || isEditorDocument()) return;
  try {
    sessionStorage.setItem(OPEN_PANEL_SESSION_KEY, "1");
  } catch {
  }
  navigate();
}

export function consumeDemoOpenPanelIntent(): boolean {
  try {
    const requested = sessionStorage.getItem(OPEN_PANEL_SESSION_KEY) === "1";
    sessionStorage.removeItem(OPEN_PANEL_SESSION_KEY);
    return requested;
  } catch {
    return false;
  }
}

export function markDocumentNoindex(): void {
  if (document.querySelector('meta[name="robots"]')) return;
  const meta = document.createElement("meta");
  meta.name = "robots";
  meta.content = "noindex";
  document.head.append(meta);
}
