import { describe, expect, it } from "vitest";
import {
  canonicalResult,
  deepUnion,
  type HarnessArtifacts,
  mergeField,
  mergeSingleResults,
  serializeLock,
  unionArtifacts,
} from "./multi-pattern-test-support.js";

function artifacts(overrides: Partial<HarnessArtifacts> = {}): HarnessArtifacts {
  return {
    result: {},
    files: {},
    lock: null,
    lockText: null,
    provenance: null,
    provenanceText: null,
    cache: null,
    ...overrides,
  };
}

describe("mergeField", () => {
  it("ANDs inSync and ORs hasPendingChanges", () => {
    expect(mergeField("inSync", [true, false])).toBe(false);
    expect(mergeField("inSync", [true, true])).toBe(true);
    expect(mergeField("hasPendingChanges", [false, true])).toBe(true);
    expect(mergeField("hasPendingChanges", [false, false])).toBe(false);
  });

  it("lets the worst status win and refuses an unknown one", () => {
    expect(mergeField("status", ["succeeded", "partial"])).toBe("partial");
    expect(mergeField("status", ["partial", "failed", "succeeded"])).toBe("failed");
    expect(() => mergeField("status", ["succeeded", "odd"])).toThrow(/no merge rule/);
  });

  it("unions locale-id lists in single-run order", () => {
    expect(mergeField("succeeded", [["en"], ["en", "fr"], ["de"]])).toEqual(["en", "fr", "de"]);
    expect(mergeField("failed", [[], []])).toEqual([]);
  });

  it("de-duplicates notices by code, locale and message", () => {
    const a = { code: "X", locale: "en", message: "m" };
    const b = { code: "X", locale: "fr", message: "m" };
    const c = { code: "X", locale: "en", message: "m2" };
    expect(mergeField("notices", [[a, b], [a], [c]])).toEqual([a, b, c]);
  });

  it("sums numbers and sorts key lists", () => {
    expect(mergeField("missing", [1, 2, 3])).toBe(6);
    expect(mergeField("translated", [["b"], ["a", "c"]])).toEqual(["a", "b", "c"]);
  });

  it("groups locale entries into one per locale, in first-seen order", () => {
    const merged = mergeField("locales", [
      [
        { locale: "en", missing: 1 },
        { locale: "fr", missing: 2 },
      ],
      [
        { locale: "en", missing: 3 },
        { locale: "fr", missing: 4 },
      ],
    ]);

    expect(merged).toEqual([
      { locale: "en", missing: 4 },
      { locale: "fr", missing: 6 },
    ]);
  });

  it("requires identical values for dryRun, path and similar fields", () => {
    expect(mergeField("dryRun", [false, false])).toBe(false);
    expect(mergeField("path", ["<ROOT>/x", "<ROOT>/x"])).toBe("<ROOT>/x");
    expect(() => mergeField("path", ["a", "b"])).toThrow(/no merge rule for field "path"/);
  });

  it("throws on an unknown field whose values differ, never merging them into a mixed value", () => {
    expect(() => mergeField("brandNew", ["a", "b"])).toThrow(/brandNew/);
    expect(() => mergeField("brandNew", [true, false])).toThrow(/brandNew/);
    expect(mergeField("brandNew", ["a", "a"])).toBe("a");
    expect(() => mergeField("mixedItems", [[1, "a"]])).toThrow(/mixedItems/);
  });
});

describe("mergeSingleResults and canonicalResult", () => {
  it("merges whole results and refuses a non-record result", () => {
    const merged = mergeSingleResults([
      { inSync: true, locales: [{ locale: "en", upToDate: 1 }] },
      { inSync: false, locales: [{ locale: "en", upToDate: 2 }] },
    ]);

    expect(merged).toEqual({ inSync: false, locales: [{ locale: "en", upToDate: 3 }] });
    expect(() => mergeSingleResults(["x"])).toThrow(/results are not records/);
  });

  it("keeps locale order and locale-id lists raw but sorts other lists", () => {
    expect(
      canonicalResult({
        locales: [{ locale: "fr", translated: ["b", "a"] }, { locale: "en" }],
        succeeded: ["fr", "en"],
        notices: [{ code: "B" }, { code: "A" }],
      }),
    ).toEqual({
      locales: [{ locale: "fr", translated: ["a", "b"] }, { locale: "en" }],
      succeeded: ["fr", "en"],
      notices: [{ code: "A" }, { code: "B" }],
    });
  });
});

describe("unionArtifacts", () => {
  it("serializes the union lock in the writer's canonical form", () => {
    const union = unionArtifacts([
      artifacts({ lock: { version: 1, locales: { fr: { b: "1" }, en: { z: "2" } } } }),
      artifacts({ lock: { version: 1, locales: { en: { a: "3" } } } }),
    ]);

    expect(union.lockText).toBe(
      serializeLock({ version: 1, locales: { en: { a: "3", z: "2" }, fr: { b: "1" } } }),
    );
    expect(union.lockText).toBe(
      `${JSON.stringify({ version: 1, locales: { en: { a: "3", z: "2" }, fr: { b: "1" } } }, null, 2)}\n`,
    );
  });

  it("serializes the union provenance through the writer", () => {
    const record = { origin: "human", valueHash: "h", reviewState: "unreviewed" };
    const union = unionArtifacts([
      artifacts({ provenance: { version: 1, locales: { en: { b: record } } } }),
      artifacts({ provenance: { version: 1, locales: { en: { a: record } } } }),
    ]);

    expect(union.provenanceText?.indexOf('"a"')).toBeLessThan(
      union.provenanceText?.indexOf('"b"') ?? 0,
    );
  });

  it("sorts only the union side of a delimited file and keeps one copy of an identical file", () => {
    const union = unionArtifacts([
      artifacts({ files: { "x.csv": "Key\nb,1\n", "m.json": "{}" } }),
      artifacts({ files: { "x.csv": "Key\na,2\n", "m.json": "{}" } }),
    ]);

    expect(union.files["x.csv"]).toBe("Key\na,2\nb,1\n");
    expect(union.files["m.json"]).toBe("{}");
  });

  it("marks a collision between different non-delimited files so the comparison fails", () => {
    const union = unionArtifacts([
      artifacts({ files: { "p.json": "1" } }),
      artifacts({ files: { "p.json": "2" } }),
    ]);

    expect(union.files["p.json"]).toContain("<COLLISION>");
  });

  it("merges the cache and returns null when no single wrote one", () => {
    expect(unionArtifacts([artifacts(), artifacts()]).cache).toBeNull();
    expect(
      unionArtifacts([artifacts({ cache: { a: 1 } }), artifacts({ cache: { b: 2 } })]).cache,
    ).toEqual({ a: 1, b: 2 });
  });
});

describe("deepUnion", () => {
  it("unions disjoint records and throws on a conflicting leaf", () => {
    expect(deepUnion({ a: { x: 1 } }, { a: { y: 2 }, b: 3 })).toEqual({
      a: { x: 1, y: 2 },
      b: 3,
    });
    expect(() => deepUnion({ a: 1 }, { a: 2 })).toThrow(/conflicting values/);
    expect(() => deepUnion(1, 2)).toThrow(/two records/);
  });
});
