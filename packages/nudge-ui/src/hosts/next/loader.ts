import { parse } from "@babel/parser";
import type { SourceMap } from "magic-string";
import MagicString from "magic-string";
import { posix } from "node:path";
import { reactComponentFramework } from "../componentFramework/react.ts";
import type { ComponentIds, MarkedModule } from "../../compiler/index.ts";

const APP_SOURCE_EXT = /\.([cm]?[jt]sx?)$/i;

const JSX_SOURCE_EXT = /\.(tsx|jsx)$/;

const EXCLUDED_SEGMENTS = /(^|\/)(node_modules|\.next)\//i;

const MOUNT_LOCAL_NAME = "__NudgeUiMountElement";

const HEAD_LOCAL_NAME = "__NudgeUiHeadElement";

const MOUNT_IMPORT =
  `import { createElement as __NudgeUiCreateElement } from "react";\n`
  + `import { NudgeUiMount as ${MOUNT_LOCAL_NAME}, NudgeUiHead as ${HEAD_LOCAL_NAME} } from "nudge-ui/internal/next/mount";\n`;

const HEAD_CHILD = `{__NudgeUiCreateElement(${HEAD_LOCAL_NAME})}`;
// A layout without its own <head> gets one: the renderer capture must parse ahead of the application's scripts.
const HEAD_ELEMENT = `{__NudgeUiCreateElement("head", null, __NudgeUiCreateElement(${HEAD_LOCAL_NAME}))}`;

// createElement: a bare `{Component}` is not a valid React child, and `<Cmp />` would be seen by identity passes.
const MOUNT_JSX = `\n    {__NudgeUiCreateElement(${MOUNT_LOCAL_NAME})}\n  `;

export interface NextModuleTransformOptions {
  root?: string;
  instrumentComponents?: boolean;
}

export interface NextModuleTransformResult {
  code: string;
  map: SourceMap | null;
  layoutInstrumented: boolean;
}

export interface MarkedNextModule {
  readonly imported: MarkedModule["imported"];
  /** Null when there was nothing to change after all. */
  finish(componentIds?: ComponentIds): NextModuleTransformResult | null;
}

/** Returns null when unchanged; `moduleId` is treated as a path only, never accessed on disk. */
export function markNextModule(
  source: string,
  moduleId: string,
  options: NextModuleTransformOptions = {},
): MarkedNextModule | null {
  // Defense-in-depth: refuse transforms during `phase-production-build`; absent phases still transform.
  if (process.env.NEXT_PHASE === "phase-production-build") return null;

  const normalized = moduleId.split("\\").join("/");
  if (!APP_SOURCE_EXT.test(normalized)) return null;
  if (EXCLUDED_SEGMENTS.test(normalized)) return null;

  const rootLayout = isAppRootLayoutPath(normalized);
  const marked = reactComponentFramework.instrument(source, normalized, options.root, {
    instrumentComponents: options.instrumentComponents !== false,
  });
  if (!marked && !rootLayout) return null;

  return {
    imported: marked?.imported ?? new Map(),
    finish(componentIds) {
      const identity = marked?.finish(componentIds) ?? null;
      const mounted = rootLayout ? instrumentRootLayout(identity?.code ?? source) : null;
      // When both passes run, the layout map composes over identity output while the identity map stays on original bytes.
      const changed = mounted ?? identity;
      return changed && { ...changed, layoutInstrumented: mounted !== null };
    },
  };
}

export function transformNextModuleSource(
  source: string,
  moduleId: string,
  options: NextModuleTransformOptions = {},
): NextModuleTransformResult | null {
  return markNextModule(source, moduleId, options)?.finish() ?? null;
}

function isAppRootLayoutPath(normalizedId: string): boolean {
  if (!JSX_SOURCE_EXT.test(normalizedId)) return false;
  const parsed = posix.parse(normalizedId);
  if (!/^layout\.[cm]?[jt]sx?$/i.test(parsed.base)) return false;
  return parsed.dir === "app" || parsed.dir.endsWith("/app") || parsed.dir.includes("/app/");
}

interface HtmlNode {
  type: string;
  children?: HtmlNode[];
  openingElement?: { name?: { type?: string; name?: unknown }; end?: number; selfClosing?: boolean };
  closingElement?: { start?: number };
  [key: string]: unknown;
}

export function instrumentRootLayout(source: string): { code: string; map: SourceMap } | null {
  if (source.includes(MOUNT_LOCAL_NAME)) return null;

  let ast: HtmlNode;
  try {
    ast = parse(source, {
      sourceType: "module",
      plugins: ["jsx", "typescript"],
    }) as unknown as HtmlNode;
  } catch {
    return null;
  }

  const htmlElement = findElement(ast, "html");
  if (!htmlElement) return null;
  const bodyElement = findElement(htmlElement, "body");
  if (!bodyElement?.closingElement?.start) return null;

  const ms = new MagicString(source);
  // Must land after any directive prologue, or a leading `"use client"` loses prologue status.
  ms.appendLeft(directivePrologueEnd(source), MOUNT_IMPORT);
  const headElement = findElement(htmlElement, "head");
  const headOpenEnd = headElement?.openingElement?.end;
  const htmlOpenEnd = htmlElement.openingElement?.end;
  if (headElement && headOpenEnd !== undefined && !headElement.openingElement?.selfClosing) {
    ms.appendLeft(headOpenEnd, HEAD_CHILD);
  } else if (!headElement && htmlOpenEnd !== undefined) {
    ms.appendLeft(htmlOpenEnd, HEAD_ELEMENT);
  }
  ms.appendLeft(bodyElement.closingElement.start, MOUNT_JSX);
  return { code: ms.toString(), map: ms.generateMap({ hires: true }) };
}

export function directivePrologueEnd(source: string): number {
  let index = 0;
  const length = source.length;

  if (source.startsWith("#!")) {
    const lineEnd = source.indexOf("\n", index);
    if (lineEnd === -1) return length;
    index = lineEnd + 1;
  }

  while (index < length) {
    const char = source[index];

    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      index += 1;
      continue;
    }

    if (char === "/" && source[index + 1] === "/") {
      const lineEnd = source.indexOf("\n", index);
      if (lineEnd === -1) return length;
      index = lineEnd + 1;
      continue;
    }

    if (char === "/" && source[index + 1] === "*") {
      const blockEnd = source.indexOf("*/", index + 2);
      if (blockEnd === -1) return length;
      index = blockEnd + 2;
      continue;
    }

    if (char === "\"" || char === "'") {
      const quote = char;
      let cursor = index + 1;
      while (cursor < length) {
        if (source[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        if (source[cursor] === quote) break;
        cursor += 1;
      }
      let after = cursor + 1;
      while (after < length && /\s/.test(source.charAt(after))) after += 1;
      if (source.charAt(after) === ";") after += 1;
      index = after;
      continue;
    }

    return index;
  }

  return length;
}

function findElement(node: HtmlNode | undefined | null, name: string): HtmlNode | null {
  if (!node || typeof node !== "object") return null;
  if (
    node.type === "JSXElement"
    && node.openingElement?.name?.type === "JSXIdentifier"
    && node.openingElement.name.name === name
  ) {
    return node;
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const grandchild of child) {
        // SAFETY: This is an ESTree child of an array-valued parent node, which is always an HtmlNode.
        const found = findElement(grandchild as HtmlNode, name);
        if (found) return found;
      }
    } else if (
      // SAFETY: The Object.values child is guarded as a non-null object, matching the HtmlNode contract.
      child && typeof child === "object" && (child as HtmlNode).type
    ) {
      // SAFETY: The indexed template element of an ESTree TemplateLiteral is always an HtmlNode.
      const found = findElement(child as HtmlNode, name);
      if (found) return found;
    }
  }
  return null;
}
