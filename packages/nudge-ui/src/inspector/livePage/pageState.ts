/** Where an element is in its page, for finding it in another copy of that page. */
type ElementPath = readonly { readonly index: number; readonly tag: string }[];

function pathOf(element: Element): ElementPath | null {
  const path: { index: number; tag: string }[] = [];
  let current: Element = element;
  while (current !== current.ownerDocument.documentElement) {
    const parent = current.parentElement;
    if (!parent) return null;
    path.unshift({ index: Array.prototype.indexOf.call(parent.children, current), tag: current.tagName });
    current = parent;
  }
  return path;
}

export function findInCopy(element: Element, copy: Document): Element | null {
  const path = pathOf(element);
  let current: Element | undefined = copy.documentElement;
  for (const step of path ?? []) {
    current = current?.children[step.index];
    if (current?.tagName !== step.tag) return null;
  }
  return path && current ? current : null;
}

/** Scrolls a copy of the page, and everything in it that scrolls, to where the page itself is. */
export function copyScroll(page: Document, copy: Document): void {
  for (const element of page.querySelectorAll("body, body *")) {
    if (element.scrollTop === 0 && element.scrollLeft === 0) continue;
    findInCopy(element, copy)?.scrollTo({ left: element.scrollLeft, top: element.scrollTop, behavior: "instant" });
  }
  copy.defaultView?.scrollTo({ left: page.defaultView?.scrollX ?? 0, top: page.defaultView?.scrollY ?? 0, behavior: "instant" });
}
