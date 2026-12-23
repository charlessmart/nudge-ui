// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerComponentRuntimeAdapter } from "../componentSemantics/adapterRegistry.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import {
  applyRenderedInstanceProjection,
  captureRenderedInstance,
  captureStructuralTarget,
  getRenderedInstanceProjectionReports,
  instanceSelector,
  resetRenderedInstanceState,
  resolveRenderedInstance,
  type RenderedInstanceOverride,
} from "./renderedInstance.ts";

function add(text: string, props: string | null = null, ariaLabel: string | null = null): HTMLElement {
  const el = document.createElement("button");
  el.dataset.cid = "RepeatedItem";
  el.dataset.src = "src/App.tsx:12:5";
  if (props !== null) el.dataset.cprops = props;
  if (ariaLabel !== null) el.setAttribute("aria-label", ariaLabel);
  el.textContent = text;
  document.body.append(el);
  return el;
}

describe("rendered instance resolver", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    resetRenderedInstanceState();
  });

  it("captures and resolves one repeated item from bounded evidence", () => {
    add("0.1");
    const target = add("0.2");
    add("0.3");
    const ref = captureRenderedInstance(target)!;

    expect(ref).toEqual({
      sourceSite: { cid: "RepeatedItem", src: "src/App.tsx:12:5" },
      locator: { kind: "evidence", occurrence: 1, props: null, text: "0.2", ariaLabel: null },
    });
    expect(resolveRenderedInstance(document, ref)).toMatchObject({ status: "resolved", element: target });
  });

  it("does not use an ordinal to edit a changed item", () => {
    add("0.1");
    const target = add("0.2");
    add("0.3");
    const ref = captureRenderedInstance(target)!;
    target.textContent = "different";

    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "missing" });
  });

  it("uses unique evidence when a structural change shifts a captured occurrence", () => {
    add("0.1");
    const target = add("0.2");
    add("0.3");
    const ref = captureRenderedInstance(target)!;
    document.body.firstElementChild?.remove();

    expect(resolveRenderedInstance(document, ref)).toMatchObject({ status: "resolved", element: target });
  });

  it("reports ambiguous instead of applying a duplicate with no evidence", () => {
    const first = add("");
    add("");
    const ref = captureRenderedInstance(first)!;
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "ambiguous" });
  });

  it("reports ambiguous when multiple candidates have the same bounded evidence", () => {
    const first = add("same");
    add("same");
    const ref = captureRenderedInstance(first)!;

    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "ambiguous" });
  });

  it("uses a bounded accessible name when repeated controls have no text", () => {
    add("", null, "Open details");
    const target = add("", null, "Close details");
    const ref = captureRenderedInstance(target)!;

    expect(ref.locator).toMatchObject({ text: null, ariaLabel: "Close details" });
    expect(resolveRenderedInstance(document, ref)).toMatchObject({ status: "resolved", element: target });
  });

  it("derives a document-local marker and exact managed selector", () => {
    add("0.1");
    const target = add("0.2");
    const override: RenderedInstanceOverride = { id: "override-42", target: captureRenderedInstance(target)! };
    const reports = applyRenderedInstanceProjection(document, [override]);

    expect(reports).toEqual([{ overrideId: "override-42", status: "applied" }]);
    expect(target.getAttribute("data-projection-instance")).toBe("override-42");
    expect(instanceSelector(override)).toContain('[data-projection-instance="override-42"]');
  });

  it("reports a removed marker as overridden and never reapplies the same snapshot", async () => {
    const target = add("0.1");
    const override: RenderedInstanceOverride = { id: "override-42", target: captureRenderedInstance(target)! };
    applyRenderedInstanceProjection(document, [override]);

    target.removeAttribute("data-projection-instance");
    await Promise.resolve();
    await Promise.resolve();

    expect(getRenderedInstanceProjectionReports(document))
      .toEqual([{ overrideId: "override-42", status: "overridden" }]);
    expect(applyRenderedInstanceProjection(document, [override]))
      .toEqual([{ overrideId: "override-42", status: "overridden" }]);
    expect(target.hasAttribute("data-projection-instance")).toBe(false);
  });

  it("re-attaches when the framework replaces the element, and waits while it is gone", async () => {
    const target = add("0.1");
    const override: RenderedInstanceOverride = { id: "override-42", target: captureRenderedInstance(target)! };
    applyRenderedInstanceProjection(document, [override]);

    target.remove();
    await new Promise((resolve) => setTimeout(resolve));
    expect(getRenderedInstanceProjectionReports(document)).toEqual([{ overrideId: "override-42", status: "missing" }]);

    add("0.2");
    const rebuilt = add("0.1");
    await new Promise((resolve) => setTimeout(resolve));
    expect(getRenderedInstanceProjectionReports(document)).toEqual([{ overrideId: "override-42", status: "applied" }]);
    expect(rebuilt.getAttribute("data-projection-instance")).toBe("override-42");
    expect(document.querySelectorAll("[data-projection-instance]")).toHaveLength(1);
  });

  it("stays on its element when the text there changes, also while another edit is added", async () => {
    const target = add("0.1");
    const other = add("0.2");
    const override: RenderedInstanceOverride = { id: "override-42", target: captureRenderedInstance(target)! };
    applyRenderedInstanceProjection(document, [override]);

    target.firstChild!.nodeValue = "changed";
    await Promise.resolve();
    await Promise.resolve();
    expect(getRenderedInstanceProjectionReports(document)).toEqual([{ overrideId: "override-42", status: "applied" }]);

    applyRenderedInstanceProjection(document, [override, { id: "override-43", target: captureRenderedInstance(other)! }]);
    expect([target, other].map((element) => element.getAttribute("data-projection-instance"))).toEqual(["override-42", "override-43"]);
  });

  it("reports an override when the element now shows another item and its own is elsewhere", async () => {
    const target = add("0.1");
    const other = add("0.2");
    applyRenderedInstanceProjection(document, [{ id: "override-42", target: captureRenderedInstance(target)! }]);

    target.firstChild!.nodeValue = "0.0";
    other.firstChild!.nodeValue = "0.1";
    await Promise.resolve();
    await Promise.resolve();

    expect(getRenderedInstanceProjectionReports(document))
      .toEqual([{ overrideId: "override-42", status: "overridden" }]);
  });
});

describe("elements of a shared component", () => {
  let unregister = () => {};
  const usedAt = (el: HTMLElement, ...callsites: string[]) => {
    el.dataset.usedAt = callsites.join(" ");
    return el;
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    unregister = registerComponentRuntimeAdapter({
      framework: "react",
      inspect: () => [],
      replaceOverrides: () => undefined,
      rootInvocations: (el) => (el.dataset.usedAt?.split(" ") ?? []).map((callsiteId) => ({ callsiteId, componentName: "Button" })),
    });
  });
  afterEach(() => unregister());

  it("does not mistake one with the same words in another file for the edited one", () => {
    const cancel = usedAt(add("Cancel"), "src/Invite.tsx:6:3");
    const ref = captureRenderedInstance(cancel)!;
    cancel.remove();

    usedAt(add("Cancel"), "src/Delete.tsx:6:3");
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "missing" });
    const back = usedAt(add("Cancel"), "src/Invite.tsx:9:3");
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "resolved", element: back });
  });

  it("finds it while an outer component also renders something else, which hides that component's call site", () => {
    const cancel = usedAt(add("Cancel"), "src/CancelButton.tsx:2:3", "src/Invite.tsx:6:3");
    const ref = captureRenderedInstance(cancel)!;
    usedAt(cancel, "src/CancelButton.tsx:2:3");
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "resolved", element: cancel });
  });

  it("finds the only one on a page by where it is used, whatever it says", () => {
    const send = usedAt(add("Send"), "src/Thread.tsx:9:3");
    const ref = captureStructuralTarget(send)!;
    send.textContent = "Working";
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "resolved", element: send });
    usedAt(send, "src/Thread.tsx:12:3");
    expect(resolveRenderedInstance(document, ref)).toEqual({ status: "missing" });
  });

  it("needs its words when the host does not report moved code, because another element can be on its line", () => {
    const config = getNudgeUiRuntimeConfig();
    configureNudgeUiRuntime({ ...config, host: "nextjs-react" });
    try {
      const heading = add("Plans");
      const ref = captureStructuralTarget(heading)!;
      heading.textContent = "Starter";
      expect(resolveRenderedInstance(document, ref)).toEqual({ status: "missing" });
    } finally {
      configureNudgeUiRuntime(config);
    }
  });
});
