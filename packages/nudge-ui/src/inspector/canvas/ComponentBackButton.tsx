import type { ReactElement } from "react";
import { IconArrowLeft } from "@tabler/icons-react";
import { getComponentOrigin, leaveComponent } from "../library/openComponent.ts";
import { pageTitle } from "./pageTitle.ts";

/** A component takes over the canvas, so this is the way back to the page it was opened from. */
export function ComponentBackButton(): ReactElement {
  return (
    <button type="button" className="canvas-link-popover canvas-back" data-test="component-back" onClick={leaveComponent}>
      <IconArrowLeft size={14} stroke="var(--icon-stroke-width)" aria-hidden="true" />
      <span>Back to {pageTitle(getComponentOrigin())}</span>
    </button>
  );
}
