import type { ReactElement } from "react";
import { IconBoxMultiple } from "@tabler/icons-react";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { wrapSelectedElements } from "../overlay/wrapSelection.ts";
import { getWrapShortcutLabel } from "./shortcuts.ts";

/** Puts the selection in a new wrapper; when it can't, the wrap says why in a toast. */
export function WrapSelectionAction({ count }: { readonly count: number }): ReactElement {
  return (
    <Tooltip content="Wrap in a new element" shortcut={getWrapShortcutLabel()} stableTrigger>
      <Button
        variant="quiet"
        className="selection__wrap"
        data-test="wrap-selection"
        onClick={() => { wrapSelectedElements(); }}
      >
        <IconBoxMultiple size="var(--icon-size-small)" stroke={1.8} aria-hidden="true" />
        {count === 1 ? "Add wrapper" : `Wrap ${count} elements`}
      </Button>
    </Tooltip>
  );
}
