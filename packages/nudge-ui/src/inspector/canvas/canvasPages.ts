import { flowStateOf, type FrameContent } from "./frameContent.ts";

/** Every frame is on the one canvas, except a component: that opens by itself, in the frame that all components use. */
export type PageId = "app" | "components";

export const MAIN_PAGE: PageId = "app";
export const COMPONENTS_PAGE: PageId = "components";

export interface PagedCard {
  readonly content: FrameContent;
}

export function cardPage(card: PagedCard): PageId {
  return card.content.kind === "component" ? COMPONENTS_PAGE : MAIN_PAGE;
}

/** Whether a card shows the running app as somebody left it, and not a state of a flow. */
export function isAppCard(card: PagedCard): boolean {
  return card.content.kind === "route" && !flowStateOf(card.content);
}

/** What is on disk can always come back. The canvas keeps one frame of the app, and components take turns in theirs. */
export function canRemoveCard(card: PagedCard, cards: readonly PagedCard[]): boolean {
  if (card.content.kind === "component") return false;
  return !isAppCard(card) || cards.filter(isAppCard).length > 1;
}
