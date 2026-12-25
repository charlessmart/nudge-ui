import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, OPEN_NUDGE_EVENT } from "./App";
import { LandingVersionPage } from "./LandingVersionPage";
import { LayoutVariantsPage } from "./layouts/LayoutVariantsPage";
import { allowPropEdits } from "./editable/jsx-runtime";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

const params = new URLSearchParams(window.location.search);
const landingDemoBuild = import.meta.env.MODE === "nudge-demo";
const editorDocument = (import.meta.env.DEV || landingDemoBuild)
  && window.self === window.top
  && params.get("__nudge_ui_direct") !== "1"
  && params.getAll("nudge-ui").some((value) => value === "on" || value === "editor");
const landingVersion = params.get("landing-version");
const layoutsRoute = window.location.pathname.match(/^\/layouts(?:\/([a-z0-9-]+))?\/?$/);
const layoutQuery = params.get("landing-layout");
const layoutSlug = layoutsRoute ? layoutsRoute[1] ?? null : layoutQuery;
const page = layoutsRoute || layoutQuery
  ? <LayoutVariantsPage slug={layoutSlug} switcher={!layoutQuery} />
  : landingVersion === "1" || landingVersion === "2"
    ? <LandingVersionPage version={landingVersion} />
    : <App />;

// Design explorations are not content: keep them out of the index and off the home page's canonical.
if (layoutsRoute || layoutQuery) {
  document.querySelector('link[rel="canonical"]')?.remove();
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex";
  document.head.append(robots);
}

if (landingDemoBuild && !import.meta.env.DEV) {
  allowPropEdits();
  const inspectorRoot = document.createElement("div");
  inspectorRoot.id = "nudge-ui-root";
  document.body.appendChild(inspectorRoot);
  const loadInspector = () => import("virtual:nudge-ui-inspector");
  if (editorDocument || window.self !== window.top) {
    void loadInspector();
  } else {
    window.addEventListener(OPEN_NUDGE_EVENT, () => {
      void loadInspector().then(() => window.dispatchEvent(new Event(OPEN_NUDGE_EVENT)));
    }, { once: true });
  }
}

if (!editorDocument) {
  createRoot(root).render(<StrictMode>{page}</StrictMode>);
}
