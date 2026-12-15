// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseAddArguments } from "../../project/addArtifact.ts";
import { artifactAgentInstructions } from "./agentInstructions.ts";

describe("artifact agent instructions", () => {
  const text = artifactAgentInstructions();

  it("gives an add command the CLI accepts", () => {
    const command = /npx nudge-ui (add [^\n]+)/.exec(text)?.[1];
    expect(command).toBeDefined();
    expect(parseAddArguments(command!.split(" "), "/project")).toEqual({
      file: "/project/.nudge/pricing-bold-header.html",
      title: null,
      viewport: { width: 1440, height: 900 },
      route: "/pricing",
      root: null,
    });
  });
});
