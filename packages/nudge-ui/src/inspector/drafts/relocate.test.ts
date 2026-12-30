import { describe, expect, it } from "vitest";
import type { RenderedInstanceRef } from "../changes/editModel.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import type { ComponentChangeRecord, ElementChangeRecord, TextContentChangeRecord, TokenChangeRecord } from "../changes/types.ts";
import { componentSiteSelector } from "../selection/sourceSite.ts";
import { filesIn, relocateChange, relocateContents, relocateStructuralChange } from "./relocate.ts";

const FROM = "src/My File.tsx:4:3";
const TO = "src/My File.tsx:9:5";
const moves = new Map([[FROM, TO]]);

const ref = (src: string): RenderedInstanceRef => ({
  sourceSite: { cid: "Box", src },
  locator: { kind: "evidence", occurrence: 0, props: null, text: FROM, invocation: { callsiteId: src, componentName: "Box" }, callsites: [src, "src/Other.tsx:1:1"] },
});

const style: ElementChangeRecord = {
  cid: "Box", file: "src/My File.tsx", line: 4, column: 3, selector: `[data-cid="Box"][data-src="${FROM}"]:hover`,
  property: "content", oldToken: { name: "--a", value: "1px", source: "a.css:1" }, newToken: null, rawValue: `"${FROM}"`,
  source: { file: "src/My File.tsx", line: 4, component: "Box" },
};

describe("relocating pending edits", () => {
  it("knows every file that the edits name a place in", () => {
    const image = { ...style, selector: `[data-cid="Box"][data-src="src/Hero.tsx:2:7"]`, property: "background-image", rawValue: `url("data:image/png;base64,${"A".repeat(200_000)}")` };
    const wrap: StructuralChange = { kind: "delete", id: "d", target: ref("src/List.tsx:12:9") } as StructuralChange;
    expect([...filesIn({ changes: [style, image], structuralChanges: [wrap] })])
      .toEqual(["src/My File.tsx", "src/Hero.tsx", "src/List.tsx", "src/Other.tsx"]);
  });

  it("moves a style edit's selector and line together, and leaves its values alone", () => {
    const moved = relocateChange(style, moves) as ElementChangeRecord;
    expect(moved).toEqual({
      ...style, line: 9, column: 5, selector: `[data-cid="Box"][data-src="${TO}"]:hover`, source: { ...style.source, line: 9 },
    });
    expect(moved.oldToken).toBe(style.oldToken);
  });

  it("moves both positions in the selector of an edit to a component", () => {
    expect(relocateChange({ ...style, selector: componentSiteSelector(FROM) }, moves)).toMatchObject({ line: 9, selector: componentSiteSelector(TO) });
  });

  it("moves the use that an edit to a component was made on", () => {
    expect(relocateChange({ ...style, pushedFrom: FROM }, moves)).toMatchObject({ line: 9, pushedFrom: TO });
  });

  it("moves the target of an edit to one instance", () => {
    expect(relocateChange({ ...style, scope: "rendered-instance", instanceOverride: { id: "o", target: ref(FROM) } }, moves))
      .toMatchObject({ line: 9, instanceOverride: { id: "o", target: ref(TO) } });
  });

  it("moves a wording edit without touching the words", () => {
    const text: TextContentChangeRecord = {
      kind: "text-content", id: "t", selector: `[data-cid="Box"][data-src="${FROM}"]`, before: FROM, after: `See ${FROM}`, authoredAs: "literal",
      target: { sourceSite: { cid: "Box", src: FROM }, occurrence: 0, props: null, ariaLabel: null, beforeText: FROM },
      source: { file: "src/My File.tsx", line: 4, column: 3, component: "Box" },
      evidence: { callsiteId: FROM, componentName: "Box", property: "label", mountedCount: 1 },
    };
    expect(relocateChange(text, moves)).toEqual({
      ...text, selector: `[data-cid="Box"][data-src="${TO}"]`,
      target: { ...text.target, sourceSite: { cid: "Box", src: TO } },
      source: { ...text.source, line: 9, column: 5 },
      evidence: { ...text.evidence, callsiteId: TO },
    });
  });

  it("moves a component edit to its new call site", () => {
    const prop: ComponentChangeRecord = {
      kind: "component-prop", property: "size", before: { kind: "default" }, after: FROM, authoredAs: "default",
      target: { framework: "react", componentId: "Box", callsiteId: FROM, componentName: "Box", file: "src/My File.tsx", line: 4, column: 3 },
    };
    expect(relocateChange(prop, moves)).toEqual({ ...prop, target: { ...prop.target, callsiteId: TO, line: 9, column: 5 } });
  });

  it("leaves a token edit where it is", () => {
    const token = { kind: "token", file: "src/My File.tsx", line: 4 } as TokenChangeRecord;
    expect(relocateChange(token, moves)).toBe(token);
  });

  it("moves every element a structural edit names", () => {
    const presentation = { sourceParentTag: "div", destinationParentTag: "div", fromIndex: 0, toIndex: 1 };
    const wrapped = (src: string) => [{ target: ref(src), name: "p", site: src }];
    const at = (src: string): StructuralChange[] => {
      const childrenOf = { callsiteId: src, componentName: "Box" };
      return [
        { id: "d", kind: "delete", target: ref(src) },
        { id: "m", kind: "move", target: ref(src), source: { parent: ref(src), childrenOf }, destination: { parent: ref(src), before: ref(src), childrenOf }, presentation },
        { id: "w", kind: "wrap", targets: wrapped(src), parent: ref(src), parentTag: "div", childrenOf },
        { id: "u", kind: "unwrap", target: ref(src), targetTag: "div", children: wrapped(src), parent: ref(src), parentTag: "div" },
      ];
    };
    expect(at(FROM).map((change) => relocateStructuralChange(change, moves))).toEqual(at(TO));
  });

  it("applies chained moves once", () => {
    const chained = new Map([[FROM, TO], [TO, "src/My File.tsx:20:1"]]);
    expect(relocateChange(style, chained)).toMatchObject({ line: 9 });
  });

  it("returns the same contents when nothing moved", () => {
    const contents = { changes: [style], structuralChanges: [] };
    expect(relocateContents(contents, new Map([["src/Other.tsx:1:1", "src/Other.tsx:2:1"]]))).toBe(contents);
  });
});
