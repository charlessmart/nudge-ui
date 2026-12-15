// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { addCanvasArtifact, getCanvasCards, hydrateCanvasStore, removeCanvasCard } from "../canvas/canvasStore.ts";

const listed = vi.hoisted(() => ({ artifacts: [] as HtmlArtifactMetadata[], createdHere: new Set<string>() }));
vi.mock("./client.ts", () => ({
  listHtmlArtifacts: () => Promise.resolve(listed.artifacts),
  wasCreatedInThisTab: (id: string) => listed.createdHere.has(id),
}));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../ui/Toast.tsx", () => ({ showToast: ({ title }: { title: string }) => { toasts.push(title); return "toast"; } }));

const { checkForArrivedArtifacts, getKnownArtifactIds, hydrateKnownArtifactIds, resetArtifactArrivals } = await import("./arrivals.ts");

function artifact(id: string, capturedAt = 1): HtmlArtifactMetadata {
  return { id, sourceUrl: "/pricing", title: id, capturedAt, viewport: { width: 800, height: 600 } };
}

const placed = (): string[] => getCanvasCards().flatMap((card) => card.content.kind === "iteration" ? [card.content.artifactId] : []);

beforeEach(() => {
  resetArtifactArrivals();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  listed.artifacts = [];
  listed.createdHere.clear();
  toasts.length = 0;
});

describe("artifact arrivals", () => {
  it("takes what a session without a saved set first lists as already seen", async () => {
    listed.artifacts = [artifact("old-design-00000001")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["old-design-00000001"]);
  });

  it("places new artifacts oldest first and announces them once", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("second-00000002", 20), artifact("first-00000001", 10)];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["first-00000001", "second-00000002"]);
    expect(toasts).toEqual(["Added 2 frames to the Canvas"]);

    await checkForArrivedArtifacts();
    expect(placed()).toHaveLength(2);
    expect(toasts).toHaveLength(1);
  });

  it("leaves a removed frame off the Canvas while its artifact is still on disk", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("removed-00000001")];
    await checkForArrivedArtifacts();
    removeCanvasCard(getCanvasCards()[0]!.id);
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
  });

  it("skips artifacts this tab created or already shows, and forgets deleted ones", async () => {
    hydrateKnownArtifactIds(["deleted-00000001"]);
    listed.createdHere.add("unlinked-00000002");
    addCanvasArtifact(artifact("shown-00000003"));
    listed.artifacts = [artifact("unlinked-00000002"), artifact("shown-00000003")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["shown-00000003"]);
    expect(toasts).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["unlinked-00000002", "shown-00000003"]);
  });
});
