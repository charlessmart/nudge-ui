// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act } from "react";
import { mountClosedNudge } from "./closedNudge.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const button = (): Element | null | undefined =>
  document.getElementById("nudge-ui-closed-root")?.shadowRoot?.querySelector('[data-test="open-nudge"]');

describe("the button on a page without the editor", () => {
  beforeAll(() => act(() => mountClosedNudge(() => undefined)));

  afterEach(() => {
    expect(document.querySelectorAll("#nudge-ui-closed-root")).toHaveLength(1);
  });

  it("comes back when the app empties the body", async () => {
    expect(button()).toBeTruthy();

    document.body.replaceChildren(document.createElement("main"));
    expect(button()).toBeFalsy();
    await Promise.resolve();

    expect(button()).toBeTruthy();
  });

  it("comes back when the app replaces the whole document, however often", async () => {
    for (const _ of [1, 2]) {
      const html = document.createElement("html");
      html.append(document.createElement("head"), document.createElement("body"));
      document.replaceChild(html, document.documentElement);
      await Promise.resolve();

      expect(button()).toBeTruthy();
    }
  });
});
