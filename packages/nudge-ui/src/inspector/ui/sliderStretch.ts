import { elasticOffset } from "../tokens/dragElastic.ts";

const STRETCH_RATIO = 1;

export function stretchSlider(slider: HTMLElement, clientX: number | null): void {
  const rect = slider.getBoundingClientRect();
  const overshoot = clientX === null ? 0 : clientX < rect.left ? clientX - rect.left : Math.max(0, clientX - rect.right);
  const reduced = slider.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const stretch = overshoot === 0 || reduced ? 0 : Math.abs(elasticOffset(overshoot)) * STRETCH_RATIO;
  slider.toggleAttribute("data-stretching", stretch > 0);
  const style = slider.ownerDocument.defaultView?.getComputedStyle(slider);
  const railWidth = rect.width + (Number.parseFloat(style?.marginLeft ?? "") || 0) + (Number.parseFloat(style?.marginRight ?? "") || 0);
  slider.style.setProperty("--stretch-scale", railWidth > 0 ? String((railWidth + stretch) / railWidth) : "1");
  if (stretch > 0) slider.style.setProperty("--stretch-origin", overshoot < 0 ? "right" : "left");
  slider.style.setProperty("--stretch-start", `${overshoot < 0 ? stretch : 0}px`);
  slider.style.setProperty("--stretch-end", `${overshoot > 0 ? stretch : 0}px`);
}
