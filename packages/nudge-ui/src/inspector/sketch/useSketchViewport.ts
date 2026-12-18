import { useEffect, useLayoutEffect, useState } from "react";
import { getSketchViewport, type SketchViewport } from "./viewport.ts";

export function useSketchViewport(
  hostElement: HTMLElement,
  open: boolean,
  layoutKey?: string,
): { readonly viewport: SketchViewport; readonly setViewport: (viewport: SketchViewport) => void } {
  const [viewport, setViewport] = useState<SketchViewport>(() => getSketchViewport(hostElement));

  useEffect(() => {
    if (!open) return;
    const update = (): void => setViewport(getSketchViewport(hostElement));
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const frameWindow = typeof HTMLIFrameElement !== "undefined" && hostElement instanceof HTMLIFrameElement
      ? hostElement.contentWindow
      : null;
    frameWindow?.addEventListener("resize", update);
    frameWindow?.addEventListener("scroll", update, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(hostElement);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      frameWindow?.removeEventListener("resize", update);
      frameWindow?.removeEventListener("scroll", update, true);
      observer?.disconnect();
    };
  }, [hostElement, open]);

  // Board pan/zoom moves the frame without resize events; measure before paint so the surface stays in sync.
  useLayoutEffect(() => {
    if (open) setViewport(getSketchViewport(hostElement));
  }, [hostElement, layoutKey, open]);

  return { viewport, setViewport };
}
