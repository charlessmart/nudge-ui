import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useHierarchy, useSelectedElement, useSelectedElements, setSelectedElement, toggleSelectedElement } from "../selection/selectionStore.ts";
import { computeTrackedChildren, hasExpandableChildren, type TrackedChildren } from "../selection/hierarchy.ts";
import { tagRuntimeChildren } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { getElementWindow } from "../runtime/domRealm.ts";
import { LAYER_INDENT, LayerRow } from "./LayerRow.tsx";
import { clearHoveredLayer, setHoveredLayer } from "./layerHoverStore.ts";

function useTreeRevision(doc: Document | null): void {
  const [, setRevision] = useState(0);
  useEffect(() => {
    const body = doc?.body;
    if (!body) return;
    const view = getElementWindow(body);
    let scheduled = 0;
    const observer = new view.MutationObserver(() => {
      if (scheduled) return;
      scheduled = view.requestAnimationFrame(() => {
        scheduled = 0;
        setRevision((revision) => revision + 1);
      });
    });
    // Elements join the tree when they get an identity, also when that happens long after they appeared.
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-cid"] });
    tagRuntimeChildren(body);
    return () => {
      observer.disconnect();
      if (scheduled) view.cancelAnimationFrame(scheduled);
    };
  }, [doc]);
}

function isRowInView(row: Element): boolean {
  let parent: Element | null = row.parentElement;
  while (parent) {
    const { overflowY } = getElementWindow(parent).getComputedStyle(parent);
    if ((overflowY === "auto" || overflowY === "scroll") && parent.scrollHeight > parent.clientHeight) {
      const box = row.getBoundingClientRect();
      const view = parent.getBoundingClientRect();
      return box.top >= view.top && box.bottom <= view.bottom;
    }
    parent = parent.parentElement;
  }
  return false;
}

export function LayerTree({ doc }: { readonly doc: Document | null }): ReactElement {
  const selected = useSelectedElement();
  const selectedElements = useSelectedElements();
  const hierarchy = useHierarchy();
  const [opened, setOpened] = useState<ReadonlySet<HTMLElement>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  useTreeRevision(doc);

  // The outline must not outlive the tree when the panel closes or another page becomes active.
  useEffect(() => () => setHoveredLayer(null), [doc]);

  useEffect(() => {
    if (hierarchy.length < 2) return;
    const ancestors = hierarchy.slice(1);
    // A live page tags lazily, so open ancestors with their children identified; this shows the selection's siblings.
    for (const element of ancestors) tagRuntimeChildren(element);
    setOpened((current) => {
      if (ancestors.every((element) => current.has(element))) return current;
      return new Set([...current, ...ancestors]);
    });
  }, [hierarchy]);

  // The tree scrolls to a row only for a new selection; the selection it mounts with counts as already revealed.
  const revealedRef = useRef<HTMLElement | null>(selected?.domElement ?? null);
  useLayoutEffect(() => {
    const element = selected?.domElement ?? null;
    if (element === revealedRef.current) return;
    if (!element) {
      revealedRef.current = null;
      return;
    }
    const row = listRef.current?.querySelector('[data-current="true"]');
    // The row appears once the effect above opens its ancestors; stop waiting when they are all open.
    if (!row && !hierarchy.slice(1).every((ancestor) => opened.has(ancestor))) return;
    revealedRef.current = element;
    if (row && !isRowInView(row)) row.scrollIntoView({ block: "center", inline: "nearest" });
  }, [selected?.domElement, opened, hierarchy]);

  const body = doc?.body;
  if (!body) return <p className="navigator__empty">Open a page to see its layers.</p>;

  const selectedDomElements = new Set(selectedElements.map((element) => element.domElement));

  const toggle = (element: HTMLElement): void => {
    // Identity comes before the row opens, so the children are listable on the render the open triggers.
    if (!opened.has(element)) tagRuntimeChildren(element);
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(element)) next.add(element);
      return next;
    });
  };

  const renderLevel = (list: TrackedChildren, depth: number, path: string): ReactElement[] => [
    ...list.elements.flatMap((element, index) => {
      const key = `${path}/${index}`;
      const open = opened.has(element);
      const expandable = hasExpandableChildren(element);
      const current = element === selected?.domElement;
      return [
        <LayerRow
          key={key}
          element={element}
          depth={depth}
          current={current}
          expanded={expandable ? open : undefined}
          selected={selectedDomElements.has(element)}
          onToggle={() => toggle(element)}
          onHover={(hovered) => {
            if (hovered) setHoveredLayer(hovered);
            else clearHoveredLayer(element);
          }}
          testPrefix="layer-tree"
          onSelect={(event) => {
            const resolved = resolveSelectionFromElement(element);
            if (event.shiftKey) {
              if (!resolved) return;
              const sameDocument = selectedElements.length > 0
                && selectedElements.every((candidate) => candidate.domElement.ownerDocument === element.ownerDocument);
              if (sameDocument) toggleSelectedElement(resolved);
              else setSelectedElement(resolved);
              return;
            }
            if (expandable && (!open || selectedDomElements.has(element))) toggle(element);
            if (resolved) setSelectedElement(resolved);
          }}
        />,
        ...(open ? renderLevel(computeTrackedChildren(element), depth + 1, key) : []),
      ];
    }),
    ...(list.hidden > 0
      ? [<p key={`${path}/more`} className="navigator__more" style={{ paddingLeft: `calc(var(--space-8) + ${depth * LAYER_INDENT}px)` }}>+{list.hidden} more</p>]
      : []),
  ];

  const roots = computeTrackedChildren(body);
  return (
    <div ref={listRef} className="layer-tree" role="tree" aria-label="Layers" aria-multiselectable="true" data-test="layer-tree">
      {roots.elements.length === 0 ? <p className="navigator__empty">No layers yet.</p> : renderLevel(roots, 1, "root")}
    </div>
  );
}
