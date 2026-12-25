// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewResult } from "../projection/managedStylesheet.ts";
import type { PreviewAttempt } from "./previewDiagnostics.ts";
import type { ElementChangeRecord } from "./types.ts";
import { verifyPreviewChanges, verifyPreviewChangesNow, type PreviewVerificationRequest } from "./previewVerification.ts";

function change(property: string): ElementChangeRecord {
  return {
    cid: "Button",
    file: "src/Button.tsx",
    line: 1,
    selector: '[data-cid="Button"]',
    property,
    oldToken: null,
    newToken: null,
    rawValue: "red",
    source: { file: "src/Button.tsx", line: 1, component: "Button" },
  };
}

function attempt(): PreviewAttempt {
  return {
    logicalDocument: "canvas:card-1",
    sessionId: "session-1",
    draftId: "draft-1",
    draftRevision: 4,
    attempt: 1,
  };
}

const applied: PreviewResult = { requestedValue: "red", computedValue: "rgb(255, 0, 0)", status: "applied" };
const animation: PreviewResult = { requestedValue: "red", computedValue: "rgb(0, 0, 0)", status: "conflict", reason: "animation" };

describe("verifyPreviewChangesNow", () => {
  it("publishes one diagnostic per previewable change against the shared attempt", () => {
    const published: { key: string; result: PreviewResult; attempt: PreviewAttempt }[] = [];
    verifyPreviewChangesNow({
      changes: [change("color"), change("background")],
      document,
      attempt: attempt(),
      targetFor: () => null,
    }, {
      verify: () => applied,
      publish: (shared, key, result) => published.push({ key, result, attempt: shared }),
    });

    expect(published).toHaveLength(2);
    expect(new Set(published.map((entry) => entry.attempt)).size).toBe(1);
  });

  it("retries an animation conflict once the browser settles", () => {
    const results = [animation, applied];
    const published: PreviewResult[] = [];
    const scheduled: (() => void)[] = [];
    verifyPreviewChangesNow({
      changes: [change("color")],
      document,
      attempt: attempt(),
      targetFor: () => null,
      retryAnimation: (run) => scheduled.push(run),
    }, {
      verify: () => results.shift() ?? null,
      publish: (_attempt, _key, result) => published.push(result),
    });

    expect(published).toEqual([animation]);
    scheduled[0]!();
    expect(published).toEqual([animation, applied]);
  });

  it("goes on looking until a slow transition has ended, but not for ever", () => {
    const check = (results: PreviewResult[]): PreviewResult[] => {
      const published: PreviewResult[] = [];
      const scheduled: (() => void)[] = [];
      verifyPreviewChangesNow({
        changes: [change("color")],
        document,
        attempt: attempt(),
        targetFor: () => null,
        retryAnimation: (run) => scheduled.push(run),
      }, {
        verify: () => results.shift() ?? animation,
        publish: (_attempt, _key, result) => published.push(result),
      });
      while (scheduled.length > 0) scheduled.shift()!();
      return published;
    };

    expect(check([animation, animation, animation, applied])).toEqual([animation, animation, animation, applied]);
    expect(check([])).toHaveLength(11);
  });

  it("drops a settled retry when a newer revision replaced the attempt", () => {
    const published: PreviewResult[] = [];
    const scheduled: (() => void)[] = [];
    verifyPreviewChangesNow({
      changes: [change("color")],
      document,
      attempt: attempt(),
      targetFor: () => null,
      isCurrent: () => false,
      retryAnimation: (run) => scheduled.push(run),
    }, {
      verify: () => animation,
      publish: (_attempt, _key, result) => published.push(result),
    });

    scheduled[0]!();
    expect(published).toEqual([animation]);
  });

  it("resolves each change against its own target in the requested document", () => {
    const target = document.createElement("button");
    document.body.append(target);
    const seen: (HTMLElement | null)[] = [];
    verifyPreviewChangesNow({
      changes: [change("color"), change("background")],
      document,
      attempt: attempt(),
      targetFor: () => target,
    }, {
      verify: (_change, resolved) => {
        seen.push(resolved);
        return null;
      },
      publish: () => undefined,
    });

    expect(seen).toEqual([target, target]);
  });
});

describe("verifyPreviewChanges", () => {
  let frames: (() => void)[] = [];
  let now = 0;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    frames = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => frames.push(() => run(0)));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => { frames[id - 1] = () => undefined; });
  });

  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const paint = (): void => frames.splice(0).forEach((run) => run());

  function request(properties: string[], isCurrent?: () => boolean): PreviewVerificationRequest {
    return { changes: properties.map(change), document, attempt: attempt(), targetFor: () => null, isCurrent };
  }

  function recorder(cost = 0) {
    const checked: string[] = [];
    return {
      checked,
      effects: {
        verify: ({ property }: { property: string }) => {
          now += cost;
          checked.push(property);
          return applied;
        },
        publish: () => undefined,
      },
    };
  }

  it("waits until the edit is painted", () => {
    const { checked, effects } = recorder();
    verifyPreviewChanges(request(["color", "width"]), effects);
    expect(checked).toEqual([]);
    paint();
    expect(checked).toEqual([]);
    vi.runOnlyPendingTimers();
    expect(checked).toEqual(["color", "width"]);
  });

  it("yields once a slice has taken its time", () => {
    const { checked, effects } = recorder(5);
    verifyPreviewChanges(request(["color", "width", "height"]), effects);
    paint();
    vi.advanceTimersToNextTimer();
    expect(checked).toEqual(["color", "width"]);
    vi.advanceTimersToNextTimer();
    expect(checked).toEqual(["color", "width", "height"]);
  });

  it("drops the rest when a newer request for the document arrives", () => {
    const older = recorder(10);
    const newer = recorder();
    verifyPreviewChanges(request(["color", "width"]), older.effects);
    paint();
    vi.advanceTimersToNextTimer();
    verifyPreviewChanges(request(["height"]), newer.effects);
    paint();
    vi.runAllTimers();
    expect(older.checked).toEqual(["color"]);
    expect(newer.checked).toEqual(["height"]);
  });

  it("drops a request that is no longer current", () => {
    const { checked, effects } = recorder();
    let current = true;
    verifyPreviewChanges(request(["color"], () => current), effects);
    current = false;
    paint();
    vi.runAllTimers();
    expect(checked).toEqual([]);
  });

  it("does not wait for a paint in a hidden tab", () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { checked, effects } = recorder();
    verifyPreviewChanges(request(["color"]), effects);
    vi.runAllTimers();
    expect(checked).toEqual(["color"]);
  });
});
