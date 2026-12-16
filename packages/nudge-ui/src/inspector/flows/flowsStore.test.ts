// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowDefinition } from "../../transport/flows.ts";
import { addCanvasCard, deselectCard, getCanvasCards, openFlowCards, removeCanvasCard, selectCard, updateCardUrl } from "../canvas/canvasStore.ts";
import { contentSourceUrl } from "../canvas/frameContent.ts";
import { editFlowFrameLive, flowFrameSource, getFlowsSnapshot, leaveLiveFlowFrame, mergeSnapshots, recordFlowSnapshot, replayCardFlowState, unexpectedRedirect } from "./flowsStore.ts";

const base = "https://app.test/chat";

describe("unexpectedRedirect", () => {
  it("accepts a frame that stayed on its route", () => {
    expect(unexpectedRedirect("/chat", { route: "/chat?tab=1" }, base)).toBeNull();
  });

  it("reports a redirect the recipe did not expect", () => {
    expect(unexpectedRedirect("/login", { route: "/chat" }, base)).toBe("The frame opened /login instead of /chat.");
  });

  it("accepts a deliberate redirect when the state names where it ends", () => {
    expect(unexpectedRedirect("/login", { route: "/chat", expectRoute: "/login" }, base)).toBeNull();
    expect(unexpectedRedirect("/chat", { route: "/chat", expectRoute: "/login" }, base)).toBe("The frame opened /chat instead of /login.");
  });
});

const flow: FlowDefinition = {
  version: 1,
  id: "connect",
  title: "Connect",
  states: [{ id: "authenticating", label: "Authenticating", route: "/agents/connect" }],
  edges: [],
};

function flowCardId(): string {
  openFlowCards(flow);
  return getCanvasCards().find((card) => card.content.kind === "route" && card.content.flowState)!.id;
}

/** A frame the test controls: where it is, how it was loaded, and where it is sent. */
function frame(pathname: string, navigation: "navigate" | "reload") {
  const win = {
    document: window.document,
    MutationObserver: window.MutationObserver,
    location: { pathname, href: `${window.location.origin}${pathname}`, replace: vi.fn() },
    performance: { getEntriesByType: () => [{ type: navigation }] },
    setTimeout: window.setTimeout.bind(window),
  };
  return { win, iframe: { contentWindow: win, contentDocument: {} } as unknown as HTMLIFrameElement };
}

function postedStatus(fetch: ReturnType<typeof vi.fn>): { ok: boolean; message?: string } | undefined {
  const call = fetch.mock.calls.find(([url]) => String(url).endsWith("/status"));
  return call ? JSON.parse((call[1] as RequestInit).body as string) : undefined;
}

describe("flow frames", () => {
  let fetch: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    for (const card of getCanvasCards()) removeCanvasCard(card.id);
    fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keep their route when their steps navigate, while other frames follow their own navigation", () => {
    const flowCard = flowCardId();
    const page = addCanvasCard(`${window.location.origin}/agents`);
    updateCardUrl(flowCard, `${window.location.origin}/agents/codex`);
    updateCardUrl(page.id, `${window.location.origin}/agents/codex`);

    const content = (id: string) => getCanvasCards().find((card) => card.id === id)!.content;
    expect(contentSourceUrl(content(flowCard))).toBe(`${window.location.origin}/agents/connect`);
    expect(contentSourceUrl(content(page.id))).toBe(`${window.location.origin}/agents/codex`);
  });

  it("start over at their route when reloaded where their steps ended", async () => {
    const { win, iframe } = frame("/agents/connect/success", "reload");
    await replayCardFlowState(flowCardId(), iframe);

    expect(win.location.replace).toHaveBeenCalledWith(`${window.location.origin}/agents/connect`);
    expect(postedStatus(fetch)).toBeUndefined();
  });

  it("still report a redirect the recipe did not expect", async () => {
    const { win, iframe } = frame("/login", "navigate");
    await replayCardFlowState(flowCardId(), iframe);

    expect(win.location.replace).not.toHaveBeenCalled();
    expect(postedStatus(fetch)).toMatchObject({ ok: false, message: "The frame opened /login instead of /agents/connect." });
  });

  it("replay as usual when reloaded on their route", async () => {
    const { win, iframe } = frame("/agents/connect", "reload");
    await replayCardFlowState(flowCardId(), iframe);

    expect(win.location.replace).not.toHaveBeenCalled();
    expect(postedStatus(fetch)).toMatchObject({ ok: true });
  });
});

describe("snapshot and live frames", () => {
  beforeEach(() => {
    for (const card of getCanvasCards()) removeCanvasCard(card.id);
    leaveLiveFlowFrame();
  });

  const ready = { ...getFlowsSnapshot(), load: "ready" as const, snapshotsSupported: true };

  it("show the stored snapshot, nothing while the first capture runs, and the live app on a host without snapshots", () => {
    const cardId = flowCardId();
    const binding = { flowId: "connect", stateId: "authenticating" };
    expect(flowFrameSource({ ...ready, snapshots: [] }, cardId, binding)).toEqual({ mode: "pending" });
    const stored = { ...binding, recipe: "r", sourceRevision: "", capturedAt: 42, ok: true };
    expect(flowFrameSource({ ...ready, snapshots: [stored] }, cardId, binding)).toMatchObject({
      mode: "snapshot",
      src: `${window.location.origin}/__nudge_ui__/flows/snapshots/connect/authenticating?captured=42`,
    });
    expect(flowFrameSource({ ...ready, snapshotsSupported: false }, cardId, binding)).toEqual({ mode: "live" });
  });

  it("go live one at a time, and return to their snapshot when another frame or none is selected", () => {
    const cardId = flowCardId();
    const other = addCanvasCard(`${window.location.origin}/other`);
    recordFlowSnapshot({ flowId: "connect", stateId: "authenticating", recipe: "r", sourceRevision: "", capturedAt: 1, ok: true });
    const source = () => flowFrameSource({ ...getFlowsSnapshot(), load: "ready", snapshotsSupported: true }, cardId, { flowId: "connect", stateId: "authenticating" }).mode;
    expect(source()).toBe("snapshot");

    editFlowFrameLive(cardId);
    expect(source()).toBe("live");
    // Working inside the live frame keeps it selected, and live.
    selectCard(cardId);
    expect(source()).toBe("live");

    selectCard(other.id);
    expect(source()).toBe("snapshot");

    editFlowFrameLive(cardId);
    deselectCard();
    expect(getFlowsSnapshot().liveCardId).toBeNull();
  });

  it("keeps a snapshot this page captured when a poll that started earlier answers without it", () => {
    const local = { flowId: "connect", stateId: "authenticating", recipe: "r", sourceRevision: "", capturedAt: 42, ok: true };
    const older = { ...local, capturedAt: 40 };
    expect(mergeSnapshots([], [local])).toEqual([local]);
    expect(mergeSnapshots([older], [local])).toEqual([local]);
    expect(mergeSnapshots([local], [older])).toEqual([local]);
  });

  it("never replay a snapshot document", async () => {
    const cardId = flowCardId();
    const { win, iframe } = frame("/__nudge_ui__/flows/snapshots/connect/authenticating", "navigate");
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await replayCardFlowState(cardId, iframe);
    expect(win.location.replace).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
