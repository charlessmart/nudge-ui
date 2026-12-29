import type { ReactElement } from "react";
import { IconArrowLeft } from "@tabler/icons-react";
import { leaveComponent } from "../library/openComponent.ts";
import { MAIN_PAGE } from "./canvasPages.ts";
import { pageTitle } from "./pageTitle.ts";

/** A component takes over the canvas, so this is the way back to it. */
export function ComponentBackButton(): ReactElement {
  return (
    <button type="button" className="canvas-link-popover canvas-back" data-test="component-back" onClick={leaveComponent}>
      <IconArrowLeft size={14} stroke="var(--icon-stroke-width)" aria-hidden="true" />
      <span>Back to {pageTitle(MAIN_PAGE)}</span>
    </button>
  );
}
