// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import type { FlowDefinition } from "../../transport/flows.ts";
import { FramesView } from "./NavigatorPanel.tsx";
import { addCanvasCard, findCardByArtifactId, getCanvasCards, getFlowCards, getSelectedCardId, hydrateCanvasStore } from "../canvas/canvasStore.ts";
import { checkForArrivedArtifacts, resetArtifactArrivals } from "../iterations/arrivals.ts";
import { resetCollapsed } from "./collapseStore.ts";

const checkout: FlowDefinition = {
  file: "nudge/flows/checkout.json",
  version: 1,
  id: "checkout",
  title: "Checkout",
  states: [{ id: "cart", label: "Cart", route: "/cart" }],
  edges: [],
};

const disk = vi.hoisted(() => ({ designs: [] as HtmlArtifactMetadata[], flows: [] as FlowDefinition[], flowsLoad: "ready" }));

vi.mock("../flows/flowsStore.ts", async (original) => ({
  ...await original<typeof import("../flows/flowsStore.ts")>(),
  useFlows: () => ({ load: disk.flowsLoad, flows: disk.flows, errors: [], status: [], replaying: new Set() }),
  flowStatusFor: () => undefined,
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("FramesView", () => {
  let host: HTMLDivElement;
  let root: Root;

  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(disk.designs);
  });
  const deleted = (): boolean => request.mock.calls.some(([, init]) => init?.method === "DELETE");

  beforeEach(() => {
    vi.stubGlobal("fetch", request);
    request.mockClear();
    disk.designs = [];
    disk.flows = [checkout];
    disk.flowsLoad = "ready";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(FramesView)));
    for (const id of ["unlinked", "flows"]) act(() => query(`[data-test="navigator-folder-toggle-${id}"]`).click());
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    act(() => resetCollapsed());
    resetArtifactArrivals();
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    vi.unstubAllGlobals();
  });

  const controlled = (toggle: HTMLElement): HTMLElement => {
    const element = host.ownerDocument.getElementById(toggle.getAttribute("aria-controls") ?? "");
    if (!element) throw new Error("Missing the toggled region");
    return element;
  };

  const query = (selector: string): HTMLElement => {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing ${selector}`);
    return element;
  };

  it.each(["frames", "layers"])("folds the %s section from its title", (id) => {
    const toggle = query(`[data-test="navigator-section-toggle-${id}"]`);
    const body = controlled(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);

    act(() => toggle.click());
    expect(body.hidden).toBe(false);
  });

  it("keeps a folded section folded when the view mounts again", () => {
    act(() => query('[data-test="navigator-section-toggle-layers"]').click());
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(createElement(FramesView)));
    expect(query('[data-test="navigator-section-toggle-layers"]').getAttribute("aria-expanded")).toBe("false");
  });

  const row = (file: string): HTMLElement => query(`[data-test="navigator-file"][data-file="${file}"]`);
  const button = (within: HTMLElement, name: string): HTMLElement => {
    const element = within.querySelector<HTMLElement>(`[data-test="${name}"]`);
    if (!element) throw new Error(`Missing ${name}`);
    return element;
  };
  const design = (id: string, title: string): HtmlArtifactMetadata => ({ id, title, sourceUrl: "/pricing", capturedAt: 1, viewport: { width: 600, height: 500 } });
  const readDisk = (...designs: HtmlArtifactMetadata[]): Promise<void> => act(async () => {
    disk.designs = designs;
    await checkForArrivedArtifacts();
  });
  const names = (): (string | null)[] => [...host.querySelectorAll('[data-test="navigator-folder-unlinked"] [data-test="navigator-file-open"]')].map((item) => item.textContent);

  it("says what goes in a folder while it is empty, with the prompt for an agent", async () => {
    await readDisk();
    const unlinked = query('[data-test="navigator-folder-unlinked"]');
    expect(unlinked.textContent).toContain(".nudge/artifacts");
    expect(unlinked.querySelector(".agent-intro")).not.toBeNull();
    expect(query('[data-test="navigator-folder-flows"]').querySelector(".agent-intro")).toBeNull();
    await readDisk(design("pricing-00000001", "Pricing"));
    expect(unlinked.querySelector(".agent-intro")).toBeNull();
    expect(button(unlinked, "unlinked-copy-prompt")).not.toBeNull();
  });

  it.each(["ready", "failed"])("says what goes in the flows folder when the listing is %s and there are none", (load) => {
    disk.flows = [];
    disk.flowsLoad = load;
    act(() => root.render(createElement(FramesView, { key: load })));
    const flows = query('[data-test="navigator-folder-flows"]');
    expect(flows.querySelector(".agent-intro")).not.toBeNull();
    expect(flows.querySelectorAll('[data-test="flows-copy-prompt"]')).toHaveLength(1);

    act(() => button(flows, "navigator-folder-toggle-flows").click());
    expect(flows.querySelector(".agent-intro")).toBeNull();
    expect(button(flows, "flows-copy-prompt")).not.toBeNull();
  });

  it("still says what goes in the unlinked folder when it could not be read", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    await act(() => checkForArrivedArtifacts());
    const unlinked = query('[data-test="navigator-folder-unlinked"]');
    expect(unlinked.textContent).toContain("Could not read .nudge/artifacts.");
    expect(unlinked.querySelector(".agent-intro")).not.toBeNull();
  });

  it("lists what is on disk by name, and tells files with one title apart", async () => {
    await readDisk(design("pricing-00000002", "Pricing"), design("about-00000003", "About"), design("pricing-00000001", "Pricing"));
    expect(names()).toEqual(["About", "Pricing00000002", "Pricing00000001"]);
    await readDisk(design("about-00000003", "About"));
    expect(names()).toEqual(["About"]);
  });

  it("starts with the folders for an agent folded, and an empty one says nothing until it is opened", async () => {
    await readDisk();
    act(() => resetCollapsed());
    for (const id of ["unlinked", "flows"]) {
      expect(query(`[data-test="navigator-folder-toggle-${id}"]`).getAttribute("aria-expanded")).toBe("false");
    }
    expect(host.querySelector(".agent-intro")).toBeNull();
    act(() => query('[data-test="navigator-folder-toggle-unlinked"]').click());
    expect(host.querySelector(".agent-intro")).not.toBeNull();
  });

  it("starts with the live frames folded", () => {
    let app = "";
    act(() => { app = addCanvasCard(`${window.location.origin}/first`).id; });
    const toggle = query('[data-test="navigator-folder-toggle-live"]');
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-test="navigator-frame"]')).toBeNull();
    act(() => toggle.click());
    expect(query('[data-test="navigator-frame"]').dataset.frameId).toBe(app);
  });

  it("starts each flow folded and shows its states from its arrow", () => {
    const flow = row("nudge/flows/checkout.json");
    const states = () => flow.querySelector('[data-test="flows-state"]');
    expect(states()).toBeNull();
    act(() => button(flow, "navigator-file-expander").click());
    expect(states()).not.toBeNull();
    act(() => button(flow, "navigator-file-expander").click());
    expect(states()).toBeNull();
  });

  it("shows and hides files with their eye, and goes to what it shows", async () => {
    let app = "";
    act(() => { app = addCanvasCard(`${window.location.origin}/first`).id; });
    await readDisk(design("pricing-00000001", "Pricing"));
    const file = row(".nudge/artifacts/pricing-00000001");
    expect(file.dataset.hidden).toBe("true");
    act(() => button(file, "navigator-file-eye").click());
    expect(file.dataset.hidden).toBeUndefined();
    expect(getSelectedCardId()).toBe(findCardByArtifactId("pricing-00000001")!.id);
    act(() => button(file, "navigator-file-eye").click());
    expect(file.dataset.hidden).toBe("true");
    expect(getCanvasCards().map(({ id }) => id)).toEqual([app]);
    expect(deleted()).toBe(false);

    const flow = row("nudge/flows/checkout.json");
    act(() => button(flow, "navigator-file-open").click());
    expect(getSelectedCardId()).toBe(getFlowCards("checkout")[0]!.id);
    act(() => button(flow, "navigator-file-eye").click());
    expect(getFlowCards("checkout")).toEqual([]);
  });

  it("deletes a file only once that is confirmed", async () => {
    act(() => { addCanvasCard(`${window.location.origin}/first`); });
    await readDisk(design("pricing-00000001", "Pricing"));
    const file = row(".nudge/artifacts/pricing-00000001");
    act(() => button(file, "navigator-file-open").click());
    act(() => button(file, "navigator-file-delete").click());
    expect(deleted()).toBe(false);
    await act(async () => button(file, "navigator-file-delete-confirm").click());
    expect(deleted()).toBe(true);
    expect(names()).toEqual([]);
    expect(findCardByArtifactId("pricing-00000001")).toBeUndefined();
  });
});
