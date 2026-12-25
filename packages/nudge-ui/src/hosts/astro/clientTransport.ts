import { createReservedRoutes } from "../../project/routes.ts";
import { createSourceRevision, watchSourceRevision } from "../../project/sourceRevision.ts";
import type { Plugin } from "vite";
import type { NudgeUiViteApi } from "../vite/vite.ts";
import { createAstroRuntimeConfig } from "./astroRuntimeConfig.ts";

export function createAstroClientTransportPlugin(shared: NudgeUiViteApi): Plugin {
  return {
    name: "nudge-ui-astro-client-transport",
    // Installed before the shared Vite plugin so Astro's own manifest answers /__nudge_ui__/manifest.
    enforce: "pre",
    apply: "serve",
    configureServer(server) {
      const sourceRevision = createSourceRevision(() => server.config.root);
      watchSourceRevision(server.watcher, sourceRevision);
      const reservedRoutes = createReservedRoutes({
        root: () => server.config.root,
        manifest: () => shared.manifest(createAstroRuntimeConfig),
        reload: shared.reload,
        sourceRevision: () => sourceRevision.value(),
      });
      server.middlewares.use((request, response, next) => {
        void reservedRoutes(request, response)
          .then((handled) => { if (!handled) next(); })
          .catch(next);
      });
    },
  };
}
