import { describe, expect, it } from "vitest";
import { toPatternList } from "./pattern-list.js";

describe("toPatternList", () => {
  it("wraps a single pattern string in a list", () => {
    expect(toPatternList("locales/{locale}.json")).toEqual(["locales/{locale}.json"]);
  });

  it("returns a list unchanged", () => {
    const list = ["a/{locale}.json", "b/{locale}.json"];
    expect(toPatternList(list)).toBe(list);
  });
});
