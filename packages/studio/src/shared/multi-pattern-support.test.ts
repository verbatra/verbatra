import { describe, expect, it } from "vitest";
import * as studio from "../index.js";

describe("SUPPORTS_MULTI_PATTERN", () => {
  it("is exported from the entry, which the CLI checks before handing over an array config", () => {
    expect(studio.SUPPORTS_MULTI_PATTERN).toBe(true);
  });
});
