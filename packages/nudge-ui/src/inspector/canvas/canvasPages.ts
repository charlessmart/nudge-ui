import { flowStateOf, type FrameContent } from "./frameContent.ts";

/**
 * Every card is on one page, and every page has its own canvas. The app's own page always exists. A flow has one, which
 * follows from what a card shows. A design has the page it was made on. Components take turns on a page that has one
 * frame, is always in focus and is not in the list of pages.
 */
export type PageId = string;

export const MAIN_PAGE: PageId = "app";
export const COMPONENTS_PAGE: PageId = "components";

const FLOW_PREFIX = "flow:";
const DESIGN_PREFIX = "design:";

export const flowPage = (flowId: string): PageId => `${FLOW_PREFIX}${flowId}`;
/** Named after the first design on it, and keeps that name when others join or the first one goes. */
export const designPage = (artifactId: string): PageId => `${DESIGN_PREFIX}${artifactId}`;

export const isDesignPage = (page: PageId): boolean => page.startsWith(DESIGN_PREFIX);
export const isFlowPage = (page: PageId): boolean => page.startsWith(FLOW_PREFIX);

export interface PagedCard {
  readonly content: FrameContent;
  /** Only for a card on the page of a design; the page of every other card follows from its content. */
  readonly page?: PageId;
}

export function cardPage(card: PagedCard): PageId {
  if (card.page) return card.page;
  if (card.content.kind === "component") return COMPONENTS_PAGE;
  const flow = flowStateOf(card.content);
  return flow ? flowPage(flow.flowId) : MAIN_PAGE;
}

/** Flow states follow the project's files, and the frame for components is used again, so they stay on their page. */
export function canRemoveCard(card: PagedCard, cards: readonly PagedCard[]): boolean {
  const page = cardPage(card);
  if (isDesignPage(page)) return true;
  return page === MAIN_PAGE && cards.filter((candidate) => cardPage(candidate) === MAIN_PAGE).length > 1;
}
