/** Server-rendered, not a client effect: layouts with other client boundaries may never hydrate it. */

import { NUDGE_UI_CLIENT_PATH, NUDGE_UI_MANIFEST_PATH } from "../../transport/index.ts";
import { DOCUMENT_HEAD_SCRIPT } from "../../inspector/canvas/documentHeadScript.ts";
import { REACT_RENDERER_CAPTURE_SCRIPT } from "../../inspector/componentSemantics/react/rendererCaptureScript.ts";

/** First child of root `<head>`: React DOM must find the DevTools hook it extends when it loads. */
export function NudgeUiHead() {
  return <script data-nudge-ui-head="" dangerouslySetInnerHTML={{ __html: REACT_RENDERER_CAPTURE_SCRIPT }} />;
}

export function NudgeUiMount() {
  return (
    <>
      {/* Parser-inserted classic script runs before the app's async chunks, so animation libraries see the clock. */}
      <script data-nudge-ui-clock="" dangerouslySetInnerHTML={{ __html: DOCUMENT_HEAD_SCRIPT }} />
      <script
        dangerouslySetInnerHTML={{
          __html: `window.addEventListener("error", function(event) {
  const target = event.target;
  if (target instanceof HTMLScriptElement && target.hasAttribute("data-nudge-ui-client")) {
    console.warn("[nudge-ui] inspector bootstrap failed to load.");
  }
}, true);`,
        }}
      />
      <script
        type="module"
        src={NUDGE_UI_CLIENT_PATH}
        data-nudge-ui-client=""
        data-nudge-ui-manifest={NUDGE_UI_MANIFEST_PATH}
      />
    </>
  );
}
