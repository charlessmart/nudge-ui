import type { AuthoredInvocationPropKind, ComponentInvocationMeta } from "./componentContractTypes.ts";

/**
 * One use of a component, kept short because a page loads one for every component tag in its code. The last field lists
 * the props the tag sets: `name` to a literal, `=name` to an expression, and `...` spreads an object.
 */
export type CallsiteRecord = readonly [line: number, column: number, componentName: string, props: string];

export type ComponentIds = Readonly<Record<string, string>>;

/** What a module says about the components it uses. */
export type ModuleCallsites = readonly [file: string, componentIds: ComponentIds, records: readonly CallsiteRecord[]];

/** The global list the app's modules add to. The inspector picks it up from there, so they import nothing of Nudge's. */
export const MODULE_CALLSITES = "__nudgeUiCallsites";

const SPREAD = "...";

export function encodeAuthoredProps(props: ComponentInvocationMeta["authoredProps"]): string {
  return Object.entries(props).map(([name, kind]) => {
    if (kind === "literal") return name;
    if (kind === "expression") return `=${name}`;
    return name === SPREAD ? SPREAD : `${SPREAD}${name}`;
  }).join(" ");
}

function decodeAuthoredProps(encoded: string): ComponentInvocationMeta["authoredProps"] {
  const props: Record<string, AuthoredInvocationPropKind> = {};
  for (const entry of encoded.split(" ")) {
    if (entry.startsWith(SPREAD)) props[entry.slice(SPREAD.length) || SPREAD] = "spread";
    else if (entry.startsWith("=")) props[entry.slice(1)] = "expression";
    else if (entry) props[entry] = "literal";
  }
  return props;
}

/**
 * A statement for the end of a module, where it moves no line and comes before no directive or import. It does nothing
 * on a server.
 */
export function moduleCallsitesStatement(callsites: ModuleCallsites): string {
  return `\n;globalThis.document&&(globalThis.${MODULE_CALLSITES}??=[]).push(${JSON.stringify(callsites)});\n`;
}

export function decodeCallsites([file, componentIds, records]: ModuleCallsites): ComponentInvocationMeta[] {
  return records.map(([line, column, componentName, props]) => ({
    callsiteId: `${file}:${line}:${column}`,
    componentId: componentIds[componentName] ?? componentName,
    componentName,
    file,
    line,
    column,
    authoredProps: decodeAuthoredProps(props),
  }));
}
