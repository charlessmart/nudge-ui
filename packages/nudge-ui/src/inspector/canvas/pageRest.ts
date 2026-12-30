import { subscribeCanvasCards } from "./canvasStore.ts";
import { connectFrame } from "./frameConnection.ts";
import { getActiveCardId } from "./frameActivity.ts";
import { getRegisteredFrames, subscribeFrameRegistry } from "./projection.ts";
import { subscribeCanvasRendererMessages } from "./rendererMessageRouter.ts";
import { getBoardCamera, subscribeCanvasView, type CanvasCamera } from "./viewStore.ts";

/** Longer than the pause between two notches of a wheel. */
const CAMERA_SETTLE_MS = 250;

/**
 * All pages are drawn by one thread, so a spinner that never ends in each of them leaves no time to move the canvas.
 * Endless animations therefore run in the page that is worked on only, and in none while the canvas moves.
 */
export function startPageRest(): () => void {
  const sent = new Map<string, boolean>();
  let camera: CanvasCamera = getBoardCamera();
  let moving = false;
  let timer: number | undefined;

  const update = (): void => {
    const active = getActiveCardId();
    const frames = getRegisteredFrames();
    for (const id of sent.keys()) if (!frames.has(id)) sent.delete(id);
    for (const [id, iframe] of frames) {
      const resting = moving || id !== active;
      if (sent.get(id) === resting) continue;
      sent.set(id, resting);
      connectFrame(id, iframe).post({ type: "page-rest-state", resting });
    }
  };

  const onView = (): void => {
    const next = getBoardCamera();
    if (next !== camera) {
      camera = next;
      moving = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        moving = false;
        update();
      }, CAMERA_SETTLE_MS);
    }
    update();
  };

  const stops = [
    subscribeCanvasView(onView),
    subscribeCanvasCards(update),
    subscribeFrameRegistry(update),
    // A page that has just loaded has not heard anything yet.
    subscribeCanvasRendererMessages(({ frame, message }) => {
      if (message.type !== "frame-ready") return;
      sent.delete(frame.cardId);
      update();
    }),
  ];
  update();
  return () => {
    stops.forEach((stop) => stop());
    window.clearTimeout(timer);
    for (const [id, iframe] of getRegisteredFrames()) connectFrame(id, iframe).post({ type: "page-rest-state", resting: false });
  };
}
