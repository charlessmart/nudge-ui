import { portalContainer } from "../../ui/portalContainer.ts";
import type { ScreenshotArea } from "./screenshot.ts";

const FLIGHT_MS = 200;
const LANDING_TURN_DEG = -8;
const LANDING_WIDTH_PX = 40;
const LANDING_PAUSE_MS = 80;

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export async function flyScreenshot(picture: HTMLCanvasElement, from: ScreenshotArea, target: Element | null): Promise<void> {
  const container = portalContainer();
  if (!container || !target || prefersReducedMotion() || typeof Element.prototype.animate !== "function") return;
  if (target.getBoundingClientRect().width <= 0 || from.width <= 0) return;

  const card = document.createElement("div");
  card.className = "sketch-flight";
  card.setAttribute("aria-hidden", "true");
  Object.assign(card.style, {
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
  });
  picture.classList.add("sketch-flight__image");
  const tint = document.createElement("div");
  tint.className = "sketch-flight__tint";
  card.append(picture, tint);

  const keyframes = (): Keyframe[] => {
    const to = target.getBoundingClientRect();
    const scale = LANDING_WIDTH_PX / from.width;
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    return [
      { transform: "none", opacity: 1, offset: 0 },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(${LANDING_TURN_DEG}deg)`, opacity: 1, offset: 0.92 },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale * 0.6}) rotate(${LANDING_TURN_DEG}deg)`, opacity: 0, offset: 1 },
    ];
  };
  let flight: Animation | null = null;
  // Chromium removes its share bar as the share ends, moving the toolbar; retarget the flight on resize.
  const retarget = (): void => {
    if (flight?.effect instanceof KeyframeEffect) flight.effect.setKeyframes(keyframes());
  };

  try {
    container.append(card);
    flight = card.animate(keyframes(), { duration: FLIGHT_MS, easing: "ease-in-out", fill: "forwards" });
    tint.animate([{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], { duration: FLIGHT_MS, fill: "forwards" });
    window.addEventListener("resize", retarget);
    await flight.finished;
    await new Promise((resolve) => setTimeout(resolve, LANDING_PAUSE_MS));
  } catch {
  } finally {
    window.removeEventListener("resize", retarget);
    card.remove();
  }
}
