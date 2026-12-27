import { COMPONENTS_PAGE, MAIN_PAGE, type PageId } from "../canvas/canvasPages.ts";
import { getActivePage, openPage, showComponent } from "../canvas/canvasStore.ts";
import { findCanvasFrameByDocument } from "../canvas/projection.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { getSelectedElement, setSelectedElement } from "../selection/selectionStore.ts";

interface Origin {
  readonly page: PageId;
  readonly selected: HTMLElement | null;
}

let origin: Origin = { page: MAIN_PAGE, selected: null };

/** Opens a component by itself, in the frame that all components use. */
export function openComponent({ componentId, name }: { readonly componentId: string; readonly name: string }): void {
  if (getActivePage() !== COMPONENTS_PAGE) origin = { page: getActivePage(), selected: getSelectedElement()?.domElement ?? null };
  setSelectedElement(null);
  showComponent(componentId, name);
}

/** The page that a component was opened from. */
export function getComponentOrigin(): PageId {
  return origin.page;
}

/** Goes back to where a component was opened from, with the same element selected if it is still there. */
export function leaveComponent(): void {
  if (getActivePage() !== COMPONENTS_PAGE) return;
  const { page, selected } = origin;
  setSelectedElement(null);
  if (!openPage(page)) openPage(MAIN_PAGE);
  if (selected?.isConnected && findCanvasFrameByDocument(selected.ownerDocument)) {
    setSelectedElement(resolveSelectionFromElement(selected));
  }
}
