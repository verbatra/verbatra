import { describe, expect, it } from "vitest";
import { failureSummary } from "./locale-failure.js";
import { aggregateSummaries } from "./locale-files.js";
import type { FuzzyCacheHit, LocaleSummary } from "./summary.js";

function hit(key: string): FuzzyCacheHit {
  return { key, previousSource: "old", similarity: 0.9 };
}

function partWith(fuzzyHits: readonly FuzzyCacheHit[]): LocaleSummary {
  return { ...failureSummary("de", new Error("x")), fuzzyHits };
}

describe("aggregateSummaries: fuzzy hit order", () => {
  it("orders fuzzy hits by code unit, never by the host locale", () => {
    const merged = aggregateSummaries("de", [partWith([hit("a"), hit("Z")]), partWith([hit("B")])]);

    expect(merged.fuzzyHits.map((entry) => entry.key)).toEqual(["B", "Z", "a"]);
  });
});
