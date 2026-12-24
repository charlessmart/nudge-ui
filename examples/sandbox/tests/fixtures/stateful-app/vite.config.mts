import react from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";
import { nudgeUi } from "nudge-ui/vite";

export default defineConfig({
  // The copy borrows the sandbox's dependencies, so its cache must not land in them.
  cacheDir: ".vite",
  // SAFETY: nudgeUi returns Plugin[]; this app accepts it as a PluginOption after the local Vite type mismatch.
  plugins: [react(), nudgeUi() as PluginOption],
});
