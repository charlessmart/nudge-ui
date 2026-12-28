/** What the editor and the dev server say to each other about T3 Code, the app the person's agent runs in. */

export interface T3Chat {
  readonly id: string;
  readonly title: string;
  readonly running: boolean;
}

export interface T3Status {
  /** False without T3 Code, or when it does not know this project. */
  readonly available: boolean;
  /** The chat whose agent started this dev server. */
  readonly startedBy: string | null;
  readonly chats: readonly T3Chat[];
}

export interface T3Message {
  readonly chatId: string;
  readonly message: string;
}

export const NO_T3: T3Status = { available: false, startedBy: null, chats: [] };
