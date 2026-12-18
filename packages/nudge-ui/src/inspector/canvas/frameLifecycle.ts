import type { FrameContent } from "./frameContent.ts";

export interface FrameLifecycle {
  readonly canEdit: () => boolean;
  readonly release: (released: FrameContent, remaining: readonly FrameContent[]) => void;
}

const allowAll: FrameLifecycle = {
  canEdit: () => true,
  release: () => undefined,
};

let lifecycle: FrameLifecycle = allowAll;

export function setFrameLifecycle(next: FrameLifecycle | null): void {
  lifecycle = next ?? allowAll;
}

export function frameLifecycle(): FrameLifecycle {
  return lifecycle;
}
