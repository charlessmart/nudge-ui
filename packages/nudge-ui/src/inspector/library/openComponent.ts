import { COMPONENTS_PAGE } from "../canvas/canvasPages.ts";
import { getActivePage, returnToCanvas, showComponent } from "../canvas/canvasStore.ts";
import { findCanvasFrameByDocument } from "../canvas/projection.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { getSelectedElement, setSelectedElement } from "../selection/selectionStore.ts";

/** What was selected on the canvas when a component opened. */
let selectedBefore: HTMLElement | null = null;

/** Opens a component by itself, in the frame that all components use. */
export function openComponent({ componentId, name }: { readonly componentId: string; readonly name: string }): void {
  if (getActivePage() !== COMPONENTS_PAGE) selectedBefore = getSelectedElement()?.domElement ?? null;
  setSelectedElement(null);
  showComponent(componentId, name);
}

/** Goes back to where a component was opened from, with the same element selected if it is still there. */
export function leaveComponent(): void {
  if (getActivePage() !== COMPONENTS_PAGE) return;
  const selected = selectedBefore;
  selectedBefore = null;
  setSelectedElement(null);
  returnToCanvas();
  if (selected?.isConnected && findCanvasFrameByDocument(selected.ownerDocument)) {
    setSelectedElement(resolveSelectionFromElement(selected));
  }
}
