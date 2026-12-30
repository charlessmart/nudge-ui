import { captureHtmlIteration } from "../iterations/capture.ts";
import { allowsStyleElements } from "../runtime/ownedStylesheets.ts";
import type { CanvasFrame } from "./canvasFrame.ts";

/** What a page looked like: a copy that runs no code, and how far its parts were scrolled. */
export interface PagePicture {
  readonly html: string;
  readonly scrolled: readonly { readonly path: readonly number[]; readonly left: number; readonly top: number }[];
}

const GIVE_UP_MS = 5_000;
/** What the copy lacks, or what is not in the same place when the page loads again. */
const NOT_COUNTED = "script, noscript, iframe, object, embed, link, meta, style, base, [data-nudge-ui-mount], #nudge-ui-root";

function countedChildren(parent: Element): Element[] {
  return [...parent.children].filter((child) => !child.matches(NOT_COUNTED));
}

function pathTo(element: Element): number[] {
  const parent = element.parentElement;
  return parent ? [...pathTo(parent), countedChildren(parent).indexOf(element)] : [];
}

/** Null when the page cannot be copied, for one because its security policy allows no styles in the copy. */
export async function takePagePicture(frame: CanvasFrame): Promise<PagePicture | null> {
  const page = frame.contentDocument;
  if (!page || !allowsStyleElements(page)) return null;
  const scrolled = [...page.querySelectorAll("*")]
    .filter((element) => element.scrollLeft !== 0 || element.scrollTop !== 0)
    .map((element) => ({ path: pathTo(element), left: element.scrollLeft, top: element.scrollTop }));
  const html = await Promise.race([
    captureHtmlIteration(frame, { inlineAssets: false, still: true }).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), GIVE_UP_MS); }),
  ]);
  return html === null ? null : { html, scrolled };
}

/** Scrolls a copy of the page, or the page itself once it has loaded again, to where it was. */
export function restoreScroll(page: Document, picture: PagePicture): void {
  for (const { path, left, top } of picture.scrolled) {
    const element = path.reduce<Element | undefined>((parent, index) => parent && countedChildren(parent)[index], page.documentElement);
    element?.scrollTo({ left, top, behavior: "instant" });
  }
}
