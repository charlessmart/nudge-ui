import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export function clientBuildOptions(entryPoint, outputFile) {
  return {
    entryPoints: [entryPoint],
    outfile: outputFile,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    // The inspector's own React. Without this, esbuild bundles its slower development build.
    define: { "import.meta.env.DEV": "true", "process.env.NODE_ENV": '"production"' },
    loader: { ".svg": "dataurl" },
    plugins: [inlineCssPlugin],
    minifyWhitespace: true,
    sourcemap: false,
    logLevel: "silent",
  };
}

export async function buildBrowserClient(build, entryPoint, outputFile) {
  mkdirSync(dirname(outputFile), { recursive: true });
  await build(clientBuildOptions(entryPoint, outputFile));
}

const inlineCssPlugin = {
  name: "nudge-ui-inline-css",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\?inline$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.slice(0, -"?inline".length)),
      namespace: "nudge-ui-inline-css",
    }));
    pluginBuild.onLoad({ filter: /.*/, namespace: "nudge-ui-inline-css" }, (args) => ({
      contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))};`,
      loader: "js",
      watchFiles: [args.path],
    }));
  },
};
