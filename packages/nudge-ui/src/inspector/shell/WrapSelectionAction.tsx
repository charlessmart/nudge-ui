import type { ReactElement } from "react";
import { Button } from "../ui/Button.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { unwrapRejection, wrapRejection } from "../overlay/structuralGestures.ts";
import { removeWrapper, wrapIdOfElement, wrapSelectedElements } from "../overlay/wrapSelection.ts";
import { getWrapShortcutLabel } from "./shortcuts.ts";

/** A tall box, a small one and a tick: the auto layout icon design tools use. */
function AutoLayoutIcon(): ReactElement {
  return (
    <svg width="var(--icon-size-small)" height="var(--icon-size-small)" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="3" width="6" height="18" rx="2" />
      <rect x="14" y="3" width="6" height="6" rx="2" />
      <path d="M14 16.5l2 2l4 -4" />
    </svg>
  );
}

const LAYOUT_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

/** A wrapper Nudge added, or an element that lays out the elements it holds as flex or grid: what design tools call auto layout. */
function hasAutoLayout(element: HTMLElement): boolean {
  if (wrapIdOfElement(element) !== null) return true;
  if (element.firstElementChild === null) return false;
  const display = element.ownerDocument.defaultView?.getComputedStyle(element).display ?? "";
  return LAYOUT_DISPLAYS.has(display);
}

interface WrapSelectionActionProps {
  readonly elements: readonly HTMLElement[];
}

/**
 * The auto layout toggle on the Layout title, for a single element. On one that already lays out its contents it
 * shows as active, and clicking it removes that element and keeps what it holds; otherwise clicking wraps the element
 * in a new flex wrapper. It says up front why it can't act. The checks are cheap enough to run on every render, which
 * the Layout section repeats when the page or the draft changes.
 */
export function WrapToggle({ element }: { readonly element: HTMLElement }): ReactElement {
  if (hasAutoLayout(element)) {
    const reason = wrapIdOfElement(element) !== null ? null : unwrapRejection(element);
    return (
      <Tooltip content={reason ?? "Remove wrapper, keep what's inside"}>
        <IconButton variant="quiet" label="Remove wrapper" data-active="true" disabled={reason !== null}
          data-test="remove-wrapper" data-rejection={reason ?? undefined} onClick={() => { removeWrapper(element); }}>
          <AutoLayoutIcon />
        </IconButton>
      </Tooltip>
    );
  }
  const reason = wrapRejection([element]);
  return (
    <Tooltip content={reason ?? "Add flex wrapper"} shortcut={reason ? undefined : getWrapShortcutLabel()}>
      <IconButton variant="quiet" label="Add flex wrapper" disabled={reason !== null} data-test="wrap-selection"
        data-rejection={reason ?? undefined} onClick={() => { wrapSelectedElements(); }}>
        <AutoLayoutIcon />
      </IconButton>
    </Tooltip>
  );
}

/** With several elements selected, wrapping them is the likely next step, so it gets a full-width button that names its shortcut. */
export function AddFlexWrapperButton({ elements }: WrapSelectionActionProps): ReactElement {
  const reason = wrapRejection(elements);
  return (
    <Tooltip content={reason ?? undefined} inactive={reason === null} triggerClassName="layout__add-flex-trigger">
      <Button className="layout__add-flex" disabled={reason !== null} data-test="wrap-selection"
        data-rejection={reason ?? undefined} onClick={() => { wrapSelectedElements(); }}>
        Add flex wrapper
        <span className="layout__add-flex-shortcut" aria-hidden="true">{getWrapShortcutLabel()}</span>
      </Button>
    </Tooltip>
  );
}
