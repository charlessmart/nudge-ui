import type { TabCaptureSource } from "nudge-ui/internal/page-inspector";
import { createChannelClient } from "./bridge.ts";
import { tabCaptureChannel } from "./channels.ts";

const CAPTURE_TIMEOUT_MS = 10_000;

/** Decoded by hand because strict `connect-src` blocks fetching data URLs in the page world. */
function pngFromDataUrl(dataUrl: string): Blob {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: "image/png" });
}

export function createExtensionTabCapture(): TabCaptureSource {
  const client = createChannelClient(tabCaptureChannel, { timeoutMs: CAPTURE_TIMEOUT_MS });
  return {
    async capture() {
      const response = await client.send({});
      if (!response.dataUrl) throw new Error(response.error ?? "The tab could not be captured.");
      return createImageBitmap(pngFromDataUrl(response.dataUrl));
    },
  };
}
