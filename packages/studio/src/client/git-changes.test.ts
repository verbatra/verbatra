import { describe, expect, it } from "vitest";
import {
  applyGitDiff,
  applyGitStatus,
  type ChangeRow,
  canOpenInTranslations,
  changeRows,
  diffScopePath,
  diffSummary,
  GIT_DIFF_MAX_ENTRIES,
  GIT_DIFF_MAX_VALUE_CHARS,
  GIT_UNAVAILABLE_MESSAGES,
  type GitAvailableDiff,
  type GitAvailableStatus,
  type GitDiffView,
  type GitFile,
  type GitStatusView,
  isCutText,
  isOpenRow,
  sameDiff,
  transientGitError,
  translationsHash,
  withOpenRow,
} from "./git-changes.js";

function file(
  path: string,
  locales: readonly string[],
  state: GitFile["state"] = "modified",
): GitFile {
  return { path, locales, state };
}

const DIFF: GitAvailableDiff = {
  available: true,
  path: "locales/de.json",
  state: "modified",
  added: [],
  removed: [],
  changed: [],
  truncated: false,
};

const AVAILABLE: GitAvailableStatus = {
  available: true,
  branch: "main",
  files: [file("locales/de.json", ["de"])],
};

describe("changeRows", () => {
  it("offers one diff toggle per locale for a file of one locale", () => {
    expect(changeRows([file("locales/de.json", ["de"])])).toEqual([
      {
        path: "locales/de.json",
        locales: ["de"],
        state: "modified",
        diffLocales: ["de"],
        clean: false,
      },
    ]);
  });

  it("offers a toggle for each locale of a shared catalogue", () => {
    const [row] = changeRows([file("Localizable.xcstrings", ["en", "de", "fr"])]);

    expect(row?.diffLocales).toEqual(["en", "de", "fr"]);
  });

  it("offers a toggle for the lock and provenance files of no locale", () => {
    const rows = changeRows([
      file("verbatra.lock.json", []),
      file("verbatra.provenance.json", [], "untracked"),
    ]);

    expect(rows.map((row) => row.diffLocales)).toEqual([[], []]);
  });

  it("offers a locale once when a second file lists the same locale", () => {
    const rows = changeRows([
      file("de.lproj/Localizable.strings", ["de"]),
      file("de.lproj/Localizable.stringsdict", ["de"]),
    ]);

    expect(rows.map((row) => row.diffLocales)).toEqual([["de"], []]);
  });

  it("keeps hostile file names as plain data", () => {
    const hostile = "locales/<img src=x onerror=alert(1)>/‮evil‬.json";

    expect(changeRows([file(hostile, ["de"])])[0]?.path).toBe(hostile);
  });
});

describe("withOpenRow", () => {
  const rows = changeRows([file("locales/fr.json", ["fr"])]);

  it("adds nothing when nothing is open", () => {
    expect(withOpenRow(rows, undefined, undefined)).toBe(rows);
  });

  it("adds nothing while a listed row still offers the open locale", () => {
    expect(
      withOpenRow(rows, { locale: "fr", path: "locales/fr.json", position: 0 }, undefined),
    ).toBe(rows);
  });

  it("keeps the open file as a clean row once the status no longer lists it", () => {
    const kept = withOpenRow(
      rows,
      { locale: "de", path: "locales/de.json", position: 1 },
      "unchanged",
    );

    expect(kept.map((row) => [row.path, row.clean, row.diffLocales])).toEqual([
      ["locales/fr.json", false, ["fr"]],
      ["locales/de.json", true, ["de"]],
    ]);
  });

  it("treats a diff that has not answered as clean", () => {
    expect(
      withOpenRow([], { locale: "de", path: "locales/de.json", position: 1 }, undefined)[0]?.clean,
    ).toBe(true);
  });

  it("shows the state a loaded diff reports for a file the status lost", () => {
    const [row] = withOpenRow(
      [],
      { locale: "de", path: "locales/de.json", position: 1 },
      "deleted",
    );

    expect(row).toMatchObject({ state: "deleted", clean: false });
  });
});

const NONE: ReadonlySet<string> = new Set();

describe("canOpenInTranslations", () => {
  it("never links a key the source does not have, nor any key while the orphans are unknown", () => {
    expect(canOpenInTranslations("added", "stray", new Set(["stray"]))).toBe(false);
    expect(canOpenInTranslations("changed", "stray", new Set(["stray"]))).toBe(false);
    expect(canOpenInTranslations("added", "kept", new Set(["stray"]))).toBe(true);
    expect(canOpenInTranslations("added", "kept", undefined)).toBe(false);
  });

  it("links an added and a changed key and never a removed one", () => {
    expect(canOpenInTranslations("added", "a.b", NONE)).toBe(true);
    expect(canOpenInTranslations("changed", "a.b", NONE)).toBe(true);
    expect(canOpenInTranslations("removed", "a.b", NONE)).toBe(false);
  });

  it("never links a key the sdk cut, nor an empty one", () => {
    expect(canOpenInTranslations("changed", "k".repeat(GIT_DIFF_MAX_VALUE_CHARS), NONE)).toBe(
      false,
    );
    expect(canOpenInTranslations("changed", "k".repeat(GIT_DIFF_MAX_VALUE_CHARS - 1), NONE)).toBe(
      false,
    );
    expect(canOpenInTranslations("changed", "k".repeat(GIT_DIFF_MAX_VALUE_CHARS - 2), NONE)).toBe(
      true,
    );
    expect(canOpenInTranslations("changed", "", NONE)).toBe(false);
  });

  it("builds a Translations hash that keeps a hostile key as one parameter", () => {
    expect(translationsHash("de", "a&locale=fr#x?y")).toBe(
      "#/translations?locale=de&key=a%26locale%3Dfr%23x%3Fy",
    );
  });
});

describe("applyGitStatus", () => {
  const loading: GitStatusView = { kind: "loading" };

  it("remembers the last readable answer when the repository stops being readable", () => {
    const first = applyGitStatus(loading, { ok: true, result: AVAILABLE });
    const second = applyGitStatus(first, {
      ok: true,
      result: { available: false, reason: "not-a-repository" },
    });

    expect(second).toMatchObject({
      kind: "data",
      stale: false,
      data: {
        result: { available: false, reason: "not-a-repository" },
        lastAvailable: AVAILABLE,
      },
    });
  });

  it("starts with no remembered answer for a project that never was a repository", () => {
    const view = applyGitStatus(loading, {
      ok: true,
      result: { available: false, reason: "not-a-repository" },
    });

    expect(view).toMatchObject({ kind: "data", data: { lastAvailable: undefined } });
  });

  it("returns a new object for an identical answer", () => {
    const first = applyGitStatus(loading, { ok: true, result: AVAILABLE });
    const second = applyGitStatus(first, { ok: true, result: AVAILABLE });

    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it("keeps the last answer with a stale error when a read fails, and an error when none exists", () => {
    const error = { code: "INTERNAL", message: "boom" };
    const first = applyGitStatus(loading, { ok: true, result: AVAILABLE });

    expect(applyGitStatus(first, { ok: false, error })).toMatchObject({
      kind: "data",
      stale: true,
      error,
      data: { lastAvailable: AVAILABLE },
    });
    expect(applyGitStatus(loading, { ok: false, error })).toEqual({ kind: "error", error });
  });
});

describe("GIT_UNAVAILABLE_MESSAGES", () => {
  it("says a project outside a repository is nothing wrong", () => {
    expect(GIT_UNAVAILABLE_MESSAGES["not-a-repository"]).toContain("Nothing is wrong");
  });
});

describe("withOpenRow position", () => {
  const rows = changeRows([
    file("locales/a.json", ["fr"]),
    file("locales/b.json", ["es"]),
    file("locales/c.json", ["it"]),
  ]);

  it("puts the kept row where it was, not at the end", () => {
    const kept = withOpenRow(
      rows,
      { locale: "de", path: "locales/de.json", position: 1 },
      "unchanged",
    );

    expect(kept.map((row) => row.path)).toEqual([
      "locales/a.json",
      "locales/de.json",
      "locales/b.json",
      "locales/c.json",
    ]);
  });

  it("clamps a position beyond the list to the end and below zero to the start", () => {
    const end = withOpenRow(rows, { locale: "de", path: "x", position: 99 }, "unchanged");
    const start = withOpenRow(rows, { locale: "de", path: "x", position: -4 }, "unchanged");

    expect(end.at(-1)?.path).toBe("x");
    expect(start[0]?.path).toBe("x");
  });
});

describe("isCutText", () => {
  it("marks a text at the sdk cut and not a shorter one", () => {
    expect(isCutText("x".repeat(GIT_DIFF_MAX_VALUE_CHARS))).toBe(true);
    expect(isCutText("x".repeat(GIT_DIFF_MAX_VALUE_CHARS - 1))).toBe(true);
    expect(isCutText("x".repeat(GIT_DIFF_MAX_VALUE_CHARS - 2))).toBe(false);
    expect(isCutText("")).toBe(false);
  });
});

describe("diffSummary", () => {
  const entry = { key: "k", value: "v" };

  it("counts a complete list exactly", () => {
    expect(diffSummary({ ...DIFF, added: [entry], changed: [], removed: [entry, entry] })).toBe(
      "0 changed, 1 added, 2 removed",
    );
  });

  it("says at least when the entry cap was reached, never an exact count", () => {
    const changed = Array.from({ length: GIT_DIFF_MAX_ENTRIES }, () => ({
      key: "k",
      before: "a",
      after: "b",
    }));

    expect(diffSummary({ ...DIFF, changed, truncated: true })).toBe(
      `${GIT_DIFF_MAX_ENTRIES}+ keys differ; listed: ${GIT_DIFF_MAX_ENTRIES} changed, 0 added, 0 removed`,
    );
  });
});

describe("diffSummary at exactly the cap", () => {
  it("reads an exact count when the sdk says nothing was left out", () => {
    const changed = Array.from({ length: GIT_DIFF_MAX_ENTRIES }, () => ({
      key: "k",
      before: "a",
      after: "b",
    }));

    expect(diffSummary({ ...DIFF, changed, truncated: false })).toBe(
      `${GIT_DIFF_MAX_ENTRIES} changed, 0 added, 0 removed`,
    );
  });
});

describe("transientGitError", () => {
  it.each([
    ["timeout", "GIT_TIMEOUT"],
    ["git-failed", "GIT_FAILED"],
  ] as const)("turns %s into an error the page can retry", (reason, code) => {
    expect(transientGitError({ available: false, reason })).toEqual({
      code,
      message: GIT_UNAVAILABLE_MESSAGES[reason],
    });
  });

  it.each([
    "not-a-repository",
    "git-missing",
    "dubious-ownership",
    "custom-adapter",
    "outside-project",
  ] as const)("leaves the lasting reason %s as a calm note", (reason) => {
    expect(transientGitError({ available: false, reason })).toBeUndefined();
  });

  it("leaves an available answer alone", () => {
    expect(transientGitError(AVAILABLE)).toBeUndefined();
  });
});

describe("applyGitDiff", () => {
  const loaded: GitDiffView = {
    kind: "data",
    stale: false,
    data: { ...DIFF, added: [{ key: "k", value: "v" }] },
  };

  it.each([
    ["timeout", "GIT_TIMEOUT"],
    ["git-failed", "GIT_FAILED"],
  ] as const)("keeps the last key list, stale, when a re-read answers %s", (reason, code) => {
    const next = applyGitDiff(loaded, { ok: true, result: { available: false, reason } });

    expect(next).toMatchObject({
      kind: "data",
      stale: true,
      error: { code },
      data: { available: true, added: [{ key: "k" }] },
    });
  });

  it("returns a new object for every answer", () => {
    const next = applyGitDiff(loaded, { ok: true, result: DIFF });

    expect(next).not.toBe(loaded);
    expect(next).toMatchObject({ kind: "data", stale: false });
  });

  it.each(["not-a-repository", "custom-adapter", "outside-project"] as const)(
    "replaces the key list with a lasting reason, %s",
    (reason) => {
      const next = applyGitDiff(loaded, { ok: true, result: { available: false, reason } });

      expect(next).toEqual({
        kind: "data",
        stale: false,
        data: { available: false, reason },
      });
    },
  );

  it("shows a transient answer as it is when there was no list to keep", () => {
    const next = applyGitDiff(
      { kind: "loading" },
      { ok: true, result: { available: false, reason: "timeout" } },
    );

    expect(next).toEqual({
      kind: "data",
      stale: false,
      data: { available: false, reason: "timeout" },
    });
  });

  it("keeps the last list, stale, when the read fails and an error when there is none", () => {
    const error = { code: "INTERNAL", message: "boom" };

    expect(applyGitDiff(loaded, { ok: false, error })).toMatchObject({ stale: true, error });
    expect(applyGitDiff({ kind: "loading" }, { ok: false, error })).toEqual({
      kind: "error",
      error,
    });
  });

  it("keeps a stale list stale across another transient answer", () => {
    const first = applyGitDiff(loaded, {
      ok: true,
      result: { available: false, reason: "timeout" },
    });
    const second = applyGitDiff(first, {
      ok: true,
      result: { available: false, reason: "git-failed" },
    });

    expect(second).toMatchObject({ stale: true, error: { code: "GIT_FAILED" }, data: loaded.data });
  });
});

describe("rows over several patterns", () => {
  const first: GitFile = { ...file("a/de.json", ["de"]), pattern: "a/{locale}.json" };
  const second: GitFile = { ...file("b/de.json", ["de"]), pattern: "b/{locale}.json" };

  it("offers a diff toggle on every pattern file of the same locale", () => {
    const rows = changeRows([first, second]);

    expect(rows.map((row) => [row.path, row.diffLocales, row.perFile])).toEqual([
      ["a/de.json", ["de"], true],
      ["b/de.json", ["de"], true],
    ]);
  });

  it("still offers a sibling file no toggle of its own", () => {
    const rows = changeRows([first, file("a/de.stringsdict", ["de"])]);

    expect(rows.map((row) => row.diffLocales)).toEqual([["de"], []]);
  });

  it("matches an open per-file diff to its own row only", () => {
    const [one, two] = changeRows([first, second]);
    const open = { locale: "de", path: "b/de.json", position: 1, perFile: true as const };

    expect(isOpenRow(one as ChangeRow, open)).toBe(false);
    expect(isOpenRow(two as ChangeRow, open)).toBe(true);
    expect(isOpenRow(two as ChangeRow, undefined)).toBe(false);
  });

  it("matches a legacy open diff by locale alone", () => {
    const [row] = changeRows([file("locales/de.json", ["de"])]);

    expect(isOpenRow(row as ChangeRow, { locale: "de", path: "elsewhere", position: 0 })).toBe(
      true,
    );
  });

  it("tells two per-file opens of one locale apart, and asks the server for the path only then", () => {
    const one = { locale: "de", path: "a/de.json", position: 0, perFile: true as const };
    const two = { ...one, path: "b/de.json" };
    const legacy = { locale: "de", path: "x", position: 0 };

    expect(sameDiff(one, two)).toBe(false);
    expect(sameDiff(one, one)).toBe(true);
    expect(sameDiff(legacy, { ...legacy, path: "y" })).toBe(true);
    expect(diffScopePath(two)).toBe("b/de.json");
    expect(diffScopePath(legacy)).toBeUndefined();
    expect(diffScopePath(undefined)).toBeUndefined();
  });

  it("keeps a closed per-file row as a clean per-file row", () => {
    const rows = withOpenRow(
      [],
      { locale: "de", path: "b/de.json", position: 0, perFile: true },
      "unchanged",
    );

    expect(rows).toMatchObject([{ path: "b/de.json", clean: true, perFile: true }]);
  });

  it("labels each file by the first path segment that tells the files apart", () => {
    const rows = changeRows([
      { ...file("src/a/mail/de.json", ["de"]), pattern: "p1" },
      { ...file("src/b/mail/de.json", ["de"]), pattern: "p2" },
    ]);

    expect(rows.map((row) => row.scope)).toEqual(["a", "b"]);
  });

  it("tells the files of one locale apart even when another locale differs first", () => {
    const rows = changeRows([
      { ...file("locales/de/a.json", ["de"]), pattern: "p1" },
      { ...file("locales/de/b.json", ["de"]), pattern: "p2" },
      { ...file("locales/fr/a.json", ["fr"]), pattern: "p1" },
      { ...file("locales/fr/b.json", ["fr"]), pattern: "p2" },
    ]);

    expect(rows.map((row) => row.scope)).toEqual(["a.json", "b.json", "a.json", "b.json"]);
  });

  it("labels a lone pattern file by its top-level segment and a plain file by nothing", () => {
    const [lone] = changeRows([{ ...file("a/de.json", ["de"]), pattern: "p1" }]);
    const [plain] = changeRows([file("locales/de.json", ["de"])]);

    expect(lone?.scope).toBe("a");
    expect(plain).not.toHaveProperty("scope");
  });

  it("compares per-file opens symmetrically", () => {
    const scoped = { locale: "de", path: "a/de.json", position: 0, perFile: true as const };
    const plain = { locale: "de", path: "b/de.json", position: 0 };

    expect(sameDiff(scoped, plain)).toBe(sameDiff(plain, scoped));
    expect(sameDiff(scoped, plain)).toBe(false);
  });
});
