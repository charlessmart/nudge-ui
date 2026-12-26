import { expect, it } from "vitest";
import type { ComponentContract } from "../componentSemantics/types.ts";
import { componentGroups } from "./componentsPage.ts";

const contract = (file: string, name: string): ComponentContract => ({ componentId: `${file}#${name}`, name, file, props: [], provenance: "typescript" });

it("puts every component on one sheet, by folder and by package", () => {
  const contracts = [
    contract("src/ui/Button.tsx", "Button"),
    contract("src/ui/Card.tsx", "Card"),
    contract("src/forms/Input.tsx", "Input"),
    contract("some-icons", "Star"),
  ];
  const groups = componentGroups(contracts);
  expect(groups.flatMap((group) => group.members).sort()).toEqual(contracts.map((item) => item.componentId).sort());
  expect(groups.find((group) => group.members.includes("src/ui/Button.tsx#Button"))?.members).toEqual(["src/ui/Button.tsx#Button", "src/ui/Card.tsx#Card"]);
  expect(groups.at(-1)).toMatchObject({ id: "package:some-icons", members: ["some-icons#Star"] });
  expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
});
