import type MagicString from "magic-string";
import { elementName, forEachChild, isNode, parseModule, type SyntaxNode as Node } from "./ast.ts";

/** JSX for the start of the `<head>` and the end of the `<body>`, in an app that draws the page itself. */
export interface PageScripts {
  /** `attributes` are what the app gives its own scripts so that they may run. */
  head(attributes: string): string;
  body(attributes: string): string;
}

interface Page {
  readonly head: Node | undefined;
  readonly body: Node | undefined;
  /** What the app gives its scripts so that they may run on a page with a content security policy. */
  readonly nonce: Node | null;
}

export function isHtmlElement(node: Node): boolean {
  return node.type === "JSXElement" && isNode(node.openingElement) && elementName(node.openingElement.name) === "html";
}

/** Null for an `<html>` without a script of its own. That is an email or something to print, not a page of the app. */
function readPage(html: Node): Page | null {
  let head: Node | undefined;
  let body: Node | undefined;
  let nonce: Node | null = null;
  let hasScript = false;
  const visit = (node: Node, inScope: boolean): void => {
    if (node.type === "JSXElement" && isNode(node.openingElement)) {
      const name = elementName(node.openingElement.name) ?? "";
      if (name === "head") head ??= node;
      if (name === "body") body ??= node;
      if (/(?<!no)scripts?$/i.test(name)) {
        hasScript = true;
        // What a nested function gives a script only exists in there.
        if (inScope) nonce ??= nonceOf(node.openingElement);
      }
    }
    const childInScope = inScope && !node.type.includes("Function");
    forEachChild(node, (child) => visit(child, childInScope));
  };
  visit(html, true);
  return hasScript ? { head, body, nonce } : null;
}

function nonceOf(script: Node): Node | null {
  const attributes = Array.isArray(script.attributes) ? script.attributes.filter(isNode) : [];
  return attributes.find((attribute) => elementName(attribute.name) === "nonce") ?? null;
}

/** Between the tags of an element. One without children may have its content set by a prop, and React refuses both. */
function insideOf(element: Node | undefined): { readonly start: number; readonly end: number } | null {
  const children = Array.isArray(element?.children) ? element.children.filter(isNode) : [];
  const hasContent = children.some((child) => child.type !== "JSXText" || /\S/.test(String(child.value)));
  const start = isNode(element?.openingElement) ? element.openingElement.end : null;
  const end = isNode(element?.closingElement) ? element.closingElement.start : null;
  return hasContent && typeof start === "number" && typeof end === "number" ? { start, end } : null;
}

export function insertPageScripts(html: Node, scripts: PageScripts, ms: MagicString): void {
  const page = readPage(html);
  if (!page) return;
  const { nonce } = page;
  // The browser hides a nonce from the page, so React would find that it differs from what the server sent.
  const attributes = typeof nonce?.start === "number" && typeof nonce.end === "number"
    ? `${ms.original.slice(nonce.start, nonce.end)} suppressHydrationWarning` : "";
  const head = insideOf(page.head);
  const body = insideOf(page.body);
  if (head) ms.appendRight(head.start, scripts.head(attributes));
  if (body) ms.appendLeft(body.end, scripts.body(attributes));
}

/** Whether this is the code of the app's `<html>`, which also loads what every page needs, such as global styles. */
export function drawsPage(code: string): boolean {
  const ast = code.includes("<html") ? parseModule(code) : null;
  let found = false;
  const visit = (node: Node): void => {
    found ||= isHtmlElement(node) && readPage(node) !== null;
    if (!found) forEachChild(node, visit);
  };
  if (ast) visit(ast);
  return found;
}
