import { SHEET_STATE_ATTRIBUTE } from "../../componentSheet/stateStyles.ts";

export const INTERACTION_STATES = ["hover", "active", "focus", "focus-visible", "disabled"] as const;

export type InteractionState = "base" | (typeof INTERACTION_STATES)[number];

let activeState: InteractionState = "base";

export function getActiveStyleState(): InteractionState {
  return activeState;
}

export function setActiveStyleState(state: InteractionState): void {
  activeState = state;
}

export function selectorForInteractionState(selector: string, state: InteractionState): string {
  return state === "base" ? selector : `${selector}:${state}`;
}

export function selectorExcludingStates(selector: string, states: readonly InteractionState[]): string {
  return states.filter((state) => state !== "base").reduce((guarded, state) => {
    const forced = state === "focus" ? "focus-visible" : state;
    return `${guarded}:not(:${state}, [${SHEET_STATE_ATTRIBUTE}="${forced}"] *)`;
  }, selector);
}
