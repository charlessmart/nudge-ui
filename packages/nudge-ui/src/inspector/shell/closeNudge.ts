import { readNudgeUiEditorTarget, rememberNudgeUiTabSwitch } from "../../transport/editor.ts";
import { isDemoRuntime } from "../runtime/runtimeConfig.ts";

export function closeNudgeUi(): void {
  const applicationUrl = readNudgeUiEditorTarget(window.location.href);
  if (!applicationUrl) return;
  if (!isDemoRuntime()) rememberNudgeUiTabSwitch("off");
  window.location.assign(applicationUrl);
}
