import type { LocaleResource } from "@verbatra/core";
import { describe, expect, it } from "vitest";
import type { SourceLayout, TargetLayout } from "../locale-path/layout-index.js";
import { aggregateSummaries, runLocaleFiles } from "./locale-files.js";
import type { LocaleRunParams, LocaleRunResult } from "./locale-run.js";
import type { LocaleNotice, LocaleSummary } from "./summary.js";

function summary(overrides: Partial<LocaleSummary> = {}): LocaleSummary {
  return {
    locale: "en",
    status: "succeeded",
    translated: [],
    unchanged: [],
    orphaned: [],
    pruned: [],
    invalidIcuSource: [],
    cacheHits: [],
    fuzzyHits: [],
    integrityMismatches: [],
    providerFailures: [],
    budgetWithheld: [],
    sensitiveWithheld: [],
    generated: [],
    notices: [],
    needsReview: [],
    unfilled: [],
    protected: [],
    malformedRows: [],
    duplicateKeys: [],
    ...overrides,
  };
}

function resource(locale: string): LocaleResource {
  return { locale, namespace: "", format: "i18next-json", entries: new Map() };
}

function sourceLayout(count: number): SourceLayout {
  const patterns = Array.from({ length: count }, (_, index) => ({
    index,
    pattern: `p${index}/{locale}.json`,
    path: `/p${index}/de.json`,
    label: `p${index}/de.json`,
    read: { resource: resource("de"), invalidIcuKeys: [], excludedLeafPaths: [] },
  }));
  return {
    patterns,
    owner: new Map(),
    merged: { resource: resource("de"), invalidIcuKeys: [], excludedLeafPaths: [] },
    ownerOfKey: () => undefined,
  };
}

function targetLayout(count: number): TargetLayout {
  return {
    locale: "en",
    patterns: Array.from({ length: count }, (_, index) => ({
      index,
      pattern: `p${index}/{locale}.json`,
      path: `/p${index}/en.json`,
      label: `p${index}/en.json`,
      existed: true,
      resource: resource("en"),
    })),
    holders: new Map([["ghost", [0]]]),
    merged: resource("en"),
    findings: { misplaced: [], strayCopies: [], orphans: [] },
  };
}

function result(part: LocaleSummary): LocaleRunResult {
  return {
    summary: part,
    lockEntries: {},
    provenance: { records: new Map() },
    cacheAdditions: [],
    foreignLockKeys: [],
    heldKeys: new Set(),
  };
}

function input(
  count: number,
  summaries: readonly (LocaleSummary | Error)[],
  committed = true,
): Parameters<typeof runLocaleFiles>[0] {
  let call = 0;
  return {
    locale: "en",
    source: sourceLayout(count),
    target: targetLayout(count),
    baseline: new Map([["gone", "hash"]]),
    generatePlurals: false,
    build: async () => ({}) as LocaleRunParams,
    run: async () => {
      const next = summaries[call];
      call += 1;
      if (next === undefined || next instanceof Error) {
        throw next ?? new Error("no summary");
      }
      return result(next);
    },
    ...(committed
      ? {
          commit: async (run: LocaleRunResult) => ({
            summary: run.summary,
            baseline: new Map<string, string>(),
          }),
        }
      : {}),
  };
}

describe("runLocaleFiles failure handling", () => {
  it("returns a failed summary naming the file when the first file fails, with no foreign keys", async () => {
    const output = await runLocaleFiles(input(2, [new Error("disk full")]));

    expect(output.summary.status).toBe("failed");
    expect(output.summary.error?.message).toBe("p0/en.json: disk full");
    expect(output.foreignLockKeys).toEqual([]);
  });

  it("keeps the committed counts and names the failed file when a later file fails", async () => {
    const output = await runLocaleFiles(
      input(2, [summary({ translated: ["a"] }), new Error("p1/en.json is read-only")]),
    );

    expect(output.summary.status).toBe("failed");
    expect(output.summary.translated).toEqual(["a"]);
    expect(output.summary.error?.message).toBe("p1/en.json is read-only");
    expect(output.foreignLockKeys).toEqual(["gone"]);
  });

  it("rethrows a failure of a single-pattern layout unchanged", async () => {
    await expect(runLocaleFiles(input(1, [new Error("boom")]))).rejects.toThrow("boom");
  });

  it("returns the only summary of a single pattern untouched", async () => {
    const only = summary({ translated: ["b", "a"], cacheHits: ["z", "y"] });

    const output = await runLocaleFiles(input(1, [only], false));

    expect(output.summary).toBe(only);
  });
});

describe("aggregateSummaries", () => {
  const cancelled: LocaleNotice = {
    code: "RUN_CANCELLED",
    message: "The run was cancelled while this locale was running.",
  };

  it("marks the locale partial when one part was cut short and the rest succeeded", () => {
    const merged = aggregateSummaries("en", [
      summary({ translated: ["a"] }),
      summary({ status: "partial", notices: [cancelled] }),
    ]);

    expect(merged.status).toBe("partial");
    expect(merged.notices).toEqual([cancelled]);
  });

  it("lists a notice that several parts raised once, keeping first-seen order", () => {
    const other: LocaleNotice = { code: "PLURAL_CATEGORIES_INCOMPLETE", message: "other" };
    const sameCodeOtherText: LocaleNotice = { code: cancelled.code, message: "different text" };

    const merged = aggregateSummaries("en", [
      summary({ notices: [cancelled] }),
      summary({ notices: [other, { ...cancelled }, sameCodeOtherText] }),
    ]);

    expect(merged.notices).toEqual([cancelled, other, sameCodeOtherText]);
  });

  it("keeps a failed status when a cancelled locale landed nothing and withheld keys", () => {
    const merged = aggregateSummaries("en", [
      summary({ status: "failed", providerFailures: ["a"], notices: [cancelled] }),
    ]);

    expect(merged.status).toBe("failed");
  });

  it("derives partial from withheld and landed keys, never from the part statuses", () => {
    const merged = aggregateSummaries("en", [
      summary({ translated: ["a"] }),
      summary({ status: "failed", providerFailures: ["b"] }),
    ]);

    expect(merged.status).toBe("partial");
  });

  it("sorts and de-duplicates key lists, keeps translated in pattern order and sums usage", () => {
    const merged = aggregateSummaries("en", [
      summary({
        translated: ["b"],
        unchanged: ["z"],
        orphaned: ["o"],
        usage: { inputTokens: 1, outputTokens: 2 },
        relocated: ["r2"],
        fuzzyHits: [{ key: "f2", previousSource: "p", similarity: 0.9 }],
      }),
      summary({
        translated: ["a"],
        unchanged: ["y", "z"],
        orphaned: ["o"],
        usage: { inputTokens: 3, outputTokens: 4 },
        relocated: ["r1"],
        fuzzyHits: [{ key: "f1", previousSource: "p", similarity: 0.8 }],
        emptySource: ["e"],
      }),
    ]);

    expect(merged.translated).toEqual(["b", "a"]);
    expect(merged.unchanged).toEqual(["y", "z"]);
    expect(merged.orphaned).toEqual(["o"]);
    expect(merged.usage).toEqual({ inputTokens: 4, outputTokens: 6 });
    expect(merged.relocated).toEqual(["r1", "r2"]);
    expect(merged.fuzzyHits.map((hit) => hit.key)).toEqual(["f1", "f2"]);
    expect(merged.emptySource).toEqual(["e"]);
  });

  it("omits relocated and usage when no part has them", () => {
    const merged = aggregateSummaries("en", [summary(), summary()]);

    expect(merged).not.toHaveProperty("relocated");
    expect(merged).not.toHaveProperty("usage");
  });
});
