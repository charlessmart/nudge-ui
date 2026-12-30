import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { IconBoxMargin, IconBoxPadding, IconLetterX, IconLetterY, IconMinus, IconPlus } from "@tabler/icons-react";
import type { TokenEntry, ResolvedProperty } from "../../css/model/index.ts";
import { isDialectInternalProperty } from "../../css/dialects/index.ts";
import { splitTopLevel, splitTopLevelWhitespace } from "../../css/value-semantics/cssSyntax.ts";
import { interpretTokenValue, type TokenInterpretationContext } from "../../css/value-semantics/tokenInterpretation.ts";
import { applyColorOpacity, replaceColorPreservingOpacity, withColorOpacity } from "../../css/value-semantics/colorSemantics.ts";
import { colorValueToHex, TokenField, TokenValueField } from "../tokens/TokenField.tsx";
import { buildTokenTable } from "../tokens/tokenAvailability.ts";
import { rowTokenContext } from "../tokens/valueSemanticsAdapter.ts";
import { detachToken, setStyle, swapToken } from "../tokens/editActions.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { ControlSurface } from "../ui/ControlSurface.tsx";
import { getNudgeUiTokenEntries } from "../runtime/runtimeConfig.ts";
import { tokenReference } from "../changes/model.ts";
import type { EditTarget } from "../selection/editTarget.ts";
import type { StyleSelection } from "../selection/styleSelection.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { ToggleButton } from "../ui/ToggleButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { getStateStyleValue } from "../shell/stateValue.ts";
import { hasAuthoredProperty, isZeroCssValue } from "./stylePresence.ts";
import { useFieldVisibility } from "./useFieldVisibility.ts";
import { colorFieldToken } from "./fieldValue.ts";
import { inlineBlockedBy } from "./inlineAuthored.ts";
import { metadataFor } from "./rowLookup.ts";
import { completeCssValue } from "./completeCssValue.ts";
import { valuePolicyFor } from "./valuePolicy.ts";

interface ShadowLayer {
  lengths: [string, string, string, string];
  color: string;
  inset: boolean;
}

/** A token holding a whole shadow, which may itself be several layers. */
interface ShadowToken {
  token: TokenEntry;
}

type ShadowItem = ShadowLayer | ShadowToken;

const LENGTH = /^(?:[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:[a-z]+)?|(?:calc|min|max|clamp)\(.+\))$/i;
const DIMENSIONS = [
  { label: "X Offset", description: "X offset", Icon: IconLetterX },
  { label: "Y Offset", description: "Y offset", Icon: IconLetterY },
  { label: "Blur", description: "Blur", Icon: ShadowBlurIcon },
  { label: "Spread", description: "Spread", Icon: IconBoxMargin },
] as const;

function ShadowBlurIcon({ size = 16 }: { size?: number; stroke?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
      <circle opacity="0.5" cx="7.55555" cy="3.11111" r="1.11111" />
      <circle cx="7.55555" cy="7.55555" r="1.11111" />
      <circle cx="7.55555" cy="12" r="1.11111" />
      <circle opacity="0.5" cx="7.55555" cy="16.4444" r="1.11111" />
      <circle opacity="0.3" cx="7.55555" cy="20.8889" r="1.11111" />
      <circle opacity="0.3" cx="12" cy="3.11111" r="1.11111" />
      <circle cx="12" cy="7.55555" r="1.11111" />
      <circle cx="12" cy="12" r="1.11111" />
      <circle cx="12" cy="16.4444" r="1.11111" />
      <circle opacity="0.3" cx="12" cy="20.8889" r="1.11111" />
      <circle opacity="0.3" cx="16.4444" cy="3.11111" r="1.11111" />
      <circle opacity="0.5" cx="16.4444" cy="7.55555" r="1.11111" />
      <circle cx="16.4444" cy="12" r="1.11111" />
      <circle cx="16.4444" cy="16.4444" r="1.11111" />
      <circle opacity="0.5" cx="16.4444" cy="20.8889" r="1.11111" />
      <circle opacity="0.3" cx="20.8889" cy="3.11111" r="1.11111" />
      <circle opacity="0.3" cx="20.8889" cy="7.55555" r="1.11111" />
      <circle opacity="0.3" cx="20.8889" cy="12" r="1.11111" />
      <circle opacity="0.5" cx="20.8889" cy="16.4444" r="1.11111" />
      <circle opacity="0.5" cx="20.8889" cy="20.8889" r="1.11111" />
      <circle opacity="0.5" cx="3.11111" cy="3.11111" r="1.11111" />
      <circle opacity="0.5" cx="3.11111" cy="7.55555" r="1.11111" />
      <circle opacity="0.3" cx="3.11111" cy="12" r="1.11111" />
      <circle opacity="0.3" cx="3.11111" cy="16.4444" r="1.11111" />
      <circle opacity="0.3" cx="3.11111" cy="20.8889" r="1.11111" />
    </svg>
  );
}

function defaultShadow(): ShadowLayer {
  return { lengths: ["0", "2px", "3px", "0"], color: "rgb(0 0 0 / 20%)", inset: false };
}

const NO_TOKENS: TokenInterpretationContext = { table: {} };

function shadowToken(value: string, context: TokenInterpretationContext): TokenEntry | null {
  const name = tokenName(value, context);
  const entry = name === null ? undefined : context.table[name];
  return entry && (entry.value === "none" || parseShadows(entry.value, NO_TOKENS)?.length) ? entry : null;
}

function parseShadows(value: string, context: TokenInterpretationContext): ShadowItem[] | null {
  if (!value || value === "none") return [];
  const result: ShadowItem[] = [];
  for (const layer of splitTopLevel(value, ",")) {
    const token = shadowToken(layer.trim(), context);
    if (token) {
      result.push({ token });
      continue;
    }
    const parts = splitTopLevelWhitespace(layer.trim());
    const isLength = (part: string): boolean => LENGTH.test(resolveToken(part, context));
    const lengths = parts.filter(isLength);
    const colors = parts.filter((part) => part !== "inset" && !isLength(part));
    if (lengths.length < 2 || lengths.length > 4 || colors.length > 1) return null;
    result.push({
      lengths: [lengths[0]!, lengths[1]!, lengths[2] ?? "0", lengths[3] ?? "0"],
      color: colors[0] ?? "currentColor",
      inset: parts.includes("inset"),
    });
  }
  return result.length ? result : null;
}

function variableName(value: string): string | null {
  return /^var\((--[\w-]+)\)$/.exec(value)?.[1] ?? null;
}

/** The token that a reference leads to, or the name in it while that is unknown. */
function tokenName(value: string, context: TokenInterpretationContext): string | null {
  const variable = variableName(value);
  return variable && (interpretTokenValue(value, context).tokenName ?? variable);
}

function resolveToken(value: string, context: TokenInterpretationContext): string {
  return variableName(value) ? interpretTokenValue(value, context).resolvedValue : value;
}

/** Placeholder layers that utility frameworks compose into every shadow (`0 0 #0000`) paint nothing. */
function paintsNothing(item: ShadowItem): boolean {
  return !("token" in item) && item.lengths.every(isZeroCssValue)
    && /^(?:transparent|#0000|#0{8}|rgba\(0, 0, 0, 0\))$/i.test(item.color);
}

function paintedShadows(value: string): ShadowItem[] | null {
  return parseShadows(value, NO_TOKENS)?.filter((item) => !paintsNothing(item)) ?? null;
}

function shadowReference(token: TokenEntry): string {
  return `var(${token.cssName ?? token.name})`;
}

function serializeShadows(items: ShadowItem[]): string {
  if (items.length === 0) return "none";
  return items.map((layer) => "token" in layer ? shadowReference(layer.token) : `${layer.inset ? "inset " : ""}${layer.lengths.join(" ")} ${layer.color}`).join(", ");
}

export interface BoxShadowEditorProps {
  element: SelectedElement;
  selection?: StyleSelection | null;
  entries?: TokenEntry[];
  tokenRows?: ResolvedProperty[];
}

export function BoxShadowEditor(props: BoxShadowEditorProps): ReactElement {
  const { element, selection, entries, tokenRows = [] } = props;
  const el = element.domElement;
  const editTarget: EditTarget = selection?.target ?? el;
  const catalog = entries ?? getNudgeUiTokenEntries();
  // Tailwind registers its shadow helpers as custom properties, so the catalog lists them beside the real tokens.
  const allEntries = useMemo(() => catalog.filter((entry) => !isDialectInternalProperty(entry.cssName ?? entry.name)), [catalog]);
  const tokenRow = tokenRows.find((row) => row.property === "box-shadow") ?? null;
  const elements = selection?.domElements ?? [el];
  const tokenTable = buildTokenTable(allEntries);
  const tokenContext = rowTokenContext(tokenTable, tokenRow);
  const computed = getStateStyleValue(el, "box-shadow");
  const source = tokenRow?.authored ?? tokenRow?.declaredValue ?? computed;
  const [draft, setDraft] = useState<{ element: HTMLElement; source: string; value: string } | null>(null);
  useEffect(() => setDraft(null), [el, source]);
  const activeDraft = draft?.element === el && draft.source === source ? draft : null;
  const value = activeDraft?.value ?? source;
  const selectedProperty = selection && selection.elements.length > 1 ? selection.getProperty("box-shadow") : null;
  const mixed = selectedProperty?.value.kind === "mixed";
  const layers = mixed ? null : parseShadows(value, tokenContext)
    ?? paintedShadows(tokenRow?.resolvedValue ?? computed);
  const onlyItem = layers?.length === 1 ? layers[0]! : null;
  const wholeToken = onlyItem && "token" in onlyItem ? onlyItem.token : null;
  const blockedBy = inlineBlockedBy(elements, "box-shadow");
  const hasShadow = hasAuthoredProperty(selection, "box-shadow", tokenRow) || elements.some((element) => {
    const value = getStateStyleValue(element, "box-shadow");
    return value !== "" && value !== "none" && paintedShadows(value)?.length !== 0;
  });
  const visibility = useFieldVisibility(elements, "box-shadow", hasShadow);

  const editMetadata = selection && selection.elements.length > 1 ? undefined : metadataFor(tokenRow);

  function commitLayers(nextLayers: ShadowItem[]): boolean {
    if (blockedBy) return false;
    const nextValue = serializeShadows(nextLayers);
    const nextItem = nextLayers.length === 1 ? nextLayers[0]! : null;
    // A shadow that is one token throughout is recorded as such, so prompts can name the tokens rather than their values.
    const change = wholeToken && nextItem && "token" in nextItem
      ? swapToken(editTarget, "box-shadow", nextItem.token, wholeToken, editMetadata)
      : wholeToken
        ? detachToken(editTarget, "box-shadow", nextValue, wholeToken, editMetadata)
        : setStyle(editTarget, "box-shadow", nextValue, editMetadata);
    if (!change) return false;
    setDraft({ element: el, source, value: nextValue });
    return true;
  }

  function replaceItem(index: number, next: ShadowItem[]): void {
    if (!layers) return;
    commitLayers(layers.flatMap((layer, layerIndex) => layerIndex === index ? next : [layer]));
  }

  function commitLayer(index: number, next: ShadowLayer): void {
    replaceItem(index, [next]);
  }

  function addShadow(): void {
    if (!layers) return;
    if (commitLayers([...layers, defaultShadow()])) visibility.show();
  }

  function removeShadow(index: number): void {
    if (!layers) return;
    const remaining = layers.filter((_, layerIndex) => layerIndex !== index);
    if (commitLayers(remaining) && remaining.length === 0) visibility.hide();
  }

  function commitColor(index: number, layer: ShadowLayer, color: string): void {
    const result = replaceColorPreservingOpacity(layer.color, color, { tokenTable });
    if (result.ok) commitLayer(index, { ...layer, color: result.value });
  }

  return (
    <div className="editor box-shadow-editor" data-test="box-shadow-editor">
      <div className={`editor__title-row${visibility.visible ? "" : " editor__title-row--add"}`}>
        <div className="editor__title">Box Shadow</div>
        <IconButton variant="quiet" label="Add Box Shadow" data-test="add-shadow" className="editor__add-trigger"
          disabled={blockedBy !== null || layers === null} onClick={addShadow}>
          <IconPlus size={16} aria-hidden="true" />
        </IconButton>
      </div>
      {visibility.visible ? <div className="box-shadow-editor__layers">
        {!layers ? <ControlSurface>
          <TokenField property="box-shadow" selection={selection} tokenRow={tokenRow} domElement={el}
            editTarget={editTarget} entries={allEntries} editMetadata={metadataFor(tokenRow)} />
        </ControlSurface> : null}
        {layers?.map((layer, index) => {
          const remove = (
            <IconButton variant="quiet" className="box-shadow-editor__remove"
              label={`Remove Shadow ${index + 1}`} data-test={`remove-shadow-${index}`}
              disabled={blockedBy !== null} onClick={() => removeShadow(index)}>
              <IconMinus size={16} aria-hidden="true" />
            </IconButton>
          );
          if ("token" in layer) {
            const replaceWithValue = (raw: string): void => {
              const parsed = parseShadows(raw, tokenContext);
              if (parsed) replaceItem(index, parsed);
            };
            return (
              <div className="box-shadow-editor__layer" key={index} role="group" aria-label={`Shadow ${index + 1}`}>
                <ControlSurface>
                  <TokenValueField property="box-shadow" semanticSlot="shadow" domElement={el} resetKey={selection?.domElements}
                    committedValue={layer.token.value} activeTokenName={layer.token.name} entries={allEntries} blockedBy={blockedBy}
                    label="Shadow Token" inputDataTest={`shadow-${index}-token`}
                    onCommitRaw={replaceWithValue}
                    onSelectToken={(token) => replaceItem(index, [{ token }])}
                    onUnlink={replaceWithValue} />
                </ControlSurface>
                {remove}
              </div>
            );
          }
          const color = interpretTokenValue(layer.color, tokenContext);
          const hex = color.tokenName && color.opacity ? colorValueToHex(color.resolvedValue) : null;
          const previewResult = hex && color.opacity ? withColorOpacity(hex, color.opacity.value) : null;
          const preview = previewResult?.ok ? previewResult.value : color.resolvedValue;
          return (
            <div className="box-shadow-editor__layer" key={index} role="group" aria-label={`Shadow ${index + 1}`}>
              <div className="box-shadow-editor__dimensions">
                {DIMENSIONS.map(({ label, description, Icon }, dimension) => (
                  <Tooltip key={label} content={description} disableFocus>
                    <ControlSurface>
                      <TokenValueField property="box-shadow" semanticSlot="length" nudgeProperty={dimension === 2 ? "padding-top" : "margin-left"} domElement={el}
                        committedValue={layer.lengths[dimension]!.replace(/px$/i, "")} activeTokenName={tokenName(layer.lengths[dimension]!, tokenContext)}
                        resolvedValue={resolveToken(layer.lengths[dimension]!, tokenContext)} entries={allEntries} blockedBy={blockedBy}
                        label={label} inputDataTest={`shadow-${index}-${dimension}`}
                        leading={<Icon size={16} stroke={1.8} aria-hidden="true" />}
                        formatRawValue={(raw) => completeCssValue(raw, valuePolicyFor("border-width"))}
                        onCommitRaw={(input) => {
                          const raw = completeCssValue(input, valuePolicyFor("border-width"));
                          if (!LENGTH.test(raw) || (dimension === 2 && /^-/.test(raw))) return;
                          const lengths: ShadowLayer["lengths"] = [...layer.lengths];
                          lengths[dimension] = raw;
                          commitLayer(index, { ...layer, lengths });
                        }}
                        onSelectToken={(token) => {
                          const lengths: ShadowLayer["lengths"] = [...layer.lengths];
                          lengths[dimension] = tokenReference(token);
                          commitLayer(index, { ...layer, lengths });
                        }}
                        onUnlink={(raw) => {
                          const lengths: ShadowLayer["lengths"] = [...layer.lengths];
                          lengths[dimension] = raw;
                          commitLayer(index, { ...layer, lengths });
                        }} />
                    </ControlSurface>
                  </Tooltip>
                ))}
              </div>
              <Tooltip content="Inset" disableFocus>
                <ToggleButton variant="quiet" className="box-shadow-editor__inset"
                  label={`Inset Shadow ${index + 1}`} data-test={`shadow-${index}-inset`}
                  pressed={layer.inset} disabled={blockedBy !== null}
                  onPressedChange={(inset) => commitLayer(index, { ...layer, inset })}>
                  {layer.inset
                    ? <IconBoxPadding size={"var(--icon-size-small)"} aria-hidden="true" />
                    : <IconBoxMargin size={"var(--icon-size-small)"} aria-hidden="true" />}
                </ToggleButton>
              </Tooltip>
              <Tooltip content="Color and opacity" disableFocus>
                <ControlSurface className="box-shadow-editor__color">
                  <TokenValueField property="box-shadow" semanticSlot="color" domElement={el} isColor
                    committedValue={variableName(layer.color) || layer.color === "currentColor" ? layer.color : colorValueToHex(layer.color) ?? layer.color} {...colorFieldToken(color)}
                    resolvedValue={preview} entries={allEntries} blockedBy={blockedBy}
                    label="Shadow Color" inputDataTest={`shadow-${index}-color`}
                    opacity={color.opacity}
                    onCommitRaw={(color) => commitColor(index, layer, color)}
                    onSelectToken={(token) => commitColor(index, layer, tokenReference(token))}
                    onUnlink={(color) => commitLayer(index, { ...layer, color })}
                    onCommitOpacity={(opacity) => {
                      const result = applyColorOpacity(layer.color, opacity);
                      if (!result.ok) return false;
                      commitLayer(index, { ...layer, color: result.value });
                    }} />
                </ControlSurface>
              </Tooltip>
              {remove}
            </div>
          );
        })}
      </div> : null}
    </div>
  );
}
