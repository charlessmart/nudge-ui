import { NUDGE_UI_MOUNT_ID } from "../../transport/routes.ts";

interface GsapChild {
  restart?(): unknown;
}

interface GsapGlobalTimeline {
  getChildren?(nested?: boolean, tweens?: boolean, timelines?: boolean): GsapChild[];
}

function isInspectorNode(node: Node | null): boolean {
  let current = node;
  while (current) {
    if (current instanceof Element && current.id === NUDGE_UI_MOUNT_ID) return true;
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
  }
  return false;
}

function isScrollDriven(animation: Animation): boolean {
  const name = animation.timeline?.constructor.name;
  return name === "ScrollTimeline" || name === "ViewTimeline";
}

function animationTarget(animation: Animation): Element | null {
  // SAFETY: KeyframeEffect is the only AnimationEffect with a target; other effects expose no element.
  const target = (animation.effect as KeyframeEffect | null)?.target;
  return target instanceof Element ? target : null;
}

/** Restarts CSS animations, including finished ones whose names are dropped and restored for a style flush. */
function restartCssAnimations(document: Document): void {
  const win = document.defaultView;
  if (!win) return;
  const restarted: Array<{ readonly element: HTMLElement | SVGElement; readonly value: string; readonly priority: string }> = [];
  for (const element of document.querySelectorAll("*")) {
    if (!(element instanceof win.HTMLElement || element instanceof win.SVGElement) || isInspectorNode(element)) continue;
    if (win.getComputedStyle(element).animationName === "none") continue;
    restarted.push({
      element,
      value: element.style.getPropertyValue("animation-name"),
      priority: element.style.getPropertyPriority("animation-name"),
    });
  }
  for (const { element } of restarted) element.style.setProperty("animation-name", "none", "important");
  // Commits the dropped animations, so putting the names back starts them over.
  void document.documentElement.getBoundingClientRect();
  for (const { element, value, priority } of restarted) {
    if (value) element.style.setProperty("animation-name", value, priority);
    else element.style.removeProperty("animation-name");
    if (element.getAttribute("style") === "") element.removeAttribute("style");
  }
}

function rewindAnimations(document: Document): void {
  for (const animation of document.getAnimations?.() ?? []) {
    if ("animationName" in animation) continue;
    if (isScrollDriven(animation) || isInspectorNode(animationTarget(animation))) continue;
    animation.currentTime = 0;
    animation.play();
  }
}

function restartGsap(win: Window): void {
  const timeline = (win as Window & { gsap?: { globalTimeline?: GsapGlobalTimeline } }).gsap?.globalTimeline;
  if (typeof timeline?.getChildren !== "function") return;
  for (const child of timeline.getChildren(false, true, true)) child.restart?.();
}

/** Replays all page animations from their start at the Inspection tool's speed; rAF-driven motion keeps running where it is. */
export function replayPageAnimations(document: Document = globalThis.document): void {
  const win = document.defaultView;
  if (!win) return;
  restartCssAnimations(document);
  rewindAnimations(document);
  restartGsap(win);
}
