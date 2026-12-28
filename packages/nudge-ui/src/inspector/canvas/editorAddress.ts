import { createNudgeUiEditorUrl } from "../../transport/editor.ts";
import { getCanvasEditorHost } from "../livePage/canvasEditor.ts";

/** Mirrors the active frame's page into the address bar, skipping different-origin pages instead of throwing. */
export function mirrorEditorAddress(sourceUrl: string): void {
  let editorUrl: string;
  try {
    if (new URL(sourceUrl).origin !== window.location.origin) return;
    editorUrl = createNudgeUiEditorUrl(sourceUrl);
  } catch {
    return;
  }
  if (window.location.href !== editorUrl) window.history.replaceState(window.history.state, "", editorUrl);
  getCanvasEditorHost()?.address(sourceUrl);
}
