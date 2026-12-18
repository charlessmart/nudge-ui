import { describeNode } from "../selection/nodeDescription.ts";
import { isWrapperElement, WRAPPER_LABEL } from "../changes/wrapperIdentity.ts";

const TAG_LABELS = new Map([
  ["a", "Link"],
  ["article", "Article"],
  ["body", "Page"],
  ["aside", "Aside"],
  ["button", "Button"],
  ["footer", "Footer"],
  ["form", "Form"],
  ["header", "Header"],
  ["img", "Image"],
  ["input", "Input"],
  ["label", "Label"],
  ["li", "List item"],
  ["main", "Main"],
  ["nav", "Navigation"],
  ["ol", "List"],
  ["p", "Paragraph"],
  ["section", "Section"],
  ["select", "Select"],
  ["svg", "Icon"],
  ["textarea", "Text area"],
  ["ul", "List"],
]);

export interface ElementName {
  readonly title: string;
  readonly detail?: string;
}

export function describeElement(element: HTMLElement): ElementName {
  if (isWrapperElement(element)) return { title: WRAPPER_LABEL };
  const tag = element.localName.toLowerCase();
  const base = /^h[1-6]$/.test(tag) ? `Heading ${tag.slice(1)}` : TAG_LABELS.get(tag) ?? (tag.charAt(0).toUpperCase() + tag.slice(1));
  const accessible = element.getAttribute("aria-label")?.trim();
  const markup = describeNode(element);
  return { title: accessible ? `${base} · ${accessible}` : base, detail: markup === tag ? undefined : markup };
}
