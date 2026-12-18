import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { nudgeCssValue } from "./nudgeValue.ts";
import type { EditTarget } from "../selection/editTarget.ts";

export interface ValueDraftOptions {
  readonly value: string;
  readonly mixed: boolean;
  readonly blocked: boolean;
  readonly property: string;
  readonly reseedKey?: unknown;
  /** Reset the draft when the edit target changes; background value changes on the same target keep it. */
  readonly resetKey?: EditTarget;
  readonly complete?: (value: string) => string;
  readonly emptyValue?: string;
  readonly onCommit: (value: string) => void;
  readonly commitOnNudge?: boolean;
}

export interface ValueDraft {
  readonly draft: string;
  readonly isDirty: () => boolean;
  readonly setDraft: (value: string) => void;
  readonly commit: () => void;
  readonly cancel: () => void;
  readonly handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly handleBlur: () => void;
}

export function sameEditTarget(a: EditTarget | undefined, b: EditTarget | undefined): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

export function useValueDraft(options: ValueDraftOptions): ValueDraft {
  const { value, mixed, blocked, property, reseedKey, resetKey, complete, emptyValue, onCommit, commitOnNudge = false } = options;
  const [draft, setDraftState] = useState(mixed ? "" : value);
  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  const targetRef = useRef({ resetKey, property });

  const applyDraft = useCallback((next: string): void => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const setDraft = useCallback((next: string): void => {
    dirtyRef.current = true;
    applyDraft(next);
  }, [applyDraft]);

  // An uncommitted draft wins over projections; a new target always starts from its own value.
  useEffect(() => {
    const targetChanged = !sameEditTarget(targetRef.current.resetKey, resetKey) || targetRef.current.property !== property;
    targetRef.current = { resetKey, property };
    if (targetChanged) dirtyRef.current = false;
    if (dirtyRef.current) return;
    applyDraft(mixed ? "" : value);
  }, [applyDraft, mixed, property, reseedKey, resetKey, value]);

  const cancel = useCallback((): void => {
    dirtyRef.current = false;
    applyDraft(mixed ? "" : value);
  }, [applyDraft, mixed, value]);

  const commitValue = useCallback((raw: string): void => {
    if (blocked) return;
    const trimmed = raw.trim() || emptyValue;
    if (!trimmed) {
      cancel();
      return;
    }
    const next = complete ? complete(trimmed) : trimmed;
    dirtyRef.current = false;
    applyDraft(next);
    onCommit(next);
  }, [applyDraft, blocked, cancel, complete, emptyValue, onCommit]);

  const commit = useCallback((): void => {
    if (!dirtyRef.current) return;
    commitValue(draftRef.current);
  }, [commitValue]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
      event.currentTarget.blur();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : null;
    if (direction === null) return;
    const next = nudgeCssValue(property, draftRef.current, direction, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    dirtyRef.current = true;
    if (commitOnNudge) commitValue(next);
    else applyDraft(next);
  }, [applyDraft, cancel, commit, commitOnNudge, commitValue, property]);

  const handleBlur = useCallback((): void => commit(), [commit]);

  return {
    draft,
    isDirty: () => dirtyRef.current,
    setDraft,
    commit,
    cancel,
    handleKeyDown,
    handleBlur,
  };
}
