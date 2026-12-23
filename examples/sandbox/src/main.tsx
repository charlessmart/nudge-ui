import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ConformancePage } from "./ConformancePage";
import { ExamplesHubPage } from "./ExamplesHubPage";
import { ExamplesRawCssPage } from "./ExamplesRawCssPage";
import "./styles.css";
import "./ds/tokens.css";

// Dev-only dynamic import: the fixture markup carries inspector identity attributes by design and must stay out of the production bundle.
const DevSpacingConformancePage = import.meta.env.DEV
  ? lazy(() => import("./SpacingConformancePage").then(({ SpacingConformancePage }) => ({ default: SpacingConformancePage })))
  : null;
const DevTypographyConformancePage = import.meta.env.DEV
  ? lazy(() => import("./TypographyConformancePage").then(({ TypographyConformancePage }) => ({ default: TypographyConformancePage })))
  : null;
const DevColorConformancePage = import.meta.env.DEV
  ? lazy(() => import("./ColorConformancePage").then(({ ColorConformancePage }) => ({ default: ColorConformancePage })))
  : null;
const DevBorderConformancePage = import.meta.env.DEV
  ? lazy(() => import("./BorderConformancePage").then(({ BorderConformancePage }) => ({ default: BorderConformancePage })))
  : null;
const DevPipelineConformancePage = import.meta.env.DEV
  ? lazy(() => import("./PipelineConformancePage").then(({ PipelineConformancePage }) => ({ default: PipelineConformancePage })))
  : null;
const DevPerfFixturePage = import.meta.env.DEV
  ? lazy(() => import("./perf-fixture/PerfFixturePage").then(({ PerfFixturePage }) => ({ default: PerfFixturePage })))
  : null;
const DevComponentPropsPage = import.meta.env.DEV
  ? lazy(() => import("./ComponentPropsPage").then(({ ComponentPropsPage }) => ({ default: ComponentPropsPage })))
  : null;
const DevPlaygroundPage = import.meta.env.DEV
  ? lazy(() => import("./playground/PlaygroundPage").then(({ PlaygroundPage }) => ({ default: PlaygroundPage })))
  : null;
const DevSettingsPage = import.meta.env.DEV
  ? lazy(() => import("./ds/SettingsPage").then(({ SettingsPage }) => ({ default: SettingsPage })))
  : null;
const DevThreadsPage = import.meta.env.DEV
  ? lazy(() => import("./threads/ThreadsPage").then(({ ThreadsPage }) => ({ default: ThreadsPage })))
  : null;
const DevRawCssComponentsPage = import.meta.env.DEV
  ? lazy(() => import("./ExamplesRawCssComponentsPage").then(({ ExamplesRawCssComponentsPage }) => ({ default: ExamplesRawCssComponentsPage })))
  : null;

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

function Route() {
  if (import.meta.env.DEV && window.location.pathname === "/playground") {
    return DevPlaygroundPage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading playground…</main>}>
        <DevPlaygroundPage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/app") {
    return DevSettingsPage ? (
      <Suspense fallback={<main className="settings-page">Loading settings…</main>}>
        <DevSettingsPage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname.startsWith("/threads/")) {
    return DevThreadsPage ? (
      <Suspense fallback={<main className="conformance-page">Loading threads…</main>}>
        <DevThreadsPage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/components") {
    return DevRawCssComponentsPage ? <DevRawCssComponentsPage /> : <App />;
  }
  if (import.meta.env.DEV && window.location.search.includes("perf=large")) {
    return DevPerfFixturePage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading perf fixture…</main>}>
        <DevPerfFixturePage />
      </Suspense>
    ) : <App />;
  }
  if (window.location.pathname === "/spacing-conformance") {
    return DevSpacingConformancePage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading spacing corpus…</main>}>
        <DevSpacingConformancePage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/typography-conformance") {
    return DevTypographyConformancePage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading typography corpus…</main>}>
        <DevTypographyConformancePage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/color-conformance") {
    return DevColorConformancePage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading color corpus…</main>}>
        <DevColorConformancePage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/border-conformance") {
    return DevBorderConformancePage ? (
      <Suspense fallback={<main className="border-conformance-loading">Loading border corpus…</main>}>
        <DevBorderConformancePage />
      </Suspense>
    ) : <App />;
  }
  if (import.meta.env.DEV && window.location.pathname === "/pipeline-conformance") {
    return DevPipelineConformancePage ? (
      <Suspense fallback={<main className="spacing-conformance-loading">Loading pipeline corpus…</main>}>
        <DevPipelineConformancePage />
      </Suspense>
    ) : <App />;
  }
  if (window.location.pathname === "/conformance") return <ConformancePage />;
  if (window.location.pathname === "/examples") return <ExamplesHubPage />;
  if (window.location.pathname === "/examples/raw-css") return <ExamplesRawCssPage />;
  if (window.location.pathname === "/component-props") {
    return DevComponentPropsPage ? (
      <Suspense fallback={<main className="component-props-page">Loading component props…</main>}>
        <DevComponentPropsPage />
      </Suspense>
    ) : <App />;
  }
  return <App />;
}

createRoot(root).render(<StrictMode><Route /></StrictMode>);
