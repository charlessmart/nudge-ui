// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig, type NudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { ComponentLibraryPanel } from "./ComponentLibraryPanel.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READ = "/__nudge_ui__/library/components";

describe("ComponentLibraryPanel", () => {
  const before = getNudgeUiRuntimeConfig();
  const request = vi.fn(async (path: string, _init?: RequestInit) => new Response("{}", { status: path === READ ? 202 : 404 }));
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    request.mockClear();
    vi.stubGlobal("fetch", request);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    configureNudgeUiRuntime(before);
  });

  const configure = (config: Partial<NudgeUiRuntimeConfig>) => act(async () => configureNudgeUiRuntime({ ...before, ...config }));
  const open = () => act(async () => root.render(createElement(ComponentLibraryPanel)));
  const has = (name: string): boolean => host.querySelector(`[data-test="component-library-${name}"]`) !== null;
  const reads = () => request.mock.calls.filter(([path]) => path === READ);

  it("asks for the rest of the project when it opens and says so until it is there", async () => {
    await configure({ componentCatalog: "partial" });
    await open();
    expect(reads()).toEqual([[READ, { method: "POST" }]]);
    expect(has("reading")).toBe(true);
    expect(has("empty")).toBe(false);

    await configure({ componentCatalog: "complete" });
    expect(reads()).toHaveLength(1);
    expect(has("reading")).toBe(false);
    expect(has("empty")).toBe(true);
  });

  it("stops saying it is reading when the project could not be read", async () => {
    request.mockImplementationOnce(async () => new Response("", { status: 404 }));
    request.mockImplementationOnce(async () => new Response("", { status: 404 }));
    await configure({ componentCatalog: "partial" });
    await open();
    expect(has("reading")).toBe(false);
    expect(has("empty")).toBe(true);
  });

  it("asks for nothing where the host keeps the library complete", async () => {
    await open();
    expect(reads()).toEqual([]);
    expect(has("reading")).toBe(false);
  });

  it("starts with every folder closed", async () => {
    const component = (file: string, name: string) => ({
      componentId: `${file}#${name}`, name, file: `${file}.tsx`, provenance: "typescript" as const, props: [],
    });
    await configure({ componentContracts: [
      component("src/ds/Button", "Button"),
      component("src/ds/Card", "Card"),
      component("src/shell/Footer", "Footer"),
      component("src/shell/Header", "Header"),
    ] });
    await open();
    const names = () => [...host.querySelectorAll('[data-test="component-library-item"]')].map((item) => item.textContent);
    const folder = (id: string) => host.querySelector<HTMLButtonElement>(`[data-folder-id="${id}"]`);
    expect(names()).toEqual([]);
    expect(folder("src")?.getAttribute("aria-expanded")).toBe("false");

    act(() => folder("src")!.click());
    expect(folder("src/ds")?.getAttribute("aria-expanded")).toBe("false");
    act(() => folder("src/ds")!.click());
    expect(names()).toEqual(["Button", "Card"]);
  });
});
