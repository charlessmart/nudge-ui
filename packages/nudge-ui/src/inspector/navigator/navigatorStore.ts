import { isNudgeUiFeatureEnabled, type NudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";

export function isNavigatorAvailable(config: NudgeUiRuntimeConfig): boolean {
  return isNudgeUiFeatureEnabled(config.features, "navigator");
}
