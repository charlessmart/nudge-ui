import { COMPONENTS_PAGE, type PageId } from "./canvasPages.ts";
import { getCanvasCardLabel, getCanvasCards, getCanvasView, getFocusedCardId, getPageCards } from "./canvasStore.ts";
import { flowStateOf } from "./frameContent.ts";

/** What somebody would call what is open, or the frame that a component was opened from. */
export function pageTitle(page: PageId): string {
  if (page === COMPONENTS_PAGE) return getPageCards(COMPONENTS_PAGE)[0]?.title ?? "Component";
  const cardId = getCanvasView()?.cardId ?? getFocusedCardId();
  const card = getCanvasCards().find((candidate) => candidate.id === cardId);
  if (card?.content.kind === "iteration") return getCanvasCardLabel(card);
  return flowStateOf(card?.content)?.flowTitle ?? "Live app";
}
