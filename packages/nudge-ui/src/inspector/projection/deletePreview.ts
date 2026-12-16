/**
 * A delete previews by hiding its element, not by taking it out of the page. The page's framework keeps every node
 * it rendered, so it never reconciles against a node that is gone, and the element keeps its identity, so nothing
 * else in the page can be mistaken for it. Everything that reads the page's structure treats a hidden element as
 * already removed: see `isDeletePreview`.
 */
export const DELETE_PREVIEW_ATTR = "data-nudge-ui-deleted";

export interface DeletePreview {
  readonly element: HTMLElement;
  /** The page's own inline `display`, put back when the preview ends. */
  readonly display: string;
  readonly priority: string;
  readonly hadStyleAttribute: boolean;
}

/** Inline `!important` outranks every page rule, and CSSOM writes are allowed under a strict style CSP. */
export function hideForDelete(element: HTMLElement, changeId: string): DeletePreview {
  const preview: DeletePreview = {
    element,
    display: element.style.getPropertyValue("display"),
    priority: element.style.getPropertyPriority("display"),
    hadStyleAttribute: element.hasAttribute("style"),
  };
  element.setAttribute(DELETE_PREVIEW_ATTR, changeId);
  element.style.setProperty("display", "none", "important");
  return preview;
}

function hidesInline(element: HTMLElement): boolean {
  return element.style.getPropertyValue("display") === "none" && element.style.getPropertyPriority("display") === "important";
}

/** False once the page replaced the element or rewrote its inline display, so the preview must be applied again. */
export function isStillHidden({ element }: DeletePreview): boolean {
  return element.isConnected && element.hasAttribute(DELETE_PREVIEW_ATTR) && hidesInline(element);
}

/** Leaves a `display` the page has written since alone. */
export function revealDeleted({ element, display, priority, hadStyleAttribute }: DeletePreview): void {
  element.removeAttribute(DELETE_PREVIEW_ATTR);
  if (!hidesInline(element)) return;
  if (display) element.style.setProperty("display", display, priority);
  else element.style.removeProperty("display");
  if (!hadStyleAttribute && element.getAttribute("style") === "") element.removeAttribute("style");
}

export function isDeletePreview(node: Node | null | undefined): boolean {
  // SAFETY: nodeType 1 is ELEMENT_NODE; instanceof would miss elements from another frame's realm.
  return node?.nodeType === 1 && (node as Element).hasAttribute(DELETE_PREVIEW_ATTR);
}

/** The first element from `element` on that a delete preview has not hidden. */
export function shownElementFrom(element: Element | null): Element | null {
  let current = element;
  while (current && isDeletePreview(current)) current = current.nextElementSibling;
  return current;
}

/** `textContent` without the text of hidden descendants, which is what the page shows once the deletes are made. */
export function textWithoutDeletes(element: Element): string {
  if (!element.querySelector(`[${DELETE_PREVIEW_ATTR}]`)) return element.textContent ?? "";
  let text = "";
  const visit = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) text += child.nodeValue ?? "";
      else if (child.nodeType === 1 && !isDeletePreview(child)) visit(child);
    }
  };
  visit(element);
  return text;
}
