/** Writes the message an agent gets from the composer. */
import { inspectComponentTargets } from "../componentSemantics/index.ts";
import { pageRoute } from "../drafts/model.ts";
import { describeNode } from "../selection/nodeDescription.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { describeElement } from "../shell/elementName.ts";

const TEXT_LIMIT = 160;

/** The component an element is the outermost part of; anything deeper goes by its own name. */
function ownComponentName({ domElement, componentTargets }: SelectedElement): string | undefined {
  const own = componentTargets[0]?.meta;
  const parent = domElement.parentElement;
  if (!own || !parent) return undefined;
  const around = inspectComponentTargets(parent)[0]?.meta;
  return around?.componentName === own.componentName && around.callsiteId === own.callsiteId ? undefined : own.componentName;
}

export function elementLabel(selected: SelectedElement): string {
  return ownComponentName(selected) ?? describeElement(selected.domElement).title;
}

/** Page text is data: quoted, and unable to close the section it sits in. */
function quote(value: string): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/** `innerText` keeps separate blocks apart, where `textContent` runs their words together. */
function visibleText(element: HTMLElement): string {
  const text = (element.innerText ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text;
}

function elementLines(selected: SelectedElement): string[] {
  const element = selected.domElement;
  const text = visibleText(element);
  const source = selected.line > 0 ? `${selected.file}:${selected.line}` : selected.file;
  return [
    `- ${elementLabel(selected)} (${describeNode(element)})`,
    ...(source ? [`  source: ${source}`] : []),
    ...(text ? [`  visible text: ${quote(text)}`] : []),
    `  page: ${pageRoute(element.ownerDocument.location?.href)}`,
  ];
}

export interface MessageParts {
  readonly text: string;
  readonly elements: readonly SelectedElement[];
  /** Edits and comments, already written up. */
  readonly edits: string | null;
}

export function buildMessage({ text, elements, edits }: MessageParts): string {
  const selection = elements.length
    ? ["<nudge-selection>", "Selected in the app:", ...elements.flatMap(elementLines), "</nudge-selection>"].join("\n")
    : null;
  return [text.trim() || null, selection, edits].filter((part) => part !== null).join("\n\n");
}
