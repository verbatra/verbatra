import { describe, expect, it } from "vitest";
import { toPatternList } from "./pattern-list.js";

describe("toPatternList", () => {
  it("wraps a single pattern string in a list", () => {
    expect(toPatternList("locales/{locale}.json")).toEqual(["locales/{locale}.json"]);
  });

  it("returns a copy of a list, so later edits of the caller's array do not reach it", () => {
    const list = ["a/{locale}.json", "b/{locale}.json"];

    const copy = toPatternList(list);
    list[0] = "c/{locale}.json";

    expect(copy).toEqual(["a/{locale}.json", "b/{locale}.json"]);
  });
});
