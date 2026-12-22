import { describe, expect, it } from "vitest";
import { MCP_CAPABILITIES } from "./capabilities.js";

describe("MCP_CAPABILITIES", () => {
  it("announces value redaction and several file patterns, which the CLI checks before starting", () => {
    expect(MCP_CAPABILITIES).toEqual({ valuesRedaction: true, multiPattern: true });
  });
});
