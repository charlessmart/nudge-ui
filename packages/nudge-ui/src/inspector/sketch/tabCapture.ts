/** Host that can capture the visible tab without asking, such as the Chrome extension's `captureVisibleTab`. */
export interface TabCaptureSource {
  capture(): Promise<ImageBitmap>;
}

let configured: TabCaptureSource | null = null;

export function configureTabCaptureSource(source: TabCaptureSource | null): void {
  configured = source;
}

export function getTabCaptureSource(): TabCaptureSource | null {
  return configured;
}
