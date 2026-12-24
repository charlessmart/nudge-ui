// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureFrameClient } from "./frameClientScript.ts";

const EDITOR_SCRIPT = '<script type="module" src="/__nudge_ui__/client.mjs" data-nudge-ui-client data-nudge-ui-manifest="/__nudge_ui__/manifest"></script>';

function page(body: string): Document {
  const doc = new DOMParser().parseFromString(`<base href="https://cdn.test/"><body>${body}</body>`, "text/html");
  Object.defineProperty(doc, "URL", { value: "http://localhost/broken" });
  return doc;
}

describe("ensureFrameClient", () => {
  beforeEach(() => {
    document.body.innerHTML = EDITOR_SCRIPT;
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("gives a page without Nudge's script the editor's", () => {
    const doc = page("<pre>Unexpected Server Error</pre>");

    ensureFrameClient(doc);

    const script = doc.body.lastElementChild as HTMLScriptElement;
    expect(script.localName).toBe("script");
    expect(script.type).toBe("module");
    expect(script.getAttribute("src")).toBe(`${location.origin}/__nudge_ui__/client.mjs`);
    expect(script.dataset.nudgeUiClient).toBe("");
    expect(script.dataset.nudgeUiManifest).toBe("/__nudge_ui__/manifest");
  });

  it("leaves a page that has the script as it is", () => {
    const doc = page('<script type="module" data-nudge-ui-client>import "/__nudge_ui__/client.mjs";</script>');

    ensureFrameClient(doc);

    expect(doc.querySelectorAll("script")).toHaveLength(1);
  });

  it("does nothing in an editor that starts another way", () => {
    document.body.replaceChildren();
    const doc = page("<main>Page</main>");

    ensureFrameClient(doc);

    expect(doc.querySelector("script")).toBeNull();
  });
});
