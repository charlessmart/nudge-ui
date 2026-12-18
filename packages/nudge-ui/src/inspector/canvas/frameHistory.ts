/** History is kept on the Canvas because every iframe shares the page's session history, so back() could move another frame or leave the editor. */
export interface FrameHistory {
  readonly entries: readonly string[];
  readonly index: number;
}

export function visitFrameUrl(history: FrameHistory | null, url: string): FrameHistory {
  if (!history) return { entries: [url], index: 0 };
  if (history.entries[history.index] === url) return history;
  return { entries: [...history.entries.slice(0, history.index + 1), url], index: history.index + 1 };
}

export function stepFrameHistory(history: FrameHistory | null, delta: -1 | 1): FrameHistory | null {
  if (!history) return null;
  const index = history.index + delta;
  return index >= 0 && index < history.entries.length ? { ...history, index } : null;
}
