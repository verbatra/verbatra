import type { LocaleCheckSummary, LocaleDiff } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import { renderCheckHuman, renderDiffHuman } from "./render.js";
import { makeCheckSummary, makeDiffSummary } from "./test-support.js";

const COMMON = "locales/de/common.json";
const ADMIN = "locales/de/admin.json";

function diffLocale(overrides: Partial<LocaleDiff>): LocaleDiff {
  return {
    locale: "de",
    missing: [],
    changed: [],
    orphaned: [],
    hasPendingChanges: false,
    ...overrides,
  };
}

describe("render: files of a locale under several patterns", () => {
  it("lists each misplaced key under check with its file and the file it belongs in", () => {
    const locale: LocaleCheckSummary = {
      locale: "de",
      missing: 0,
      stale: 0,
      upToDate: 1,
      inSync: false,
      misplaced: [{ key: "gamma", expectedIn: ADMIN, foundIn: [COMMON] }],
    };

    const text = renderCheckHuman(makeCheckSummary({ inSync: false, locales: [locale] }));

    expect(text).toContain(
      "misplaced keys (verbatra translate moves them without a provider call)",
    );
    expect(text).toContain("  de: 1 key in the wrong file");
    expect(text).toContain(`    gamma is in ${COMMON}, belongs in ${ADMIN}`);
  });

  it("prints no misplaced block when no locale has a misplaced key", () => {
    const locale: LocaleCheckSummary = {
      locale: "de",
      missing: 0,
      stale: 0,
      upToDate: 1,
      inSync: true,
      misplaced: [],
    };

    expect(renderCheckHuman(makeCheckSummary({ locales: [locale] }))).not.toContain("misplaced");
  });

  it("lists misplaced keys, stray copies and orphan files under diff", () => {
    const text = renderDiffHuman(
      makeDiffSummary({
        hasPendingChanges: true,
        locales: [
          diffLocale({
            hasPendingChanges: true,
            orphaned: ["old"],
            misplaced: [{ key: "gamma", expectedIn: ADMIN, foundIn: [COMMON] }],
            strayCopies: [{ key: "alpha", keptIn: COMMON, copiesIn: [ADMIN] }],
            orphanedIn: [{ key: "old", files: [ADMIN] }],
          }),
        ],
      }),
    );

    expect(text).toContain(`    misplaced:    gamma is in ${COMMON}, belongs in ${ADMIN}`);
    expect(text).toContain(`    stray copy:   alpha also in ${ADMIN}, ${COMMON} wins`);
    expect(text).toContain(`    orphaned in:  old (${ADMIN})`);
  });

  it("reports a locale with only a misplaced key as having changes", () => {
    const text = renderDiffHuman(
      makeDiffSummary({
        hasPendingChanges: true,
        locales: [
          diffLocale({
            hasPendingChanges: true,
            misplaced: [{ key: "gamma", expectedIn: ADMIN, foundIn: [COMMON] }],
          }),
        ],
      }),
    );

    expect(text).not.toContain("no pending changes");
    expect(text).toContain("de: 0 to add, 0 to re-translate, 0 orphaned");
  });
});
