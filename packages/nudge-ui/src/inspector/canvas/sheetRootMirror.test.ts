// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { CanvasFrame } from "./canvasFrame.ts";
import * as projection from "./projection.ts";
import { copyRootAttributes, mirrorAppRootIntoSheets } from "./sheetRootMirror.ts";

describe("copyRootAttributes", () => {
  it("copies theme attributes, skips Nudge's own, and removes ones the app dropped", () => {
    const app = document.createElement("html");
    const sheet = document.createElement("html");
    app.setAttribute("class", "ds-color-scheme-dark");
    app.setAttribute("data-theme", "dark");
    app.setAttribute("data-nudge-ui-panel", "open");
    app.setAttribute("style", "--x: 1");
    copyRootAttributes(app, sheet);
    expect(sheet.getAttribute("class")).toBe("ds-color-scheme-dark");
    expect(sheet.getAttribute("data-theme")).toBe("dark");
    expect(sheet.hasAttribute("data-nudge-ui-panel")).toBe(false);
    expect(sheet.hasAttribute("style")).toBe(false);

    app.removeAttribute("data-theme");
    copyRootAttributes(app, sheet);
    expect(sheet.hasAttribute("data-theme")).toBe(false);
  });
});

describe("mirrorAppRootIntoSheets", () => {
  it.each(["", "/shop"])("knows a sheet that is still empty by its address under %j", (basePath) => {
    const frame = (path: string, theme?: string): CanvasFrame => {
      const { documentElement, body } = document.implementation.createHTMLDocument();
      if (theme) documentElement.setAttribute("data-theme", theme);
      // jsdom does not let a document's location be set.
      const contentDocument = { documentElement, body, location: new URL(path, "http://localhost"), querySelector: () => null };
      return { contentDocument } as unknown as CanvasFrame;
    };
    const sheet = frame(`${basePath}/__nudge_ui__/components?component=Button`);
    const app = frame(`${basePath}/`, "dark");
    vi.spyOn(projection, "getRegisteredFrames").mockReturnValue(new Map([["sheet", sheet], ["app", app]]));
    const stop = mirrorAppRootIntoSheets();
    expect(sheet.contentDocument?.documentElement.getAttribute("data-theme")).toBe("dark");
    stop();
    vi.restoreAllMocks();
  });
});
