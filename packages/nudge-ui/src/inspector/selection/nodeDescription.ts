import { isWrapperElement, WRAPPER_LABEL } from "../changes/wrapperIdentity.ts";

export function describeNode(node: HTMLElement): string {
  if (isWrapperElement(node)) return WRAPPER_LABEL;
  const id = node.id ? `#${node.id}` : "";
  const className = (node.getAttribute("class") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((name) => `.${name}`).join("");
  return `${node.localName}${id}${className}`;
}
