import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEVELOPMENT_SERVER_PHASE,
  withNudgeUi,
  type NudgeUiNextConfig,
} from "./wrapper.ts";
import { buildManifest, nextjsProjectId } from "./manifest.ts";
import { nudgeUiRepositoryPackagePath } from "./repositoryScope.ts";

type WebpackConfig = { module?: unknown; resolve?: unknown };
type WebpackHook = (config: WebpackConfig, context: { dev: boolean }) => WebpackConfig;

/** Bundled loader directory; asserted exactly because a plausible-but-wrong suffix shipped once. */
const loaderDirectory = fileURLToPath(new URL("../../../dist/hosts/next/loaders/", import.meta.url));

function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "next-wrapper-"));
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "fixture", dependencies: { next: "16.3.2" } })}\n`,
  );
  return root;
}

function resolveForDevelopment<T extends object>(config: T): T {
  return withNudgeUi(config)(DEVELOPMENT_SERVER_PHASE);
}

describe("withNudgeUi — phase gating (ADR-0002)", () => {
  it("returns the original config untouched outside development", () => {
    vi.stubEnv("NODE_ENV", "production");
    const config = { reactStrictMode: true } as NudgeUiNextConfig;

    const wrapped = withNudgeUi(config);
    expect(typeof wrapped).toBe("function");
    const result = wrapped("phase-production-server");

    expect(result).toBe(config);
    expect((result as NudgeUiNextConfig).turbopack).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("keeps the object form inert during a production build", () => {
    vi.stubEnv("NODE_ENV", "development");
    const config = { reactStrictMode: true } as NudgeUiNextConfig;

    const wrapped = withNudgeUi(config);
    expect(typeof wrapped).toBe("function");
    const result = wrapped("phase-production-build");

    expect(result).toBe(config);
    expect(result.turbopack).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("keeps the object form inert during a production server phase", () => {
    vi.stubEnv("NODE_ENV", "development");
    const config = { reactStrictMode: true } as NudgeUiNextConfig;

    const wrapped = withNudgeUi(config);
    const result = wrapped("phase-production-server");

    expect(result).toBe(config);
    expect(result.turbopack).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("function form instruments only for the development-server phase", () => {
    vi.stubEnv("NODE_ENV", "development");
    const factory = vi.fn(() => ({ reactStrictMode: true }) as NudgeUiNextConfig);
    const wrapped = withNudgeUi(factory);

    expect(typeof wrapped).toBe("function");

    const prodResult = (wrapped as (phase: string) => NudgeUiNextConfig)(
      "phase-production-build",
    );
    expect(prodResult).toEqual({ reactStrictMode: true });
    expect(prodResult.turbopack).toBeUndefined();
    expect(factory).toHaveBeenCalledWith("phase-production-build");

    const devResult = (wrapped as (phase: string) => NudgeUiNextConfig)(
      "phase-development-server",
    );
    expect(devResult.turbopack).toBeDefined();
    vi.unstubAllEnvs();
  });

  it("keeps the function form inert when NODE_ENV is production", () => {
    vi.stubEnv("NODE_ENV", "production");
    const factory = vi.fn(() => ({ reactStrictMode: true }) as NudgeUiNextConfig);
    const wrapped = withNudgeUi(factory);

    const result = (wrapped as (phase: string) => NudgeUiNextConfig)(
      DEVELOPMENT_SERVER_PHASE,
    );

    expect(result).toEqual({ reactStrictMode: true });
    expect(result.turbopack).toBeUndefined();
    expect(factory).toHaveBeenCalledWith(DEVELOPMENT_SERVER_PHASE);
    vi.unstubAllEnvs();
  });
});

describe("withNudgeUi — development output shape", () => {
  let projectRoots: string[] = [];

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const root of projectRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function wrapperFor(): NudgeUiNextConfig {
    const root = makeProject();
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    return resolveForDevelopment({} as NudgeUiNextConfig);
  }

  it("registers the identity loader as a Turbopack rule confined to first-party sources", () => {
    const config = wrapperFor();

    const rules = config.turbopack?.rules as Record<
      string,
      { loaders?: unknown[]; condition?: unknown }
    >;
    // Two plain globs: Turbopack's rule globber does not promise brace expansion.
    for (const key of ["*.tsx", "*.jsx"]) {
      const rule = rules[key];
      expect(rule).toBeDefined();
      expect((rule!.loaders as Array<{ loader: string }>)[0]?.loader).toBe(
        join(loaderDirectory, "loader-plugin.cjs"),
      );
      expect(rule!.condition).toEqual({
        all: [
          { not: "foreign" },
          { not: { path: "(**/)?\\.next/**" } },
          {
            not: {
              path: nudgeUiRepositoryPackagePath,
            },
          },
        ],
      });
    }
    expect(rules["*.css"]).toBeUndefined();
    const componentRuntimeAlias = (config.turbopack?.resolveAlias as Record<string, unknown>)[
      "nudge-ui/internal/component-runtime"
    ];
    expect(componentRuntimeAlias).toEqual(expect.stringMatching(/react\/runtime\.(?:js|tsx)$/));
    // Turbopack treats absolute filesystem aliases as malformed relative imports, so the alias must stay project-relative.
    expect(componentRuntimeAlias).toMatch(/^\.\.?\//);
  });

  it("preserves user Turbopack aliases alongside the runtime alias", () => {
    const root = makeProject();
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);

    const config = resolveForDevelopment({
      turbopack: {
        rules: { "**/*.svg": { loaders: ["svg-loader"] } },
        resolveAlias: { "@app/*": "./src/*" },
      },
    } as NudgeUiNextConfig);

    expect(config.turbopack?.resolveAlias).toEqual(expect.objectContaining({
      "@app/*": "./src/*",
      "nudge-ui/internal/component-runtime": expect.stringMatching(/react\/runtime\.(?:js|tsx)$/),
    }));
  });

  it("passes host component protocols to both compiler integrations", () => {
    const root = makeProject();
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const componentProtocols = {
      "structural-library": {
        exports: { Provider: { wrap: false, slots: { children: "rendered" } } },
      },
    } as const;
    const config = withNudgeUi({} as NudgeUiNextConfig, { componentProtocols })(
      DEVELOPMENT_SERVER_PHASE,
    );
    const rules = config.turbopack?.rules as Record<
      string,
      { loaders: Array<{ options: { componentProtocols?: unknown } }> }
    >;

    expect(rules["*.tsx"]?.loaders[0]?.options.componentProtocols).toBe(componentProtocols);

    const webpackHook = config.webpack;
    expect(webpackHook).toBeTypeOf("function");
    if (!webpackHook) throw new Error("Expected the Next Adapter to install a webpack hook.");
    const webpackOut = webpackHook({ module: {} }, { dev: true });
    const webpackRules = (webpackOut.module as { rules?: Array<{
      use: Array<{ options: { componentProtocols?: unknown } }>;
    }> }).rules;
    expect(webpackRules?.[0]?.use[0]?.options.componentProtocols).toBe(componentProtocols);
  });

  it("resolves explicit workspace source roots for the loader Adapter", () => {
    const root = makeProject();
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const config = withNudgeUi({} as NudgeUiNextConfig, {
      sourceRoots: ["../design-system/src"],
    })(DEVELOPMENT_SERVER_PHASE);
    const rules = config.turbopack?.rules as Record<
      string,
      { loaders: Array<{ options: { sourceRoots?: readonly string[] } }> }
    >;

    expect(rules["*.tsx"]?.loaders[0]?.options.sourceRoots).toEqual([
      join(root, "../design-system/src"),
    ]);
  });

  it("preserves user turbopack rules alongside the injected one", () => {
    const root = mkdtempSync(join(tmpdir(), "next-wrapper-"));
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);

    const config = resolveForDevelopment({
      turbopack: { rules: { "**/*.svg": { loaders: ["svg-loader"] } } },
    } as NudgeUiNextConfig);

    const rules = config.turbopack?.rules as Record<string, unknown>;
    expect(rules["**/*.svg"]).toBeDefined();
    expect(rules["*.tsx"]).toBeDefined();

    // A user rule for the same key composes into a collection instead of being overwritten.
    const shared = resolveForDevelopment({
      turbopack: { rules: { "*.tsx": { loaders: ["user-loader"] } } },
    } as NudgeUiNextConfig) as {
      turbopack?: { rules?: Record<string, Array<Record<string, unknown>>> };
    };
    const composed = shared.turbopack?.rules?.["*.tsx"] as Array<Record<string, unknown>>;
    expect(Array.isArray(composed)).toBe(true);
    expect(composed.some((r) => JSON.stringify(r).includes("user-loader"))).toBe(true);
  });

  it("composes the webpack hook and only instruments in dev contexts", () => {
    const userHook = vi.fn((base: Record<string, unknown>) => base);
    const composed = resolveForDevelopment({ webpack: userHook } as NudgeUiNextConfig);

    expect(typeof composed.webpack).toBe("function");
    expect(composed.webpack).not.toBe(userHook);

    // The hook RETURNS a new config (Next's contract); rules live there.
    const devConfig: WebpackConfig = { module: {} };
    const devOut = (composed.webpack as WebpackHook)(devConfig, { dev: true });
    expect(userHook).toHaveBeenCalled();

    const rules = ((devOut.module as { rules?: unknown[] }).rules ?? []) as Array<Record<string, unknown>>;
    expect(rules).toHaveLength(1);
    // No CSS query rule: the inspector client is served as a prebuilt asset.
    expect(rules[0]?.test).toEqual(/\.(tsx|jsx)$/);
    expect((rules[0]?.use as Array<{ loader: string }>)[0]?.loader).toBe(
      join(loaderDirectory, "identity-loader.cjs"),
    );
    expect((devOut.resolve as { alias?: Record<string, unknown> }).alias).toEqual(
      expect.objectContaining({
        "nudge-ui/internal/component-runtime": expect.stringMatching(/react\/runtime\.(?:js|tsx)$/),
      }),
    );

    const prodConfig: WebpackConfig = { module: { rules: ["keep"] } };
    const prodOut = (composed.webpack as WebpackHook)(prodConfig, { dev: false });
    expect(prodOut).toEqual(prodConfig);
    expect((prodOut.module as { rules: unknown[] }).rules).toEqual(["keep"]);
  });

  it("merges transpilePackages without clobbering user entries", () => {
    const config = wrapperFor();

    const transpile = config.transpilePackages as string[];
    expect(transpile).toContain("nudge-ui");
    expect(transpile.filter((entry) => entry.includes("/"))).toEqual([]);
  });

  it("proxies /__nudge_ui__ to a live loopback sidecar before user rewrites", async () => {
    const config = wrapperFor();

    const resolved = await (config.rewrites as () => Promise<{
      beforeFiles: Array<{ source: string; destination: string }>;
      afterFiles: unknown[];
    }>)();

    const proxy = resolved.beforeFiles[0];
    expect(proxy?.source).toBe("/__nudge_ui__/:path*");
    expect(proxy?.destination).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/__nudge_ui__/);
    expect(Number(proxy!.destination.match(/:(\d+)/)?.[1])).toBeGreaterThan(0);
    expect(resolved.beforeFiles.slice(1, 5)).toEqual([
      expect.objectContaining({
        source: "/:path*",
        has: expect.arrayContaining([
          { type: "query", key: "nudge-ui", value: "on" },
          { type: "header", key: "accept", value: ".*text/html.*" },
        ]),
      }),
      expect.objectContaining({
        source: "/:path*",
        has: expect.arrayContaining([
          { type: "query", key: "nudge-ui", value: "on" },
          { type: "header", key: "sec-fetch-dest", value: "document" },
        ]),
      }),
      expect.objectContaining({
        source: "/:path*",
        has: expect.arrayContaining([
          { type: "query", key: "nudge-ui", value: "editor" },
          { type: "header", key: "accept", value: ".*text/html.*" },
        ]),
      }),
      expect.objectContaining({
        source: "/:path*",
        has: expect.arrayContaining([
          { type: "query", key: "nudge-ui", value: "editor" },
          { type: "header", key: "sec-fetch-dest", value: "document" },
        ]),
      }),
    ]);

    const port = Number(proxy!.destination.match(/:(\d+)/)?.[1]);
    const response = await fetch(`http://127.0.0.1:${port}/__nudge_ui__/manifest`);
    const manifest = (await response.json()) as {
      runtime?: { projectId?: string; host?: string };
    };
    expect(manifest.runtime?.host).toBe("nextjs-react");
    expect(manifest.runtime?.projectId).toMatch(/^nextjs:[0-9a-f]{24}$/);
  });

  it("routes component sheets to Next and everything else reserved to the sidecar", async () => {
    const root = makeProject();
    projectRoots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "layout.tsx"), "export default function L({ children }) { return <html><body>{children}</body></html>; }\n");
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const config = resolveForDevelopment({ pageExtensions: ["tsx", "mdx"] } as NudgeUiNextConfig);

    expect(config.pageExtensions).toEqual(["tsx", "mdx", "nudge.jsx"]);
    const stub = join(root, "app", "%5F%5Fnudge_ui%5F%5F", "components", "page.nudge.jsx");
    expect(existsSync(stub)).toBe(true);
    expect(readFileSync(join(root, "app", "%5F%5Fnudge_ui%5F%5F", ".gitignore"), "utf8")).toBe("*\n");

    const resolved = await (config.rewrites as () => Promise<{ beforeFiles: Array<{ source: string; destination: string }> }>)();
    const proxy = resolved.beforeFiles[0]!;
    expect(proxy.source).toBe("/__nudge_ui__/:path((?!components(?:$|/)).*)");
    expect(proxy.destination).toMatch(/\/__nudge_ui__\/:path$/);
    const port = Number(proxy.destination.match(/:(\d+)/)?.[1]);
    const manifest = (await (await fetch(`http://127.0.0.1:${port}/__nudge_ui__/manifest`)).json()) as {
      runtime: { componentSheet?: boolean };
    };
    expect(manifest.runtime.componentSheet).toBe(true);

    // `next build` evaluates the config too, and must never see the stub.
    withNudgeUi({})("phase-production-build");
    expect(existsSync(join(root, "app", "%5F%5Fnudge_ui%5F%5F"))).toBe(false);
  });

  it("leaves page extensions and the proxy alone when sheets are off", async () => {
    const root = makeProject();
    projectRoots.push(root);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "layout.tsx"), "export default function L({ children }) { return <html><body>{children}</body></html>; }\n");
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const config = withNudgeUi({} as NudgeUiNextConfig, { componentSheet: false })(DEVELOPMENT_SERVER_PHASE);

    expect(config.pageExtensions).toBeUndefined();
    expect(existsSync(join(root, "app", "%5F%5Fnudge_ui%5F%5F"))).toBe(false);
  });

  it("shadows reserved-namespace user rewrites and keeps their other entries", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-wrapper-"));
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const config = resolveForDevelopment({
      rewrites: async () => ({
        beforeFiles: [{ source: "/__nudge_ui__/evil", destination: "/elsewhere" }],
        afterFiles: [{ source: "/blog/:slug", destination: "/posts/:slug" }],
      }),
    } as NudgeUiNextConfig);

    const resolved = await (config.rewrites as () => Promise<{
      beforeFiles: Array<{ source: string }>;
      afterFiles: Array<{ source: string }>;
    }>)();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("reserved namespace"), [
      "/__nudge_ui__/evil",
    ]);
    expect(resolved.beforeFiles.map((rule) => rule.source)).toContain("/__nudge_ui__/:path*");
    expect(resolved.afterFiles.map((rule) => rule.source)).toContain("/blog/:slug");
  });

  it("warns when the resolved Next version is unsupported", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-wrapper-"));
    mkdirSync(join(root, "node_modules", "next"), { recursive: true });
    writeFileSync(
      join(root, "node_modules", "next", "package.json"),
      `${JSON.stringify({ name: "next", version: "14.2.0" })}\n`,
    );
    projectRoots.push(root);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const config = resolveForDevelopment({} as NudgeUiNextConfig);

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("outside the tested range"));
    // Fails closed: unsupported versions get no instrumentation.
    expect(config.turbopack).toBeUndefined();
    warnSpy.mockRestore();
  });
});

describe("manifest builder", () => {
  it("derives a deterministic namespaced projectId from the root", () => {
    expect(nextjsProjectId("/a/b")).toBe(nextjsProjectId("/a/b"));
    expect(nextjsProjectId("/a/b")).not.toBe(nextjsProjectId("/a/c"));
    expect(nextjsProjectId("/a/b")).toMatch(/^nextjs:/);
  });

  it("ships the tracer-bullet capability set with empty knowledge fields", () => {
    const manifest = buildManifest({ root: "/x" });

    // Canvas shares the Vite host's runtime; component props cover client components only.
    expect(manifest.runtime.capabilities).toEqual({ componentSemantics: true });
    expect(manifest.runtime.tokenCatalog).toEqual([]);
    expect(manifest.runtime.componentContracts).toEqual([]);
    expect(manifest.runtime.framework).toBe("React");
  });
});

afterAll(() => {
  // No persistent resources: the sidecar singleton dies with the worker.
});
