import type { EditHistory } from "../workspace/timeline.ts";
import type { CanvasRequest } from "./livePage.ts";

/** The editor in the frame above the live page, as the live page sees it. */
export interface CanvasEditor {
  /** Reads the saved workspace again. The live page still owns it. */
  sync(): void;
  /** Lays the page out exactly where the live page is on the screen, so that the change from one to the other does not show. */
  cover(size: { readonly width: number; readonly height: number }): void;
  /** The app in the open frame, or null until it is there with every edit on it. */
  page(): Document | null;
  /** Takes the workspace over from the live page, and with it what can be undone. */
  open(history: EditHistory): void;
  select(elements: readonly HTMLElement[]): void;
  request(request: CanvasRequest): void;
  /** Saves and gives the workspace up. */
  release(): void;
}

/** The live page, as the editor in the frame sees it. */
export interface CanvasEditorHost {
  provide(editor: CanvasEditor): void;
  address(url: string): void;
  close(url: string): void;
}

export interface CanvasEditorFrame extends HTMLIFrameElement {
  nudgeUiHost?: CanvasEditorHost;
}

export interface CanvasEditorBoard {
  cover(size: { readonly width: number; readonly height: number }): void;
  request(request: CanvasRequest): void;
}

let board: CanvasEditorBoard | null = null;
let onBoard: (() => void) | null = null;

export function provideCanvasEditorBoard(next: CanvasEditorBoard): () => void {
  board = next;
  onBoard?.();
  onBoard = null;
  return () => {
    if (board === next) board = null;
  };
}

export function getCanvasEditorBoard(): CanvasEditorBoard | null {
  return board;
}

export function whenCanvasEditorHasBoard(then: () => void): void {
  if (board) then();
  else onBoard = then;
}

/** Keeps an app that focuses something as it loads from taking the focus out of the page people are in. */
export function keepFocusOutOfHiddenLayer(): void {
  let layer: Element | null | undefined;
  try {
    const frame = getCanvasEditorHost() ? window.frameElement : (window.parent.frameElement as CanvasEditorFrame | null);
    layer = (frame as CanvasEditorFrame | null)?.nudgeUiHost ? frame?.parentElement : null;
  } catch {
    return;
  }
  if (!(layer && "inert" in layer)) return;
  const hidden = layer as HTMLElement;
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = function (options) {
    if (!hidden.inert) focus.call(this, options);
  };
  const focusWindow = window.focus.bind(window);
  window.focus = () => {
    if (!hidden.inert) focusWindow();
  };
}

/** Null unless this window is the editor above a live page. */
export function getCanvasEditorHost(): CanvasEditorHost | null {
  try {
    return (window.frameElement as CanvasEditorFrame | null)?.nudgeUiHost ?? null;
  } catch {
    // A page of another origin around this one.
    return null;
  }
}
