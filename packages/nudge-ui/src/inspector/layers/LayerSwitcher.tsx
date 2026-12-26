import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { IconDots, IconStack2 } from "@tabler/icons-react";
import { computeHierarchy, computeTrackedChildren, hasExpandableChildren, type TrackedChildren } from "../selection/hierarchy.ts";
import { isPageTarget } from "../selection/pageTarget.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { getElementWindow } from "../runtime/domRealm.ts";
import { tagRuntimeChildren } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { InspectorPopover } from "../ui/InspectorPopover.tsx";
import { LAYER_INDENT, LayerRow } from "./LayerRow.tsx";
import { clearHoveredLayer, setHoveredLayer } from "./layerHoverStore.ts";

/** The wrapper or container someone wants is usually this close; the rest wait behind a "more" row. */
const NEAR_PARENTS = 4;

function centerInPopup(row: Element | null | undefined, popup: HTMLElement | null | undefined): void {
  if (!row || !popup) return;
  const box = row.getBoundingClientRect();
  const view = popup.getBoundingClientRect();
  popup.scrollTop += box.top + box.height / 2 - (view.top + view.height / 2);
}

function SwitcherLayers({ element, onDone }: { readonly element: HTMLElement; readonly onDone: () => void }): ReactElement {
  const listRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<ReadonlySet<HTMLElement>>(new Set());
  const [showOuter, setShowOuter] = useState(false);
  const ancestors = isPageTarget(element) ? [] : [element.ownerDocument.body, ...computeHierarchy(element).slice(1).reverse()];
  // A "1 more" row would take the place of the parent it hides.
  const outerCount = ancestors.length > NEAR_PARENTS + 1 ? ancestors.length - NEAR_PARENTS : 0;

  useEffect(() => () => setHoveredLayer(null), []);

  // The page is usually in a frame, whose presses the popover cannot see.
  useEffect(() => {
    const view = getElementWindow(element);
    const closeOnPagePress = (event: PointerEvent): void => {
      const insideNudge = event.composedPath().some((target) => (target as Partial<Element>).id === "nudge-ui-root");
      if (!insideNudge) onDone();
    };
    view.addEventListener("pointerdown", closeOnPagePress, true);
    return () => view.removeEventListener("pointerdown", closeOnPagePress, true);
  }, [element, onDone]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!showOuter) {
      centerInPopup(list?.querySelector('[data-current="true"]'), list?.parentElement);
      return;
    }
    // The pressed row is gone, so focus and view move to the closest parent it revealed.
    const rows = list?.querySelectorAll<HTMLElement>('[data-test="layer-switcher-item"]');
    const revealed = rows?.[outerCount - 1];
    revealed?.focus({ preventScroll: true });
    centerInPopup(revealed, list?.parentElement);
    // Only opening the menu or revealing parents moves the view.
  }, [showOuter]);

  const toggle = (layer: HTMLElement): void => {
    if (!opened.has(layer)) tagRuntimeChildren(layer);
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(layer)) next.add(layer);
      return next;
    });
  };

  const renderRow = (key: string, layer: HTMLElement, depth: number, expandable = false): ReactElement => (
    <LayerRow
      key={key}
      element={layer}
      depth={depth}
      current={layer === element}
      expanded={expandable ? opened.has(layer) : undefined}
      onToggle={() => toggle(layer)}
      onHover={(hovered) => {
        if (hovered) setHoveredLayer(hovered);
        else clearHoveredLayer(layer);
      }}
      onSelect={() => {
        const resolved = resolveSelectionFromElement(layer);
        if (resolved) setSelectedElement(resolved);
        onDone();
      }}
      testPrefix="layer-switcher"
    />
  );

  const renderChildren = (list: TrackedChildren, depth: number, path: string): ReactElement[] => [
    ...list.elements.flatMap((child, index) => {
      const key = `${path}/${index}`;
      return [
        renderRow(key, child, depth, hasExpandableChildren(child)),
        ...(opened.has(child) ? renderChildren(computeTrackedChildren(child), depth + 1, key) : []),
      ];
    }),
    ...(list.hidden > 0
      ? [<p key={`${path}/more`} className="navigator__more" style={{ paddingLeft: `calc(var(--space-8) + ${depth * LAYER_INDENT}px)` }}>+{list.hidden} more</p>]
      : []),
  ];

  // Outer parents share the first level, so revealing them never shifts the nearby rows sideways.
  const outer = ancestors.slice(0, outerCount);
  const near = ancestors.slice(outerCount);
  const nearDepth = outerCount > 0 ? 1 : 0;
  const currentDepth = nearDepth + near.length;
  return (
    <div ref={listRef} role="tree" aria-label="Layers around the selection" data-test="layer-switcher-list">
      {outerCount > 0 && !showOuter ? (
        <button
          type="button"
          className="layer-row__item layer-switcher__more"
          data-test="layer-switcher-more"
          aria-label={`Show ${outerCount} more parents`}
          onClick={() => setShowOuter(true)}
        >
          <IconDots className="layer-row__icon" size={14} stroke={1.8} aria-hidden="true" />
          <span className="layer-row__label">{outerCount} more</span>
        </button>
      ) : outer.map((ancestor, index) => renderRow(`outer/${index}`, ancestor, 0))}
      {near.map((ancestor, index) => renderRow(`near/${index}`, ancestor, nearDepth + index))}
      {renderRow("current", element, currentDepth)}
      {renderChildren(computeTrackedChildren(element), currentDepth + 1, "down")}
    </div>
  );
}

/** Opens the layers above and below the selection, for moving between them without the panel's full tree. */
export function LayerSwitcher({ element }: { readonly element: HTMLElement }): ReactElement {
  // Remembering the element closes the menu when the selection changes underneath it.
  const [openFor, setOpenFor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpenFor(null), []);
  return (
    <InspectorPopover
      data-test="layer-switcher"
      popupClassName="layer-switcher__popup"
      align="start"
      open={openFor === element}
      onOpenChange={(open) => {
        if (open) tagRuntimeChildren(element);
        setOpenFor(open ? element : null);
      }}
      initialFocus={(popup) => popup.querySelector<HTMLElement>('[data-current="true"]')}
      triggerElement={(
        <button type="button" className="layer-switcher__trigger" aria-label="Switch layer">
          <IconStack2 size={14} aria-hidden="true" />
        </button>
      )}
    >
      <SwitcherLayers element={element} onDone={close} />
    </InspectorPopover>
  );
}
