import { readNudgeUiEditorTarget, rememberNudgeUiTabSwitch } from "../../transport/editor.ts";
import { getCanvasEditorHost } from "../livePage/canvasEditor.ts";
import { getLivePage } from "../livePage/livePage.ts";
import { isDemoRuntime } from "../runtime/runtimeConfig.ts";

export function closeNudgeUi(): void {
  const livePage = getLivePage();
  if (livePage) {
    livePage.close();
    return;
  }
  const applicationUrl = readNudgeUiEditorTarget(window.location.href);
  if (!applicationUrl) return;
  const host = getCanvasEditorHost();
  if (host) {
    host.close(applicationUrl);
    return;
  }
  if (!isDemoRuntime()) rememberNudgeUiTabSwitch("off");
  window.location.assign(applicationUrl);
}
