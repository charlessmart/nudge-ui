import { SHEET_BLOCK_ATTRIBUTE, SHEET_DRAW_EVENT } from "../../componentSheet/group.ts";
import { COMPONENTS_PAGE } from "../canvas/canvasPages.ts";
import { fitAllCards, getActivePage, getComponentCard, getPageCards, getPageViews, getVisibleBoardViewport, openPage, revealCardArea, selectCard, syncComponentCards, type ComponentGroup } from "../canvas/canvasStore.ts";
import { getRegisteredFrames } from "../canvas/projection.ts";
import { getCanvasPresentation } from "../canvas/viewStore.ts";
import type { ComponentContract } from "../componentSemantics/types.ts";
import { useSyncExternalStore } from "react";
import {
  buildProjectTree,
  groupLibraryComponents,
  hiddenLibraryComponents,
  type LibraryComponent,
  type LibraryFolder,
  type LibraryVisibility,
} from "./componentLibrary.ts";

const HIDDEN_GROUP = "hidden:";

/** A component is followed by its parts, as it is in the list. */
const withParts = (components: readonly LibraryComponent[]): string[] =>
  components.flatMap((component) => [component.componentId, ...withParts(component.parts)]);

function folderGroups(folders: readonly LibraryFolder[], parent = ""): ComponentGroup[] {
  return folders.flatMap((folder) => {
    const name = parent ? `${parent}/${folder.label}` : folder.label;
    return [{ id: `folder:${folder.id}`, name, members: withParts(folder.components) }, ...folderGroups(folder.folders, name)];
  });
}

/** One sheet for each folder of the project that has components, and for each package, in the order of the list. */
export function componentGroups(contracts: readonly ComponentContract[], visibility?: LibraryVisibility): ComponentGroup[] {
  const groups = groupLibraryComponents(contracts, visibility ? { visibility } : {});
  return [
    ...folderGroups(buildProjectTree(groups)),
    ...groups.filter((group) => group.kind === "package").map((group) => ({ id: `package:${group.id}`, name: group.label, members: withParts(group.components) })),
    // Whole pages of the app, which load data and only make sense for whoever asks for one.
    ...folderGroups(buildProjectTree(groups, "page")).map((group) => ({ ...group, onDemand: true })),
    { id: HIDDEN_GROUP, name: "Hidden", members: withParts(hiddenLibraryComponents(contracts, visibility)), onDemand: true },
  ].filter((group) => group.members.length > 0);
}

/** The components above it are drawn as they come into view, and push it down. */
const LOAD_MS = 30_000;
const FOLLOW_MS = 6_000;
const SETTLED_MS = 1_200;

/** What the project says is hidden, as last read. */
let visibility: LibraryVisibility | undefined;
/** Somebody asked for the page before the project was read. */
let awaited = false;
let revealed: string | null = null;
let stopFollowing: () => void = () => undefined;
const listeners = new Set<() => void>();

/** The component that was last asked for, while the page of components is open. */
export function useRevealedComponent(): string | null {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => revealed);
}

export function rememberVisibility(next: LibraryVisibility): void {
  visibility = next;
}

/** Keeps the sheets that are there in line with the library. */
export function refreshComponentsPage(contracts: readonly ComponentContract[]): void {
  if (awaited) openComponentsPage(contracts);
  else if (contracts.length > 0 && getPageCards(COMPONENTS_PAGE).length > 0) syncComponentCards(componentGroups(contracts, visibility));
}

export function openComponentsPage(contracts: readonly ComponentContract[]): void {
  syncComponentCards(componentGroups(contracts, visibility));
  const isNew = !getPageViews().has(COMPONENTS_PAGE) && getActivePage() !== COMPONENTS_PAGE;
  awaited = !openPage(COMPONENTS_PAGE);
  if (awaited || !isNew) return;
  // The sheets grow while they are drawn.
  let last = "";
  follow(() => {
    if (getCanvasPresentation() !== "canvas") return false;
    const seen = getPageCards(COMPONENTS_PAGE).map((card) => `${card.x} ${card.width} ${card.height}`).join(",");
    if (seen !== last) fitAllCards(getVisibleBoardViewport());
    last = seen;
    return seen;
  });
}

/** Calls `look` until what it returns has come to rest, it says to stop, or somebody moves the canvas. */
function follow(look: () => string | null | false): void {
  stopFollowing();
  const started = Date.now();
  let foundAt: number | null = null;
  let changedAt = started;
  let last: string | null = null;
  const timer = window.setInterval(() => {
    const now = Date.now();
    const seen = getActivePage() === COMPONENTS_PAGE && look();
    if (seen === false) return stopFollowing();
    if (seen === null) {
      if (now - started > LOAD_MS) stopFollowing();
      return;
    }
    foundAt ??= now;
    if (seen !== last) changedAt = now;
    last = seen;
    if (now - foundAt > FOLLOW_MS || now - changedAt > SETTLED_MS) stopFollowing();
  }, 100);
  const stop = (): void => stopFollowing();
  window.addEventListener("wheel", stop, { capture: true, passive: true });
  window.addEventListener("pointerdown", stop, true);
  stopFollowing = () => {
    window.clearInterval(timer);
    window.removeEventListener("wheel", stop, { capture: true });
    window.removeEventListener("pointerdown", stop, true);
    stopFollowing = () => undefined;
  };
}

/** Goes to a component on its sheet, and stays with it while what is above it is drawn. */
export function revealComponent(componentId: string, contracts: readonly ComponentContract[]): void {
  awaited = false;
  const groups = componentGroups(contracts, visibility);
  syncComponentCards(groups, groups.find((group) => group.members.includes(componentId))?.id);
  const card = getComponentCard(componentId);
  if (!card) return;
  revealed = componentId;
  listeners.forEach((listener) => listener());
  selectCard(card.id);

  let asked: Document | null = null;
  let last = "";
  follow(() => {
    const page = getRegisteredFrames().get(card.id)?.contentDocument;
    const block = [...page?.querySelectorAll<HTMLElement>(`[${SHEET_BLOCK_ATTRIBUTE}]`) ?? []]
      .find((candidate) => candidate.getAttribute(SHEET_BLOCK_ATTRIBUTE) === componentId);
    if (!page?.defaultView || !block) return null;
    if (asked !== page) page.dispatchEvent(new CustomEvent(SHEET_DRAW_EVENT, { detail: componentId }));
    asked = page;
    const { left, top, width, height } = block.getBoundingClientRect();
    const area = { x: left + page.defaultView.scrollX, y: top + page.defaultView.scrollY, width, height };
    const seen = `${getCanvasPresentation()} ${Object.values(area).map(Math.round).join(" ")}`;
    if (seen !== last) {
      if (getCanvasPresentation() === "focus") block.scrollIntoView({ block: "start" });
      else revealCardArea(card.id, area);
    }
    last = seen;
    return seen;
  });
}

/** Tells how large what a sheet holds is, now and whenever that changes. */
export function watchSheetSize(page: Document, onSize: (size: { width: number; height: number }) => void): () => void {
  const read = (): void => {
    const sheet = page.querySelector<HTMLElement>("[data-nudge-ui-component-sheet]");
    if (sheet && getCanvasPresentation() === "canvas") onSize({ width: sheet.scrollWidth, height: sheet.offsetHeight });
  };
  const View = page.defaultView as (Window & typeof globalThis) | null;
  if (!View || typeof View.ResizeObserver !== "function") return () => undefined;
  const sizes = new View.ResizeObserver(read);
  const watch = (): void => {
    const sheet = page.querySelector("[data-nudge-ui-component-sheet]");
    if (!sheet) return;
    waiting.disconnect();
    sizes.observe(sheet);
  };
  const waiting = new View.MutationObserver(watch);
  waiting.observe(page.body, { childList: true, subtree: true });
  watch();
  return () => {
    waiting.disconnect();
    sizes.disconnect();
  };
}
