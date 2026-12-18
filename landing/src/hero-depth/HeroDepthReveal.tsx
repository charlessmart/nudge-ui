import { useEffect, useRef, type ReactNode } from "react";
import { startDepthReveal } from "./depthReveal";
import "./HeroDepthReveal.css";

/** WebGL canvas behind the hero content that reveals design and code layers under the cursor; must be a direct child of the hero section. */
export function HeroDepthReveal(): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = canvas?.parentElement;
    if (!canvas || !root) return;

    const params = new URLSearchParams(window.location.search);
    if (params.get("hero-depth") === "0") return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const desktop = window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 800px)");
    if (reducedMotion.matches || !desktop.matches) return;

    return startDepthReveal({ root, canvas });
  }, []);

  return <canvas className="landing-hero-depth" ref={canvasRef} aria-hidden="true" />;
}
