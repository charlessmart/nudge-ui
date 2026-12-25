import MagicString, { type SourceMap } from "magic-string";
import { posix } from "node:path";
import {
  elementName,
  forEachChild,
  isNode,
  jsxMemberName,
  parseModule,
  type SyntaxNode as Node,
} from "./ast.ts";
import { encodeAuthoredProps, moduleCallsitesStatement, type CallsiteRecord, type ComponentIds } from "./callsiteRecords.ts";
import { importedExport, readImportBindings, type ImportBinding, type ImportedExport } from "./importBindings.ts";
import { componentIdentity, relativePath } from "./sourcePaths.ts";
import type { ComponentInvocationMeta } from "./componentContractTypes.ts";
import { DEFINITION_ATTRIBUTE, IDENTITY_ATTRIBUTES } from "./identityAttributes.ts";
import { insertPageScripts, isHtmlElement, type PageScripts } from "./pageScripts.ts";
import { compiledStyleSheetNames, styleProvenance } from "./styleProvenance.ts";
import { STYLE_PROVENANCE_ATTRIBUTE } from "./styleProvenanceFormat.ts";

export interface InjectResult {
  code: string;
  map: SourceMap | null;
}

/** A module with its marks in place. Only its component ids are still open, because finding them may take a while. */
export interface MarkedModule {
  /** The components it uses from other modules, by the name it gives them. */
  readonly imported: ReadonlyMap<string, ImportedExport>;
  /** Ids left out follow from the import as written. */
  finish(componentIds?: ComponentIds): InjectResult;
}

export interface InjectIdentityOptions {
  /** Tell the page about every use of a component, so its props can be shown and edited. */
  instrumentComponents?: boolean;
  /** Platform-element modules (e.g. `react-native`): identity goes in `dataSet` because `data-*` props are dropped. */
  primitiveModules?: readonly string[];
  /** For a server that never sees the HTML, because the app draws all of it. */
  page?: PageScripts;
}

const PARSEABLE_EXT = /\.(tsx|jsx)$/;

const EXPRESSION_SCOPE_TYPES = new Set([
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassExpression",
]);

const ALL_SCOPE_TYPES = new Set([
  "FunctionDeclaration",
  "ClassDeclaration",
  ...EXPRESSION_SCOPE_TYPES,
]);

const IDENTITY_ATTRS = new Set<string>(IDENTITY_ATTRIBUTES);

function isComponentName(name: string): boolean {
  return /^[A-Z]/.test(name);
}

/** `<Fragment>` accepts only `key` and `children`, so identity attributes on it make React warn on every render. */
function isReactFragment(componentName: string | null, imports: ReadonlyMap<string, ImportBinding>): boolean {
  const imported = componentName ? importedExport(componentName, imports) : null;
  return imported?.source === "react" && /^(?:default\.)?Fragment$/.test(imported.exportName);
}

function getScopeName(node: Node): string {
  const id = node.id as { name?: string } | null | undefined;
  return id?.name ?? "";
}

function hasAttr(attrs: Node[], attrName: string): boolean {
  return attrs.some(
    (a) =>
      a.type === "JSXAttribute" &&
      (a.name as { type?: string; name?: string } | undefined)?.type ===
        "JSXIdentifier" &&
      (a.name as { name?: string }).name === attrName,
  );
}

function resolveCid(openingName: Node, scopeStack: string[], primitive = false): string {
  const name = jsxMemberName(openingName);
  if (name && isComponentName(name) && !primitive) return name;
  for (let i = scopeStack.length - 1; i >= 0; i--) {
    const scope = scopeStack[i];
    if (scope && isComponentName(scope)) return scope;
  }
  return "Anonymous";
}

function serialiseAttribute(attr: Node): string | null {
  if (attr.type !== "JSXAttribute") return null;
  const nameNode = attr.name as { type?: string; name?: string } | undefined;
  if (nameNode?.type !== "JSXIdentifier") return null;
  const key = nameNode.name ?? "";
  if (!key || IDENTITY_ATTRS.has(key)) return null;
  const value = attr.value as Node | null | undefined;
  if (value === null || value === undefined) {
    return `${key}:true`;
  }
  if (value.type === "StringLiteral") {
    return `${key}:${String(value.value)}`;
  }
  if (value.type === "NumericLiteral") {
    return `${key}:${String(value.value)}`;
  }
  if (value.type === "BooleanLiteral") {
    return `${key}:${value.value ? "true" : "false"}`;
  }
  if (value.type === "JSXExpressionContainer") {
    const expr = value.expression as Node | null | undefined;
    if (!expr) return null;
    if (expr.type === "StringLiteral") {
      return `${key}:${String(expr.value)}`;
    }
    if (expr.type === "NumericLiteral") {
      return `${key}:${String(expr.value)}`;
    }
    if (expr.type === "BooleanLiteral") {
      return `${key}:${expr.value ? "true" : "false"}`;
    }
    if (
      expr.type === "ArrowFunctionExpression" ||
      expr.type === "FunctionExpression"
    ) {
      return `${key}:fn(${key})`;
    }
    return null;
  }
  return null;
}

function buildCprops(attrs: Node[]): string | null {
  const parts: string[] = [];
  for (const a of attrs) {
    const part = serialiseAttribute(a);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join(",");
}

function escapeJsxAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function authoredPropKinds(attrs: Node[], children: Node[] = []) {
  const result: Record<string, "literal" | "expression" | "spread"> = {};
  for (const attr of attrs) {
    if (attr.type === "JSXSpreadAttribute") {
      result["..."] = "spread";
      continue;
    }
    if (attr.type !== "JSXAttribute") continue;
    const name = elementName(attr.name);
    if (!name || IDENTITY_ATTRS.has(name) || name === "key" || name === "ref") continue;
    const value = attr.value as Node | null | undefined;
    result[name] = value === null || value === undefined
      || value.type === "StringLiteral"
      || (value.type === "JSXExpressionContainer"
        && isNode(value.expression)
        && (value.expression.type === "StringLiteral"
          || value.expression.type === "NumericLiteral"
          || value.expression.type === "BooleanLiteral"))
      ? "literal"
      : "expression";
  }
  const childKind = authoredChildrenKind(children);
  if (childKind) result.children = childKind;
  return result;
}

/** Dev-runtime metadata only; nothing here reaches production output. */
function authoredChildrenKind(children: Node[]): "literal" | "expression" | "spread" | null {
  if (children.length === 0) return null;
  let kind: "literal" | "expression" | "spread" | null = null;
  for (const child of children) {
    if (child.type === "JSXText") {
      if (String(child.value ?? "").trim() === "") continue;
      kind = kind === "spread" || kind === "expression" ? kind : "literal";
      continue;
    }
    if (child.type === "JSXSpreadChild") {
      kind = "spread";
      continue;
    }
    if (child.type !== "JSXExpressionContainer") continue;
    const expression = child.expression as Node | null | undefined;
    if (!expression || expression.type === "JSXEmptyExpression") continue;
    const literal = expression.type === "StringLiteral"
      || expression.type === "NumericLiteral"
      || expression.type === "BooleanLiteral";
    if (kind === "spread") continue;
    kind = literal && (kind === null || kind === "literal") ? "literal" : "expression";
  }
  return kind;
}

function isPrimitiveElement(
  componentName: string | null,
  options: InjectIdentityOptions,
  imports: ReadonlyMap<string, ImportBinding>,
): boolean {
  if (!componentName || !options.primitiveModules?.length) return false;
  const binding = imports.get(componentName.split(".")[0] ?? "");
  return binding !== undefined && options.primitiveModules.includes(binding.source);
}

function findAttr(attrs: Node[], attrName: string): Node | undefined {
  return attrs.find(
    (a) =>
      a.type === "JSXAttribute"
      && (a.name as { type?: string } | undefined)?.type === "JSXIdentifier"
      && (a.name as { name?: string }).name === attrName,
  );
}

function injectPrimitiveIdentity(
  ms: MagicString,
  nameEnd: number,
  attrs: Node[],
  entries: ReadonlyArray<readonly [string, string]>,
): boolean {
  if (entries.length === 0) return false;
  const fields = entries.map(([key, value]) => `${key}:${JSON.stringify(value)}`).join(",");
  const authored = findAttr(attrs, "dataSet");
  if (!authored) {
    ms.appendRight(nameEnd, ` dataSet={{${fields}}}`);
    return true;
  }
  const value = authored.value as Node | null | undefined;
  const expression = value?.type === "JSXExpressionContainer" ? value.expression as Node | undefined : undefined;
  if (!expression || expression.type === "JSXEmptyExpression") return false;
  const start = expression.start as number | undefined;
  const end = expression.end as number | undefined;
  if (typeof start !== "number" || typeof end !== "number") return false;
  ms.appendLeft(start, `{${fields},...(`);
  ms.appendRight(end, ")}");
  return true;
}

interface WalkState {
  readonly ms: MagicString;
  readonly relPath: string;
  readonly options: InjectIdentityOptions;
  readonly imports: ReadonlyMap<string, ImportBinding>;
  readonly code: string;
  readonly compiledStyleSheets: ReadonlySet<string>;
  readonly callsites: CallsiteRecord[];
  changed: boolean;
}

function serialisedStyleProvenance(attrs: Node[], state: WalkState): string | null {
  const provenance = styleProvenance(attrs, state.code, state.compiledStyleSheets);
  return provenance ? JSON.stringify(provenance) : null;
}

function writtenComponentId(componentName: string, relPath: string, imports: ReadonlyMap<string, ImportBinding>): string {
  const imported = importedExport(componentName, imports);
  if (!imported) return componentIdentity(relPath, componentName);
  const source = imported.source.startsWith(".")
    ? posix.normalize(posix.join(posix.dirname(relPath), imported.source))
    : imported.source;
  return componentIdentity(source, imported.exportName);
}

function walkChildren(node: Node, scopeStack: string[], state: WalkState): void {
  forEachChild(node, (child) => walk(child, scopeStack, state));
}

function walk(node: Node, scopeStack: string[], state: WalkState): void {
  const { ms, relPath, options } = state;
  // A function/class expression inherits the variable's name as its component name (arrows have no own id).
  if (node.type === "VariableDeclarator") {
    const init = (node.init as Node | null | undefined) ?? null;
    const varName =
      (node.id as { name?: string } | null | undefined)?.name ?? null;
    if (init && varName && EXPRESSION_SCOPE_TYPES.has(init.type)) {
      scopeStack.push(varName);
      walkChildren(init, scopeStack, state);
      scopeStack.pop();
      return;
    }
  }

  if (ALL_SCOPE_TYPES.has(node.type)) {
    scopeStack.push(getScopeName(node));
    walkChildren(node, scopeStack, state);
    scopeStack.pop();
    return;
  }

  if (options.page && isHtmlElement(node)) insertPageScripts(node, options.page, state.ms);

  if (node.type === "JSXElement" && options.instrumentComponents) {
    const opening = node.openingElement as Node | undefined;
    const openingName = opening?.name as Node | undefined;
    const componentName = elementName(openingName);
    const loc = openingName?.loc as { start?: { line?: number; column?: number } } | undefined;
    const line = loc?.start?.line;
    const column = loc?.start?.column;
    const attrs = (opening?.attributes as Node[] | undefined) ?? [];
    if (
      componentName
      && !isReactFragment(componentName, state.imports)
      && !isPrimitiveElement(componentName, options, state.imports)
      && (isComponentName(componentName) || componentName.includes("."))
      && typeof line === "number"
      && typeof column === "number"
      && !hasAttr(attrs, "data-src")
    ) {
      // The injected `data-src` reaches the component's props, which is how the page tells its callsites apart.
      const props = authoredPropKinds(attrs, (node.children as Node[] | undefined) ?? []);
      state.callsites.push([line, column + 1, componentName, encodeAuthoredProps(props)]);
    }
  }

  if (node.type === "JSXOpeningElement" && !isReactFragment(elementName(node.name), state.imports)) {
    const attrs = (node.attributes as Node[]) ?? [];
    const nameNode = node.name as Node;
    // JSX type arguments must stay next to the name, so attributes follow the complete type argument list.
    const typeArguments =
      (node.typeArguments as Node | null | undefined) ??
      (node.typeParameters as Node | null | undefined);
    const end =
      (typeArguments?.end as number | undefined) ??
      (nameNode.end as number | undefined) ??
      null;
    if (typeof end === "number" && isPrimitiveElement(elementName(nameNode), options, state.imports)) {
      const loc = nameNode.loc as { start?: { line?: number; column?: number } } | undefined;
      const line = loc?.start?.line;
      const col = loc?.start?.column;
      const cprops = buildCprops(attrs);
      const entries: Array<readonly [string, string]> = [["cid", resolveCid(nameNode, scopeStack, true)]];
      // Babel columns are 0-indexed; emit 1-indexed to match __source.
      if (typeof line === "number" && typeof col === "number") entries.push(["src", `${relPath}:${line}:${col + 1}`]);
      if (cprops) entries.push(["cprops", cprops]);
      const cstyle = serialisedStyleProvenance(attrs, state);
      if (cstyle) entries.push(["cstyle", cstyle]);
      if (injectPrimitiveIdentity(ms, end, attrs, entries)) state.changed = true;
    } else if (typeof end === "number") {
      if (!hasAttr(attrs, "data-cid")) {
        const cid = resolveCid(nameNode, scopeStack);
        ms.appendRight(end, ` data-cid="${cid}"`);
        state.changed = true;
      }
      if (!hasAttr(attrs, "data-src")) {
        const loc = nameNode.loc as
          | { start?: { line?: number; column?: number } }
          | undefined;
        const line = loc?.start?.line;
        const col = loc?.start?.column;
        // Babel columns are 0-indexed; emit 1-indexed to match __source.
        if (typeof line === "number" && typeof col === "number") {
          ms.appendRight(end, ` data-src="${relPath}:${line}:${col + 1}"`);
          state.changed = true;
        }
      }
      if (!hasAttr(attrs, "data-cprops")) {
        const cprops = buildCprops(attrs);
        if (cprops) {
          ms.appendRight(end, ` data-cprops="${escapeJsxAttribute(cprops)}"`);
          state.changed = true;
        }
      }
      const hostName = elementName(nameNode);
      // Nudge may set its own attributes on the root element before React hydrates it, which React warns about.
      if (hostName === "html" && !hasAttr(attrs, "suppressHydrationWarning")) {
        ms.appendRight(end, " suppressHydrationWarning");
        state.changed = true;
      }
      // Only host elements write `style` to the DOM; a component's `style` prop may go anywhere.
      if (hostName && !isComponentName(hostName) && !hostName.includes(".") && !hasAttr(attrs, STYLE_PROVENANCE_ATTRIBUTE)) {
        const cstyle = serialisedStyleProvenance(attrs, state);
        if (cstyle) {
          ms.appendRight(end, ` ${STYLE_PROVENANCE_ATTRIBUTE}="${escapeJsxAttribute(cstyle)}"`);
          state.changed = true;
        }
      }
      // Spreads forward callsite identity, so the definition site follows them; component tags count too, innermost wins.
      const lastAttribute = attrs[attrs.length - 1];
      if (
        elementName(nameNode)
        && attrs.some((attr) => attr.type === "JSXSpreadAttribute")
        && !hasAttr(attrs, DEFINITION_ATTRIBUTE)
        && typeof lastAttribute?.end === "number"
      ) {
        const loc = nameNode.loc as
          | { start?: { line?: number; column?: number } }
          | undefined;
        const line = loc?.start?.line;
        const col = loc?.start?.column;
        if (typeof line === "number" && typeof col === "number") {
          ms.appendLeft(lastAttribute.end, ` ${DEFINITION_ATTRIBUTE}="${relPath}:${line}:${col + 1}"`);
          state.changed = true;
        }
      }
    }
  }

  walkChildren(node, scopeStack, state);
}

export function markModule(
  code: string,
  id: string,
  root?: string,
  options: InjectIdentityOptions = {},
): MarkedModule | null {
  if (id.includes("/node_modules/")) return null;
  if (!PARSEABLE_EXT.test(id)) return null;

  const ast = parseModule(code);
  if (!ast) return null;

  const ms = new MagicString(code);
  const relPath = relativePath(id, root);
  const imports = readImportBindings(ast);
  const callsites: CallsiteRecord[] = [];
  const state: WalkState = {
    ms,
    relPath,
    options,
    imports,
    code,
    compiledStyleSheets: compiledStyleSheetNames(ast),
    callsites,
    changed: false,
  };
  walk(ast, [], state);
  if (!state.changed) return null;

  const names = new Set(callsites.map(([, , componentName]) => componentName));
  const imported = new Map<string, ImportedExport>();
  for (const name of names) {
    const reference = importedExport(name, imports);
    if (reference) imported.set(name, reference);
  }

  return {
    imported,
    finish(traced = {}) {
      if (callsites.length > 0) {
        const componentIds = Object.fromEntries([...names].map((name) =>
          [name, traced[name] ?? writtenComponentId(name, relPath, imports)]));
        ms.append(moduleCallsitesStatement([relPath, componentIds, callsites]));
      }
      return { code: ms.toString(), map: ms.generateMap({ source: id, hires: true }) };
    },
  };
}

export function injectIdentity(
  code: string,
  id: string,
  root?: string,
  options: InjectIdentityOptions = {},
): InjectResult | null {
  return markModule(code, id, root, options)?.finish() ?? null;
}
