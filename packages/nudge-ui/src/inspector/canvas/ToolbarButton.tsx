import type { ReactElement } from "react";
import { IconButton } from "../ui/IconButton.tsx";
import type { IconButtonProps } from "../ui/IconButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

export interface ToolbarButtonProps {
  readonly label: string;
  readonly active: boolean;
  readonly icon: ReactElement;
  readonly activeIcon?: ReactElement;
  readonly shortcut?: string;
  readonly tooltip?: string;
  readonly activeStyle?: IconButtonProps["activeStyle"];
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly dataTest: string;
  readonly onClick: () => void;
}

export function ToolbarButton({
  label,
  active,
  icon,
  activeIcon,
  shortcut,
  tooltip,
  activeStyle,
  hidden,
  disabled,
  expanded,
  dataTest,
  onClick,
}: ToolbarButtonProps): ReactElement {
  return (
    <Tooltip content={tooltip ?? label} shortcut={shortcut} disabled={expanded} stableTrigger>
      <IconButton
        variant="quiet"
        size="large"
        className="canvas-toolbar__tool"
        activeStyle={activeStyle}
        label={label}
        aria-pressed={expanded === undefined ? active : undefined}
        aria-expanded={expanded}
        data-active={active ? "true" : "false"}
        data-test={dataTest}
        tabIndex={hidden ? -1 : undefined}
        disabled={disabled}
        onClick={onClick}
      >
        {active && activeIcon ? activeIcon : icon}
      </IconButton>
    </Tooltip>
  );
}
