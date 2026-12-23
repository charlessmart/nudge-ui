import { afterEach, expect, it, vi } from "vitest";
import { createUniqueId } from "./uniqueId.ts";

afterEach(() => vi.unstubAllGlobals());

it("makes ids where a page has no crypto.randomUUID", () => {
  vi.stubGlobal("crypto", {});
  const ids = Array.from({ length: 50 }, createUniqueId);
  expect(new Set(ids).size).toBe(50);
});
