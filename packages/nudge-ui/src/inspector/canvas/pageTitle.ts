import { COMPONENTS_PAGE, isDesignPage, MAIN_PAGE, type PageId } from "./canvasPages.ts";
import { getCanvasCardLabel, getPageCards } from "./canvasStore.ts";
import { flowStateOf, iterationId } from "./frameContent.ts";

export const MAIN_PAGE_TITLE = "Live app";
export const COMPONENTS_PAGE_TITLE = "Components";

export function pageTitle(page: PageId): string {
  if (page === MAIN_PAGE) return MAIN_PAGE_TITLE;
  if (page === COMPONENTS_PAGE) return COMPONENTS_PAGE_TITLE;
  const cards = getPageCards(page);
  if (!isDesignPage(page)) return flowStateOf(cards[0]?.content)?.flowTitle ?? "Flow";
  const design = cards.find((card) => iterationId(card.content));
  return design ? design.title || getCanvasCardLabel(design) : "Design";
}
