import { describe, expect, it } from "vitest";
import { elementLabel } from "./presentation.ts";
import { WRAPPER_CID, WRAPPER_LABEL } from "./wrapperIdentity.ts";

describe("elementLabel", () => {
  it("uses the code's name for an element", () => {
    expect(elementLabel("OrderCard", { tagName: "article", domPath: "main > article.card" })).toBe("OrderCard");
    expect(elementLabel(WRAPPER_CID)).toBe(WRAPPER_LABEL);
  });

  it("describes an element whose code is unknown as Layers does", () => {
    const label = (domPath: string | null, tagName?: string) => elementLabel("nudge-ui-runtime-o16igs-1", { tagName, domPath });
    expect(label("main#app > p.intro.large.muted")).toBe("p.intro.large");
    expect(label('nav > a#home[data-testid="go.home"].link')).toBe("a#home.link");
    expect(label(null, "p")).toBe("p");
    expect(elementLabel("nudge-ui-runtime-o16igs-1")).toBe("Element");
  });
});
