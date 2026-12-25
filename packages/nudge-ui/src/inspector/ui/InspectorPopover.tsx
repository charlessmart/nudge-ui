import { Popover as BasePopover } from "@base-ui/react/popover";
import { useRef, type ReactElement, type ReactNode } from "react";
import { Tooltip } from "./Tooltip.tsx";
import { usePortalContainer } from "./portalContainer.ts";

export interface InspectorPopoverProps {
  triggerElement: ReactElement;
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  triggerTooltip?: ReactNode;
  popupClassName?: string;
  /** Finds the element to focus on opening; the first focusable one by default. */
  initialFocus?: (popup: HTMLElement) => HTMLElement | null;
  "data-test"?: string;
}

export function InspectorPopover({
  triggerElement,
  children,
  open,
  onOpenChange,
  side = "bottom",
  align = "center",
  sideOffset = 6,
  triggerTooltip,
  popupClassName,
  initialFocus,
  "data-test": dataTest,
}: InspectorPopoverProps): ReactElement {
  const portalTarget = usePortalContainer();
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      <Tooltip content={triggerTooltip} disabled={triggerTooltip === undefined}>
        <BasePopover.Trigger render={triggerElement} data-test={dataTest} />
      </Tooltip>
      <BasePopover.Portal container={portalTarget}>
        <BasePopover.Positioner
          className="inspector-popover__positioner"
          side={side}
          align={align}
          sideOffset={sideOffset}
        >
          <BasePopover.Popup
            ref={popupRef}
            initialFocus={initialFocus ? () => (popupRef.current && initialFocus(popupRef.current)) ?? true : undefined}
            className={`inspector-popover__popup${popupClassName ? ` ${popupClassName}` : ""}`}
            data-test={dataTest ? `${dataTest}-popover` : undefined}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
