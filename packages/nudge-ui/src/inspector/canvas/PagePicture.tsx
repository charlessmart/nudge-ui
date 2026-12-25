import { useEffect, type ReactElement } from "react";
import { waitForAppReady } from "../flows/replay.ts";
import { dropPagePicture, usePagePicture } from "./frameActivity.ts";
import { installFrameScrollbarStyles } from "./frameScrollbarStyles.ts";
import { restoreScroll, type PagePicture as Picture } from "./pagePictures.ts";

const QUIET_MS = 150;
const READY_WITHIN_MS = 4_000;

interface PagePictureProps {
  readonly cardId: string;
  /** The frame of the page itself, once that has loaded again and answers. */
  readonly frame: HTMLIFrameElement | null;
}

/** Covers a page that was put away while it loads again. */
export function PagePicture({ cardId, frame }: PagePictureProps): ReactElement | null {
  const picture = usePagePicture(cardId);
  return picture && <ShownPicture cardId={cardId} frame={frame} picture={picture} />;
}

function ShownPicture({ cardId, frame, picture }: PagePictureProps & { readonly picture: Picture }): ReactElement {
  useEffect(() => {
    const view = frame?.contentWindow;
    if (!view) return;
    let current = true;
    const uncover = (): void => { if (current) dropPagePicture(cardId); };
    // The wait below runs on the page's own timers, and those end when the page loads itself once more.
    const timer = window.setTimeout(uncover, READY_WITHIN_MS + 1_000);
    void waitForAppReady(view, QUIET_MS, READY_WITHIN_MS).then(() => {
      if (!current) return;
      restoreScroll(view.document, picture);
      // The page draws the place it was scrolled to before it is uncovered.
      view.requestAnimationFrame(() => view.requestAnimationFrame(uncover));
    });
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [picture, frame, cardId]);
  return (
    <>
      <iframe
        className="canvas-card__picture"
        data-test={`canvas-card-picture-${cardId}`}
        srcDoc={picture.html}
        sandbox="allow-same-origin"
        title="Picture of the page"
        aria-hidden="true"
        tabIndex={-1}
        onLoad={(event) => {
          const copy = event.currentTarget.contentDocument;
          if (!copy) return;
          installFrameScrollbarStyles(copy);
          restoreScroll(copy, picture);
        }}
      />
      <div className="canvas-card__picture-note">Loading preview...</div>
    </>
  );
}
