import { describe, expect, it } from "vitest";
import { projectFilePatterns } from "./project-file-patterns.js";

describe("projectFilePatterns", () => {
  it("returns one pattern string with no list for a single string", () => {
    expect(projectFilePatterns("a/{locale}.json")).toStrictEqual({ pattern: "a/{locale}.json" });
  });

  it("returns no list for a one-item list", () => {
    expect(projectFilePatterns(["a/{locale}.json"])).toStrictEqual({ pattern: "a/{locale}.json" });
  });

  it("returns the first pattern and every pattern, in order, for several", () => {
    expect(projectFilePatterns(["a/{locale}.json", "b/{locale}.json"])).toStrictEqual({
      pattern: "a/{locale}.json",
      patterns: ["a/{locale}.json", "b/{locale}.json"],
    });
  });

  it("applies the transform to every item, the first included", () => {
    expect(projectFilePatterns(["a", "b", "c"], (entry) => entry.toUpperCase())).toStrictEqual({
      pattern: "A",
      patterns: ["A", "B", "C"],
    });
  });
});
