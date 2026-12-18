export type ClickModifiers = Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">;

export const APPLICATION_GESTURE_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
  "auxclick",
  "contextmenu",
] as const;

export function isDeepSelectionClick(event: ClickModifiers): boolean {
  return event.ctrlKey || event.metaKey;
}

export function isUserClick(event: Pick<Event, "isTrusted">): boolean {
  return event.isTrusted;
}

/** The active inline text editor needs native press events for caret placement. */
export function isInlineEditorTarget(target: EventTarget | null): boolean {
  return typeof Element !== "undefined"
    && target instanceof Element
    && target.closest('[data-inline-editor="true"]') !== null;
}

export const NATIVE_INTERACTION_ATTRIBUTE = "data-nudge-ui-native-interaction";

export function keepsNativeInteraction(target: EventTarget | null): boolean {
  return typeof Element !== "undefined"
    && target instanceof Element
    && target.closest(`[data-inline-editor="true"], [${NATIVE_INTERACTION_ATTRIBUTE}]`) !== null;
}

export function blockApplicationGesture(event: Event): void {
  event.stopPropagation();
}

export function blockApplicationClick(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
}
