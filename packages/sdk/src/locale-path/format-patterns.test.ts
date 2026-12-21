import { describe, expect, it } from "vitest";
import { formatPatterns } from "./format-patterns.js";

describe("formatPatterns", () => {
  it("returns a single pattern unchanged", () => {
    expect(formatPatterns("locales/{locale}.json")).toBe("locales/{locale}.json");
  });

  it("joins several patterns in config order with a comma and a space", () => {
    expect(formatPatterns(["a/{locale}.json", "b/{locale}.json"])).toBe(
      "a/{locale}.json, b/{locale}.json",
    );
  });
});
