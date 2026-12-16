import { findWrapperElement } from "../changes/wrapperIdentity.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { getSelectedElements, setSelectedElement } from "../selection/selectionStore.ts";
import { showToast } from "../ui/Toast.tsx";
import { wrapElements } from "./structuralGestures.ts";

/** A Canvas frame applies the wrap when the controller's projection message arrives, a moment after the commit. */
const WRAPPER_RENDER_TIMEOUT_MS = 2000;

function whenWrapperRendered(doc: Document, wrapId: string, callback: (wrapper: HTMLElement) => void): void {
  const existing = findWrapperElement(doc, wrapId);
  if (existing) {
    callback(existing);
    return;
  }
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer || !doc.documentElement) return;
  const observer = new Observer(() => {
    const wrapper = findWrapperElement(doc, wrapId);
    if (!wrapper) return;
    observer.disconnect();
    clearTimeout(timeout);
    callback(wrapper);
  });
  const timeout = setTimeout(() => observer.disconnect(), WRAPPER_RENDER_TIMEOUT_MS);
  observer.observe(doc.documentElement, { childList: true, subtree: true });
}

/** Wraps the selected elements and selects the new wrapper, so its spacing can be edited straight away. */
export function wrapSelectedElements(): boolean {
  const elements = getSelectedElements().map((selected) => selected.domElement);
  const doc = elements[0]?.ownerDocument;
  if (!doc) return false;
  const { change, rejection } = wrapElements(elements);
  if (!change) {
    showToast({ tone: "error", title: rejection?.message ?? "Couldn't wrap these elements" });
    return false;
  }
  whenWrapperRendered(doc, change.id, (wrapper) => {
    const selected = resolveSelectionFromElement(wrapper);
    if (selected) setSelectedElement(selected);
  });
  return true;
}
