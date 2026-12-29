// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { flowRecipeHash, type FlowDefinition, type FlowSnapshotMetadata } from "../../transport/flows.ts";
import { addCanvasCard, getCanvasCards, openFlowCards, removeCanvasCard, selectCard } from "../canvas/canvasStore.ts";
import { flowStateOf, type FlowStateBinding } from "../canvas/frameContent.ts";
import { cardScreenDistance } from "../canvas/layout.ts";
import { placeBoardCamera, setCanvasPresentation } from "../canvas/viewStore.ts";
import {
  SOURCE_QUIET_MS,
  captureCandidates,
  createCaptureRunner,
  pickNextCapture,
  refreshFlowSnapshots,
  snapshotStaleness,
  type CaptureCandidate,
} from "./flowCapture.ts";

const flow: FlowDefinition = {
  version: 1,
  id: "shop",
  title: "Shop",
  viewport: { width: 400, height: 800 },
  states: [
    { id: "a", label: "A", route: "/a" },
    { id: "b", label: "B", route: "/b", steps: [{ click: { role: "button", name: "Next" } }] },
    { id: "c", label: "C", route: "/c" },
  ],
  edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
};

function bindings(): Map<string, { cardId: string; binding: FlowStateBinding }> {
  return new Map(getCanvasCards().flatMap((card) => {
    const binding = flowStateOf(card.content);
    return binding ? [[binding.stateId, { cardId: card.id, binding }] as const] : [];
  }));
}

function stored(binding: FlowStateBinding, sourceRevision = "boot:1"): FlowSnapshotMetadata {
  return { flowId: binding.flowId, stateId: binding.stateId, recipe: flowRecipeHash(binding), sourceRevision, capturedAt: 1, ok: true };
}

const state = (snapshots: FlowSnapshotMetadata[], extra: Partial<{ sourceRevision: string; sourceChangedAt: number; liveCardId: string | null }> = {}) => ({
  snapshots, sourceRevision: "boot:1", sourceChangedAt: 0, liveCardId: null, ...extra,
});

beforeEach(() => {
  for (const card of getCanvasCards()) removeCanvasCard(card.id);
  openFlowCards(flow);
  placeBoardCamera({ x: 0, y: 0, zoom: 1 });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
});

describe("snapshot staleness", () => {
  it("follows the recipe and the application source", () => {
    const { binding } = bindings().get("b")!;
    expect(snapshotStaleness(binding, undefined, "boot:1")).toBe("missing");
    expect(snapshotStaleness(binding, stored(binding), "boot:1")).toBeNull();
    expect(snapshotStaleness({ ...binding, steps: [{ click: { role: "button", name: "Continue" } }] }, stored(binding), "boot:1")).toBe("recipe");
    expect(snapshotStaleness(binding, stored(binding), "boot:2")).toBe("source");
    expect(snapshotStaleness(binding, stored(binding), undefined)).toBeNull();
  });

  it("ignores what does not change the replay, such as the state's label", () => {
    const { binding } = bindings().get("b")!;
    expect(snapshotStaleness({ ...binding, label: "Renamed", flowTitle: "Store" }, stored(binding), "boot:1")).toBeNull();
  });
});

describe("capture order", () => {
  it("captures the selected frame first, then frames on screen, then the rest nearest first", () => {
    const frames = bindings();
    const all = captureCandidates(state([]));
    expect(all.map((candidate) => candidate.binding.stateId).sort()).toEqual(["a", "b", "c"]);
    selectCard(frames.get("c")!.cardId);
    const order: string[] = [];
    let remaining = captureCandidates(state([]));
    while (remaining.length) {
      const next = pickNextCapture(remaining)!;
      order.push(next.binding.stateId);
      remaining = remaining.filter((candidate) => candidate !== next);
    }
    expect(order).toEqual(["c", "a", "b"]);
  });

  it("waits for source saves to go quiet before recapturing, but not for a changed recipe or a missing snapshot", () => {
    const frames = bindings();
    const snapshots = [...frames.values()].map(({ binding }) => stored(binding, "boot:1"));
    const now = 100_000;
    const fresh = state(snapshots.slice(1), { sourceRevision: "boot:2", sourceChangedAt: now - 1000 });
    expect(captureCandidates(fresh, now).map((candidate) => [candidate.binding.stateId, candidate.reason])).toEqual([["a", "missing"]]);
    const quiet = state(snapshots, { sourceRevision: "boot:2", sourceChangedAt: now - SOURCE_QUIET_MS });
    expect(captureCandidates(quiet, now).map((candidate) => candidate.reason)).toEqual(["source", "source", "source"]);
  });

  it("puts the live frame last, and captures it as usual once it returns to its snapshot", () => {
    const frames = bindings();
    const live = frames.get("a")!.cardId;
    selectCard(live);
    const whileLive = captureCandidates(state([], { liveCardId: live }));
    expect(pickNextCapture(whileLive)?.cardId).not.toBe(live);
    const after = captureCandidates(state([]));
    expect(pickNextCapture(after)?.cardId).toBe(live);
  });

  it("captures current states again only when asked", () => {
    const frames = bindings();
    const snapshots = [...frames.values()].map(({ binding }) => stored(binding));
    expect(captureCandidates(state(snapshots))).toEqual([]);
    refreshFlowSnapshots("shop", "b");
    expect(captureCandidates(state(snapshots)).map((candidate) => [candidate.binding.stateId, candidate.reason])).toEqual([["b", "refresh"]]);
  });

  it("leaves a flow that nobody looks at until it is in view, or somebody asks", () => {
    for (const card of getCanvasCards()) removeCanvasCard(card.id);
    const app = addCanvasCard(`${window.location.origin}/`);
    openFlowCards({ ...flow, id: "visit" });
    const { cardId } = bindings().get("a")!;
    const taken = () => captureCandidates(state([])).map((candidate) => candidate.binding.stateId).sort();
    selectCard(app.id);
    placeBoardCamera({ x: 0, y: 5000, zoom: 1 });
    expect(taken()).toEqual([]);
    placeBoardCamera({ x: 0, y: -1000, zoom: 1 });
    expect(taken(), "Also the states beside the one that is in view").toEqual(["a", "b", "c"]);
    setCanvasPresentation("focus");
    expect(taken()).toEqual([]);
    selectCard(cardId);
    expect(taken()).toEqual(["a", "b", "c"]);
    selectCard(app.id);
    refreshFlowSnapshots("visit", "b");
    expect(taken()).toEqual(["b"]);
  });

  it("measures how far a frame is outside the board", () => {
    const camera = { x: 0, y: 0, zoom: 0.5 };
    const viewport = { width: 500, height: 500 };
    expect(cardScreenDistance({ x: 0, y: 0, width: 400, height: 800 }, camera, viewport)).toBe(0);
    expect(cardScreenDistance({ x: 1400, y: 0, width: 400, height: 800 }, camera, viewport)).toBe(200);
  });
});

describe("capture runner", () => {
  it("runs one capture at a time and reads priorities fresh before each", async () => {
    const queue = ["low", "high"];
    const order: string[] = [];
    let running = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const candidate = (key: string): CaptureCandidate => ({ key } as CaptureCandidate);
    const runner = createCaptureRunner(
      () => {
        const key = queue.shift();
        return key ? candidate(key) : null;
      },
      (job) => new Promise<void>((resolve) => {
        running += 1;
        most = Math.max(most, running);
        order.push(job.key);
        releases.push(() => { running -= 1; resolve(); });
      }),
    );
    runner.kick();
    runner.kick();
    runner.kick();
    expect(order).toEqual(["low"]);
    queue.unshift("urgent");
    releases.shift()!();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["low", "urgent"]);
    releases.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releases.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["low", "urgent", "high"]);
    expect(most).toBe(1);
    expect(runner.isRunning()).toBe(false);
  });
});
