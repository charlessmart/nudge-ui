import type { SystemFontSource } from "nudge-ui/internal/page-inspector";
import { createChannelClient } from "./bridge.ts";
import { fontListChannel } from "./channels.ts";

/** Lists fonts via `chrome.fontSettings` (no prompt); the service worker releases the list on a site only after the user chooses the request row there. */
export function createExtensionSystemFonts(allowed: boolean): SystemFontSource {
  const client = createChannelClient(fontListChannel);
  return {
    access: async () => allowed ? "granted" : "prompt",
    async families() {
      const reply = await client.send({});
      if (!reply.families) throw new Error(reply.error ?? "The font list could not be read.");
      allowed = true;
      return reply.families;
    },
  };
}
