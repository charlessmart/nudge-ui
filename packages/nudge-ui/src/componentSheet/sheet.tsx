import {
  Component,
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type { ComponentContract } from "../inspector/componentSemantics/types.ts";
import {
  VARIANT_ATTRIBUTE,
  variantAttributeValue,
  variantTokensForProps,
} from "../inspector/componentSemantics/variantMarkers.ts";
import {
  cellProps,
  planSheetLayout,
  type DocumentPseudos,
} from "./model.ts";
import { buildSheetSetupPrompt } from "./setupPrompt.ts";
import { isPackageComponent } from "../inspector/library/componentLibrary.ts";
import { headingRule } from "../inspector/ui/headingStyle.ts";
import { NATIVE_INTERACTION_ATTRIBUTE } from "../inspector/overlay/clickPolicy.ts";
import { isolateTypingKeys } from "../inspector/shell/shortcuts.ts";
import { ColorPickerPanel } from "../inspector/ui/ColorPickerPanel.tsx";
import { InspectorPopover } from "../inspector/ui/InspectorPopover.tsx";
import { Button } from "../inspector/ui/Button.tsx";
import { PortalContainerContext } from "../inspector/ui/portalContainer.ts";
import { parseCssColor } from "../inspector/ui/colorModel.ts";
import foundationStyles from "../inspector/ui/Foundation.css?inline";
import controlSurfaceStyles from "../inspector/ui/ControlSurface.css?inline";
import textInputStyles from "../inspector/ui/TextInput.css?inline";
import buttonStyles from "../inspector/ui/Button.css?inline";
import iconButtonStyles from "../inspector/ui/IconButton.css?inline";
import selectStyles from "../inspector/ui/Select.css?inline";
import popoverListboxStyles from "../inspector/ui/PopoverListbox.css?inline";
import menuScrollbarStyles from "../inspector/ui/MenuScrollbar.css?inline";
import scrollFadeStyles from "../inspector/ui/ScrollFade.css?inline";
import inspectorPopoverStyles from "../inspector/ui/InspectorPopover.css?inline";
import sliderStyles from "../inspector/ui/Slider.css?inline";
import rollingTextStyles from "../inspector/ui/RollingText.css?inline";
import tooltipStyles from "../inspector/ui/Tooltip.css?inline";
import colorPickerPanelStyles from "../inspector/ui/ColorPickerPanel.css?inline";
import { readSheetHash, SHEET_BLOCK_ATTRIBUTE, SHEET_DRAW_EVENT, SHEET_GROUP_PARAMETER } from "./group.ts";
import {
  buildStateStyles,
  emptyStateSelectors,
  statesUsedWithin,
  type RuleLike,
  type StateSelectors,
} from "./stateStyles.ts";

const NO_PSEUDOS: DocumentPseudos = { hover: false, focus: false, active: false, disabled: false };

export type SheetComponentLoader = () => Promise<unknown>;

export type SheetWrapperComponent = ComponentType<{
  children?: ReactNode;
  component: { id: string; name: string };
}>;

export interface SheetWrapperOptions {
  file: string;
  load: (() => Promise<unknown>) | null;
}

export interface MountComponentSheetOptions {
  contracts: readonly ComponentContract[];
  loaders: Readonly<Record<string, SheetComponentLoader>>;
  componentId: string | null;
  sheetWrapper?: SheetWrapperOptions;
  container?: HTMLElement;
}

const STATES_ATTRIBUTE = "sheet-states";
const CHROME_ATTRIBUTE = "sheet-chrome";

const CHROME_CSS = `
.nudge-sheet { --sheet-bg: #f5f5f5; --sheet-text: #1f1f1f; --sheet-muted: #8a8a8a; --sheet-line: #e2e2e2; --sheet-set: #9747ff; --sheet-control: #ffffff; }
.nudge-sheet[data-theme="dark"] { --sheet-bg: #1e1e1e; --sheet-text: #f2f2f2; --sheet-muted: #9a9a9a; --sheet-line: #333333; --sheet-set: #a97cff; --sheet-control: #2c2c2c; }
html, body { margin: 0; }
.nudge-sheet { box-sizing: border-box; min-height: 100vh; padding: 56px 48px 72px; background: var(--sheet-bg); color: var(--sheet-text); font: 13px/1.4 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.nudge-sheet *, .nudge-sheet *::before, .nudge-sheet *::after { box-sizing: border-box; }
.nudge-sheet-header { margin-bottom: 40px; user-select: none; }
.nudge-sheet-title { margin: 0; color: var(--sheet-text); }
${headingRule(".nudge-sheet-title")}
.nudge-sheet-meta { margin: 2px 0 0; font-size: 12px; color: var(--sheet-muted); }
.nudge-sheet-note { display: flex; align-items: center; gap: 6px; margin: 12px 0 0; font-size: 12px; color: var(--sheet-muted); }
.nudge-sheet-note svg { flex-shrink: 0; }
.nudge-sheet-background { position: relative; display: flex; align-items: center; gap: 8px; width: max-content; margin-bottom: 12px; font-size: 12px; color: var(--sheet-muted); }
.nudge-sheet-background button { margin: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.nudge-sheet-background button:focus-visible { outline: 2px solid var(--sheet-set); outline-offset: 2px; }
.nudge-sheet-swatch { display: block; width: 16px; height: 16px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgb(127 127 127 / 45%); }
.nudge-sheet-grid { display: grid; column-gap: 8px; row-gap: 4px; align-items: center; width: max-content; }
.nudge-sheet-set { position: relative; grid-row: 2 / -1; grid-column: 2 / -1; align-self: stretch; margin: -8px -12px; border: 1px dashed var(--sheet-set); border-radius: 6px; pointer-events: none; }
.nudge-sheet-set[data-read-only] { --sheet-set: var(--sheet-muted); }
.nudge-sheet-set-label { position: absolute; bottom: 100%; left: -1px; display: flex; align-items: center; gap: 4px; padding-bottom: 2px; color: var(--sheet-set); font-size: 12px; font-weight: 500; white-space: nowrap; user-select: none; }
.nudge-sheet-colhead { padding: 0 8px 28px; font-size: 12px; font-weight: 500; color: var(--sheet-muted); text-align: center; user-select: none; }
.nudge-sheet-rowlabel { padding-right: 40px; font-size: 13px; color: var(--sheet-muted); white-space: nowrap; user-select: none; }
.nudge-sheet-cell { display: flex; align-items: center; justify-content: center; min-width: 140px; min-height: 72px; padding: 16px 20px; }
.nudge-sheet-needs { padding: 3px 8px; border: 1px dashed var(--sheet-muted); border-radius: 4px; font-size: 11px; color: var(--sheet-muted); cursor: help; }
.nudge-sheet-setup { display: flex; align-items: center; gap: 12px; width: max-content; max-width: 100%; margin: -16px 0 32px; padding: 8px 8px 8px 12px; border: 1px solid var(--sheet-line); border-radius: 8px; background: var(--sheet-control); color: var(--sheet-text); font-size: 12px; }
.nudge-sheet-setup button { padding: 4px 10px; border: 0; border-radius: 6px; background: var(--sheet-set); color: #ffffff; font: 500 12px/1.2 inherit; font-family: inherit; cursor: pointer; }
.nudge-sheet-message { max-width: 520px; padding: 24px 0; font-size: 14px; color: var(--sheet-muted); }
.nudge-sheet-message a { color: var(--sheet-text); }
.nudge-sheet--group { width: 100%; min-height: 0; padding: 48px; }
.nudge-sheet-group-header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 32px; user-select: none; }
.nudge-sheet-group-header .nudge-sheet-background { align-self: center; margin: 0 0 0 auto; }
.nudge-sheet-blocks { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 32px; }
.nudge-sheet-block { min-width: 320px; max-width: 100%; border-radius: 12px; box-shadow: 0 0 0 1px rgb(127 127 127 / 25%); overflow: clip; }
.nudge-sheet-block > .nudge-sheet { min-height: 0; padding: 32px 40px 40px; }
.nudge-sheet-block .nudge-sheet-header { margin-bottom: 28px; }
.nudge-sheet-block .nudge-sheet-title { font-size: 18px; }
/* What fills the window would fill the sheet, and grow it without end. What is fixed stays in its cell. */
.nudge-sheet-block .nudge-sheet-cell { max-width: 1200px; max-height: 640px; overflow: clip; overflow-clip-margin: 24px; contain: layout; }
.nudge-sheet-pending { display: grid; align-content: center; justify-items: center; min-width: 320px; min-height: 200px; padding: 24px; color: var(--sheet-muted, #8a8a8a); }
.nudge-sheet-list { margin: 12px 0 0; padding: 0; list-style: none; }
.nudge-sheet-list li { margin: 4px 0; }
`;

export function mountComponentSheet(options: MountComponentSheetOptions): () => void {
  installChrome();
  const container = options.container ?? document.getElementById("root") ?? document.body;
  const root = createRoot(container);
  root.render(createElement(ComponentSheetPage, options));
  return () => root.unmount();
}

function installChrome(): void {
  if (document.querySelector(`style[data-nudge-ui="${CHROME_ATTRIBUTE}"]`)) return;
  const style = document.createElement("style");
  style.setAttribute("data-nudge-ui", CHROME_ATTRIBUTE);
  style.textContent = CHROME_CSS;
  document.head.insertBefore(style, document.head.firstChild);
}

function ownStateSheet(): HTMLStyleElement | null {
  return document.head.querySelector<HTMLStyleElement>(`style[data-nudge-ui="${STATES_ATTRIBUTE}"]`);
}

function isOwnSheet(sheet: CSSStyleSheet): boolean {
  const owner = sheet.ownerNode;
  return owner instanceof Element && (
    owner.getAttribute("data-nudge-ui") === STATES_ATTRIBUTE
    || owner.getAttribute("data-nudge-ui") === CHROME_ATTRIBUTE
  );
}

function readableRules(sheet: CSSStyleSheet): ArrayLike<RuleLike> | null {
  try {
    return sheet.cssRules as unknown as ArrayLike<RuleLike>;
  } catch {
    return null;
  }
}

function documentRuleLists(): Array<ArrayLike<RuleLike>> {
  const lists: Array<ArrayLike<RuleLike>> = [];
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    if (isOwnSheet(sheet)) continue;
    const rules = readableRules(sheet);
    if (rules) lists.push(rules);
  }
  return lists;
}

function useStateSelectors(): StateSelectors {
  const [selectors, setSelectors] = useState<StateSelectors>(emptyStateSelectors);
  useEffect(() => {
    // A timer, not requestAnimationFrame: browsers pause frames in hidden or off-screen iframes, and a sheet often is one.
    let frame: ReturnType<typeof setTimeout> | null = null;
    let lastCss = "";
    function rebuild(): void {
      frame = null;
      const { css, selectors: next } = buildStateStyles(documentRuleLists());
      let style = ownStateSheet();
      if (!style) {
        style = document.createElement("style");
        style.setAttribute("data-nudge-ui", STATES_ATTRIBUTE);
        document.head.append(style);
      }
      // Sits just before Nudge's managed sheet, as the authored CSS does; that sheet keeps itself last, so chasing it would loop.
      const managed = document.head.querySelector(`style[data-nudge-ui="managed"]`);
      if (managed && style.nextElementSibling !== managed) document.head.insertBefore(style, managed);
      if (css !== lastCss) {
        style.textContent = css;
        lastCss = css;
        setSelectors(next);
      }
    }
    function schedule(): void {
      if (frame === null) frame = setTimeout(rebuild, 16);
    }
    const observer = new MutationObserver((records) => {
      const own = ownStateSheet();
      const foreign = records.some((record) => {
        if (own && (record.target === own || own.contains(record.target))) return false;
        const touched = [...record.addedNodes, ...record.removedNodes];
        return !(touched.length > 0 && touched.every((node) => node === own));
      });
      if (foreign) schedule();
    });
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    schedule();
    return () => {
      observer.disconnect();
      if (frame !== null) clearTimeout(frame);
    };
  }, []);
  return selectors;
}

class CellBoundary extends Component<
  { children?: ReactNode; cellKey: string; onFailure(cellKey: string, message: string): void },
  { message: string | null }
> {
  override state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown): { message: string } {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.props.onFailure(this.props.cellKey, error instanceof Error ? error.message : String(error));
  }

  override render(): ReactNode {
    if (this.state.message === null) return this.props.children;
    return createElement(
      "span",
      { className: "nudge-sheet-needs", "data-nudge-ui-sheet-chrome": "", title: this.state.message },
      "Can't render",
    );
  }
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; component: ComponentType<Record<string, unknown>> }
  | { status: "error"; message: string };

function useLoadedComponent(loader: SheetComponentLoader | undefined): LoadState {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    if (!loader) {
      setState({ status: "error", message: "This component cannot be imported." });
      return;
    }
    loader().then((component) => {
      if (cancelled) return;
      if (component === undefined || component === null) {
        setState({ status: "error", message: "The module does not export this component." });
      } else {
        setState({ status: "ready", component: component as ComponentType<Record<string, unknown>> });
      }
    }, (error: unknown) => {
      if (!cancelled) {
        setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loader]);
  return state;
}

type WrapperState =
  | { status: "none" }
  | { status: "loading" }
  | { status: "ready"; component: SheetWrapperComponent | null }
  | { status: "error"; message: string };

function useSheetWrapper(options: SheetWrapperOptions | undefined): WrapperState {
  const load = options?.load ?? null;
  const [state, setState] = useState<WrapperState>(load ? { status: "loading" } : { status: "none" });
  useEffect(() => {
    let cancelled = false;
    if (!load) {
      setState({ status: "none" });
      return;
    }
    setState({ status: "loading" });
    load().then((component) => {
      if (!cancelled) {
        setState({ status: "ready", component: typeof component === "function" || (typeof component === "object" && component !== null) ? component as SheetWrapperComponent : null });
      }
    }, (error: unknown) => {
      if (!cancelled) setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
    });
    return () => {
      cancelled = true;
    };
  }, [load]);
  return state;
}

const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

/** Missing sprite symbols draw nothing and throw nothing, so they never reach a cell's error boundary. */
export function missingSpriteSymbols(scope: ParentNode, document: Document): string[] {
  const missing = new Set<string>();
  for (const use of scope.querySelectorAll("use")) {
    const href = use.getAttribute("href") ?? use.getAttributeNS(XLINK_NAMESPACE, "href");
    if (!href || !href.startsWith("#") || href.length < 2) continue;
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
    }
    if (!document.getElementById(id)) missing.add(id);
  }
  return [...missing];
}

const NO_SYMBOLS: readonly string[] = [];

function useMissingSpriteSymbols(grid: HTMLElement | null): readonly string[] {
  const [symbols, setSymbols] = useState<readonly string[]>(NO_SYMBOLS);
  useEffect(() => {
    if (!grid) {
      setSymbols(NO_SYMBOLS);
      return;
    }
    const scope = grid;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function scan(): void {
      timer = null;
      const next = missingSpriteSymbols(scope, document);
      setSymbols((current) => current.length === next.length && current.every((id, index) => id === next[index])
        ? current
        : next.length === 0 ? NO_SYMBOLS : next);
    }
    function schedule(): void {
      if (timer === null) timer = setTimeout(scan, 50);
    }
    const observer = new MutationObserver(schedule);
    observer.observe(scope, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    // Applications often inline their sprite at the end of the body once it loads.
    observer.observe(document.body, { childList: true });
    schedule();
    return () => {
      observer.disconnect();
      if (timer !== null) clearTimeout(timer);
    };
  }, [grid]);
  return symbols;
}

const LOCK_ICON = createElement(
  "svg",
  { width: 12, height: 12, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
  createElement("rect", { x: 3, y: 7, width: 10, height: 7, rx: 1.5, stroke: "currentColor", strokeWidth: 1.5 }),
  createElement("path", { d: "M5.5 7V5a2.5 2.5 0 0 1 5 0v2", stroke: "currentColor", strokeWidth: 1.5 }),
);

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

type SheetBackground = "auto" | (string & {});
const BACKGROUND_STORAGE_KEY = "nudge-ui:component-sheet-background";

function readStoredBackground(): SheetBackground {
  try {
    const stored = localStorage.getItem(BACKGROUND_STORAGE_KEY);
    return stored && CSS.supports("color", stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

function useSheetBackground(): [SheetBackground, (background: SheetBackground) => void] {
  const [background, setBackground] = useState<SheetBackground>(readStoredBackground);
  return [background, (next) => {
    setBackground(next);
    try {
      if (next === "auto") localStorage.removeItem(BACKGROUND_STORAGE_KEY);
      else localStorage.setItem(BACKGROUND_STORAGE_KEY, next);
    } catch {
    }
  }];
}

const PICKER_STYLES = [
  foundationStyles,
  controlSurfaceStyles,
  textInputStyles,
  buttonStyles,
  iconButtonStyles,
  selectStyles,
  popoverListboxStyles,
  menuScrollbarStyles,
  scrollFadeStyles,
  inspectorPopoverStyles,
  sliderStyles,
  rollingTextStyles,
  tooltipStyles,
  colorPickerPanelStyles,
  `.sheet-background-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-8);
    padding: var(--space-12);
    border-top: 1px solid var(--border-subtle);
  }`,
].join("\n");

/** Shadow root carries the inspector stylesheets without leaking into the application or inheriting its CSS. */
function usePickerShadowRoot(): ShadowRoot | null {
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  useLayoutEffect(() => {
    const host = document.createElement("div");
    host.setAttribute("data-nudge-ui-sheet-chrome", "");
    host.setAttribute(NATIVE_INTERACTION_ATTRIBUTE, "");
    // Fixed at the origin, so the popup positions from the viewport and focusing it never scrolls the sheet.
    host.style.cssText = "position: fixed; top: 0; left: 0; z-index: 2147483000;";
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PICKER_STYLES;
    root.append(style);
    const releaseTyping = isolateTypingKeys(root);
    setShadow(root);
    return () => {
      releaseTyping();
      host.remove();
    };
  }, []);
  return shadow;
}

function BackgroundPicker({ background, color, onChange }: {
  background: SheetBackground;
  color: string;
  onChange: (background: SheetBackground) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const shadow = usePickerShadowRoot();
  const label = background === "auto" ? "Auto" : background;

  return chrome(
    "div",
    "nudge-sheet-background",
    createElement(
      PortalContainerContext.Provider,
      { value: shadow },
      createElement(
        InspectorPopover,
        {
          open: open && shadow !== null,
          onOpenChange: setOpen,
          side: "bottom",
          align: "start",
          sideOffset: 8,
          popupClassName: "inspector-popover__popup--fit",
          "data-test": "sheet-background-picker",
          triggerElement: chrome("button", "nudge-sheet-trigger", chrome("span", "nudge-sheet-swatch", null, {
            style: { background: color },
          }), {
            type: "button",
            "aria-label": `Sheet background: ${label}`,
            title: `Sheet background: ${label}`,
            "data-test": "sheet-background",
          }),
          children: [
            createElement(ColorPickerPanel, { key: "panel", value: color, onChange }),
            createElement(
              "div",
              { key: "actions", className: "sheet-background-actions" },
              createElement(Button, {
                type: "button",
                disabled: background === "auto",
                "data-test": "sheet-background-auto",
                onClick: () => onChange("auto"),
              }, "Reset"),
              createElement(Button, {
                type: "button",
                variant: "primary",
                "data-test": "sheet-background-confirm",
                onClick: () => setOpen(false),
              }, "Confirm"),
            ),
          ],
        },
      ),
    ),
    { [NATIVE_INTERACTION_ATTRIBUTE]: "" },
  );
}

function colorLuminance(color: string): number | null {
  const rgba = parseCssColor(color);
  return rgba ? luminance(`rgb(${rgba.r}, ${rgba.g}, ${rgba.b})`) : null;
}

function luminance(color: string): number | null {
  const channels = color.match(/[\d.]+/g)?.map(Number);
  if (!channels || channels.length < 3) return null;
  if (channels.length > 3 && channels[3] === 0) return null;
  const [red, green, blue] = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function paintsSurface(element: Element): boolean {
  return luminance(getComputedStyle(element).backgroundColor) !== null
    || luminance(getComputedStyle(element, "::before").backgroundColor) !== null
    || luminance(getComputedStyle(element, "::after").backgroundColor) !== null;
}

export function prefersDarkBackdrop(cells: readonly Element[], pageIsDark?: boolean): boolean {
  let lightText = 0;
  let darkText = 0;
  const surfaces: number[] = [];
  for (const cell of cells) {
    for (const element of cell.querySelectorAll("*")) {
      if (element.closest("[data-nudge-ui-sheet-chrome]")) continue;
      const style = getComputedStyle(element);
      const surface = luminance(style.backgroundColor);
      if (surface !== null) {
        surfaces.push(surface);
        continue;
      }
      const hasText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      if (!hasText) continue;
      let painted = paintsSurface(element);
      for (let parent = element.parentElement; !painted && parent && parent !== cell; parent = parent.parentElement) {
        painted = paintsSurface(parent);
      }
      if (painted) continue;
      const text = luminance(style.color);
      if (text === null) continue;
      // Above this luminance, text contrasts more with black than with white.
      if (text > 0.179) lightText++;
      else darkText++;
    }
  }
  if (lightText !== darkText) return lightText > darkText;
  if (pageIsDark !== undefined) return pageIsDark;
  if (surfaces.length === 0) return false;
  return surfaces.reduce((sum, value) => sum + value, 0) / surfaces.length < 0.2;
}

function chrome(tag: string, className: string, children: ReactNode, extra: Record<string, unknown> = {}) {
  return createElement(tag, { className, "data-nudge-ui-sheet-chrome": "", ...extra }, children);
}

function message(text: ReactNode, extra?: ReactNode) {
  return createElement(
    "main",
    { className: "nudge-sheet" },
    createElement("div", { className: "nudge-sheet-message", "data-nudge-ui-sheet-chrome": "" }, text, extra),
  );
}

/** What the components on one page have in common. */
interface SheetPage {
  readonly stateSelectors: StateSelectors;
  readonly wrapper: WrapperState;
  readonly background: SheetBackground;
  readonly setBackground: (background: SheetBackground) => void;
  /** Goes up when what is around the components changes. */
  readonly rootRevision: number;
}

function useSheetPage(options: MountComponentSheetOptions): SheetPage {
  const stateSelectors = useStateSelectors();
  const wrapper = useSheetWrapper(options.sheetWrapper);
  const [background, setBackground] = useSheetBackground();
  // The editor copies the application's root theme attributes in after mount, which repaints every cell.
  const [rootRevision, setRootRevision] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setRootRevision((revision) => revision + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-mode", "data-color-scheme"] });
    observer.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "data-mode", "data-color-scheme"] });
    // A frame that is hidden or unsized has no layout, so container-query styles only apply once it gets a width.
    let width = -1;
    const resize = new ResizeObserver(() => {
      if (document.documentElement.clientWidth === width) return;
      width = document.documentElement.clientWidth;
      setRootRevision((revision) => revision + 1);
    });
    resize.observe(document.documentElement);
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  }, []);
  return { stateSelectors, wrapper, background, setBackground, rootRevision };
}

function ComponentSheetPage(options: MountComponentSheetOptions): ReactNode {
  const page = useSheetPage(options);
  if (new URLSearchParams(window.location.search).has(SHEET_GROUP_PARAMETER)) return createElement(GroupSheet, { options, page });
  return createElement(ComponentSheet, { options, page, componentId: options.componentId });
}

/** How many components are drawn before the page gets to answer again. */
const DRAWN_AT_ONCE = 2;

/** All the components of a group on one page. Each is drawn once it comes into view, and a few at a time. */
function GroupSheet({ options, page }: { options: MountComponentSheetOptions; page: SheetPage }): ReactNode {
  const [group, setGroup] = useState(() => readSheetHash(window.location.hash));
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(() => new Set());
  const queue = useRef(new Set<string>());
  const known = new Set(options.contracts.map((contract) => contract.componentId));
  const members = group.members.filter((member) => known.has(member));

  useEffect(() => {
    const follow = (): void => setGroup(readSheetHash(window.location.hash));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const draw = (): void => {
      timer = null;
      const next = [...queue.current].slice(0, DRAWN_AT_ONCE);
      next.forEach((id) => queue.current.delete(id));
      if (next.length > 0) setDrawn((current) => new Set([...current, ...next]));
      if (queue.current.size > 0) timer = setTimeout(draw, 30);
    };
    const request = (id: string | null, first = false): void => {
      if (!id) return;
      queue.current = new Set(first ? [id, ...queue.current] : [...queue.current, id]);
      timer ??= setTimeout(draw, 0);
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        request(entry.target.getAttribute(SHEET_BLOCK_ATTRIBUTE));
      }
    });
    for (const block of document.querySelectorAll(`[${SHEET_BLOCK_ATTRIBUTE}]`)) observer.observe(block);
    const asked = (event: Event): void => request((event as CustomEvent<string>).detail, true);
    document.addEventListener(SHEET_DRAW_EVENT, asked);
    return () => {
      observer.disconnect();
      document.removeEventListener(SHEET_DRAW_EVENT, asked);
      if (timer !== null) clearTimeout(timer);
    };
  }, [group]);

  return createElement(
    "main",
    { className: "nudge-sheet nudge-sheet--group", "data-nudge-ui-component-sheet": "" },
    chrome("header", "nudge-sheet-group-header", [
      chrome("div", "nudge-sheet-title", group.name, { key: "name", role: "heading", "aria-level": 1 }),
      chrome("p", "nudge-sheet-meta", members.length === 1 ? "1 component" : `${members.length} components`, { key: "count" }),
      createElement(BackgroundPicker, {
        key: "background",
        background: page.background,
        color: page.background === "auto" ? "#f5f5f5" : page.background,
        onChange: page.setBackground,
      }),
    ]),
    createElement(
      "div",
      { className: "nudge-sheet-blocks" },
      members.map((id) => createElement(
        "section",
        { key: id, className: "nudge-sheet-block", [SHEET_BLOCK_ATTRIBUTE]: id },
        drawn.has(id)
          ? createElement(ComponentSheet, { options, page, componentId: id, inGroup: true })
          : chrome("div", "nudge-sheet-pending", options.contracts.find((contract) => contract.componentId === id)?.name),
      )),
    ),
  );
}

function ComponentSheet({ options, page, componentId, inGroup = false }: {
  options: MountComponentSheetOptions;
  page: SheetPage;
  componentId: string | null;
  /** The group has the controls that go for all of its components. */
  inGroup?: boolean;
}): ReactNode {
  const { contracts, loaders } = options;
  const { stateSelectors, wrapper, background, setBackground, rootRevision } = page;
  const contract = contracts.find((candidate) => candidate.componentId === componentId);
  const [pseudos, setPseudos] = useState<DocumentPseudos>(NO_PSEUDOS);
  const loaded = useLoadedComponent(contract ? loaders[contract.componentId] : undefined);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [copied, setCopied] = useState(false);
  const reportFailure = useCallback((cellKey: string, failure: string) => {
    setFailures((current) => new Map(current).set(cellKey, failure));
  }, []);
  // Reset while rendering, not in an effect, so the reset lands before new cells report failures as they mount.
  const generation = `${contract?.componentId ?? ""}|${wrapper.status}`;
  const [seenGeneration, setSeenGeneration] = useState(generation);
  if (seenGeneration !== generation) {
    setSeenGeneration(generation);
    setFailures(new Map());
    setCopied(false);
  }
  const [autoDark, setAutoDark] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  // State, not only a ref, so the sprite scan restarts on the grid that replaces a loading message.
  const [gridElement, setGridElement] = useState<HTMLDivElement | null>(null);
  const gridCallback = useCallback((element: HTMLDivElement | null) => {
    gridRef.current = element;
    setGridElement(element);
  }, []);
  const missingSymbols = useMissingSpriteSymbols(gridElement);
  const [appBackdrop, setAppBackdrop] = useState<string | null>(null);
  useLayoutEffect(() => {
    const page = [document.body, document.documentElement]
      .map((element) => getComputedStyle(element).backgroundColor)
      .find((color) => luminance(color) !== null) ?? null;
    const pageIsDark = page ? luminance(page)! < 0.4 : undefined;
    const grid = gridRef.current;
    // Auto is worked out whatever the choice, so the picker's Auto option previews the colour it would use.
    if (!grid) return;
    const nextDark = prefersDarkBackdrop([...grid.querySelectorAll('[data-nudge-ui-sheet-state="base"]')], pageIsDark);
    setAutoDark(nextDark);
    setAppBackdrop(page && pageIsDark === nextDark ? page : null);
  }, [background, loaded.status, contract?.componentId, rootRevision, stateSelectors]);
  const dark = background === "auto" ? autoDark : (colorLuminance(background) ?? 1) < 0.4;
  const backdrop = background === "auto" ? appBackdrop : background;
  const swatchColor = background === "auto" ? appBackdrop ?? (autoDark ? "#1e1e1e" : "#f5f5f5") : background;
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const next = statesUsedWithin([...grid.querySelectorAll('[data-nudge-ui-sheet-state="base"]')], stateSelectors);
    setPseudos((current) => (["hover", "focus", "active", "disabled"] as const).every((state) => current[state] === next[state]) ? current : next);
  }, [stateSelectors, loaded.status, contract?.componentId]);

  if (!contract) {
    return message(
      componentId ? `No component named "${componentId}" was found.` : "Choose a component to preview.",
      contracts.length > 0
        ? createElement(
          "ul",
          { className: "nudge-sheet-list" },
          contracts.slice(0, 50).map((candidate) =>
            createElement(
              "li",
              { key: candidate.componentId },
              createElement(
                "a",
                { href: `?component=${encodeURIComponent(candidate.componentId)}` },
                candidate.name,
              ),
            )),
        )
        : null,
    );
  }

  const fromPackage = isPackageComponent(contract);
  const header = createElement(
    "header",
    { className: "nudge-sheet-header", "data-nudge-ui-sheet-chrome": "" },
    inGroup ? null : createElement(BackgroundPicker, { background, color: swatchColor, onChange: setBackground }),
    chrome("div", "nudge-sheet-title", contract.name, { role: "heading", "aria-level": 1 }),
    chrome("p", "nudge-sheet-meta", contract.file),
    fromPackage
      ? createElement(
        "p",
        { className: "nudge-sheet-note", role: "note", "data-nudge-ui-sheet-chrome": "", "data-test": "sheet-read-only" },
        LOCK_ICON,
        `${contract.name} comes from an external package, so style edits can't be applied here.`,
      )
      : null,
  );

  let body: ReactNode;
  let totalCells = 0;
  if (loaded.status === "loading" || wrapper.status === "loading") {
    body = chrome("div", "nudge-sheet-message", "Loading component…");
  } else if (loaded.status === "error") {
    body = chrome("div", "nudge-sheet-message", `Could not load ${contract.name}: ${loaded.message}`);
  } else {
    const { rows, columns } = planSheetLayout(contract, pseudos);
    totalCells = rows.length * columns.length;
    const cells: ReactNode[] = [
      chrome("div", "nudge-sheet-set", chrome("span", "nudge-sheet-set-label", `\u2756 ${contract.name}`), {
        key: "set",
        "aria-hidden": true,
        ...(fromPackage ? { "data-read-only": "" } : {}),
      }),
      ...columns.map((column, columnIndex) => chrome("div", "nudge-sheet-colhead", column.label, {
        key: `h-${column.state}-${column.label}`,
        style: { gridRow: 1, gridColumn: columnIndex + 2 },
      })),
    ];
    for (const [rowIndex, row] of rows.entries()) {
      cells.push(chrome("div", "nudge-sheet-rowlabel", row.label, { key: `l-${row.label}`, style: { gridRow: rowIndex + 2, gridColumn: 1 } }));
      for (const [columnIndex, column] of columns.entries()) {
        const props = cellProps(contract, row, column);
        cells.push(createElement(
          "div",
          {
            key: `c-${row.label}-${column.state}-${column.label}`,
            className: "nudge-sheet-cell",
            style: { gridRow: rowIndex + 2, gridColumn: columnIndex + 2 },
            "data-nudge-ui-sheet-cell": "",
            "data-nudge-ui-sheet-state": column.state,
            [VARIANT_ATTRIBUTE]: variantAttributeValue(variantTokensForProps(contract, props)),
          },
          createElement(
            CellBoundary,
            { cellKey: `${row.label}|${column.state}|${column.label}`, onFailure: reportFailure },
            wrapper.status === "ready" && wrapper.component
              ? createElement(
                wrapper.component,
                { component: { id: contract.componentId, name: contract.name } },
                createElement(loaded.component, props),
              )
              : createElement(loaded.component, props),
          ),
        ));
      }
    }
    body = createElement(
      "div",
      {
        ref: gridCallback,
        className: "nudge-sheet-grid",
        style: {
          gridTemplateColumns: `auto repeat(${columns.length}, auto)`,
          gridTemplateRows: `auto repeat(${rows.length}, auto)`,
        },
      },
      cells,
    );
  }

  const wrapperError = wrapper.status === "error" ? wrapper.message : null;
  const setup = options.sheetWrapper;
  const banner = setup && (failures.size > 0 || wrapperError !== null || missingSymbols.length > 0)
    ? createElement(
      "div",
      { className: "nudge-sheet-setup", role: "status", "data-nudge-ui-sheet-chrome": "", "data-test": "sheet-setup" },
      createElement(
        "span",
        null,
        wrapperError !== null
          ? `${setup.file} did not load.`
          : failures.size > 0
            ? `${failures.size} of ${totalCells} cells can't render.`
            : "Icons are blank because their sprite isn't on this page.",
      ),
      createElement(
        "button",
        {
          type: "button",
          "data-nudge-ui-sheet-chrome": "",
          "data-test": "sheet-setup-copy",
          onClick: () => {
            const prompt = buildSheetSetupPrompt({
              component: { name: contract.name, file: contract.file },
              errors: [...failures.values()],
              failedCells: failures.size,
              totalCells,
              wrapperFile: setup.file,
              wrapperExists: setup.load !== null,
              wrapperError,
              missingSymbols,
            });
            void copyText(prompt).then((ok) => setCopied(ok));
          },
        },
        copied ? "Copied" : "Copy setup prompt",
      ),
    )
    : null;

  return createElement(
    "div",
    {
      className: "nudge-sheet",
      "data-theme": dark ? "dark" : "light",
      "data-nudge-ui-component-sheet": contract.componentId,
      style: backdrop ? { "--sheet-bg": backdrop } : undefined,
    },
    header,
    banner,
    body,
  );
}
