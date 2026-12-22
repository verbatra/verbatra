import { describe, expect, it } from "vitest";
import { requiredAt } from "./required-at.js";

describe("requiredAt", () => {
  it("returns the item at the index", () => {
    expect(requiredAt(["a", "b"], 1)).toBe("b");
  });

  it("throws an internal error for an index past the end", () => {
    expect(() => requiredAt(["a"], 1)).toThrow(/internal: no item at index 1 of 1/);
  });
});
