import type { PixelImage } from "./screenMarkers.ts";

const FRAME_WAIT_MS = 150;

type CaptureControllerConstructor = new () => object;

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?(callback: () => void): number;
};

export interface DisplayCapture {
  nextFrame(): Promise<void>;
  read(): PixelImage;
  stop(): void;
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

/** Requests screen share; must be called synchronously inside the click gesture or Safari/Firefox refuse. */
export function requestDisplayCapture(win: Window = window): Promise<DisplayCapture> {
  const devices = win.navigator?.mediaDevices;
  if (typeof devices?.getDisplayMedia !== "function") {
    return Promise.reject(new Error("This browser cannot share the screen, so it cannot take a screenshot."));
  }
  // SAFETY: CaptureController is Chromium's; checking for it is how the tab-sharing options are kept to Chromium.
  const chromium = typeof (win as Window & { CaptureController?: CaptureControllerConstructor }).CaptureController === "function";
  // SAFETY: Chromium's tab-sharing options are newer than TypeScript's DOM types.
  const options = (chromium
    ? {
      video: { displaySurface: "browser" },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: "include",
      surfaceSwitching: "exclude",
    }
    : { video: true, audio: false }) as DisplayMediaStreamOptions;
  return devices.getDisplayMedia(options).then(
    (stream) => openStream(win, stream),
    (error: unknown) => {
      // The browser says only "Permission denied" when the user cancels the picker or a policy blocks sharing.
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        throw new Error("Screen sharing was cancelled or blocked, so no screenshot was taken.", { cause: error });
      }
      throw error;
    },
  );
}

async function openStream(win: Window, stream: MediaStream): Promise<DisplayCapture> {
  // SAFETY: `requestVideoFrameCallback` is optional on the type and checked before every call.
  const video = win.document.createElement("video") as FrameCallbackVideo;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch (error) {
    stopStream(stream);
    throw error;
  }
  const canvas = win.document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    stopStream(stream);
    throw new Error("The shared screen could not be read.");
  }
  return {
    nextFrame() {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, FRAME_WAIT_MS);
        video.requestVideoFrameCallback?.(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    read() {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height);
    },
    stop() {
      stopStream(stream);
      video.srcObject = null;
    },
  };
}
