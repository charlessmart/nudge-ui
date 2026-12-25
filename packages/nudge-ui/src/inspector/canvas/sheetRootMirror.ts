import { isComponentsUrl } from "../drafts/model.ts";
import type { CanvasFrame } from "./canvasFrame.ts";
import { getRegisteredFrames, subscribeFrameRegistry } from "./projection.ts";

const SHEET_ROOT = "[data-nudge-ui-component-sheet]";
const MIRRORED = "data-nudge-ui-mirrored";

/** Mirrors app-owned html/body theme attributes from a live frame into component sheets and follows theme changes. */
export function mirrorAppRootIntoSheets(): () => void {
  let observer: MutationObserver | null = null;
  const loadListeners = new Map<CanvasFrame, () => void>();

  const isSheet = (doc: Document): boolean => doc.querySelector(SHEET_ROOT) !== null
    || isComponentsUrl(doc.location.href);

  function sync(): void {
    const frames = [...getRegisteredFrames().values()];
    for (const frame of frames) {
      if (loadListeners.has(frame) || !(frame instanceof EventTarget)) continue;
      const listener = (): void => sync();
      frame.addEventListener("load", listener);
      loadListeners.set(frame, listener);
    }
    const documents = frames.flatMap((frame) => frame.contentDocument ? [frame.contentDocument] : []);
    const source = documents.find((doc) => !isSheet(doc) && doc.documentElement);
    observer?.disconnect();
    observer = null;
    if (!source) return;
    for (const sheet of documents.filter(isSheet)) {
      copyRootAttributes(source.documentElement, sheet.documentElement);
      if (source.body && sheet.body) copyRootAttributes(source.body, sheet.body);
    }
    observer = new MutationObserver(() => sync());
    observer.observe(source.documentElement, { attributes: true });
    if (source.body) observer.observe(source.body, { attributes: true });
  }

  sync();
  const unsubscribe = subscribeFrameRegistry(sync);
  return () => {
    unsubscribe();
    observer?.disconnect();
    for (const [frame, listener] of loadListeners) {
      if (frame instanceof EventTarget) frame.removeEventListener("load", listener);
    }
  };
}

export function copyRootAttributes(from: Element, to: Element): void {
  const previous = new Set((to.getAttribute(MIRRORED) ?? "").split(" ").filter(Boolean));
  const copied: string[] = [];
  for (const { name, value } of from.attributes) {
    if (name === "style" || name.startsWith("data-nudge-ui")) continue;
    if (to.getAttribute(name) !== value) to.setAttribute(name, value);
    copied.push(name);
    previous.delete(name);
  }
  for (const name of previous) to.removeAttribute(name);
  to.setAttribute(MIRRORED, copied.join(" "));
}
