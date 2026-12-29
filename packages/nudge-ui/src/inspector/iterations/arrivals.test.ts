// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { findCardByArtifactId, getCanvasCards, hydrateCanvasStore, placeDesigns, removeCanvasCard } from "../canvas/canvasStore.ts";
import { hydratePlaces } from "../canvas/places.ts";

const listed = vi.hoisted(() => ({ artifacts: [] as HtmlArtifactMetadata[], createdHere: new Set<string>(), fails: false }));
vi.mock("./client.ts", () => ({
  listHtmlArtifacts: () => listed.fails ? Promise.reject(new Error("offline")) : Promise.resolve(listed.artifacts),
  MAX_LISTED_ARTIFACTS: 100,
  wasCreatedInThisTab: (id: string) => listed.createdHere.has(id),
}));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../ui/Toast.tsx", () => ({ showToast: ({ title }: { title: string }) => { toasts.push(title); return "toast"; } }));

const { checkForArrivedArtifacts, getDesignsOnDisk, getKnownArtifactIds, hydrateKnownArtifactIds, resetArtifactArrivals } = await import("./arrivals.ts");

function artifact(id: string, capturedAt = 1): HtmlArtifactMetadata {
  return { id, sourceUrl: "/pricing", title: id, capturedAt, viewport: { width: 800, height: 600 } };
}

const placed = (): string[] => getCanvasCards().flatMap((card) => card.content.kind === "iteration" ? [card.content.artifactId] : []);

beforeEach(() => {
  resetArtifactArrivals();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  hydratePlaces(new Map());
  listed.artifacts = [];
  listed.fails = false;
  listed.createdHere.clear();
  toasts.length = 0;
});

describe("artifact arrivals", () => {
  it("takes what a session without a saved set first lists as already seen", async () => {
    listed.artifacts = [artifact("old-design-00000001")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["old-design-00000001"]);
    expect(getDesignsOnDisk()).toEqual({ load: "ready", designs: listed.artifacts });
  });

  it("places new artifacts oldest first and announces them once", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("second-00000002", 20), artifact("first-00000001", 10)];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["first-00000001", "second-00000002"]);
    expect(toasts).toEqual(["Added 2 unlinked frames"]);

    await checkForArrivedArtifacts();
    expect(placed()).toHaveLength(2);
    expect(toasts).toHaveLength(1);
  });

  it("leaves a removed frame off the Canvas while its artifact is still on disk", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("removed-00000001")];
    await checkForArrivedArtifacts();
    removeCanvasCard(findCardByArtifactId("removed-00000001")!.id);
    expect(getCanvasCards()).toEqual([]);
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
  });

  it("skips artifacts this tab created or already shows", async () => {
    hydrateKnownArtifactIds(["deleted-00000001"]);
    listed.createdHere.add("unlinked-00000002");
    placeDesigns([artifact("shown-00000003")]);
    listed.artifacts = [artifact("unlinked-00000002"), artifact("shown-00000003")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["shown-00000003"]);
    expect(toasts).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["deleted-00000001", "unlinked-00000002", "shown-00000003"]);
  });

  it("takes away a design once two listings did not have it, and brings it back with its file", async () => {
    hydrateKnownArtifactIds([]);
    const files = [artifact("shown-00000001"), artifact("hidden-00000002")];
    listed.artifacts = files;
    await checkForArrivedArtifacts();
    removeCanvasCard(findCardByArtifactId("hidden-00000002")!.id);
    listed.artifacts = [];
    await checkForArrivedArtifacts();
    expect(placed(), "Its files may just be being written").toEqual(["shown-00000001"]);
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
    listed.artifacts = files;
    await checkForArrivedArtifacts();
    expect(placed(), "The other one was hidden").toEqual(["shown-00000001"]);
    expect(toasts, "Neither is new").toHaveLength(1);
  });

  it("takes away a design whose file was gone when the editor opened", async () => {
    hydrateKnownArtifactIds([]);
    placeDesigns([artifact("gone-00000001")]);
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
  });

  it("keeps the list, and the canvas, while the folder cannot be read", async () => {
    listed.fails = true;
    await checkForArrivedArtifacts();
    expect(getDesignsOnDisk().load).toBe("failed");
    listed.fails = false;
    listed.artifacts = [artifact("shown-00000001")];
    placeDesigns(listed.artifacts);
    await checkForArrivedArtifacts();
    listed.fails = true;
    await checkForArrivedArtifacts();
    await checkForArrivedArtifacts();
    expect(getDesignsOnDisk()).toEqual({ load: "ready", designs: listed.artifacts });
    expect(placed()).toEqual(["shown-00000001"]);
  });

  it("keeps designs that a full listing may have left out", async () => {
    hydrateKnownArtifactIds([]);
    placeDesigns([artifact("shown-00000003")]);
    for (let index = 0; index < 100; index += 1) {
      listed.artifacts.push(artifact(`other-${index}`));
      listed.createdHere.add(`other-${index}`);
    }
    await checkForArrivedArtifacts();
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["shown-00000003"]);
  });
});
