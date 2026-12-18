import type { ReactElement } from "react";
import { Button } from "../ui/Button.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { unwrapRejection, wrapRejection } from "../overlay/structuralGestures.ts";
import { removeWrapper, wrapIdOfElement, wrapSelectedElements } from "../overlay/wrapSelection.ts";
import { getWrapShortcutLabel } from "./shortcuts.ts";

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

function hasAutoLayout(element: HTMLElement): boolean {
  if (wrapIdOfElement(element) !== null) return true;
  if (element.firstElementChild === null) return false;
  const display = element.ownerDocument.defaultView?.getComputedStyle(element).display ?? "";
  return LAYOUT_DISPLAYS.has(display);
}

interface WrapSelectionActionProps {
  readonly elements: readonly HTMLElement[];
}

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
    <Tooltip content={reason ?? "Add flex"} shortcut={reason ? undefined : getWrapShortcutLabel()}>
      <IconButton variant="quiet" label="Add flex" disabled={reason !== null} data-test="wrap-selection"
        data-rejection={reason ?? undefined} onClick={() => { wrapSelectedElements(); }}>
        <AutoLayoutIcon />
      </IconButton>
    </Tooltip>
  );
}

export function AddFlexWrapperButton({ elements }: WrapSelectionActionProps): ReactElement {
  const reason = wrapRejection(elements);
  return (
    <Tooltip content={reason ?? undefined} inactive={reason === null} triggerClassName="layout__add-flex-trigger">
      <Button variant="raised" className="layout__add-flex" disabled={reason !== null} data-test="wrap-selection"
        data-rejection={reason ?? undefined} onClick={() => { wrapSelectedElements(); }}>
        Add flex
        <span className="layout__add-flex-shortcut" aria-hidden="true">{getWrapShortcutLabel()}</span>
      </Button>
    </Tooltip>
  );
}
