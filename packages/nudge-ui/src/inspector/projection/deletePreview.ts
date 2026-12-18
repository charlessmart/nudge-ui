/** Delete previews hide the element so the page's framework keeps its node and identity. */
export const DELETE_PREVIEW_ATTR = "data-nudge-ui-deleted";

export interface DeletePreview {
  readonly element: HTMLElement;
  readonly display: string;
  readonly priority: string;
  readonly hadStyleAttribute: boolean;
}

/** Inline `!important` outranks page rules and works under a strict style CSP. */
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

export function isStillHidden({ element }: DeletePreview): boolean {
  return element.isConnected && element.hasAttribute(DELETE_PREVIEW_ATTR) && hidesInline(element);
}

export function revealDeleted({ element, display, priority, hadStyleAttribute }: DeletePreview): void {
  element.removeAttribute(DELETE_PREVIEW_ATTR);
  if (!hidesInline(element)) return;
  if (display) element.style.setProperty("display", display, priority);
  else element.style.removeProperty("display");
  if (!hadStyleAttribute && element.getAttribute("style") === "") element.removeAttribute("style");
}

export function isDeletePreview(node: Node | null | undefined): boolean {
  return node?.nodeType === 1 && (node as Element).hasAttribute(DELETE_PREVIEW_ATTR);
}

export function shownElementFrom(element: Element | null): Element | null {
  let current = element;
  while (current && isDeletePreview(current)) current = current.nextElementSibling;
  return current;
}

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
