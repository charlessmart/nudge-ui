import type { RefObject } from "react";

export function controlAnchor(ref: RefObject<Element | null>, fallback: (element: Element) => Element | null = (element) => element): () => Element | null {
  return () => {
    const element = ref.current;
    if (!element) return null;
    return element.closest(".control-surface") ?? fallback(element);
  };
}
