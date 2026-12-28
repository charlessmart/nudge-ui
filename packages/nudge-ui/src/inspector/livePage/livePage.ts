/** What the live page asks of the canvas. `show`: open it as the workspace was saved. */
export type CanvasRequest =
  | { readonly kind: "show" }
  | { readonly kind: "step"; readonly direction: -1 | 1 }
  | { readonly kind: "wheel"; readonly point: { readonly x: number; readonly y: number }; readonly deltaY: number };

/** Nudge on the page that was already running. It has no canvas of its own: that is an editor in a frame above it. */
export interface LivePage {
  openCanvas(request: CanvasRequest): void;
  close(): void;
}

let livePage: LivePage | null = null;

export function setLivePage(next: LivePage | null): void {
  livePage = next;
}

export function getLivePage(): LivePage | null {
  return livePage;
}
