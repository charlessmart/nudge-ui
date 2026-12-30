import { lazy, Suspense } from "react";
import { TailwindLandingPage } from "./TailwindLandingPage";
import { ExamplesTailwindV4Page } from "./ExamplesTailwindV4Page";
import { OverlaysPage } from "./OverlaysPage";
import { ThemeLandingPage } from "./ThemeLandingPage";

const DevShadcnComponentsPage = import.meta.env.DEV
  ? lazy(() => import("./ShadcnComponentsPage").then(({ ShadcnComponentsPage }) => ({ default: ShadcnComponentsPage })))
  : null;

export function Route() {
  if (import.meta.env.DEV && window.location.pathname === "/components") {
    return DevShadcnComponentsPage ? <Suspense fallback={<main className="min-h-screen bg-background p-10">Loading components…</main>}><DevShadcnComponentsPage /></Suspense> : <TailwindLandingPage />;
  }
  if (window.location.pathname === "/examples") return <ExamplesTailwindV4Page />;
  if (window.location.pathname === "/overlays") return <OverlaysPage />;
  if (window.location.pathname === "/theme") return <ThemeLandingPage />;
  return <TailwindLandingPage />;
}
