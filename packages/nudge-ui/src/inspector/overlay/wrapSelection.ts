import { findWrapperElement, isWrapperElement, wrapIdFromSource } from "../changes/wrapperIdentity.ts";
import { revertStructuralChange } from "../projection/structuralProjection.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { getSelectedElements, setSelectedElement, setSelectedElements } from "../selection/selectionStore.ts";
import { showToast } from "../ui/Toast.tsx";
import { unwrapElement, wrapElements } from "./structuralGestures.ts";
import { isDeletePreview } from "../projection/deletePreview.ts";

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

/** The wrap that added this element, when it is a wrapper Nudge added. */
export function wrapIdOfElement(element: HTMLElement): string | null {
  return isWrapperElement(element) ? wrapIdFromSource(element.getAttribute("data-src")) : null;
}

/**
 * Takes the element away and keeps what it held, which stays selected, as removing auto layout keeps its contents
 * selected. A wrapper Nudge added is removed by reverting its wrap; an element the page renders becomes an unwrap.
 */
export function removeWrapper(element: HTMLElement): boolean {
  const contents = Array.from(element.querySelectorAll<HTMLElement>(":scope > :not([data-nudge-ui])"));
  const wrapId = wrapIdOfElement(element);
  if (wrapId) {
    if (!revertStructuralChange(wrapId)) return false;
  } else {
    const { change, rejection } = unwrapElement(element);
    if (!change) {
      showToast({ tone: "error", title: rejection?.message ?? "Couldn't remove this element" });
      return false;
    }
  }
  const selected = contents
    .filter((child) => !isDeletePreview(child))
    .map((child) => resolveSelectionFromElement(child))
    .filter((child): child is SelectedElement => child !== null);
  setSelectedElements(selected);
  return true;
}
