import { afterEach, describe, expect, it } from "vitest";
import { baseConfig, type GitFixture, makeGitFixture } from "../test-support.js";
import { localeGitDiff, mergeUnitEntries } from "./git-diff.js";
import { localeGitStatus, localeLeavesProject, watchedFiles } from "./git-status.js";
import { keyHistory } from "./key-history.js";
import { localeHistory } from "./locale-history.js";

const fixtures: GitFixture[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((created) => created.cleanup()));
});

const PATTERNS = ["a/{locale}.json", "b/{locale}.json"];
const CONFIG = baseConfig({ files: { pattern: PATTERNS } });

function json(values: Record<string, string>): string {
  return `${JSON.stringify(values, null, 2)}\n`;
}

async function twoFileRepo(): Promise<GitFixture> {
  const fx = await makeGitFixture();
  fixtures.push(fx);
  await fx.write("a/en.json", json({ one: "One" }));
  await fx.write("b/en.json", json({ two: "Two" }));
  await fx.write("a/de.json", json({ one: "Eins" }));
  await fx.write("b/de.json", json({ two: "Zwei" }));
  await fx.commitAll("first");
  return fx;
}

describe("git flows over several patterns", () => {
  it("lists every pattern's file per locale and tags its pattern", () => {
    const files = watchedFiles("/project", CONFIG).filter((file) => file.locales.length > 0);

    expect(files.map((file) => [file.path, file.locales, file.pattern])).toEqual([
      ["a/en.json", ["en"], "a/{locale}.json"],
      ["b/en.json", ["en"], "b/{locale}.json"],
      ["a/de.json", ["de"], "a/{locale}.json"],
      ["b/de.json", ["de"], "b/{locale}.json"],
    ]);
  });

  it("leaves no pattern tag on a single pattern", () => {
    const files = watchedFiles("/project", baseConfig());

    expect(files.some((file) => "pattern" in file)).toBe(false);
  });

  it("flags a locale whose second pattern leaves the project", () => {
    const config = baseConfig({ files: { pattern: ["a/{locale}.json", "../out/{locale}.json"] } });

    expect(localeLeavesProject("/project", config)).toBe(true);
    expect(localeLeavesProject("/project", CONFIG)).toBe(false);
  });

  it("reports a change in the second file only, with its pattern", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei geaendert" }));

    const status = await localeGitStatus({ config: CONFIG, cwd: fx.root });

    expect(status).toEqual({
      available: true,
      branch: "main",
      files: [
        { path: "b/de.json", locales: ["de"], state: "modified", pattern: "b/{locale}.json" },
      ],
    });
  });

  it("diffs the second file and lists every file with its state", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei geaendert", three: "Drei" }));

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toEqual({
      available: true,
      path: "a/de.json",
      state: "modified",
      added: [{ key: "three", value: "Drei" }],
      removed: [],
      changed: [{ key: "two", before: "Zwei", after: "Zwei geaendert" }],
      truncated: false,
      files: [
        { path: "a/de.json", state: "unchanged" },
        { path: "b/de.json", state: "modified" },
      ],
    });
  });

  it("restricts the diff to one file when a path is given and omits files", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/de.json", json({ one: "Eins!" }));
    await fx.write("b/de.json", json({ two: "Zwei!" }));

    const diff = await localeGitDiff({
      config: CONFIG,
      cwd: fx.root,
      locale: "de",
      path: "b/de.json",
    });

    expect(diff).toMatchObject({
      available: true,
      path: "b/de.json",
      changed: [{ key: "two", before: "Zwei", after: "Zwei!" }],
    });
    expect(diff).not.toHaveProperty("files");
  });

  it("refuses a path that is not one of the locale's files", async () => {
    const fx = await twoFileRepo();

    const diff = await localeGitDiff({
      config: CONFIG,
      cwd: fx.root,
      locale: "de",
      path: "b/en.json",
    });

    expect(diff).toEqual({ available: false, reason: "working-file-unreadable" });
  });

  it("refuses a path that leaves the project the same way", async () => {
    const fx = await twoFileRepo();

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de", path: "../x" });

    expect(diff).toEqual({ available: false, reason: "working-file-unreadable" });
  });

  it("reads a pattern added after HEAD as all added and a deleted file as all removed", async () => {
    const fx = await twoFileRepo();
    await fx.write("c/de.json", json({ extra: "Extra" }));
    const three = baseConfig({ files: { pattern: [...PATTERNS, "c/{locale}.json"] } });
    await fx.write("c/en.json", json({ extra: "Extra" }));
    await fx.git(["rm", "-q", "b/de.json"]);

    const diff = await localeGitDiff({ config: three, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({
      available: true,
      added: [{ key: "extra", value: "Extra" }],
      removed: [{ key: "two", value: "Zwei" }],
      files: [
        { path: "a/de.json", state: "unchanged" },
        { path: "b/de.json", state: "deleted" },
        { path: "c/de.json", state: "untracked" },
      ],
    });
  });

  it("reports an unchanged locale with every file unchanged", async () => {
    const fx = await twoFileRepo();

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({
      available: true,
      path: "a/de.json",
      state: "unchanged",
      files: [
        { path: "a/de.json", state: "unchanged" },
        { path: "b/de.json", state: "unchanged" },
      ],
    });
  });

  it("does not report a key that moved between files as changed", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/de.json", json({ one: "Eins", two: "Zwei" }));
    await fx.write("b/de.json", json({}));

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({ available: true, added: [], removed: [], changed: [] });
  });

  it("prefers the owning file when two files hold a key", () => {
    const first = new Map([["k", { value: "from first" }]]);
    const second = new Map([["k", { value: "from second" }]]);

    expect(mergeUnitEntries([first, second], () => 1).get("k")?.value).toBe("from second");
    expect(mergeUnitEntries([first, second], () => undefined).get("k")?.value).toBe("from first");
    expect(mergeUnitEntries([first, second], () => 5).get("k")?.value).toBe("from first");
  });

  it("takes a duplicated key from the file the source owns", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/de.json", json({ one: "Eins", two: "stray" }));
    await fx.write("b/de.json", json({ two: "Zwei geaendert" }));

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({
      available: true,
      changed: [{ key: "two", before: "Zwei", after: "Zwei geaendert" }],
    });
  });

  it("diffs the source locale over its own files", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/en.json", json({ two: "Two!" }));

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "en" });

    expect(diff).toMatchObject({
      available: true,
      changed: [{ key: "two", before: "Two", after: "Two!" }],
    });
  });

  it("reports a conflicted file with the files list", async () => {
    const fx = await twoFileRepo();
    await fx.git(["checkout", "-q", "-b", "side"]);
    await fx.write("b/de.json", json({ two: "side" }));
    await fx.commitAll("side");
    await fx.git(["checkout", "-q", "main"]);
    await fx.write("b/de.json", json({ two: "main" }));
    await fx.commitAll("main");
    await fx.git(["merge", "side"]).catch(() => undefined);

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({
      available: true,
      state: "conflicted",
      files: [
        { path: "a/de.json", state: "unchanged" },
        { path: "b/de.json", state: "conflicted" },
      ],
    });
  });

  it("follows the file that owns the key in key history", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei neu" }));
    await fx.commitAll("second file");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available).toBe(true);
    if (history.available) {
      expect(history.revisions.map((revision) => revision.subject)).toEqual([
        "second file",
        "first",
      ]);
      expect(history.revisions[0]?.value).toBe("Zwei neu");
    }
  });

  it("searches the target files for a key no source file holds", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei", stray: "alt" }));
    await fx.commitAll("add stray");
    await fx.write("b/de.json", json({ two: "Zwei", stray: "neu" }));
    await fx.commitAll("change stray");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "stray" });

    expect(history.available && history.revisions.map((revision) => revision.value)).toEqual([
      "neu",
      "alt",
    ]);
  });

  it("does not follow a key across a move between files", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/en.json", json({ one: "One", two: "Two" }));
    await fx.write("b/en.json", json({}));
    await fx.write("a/de.json", json({ one: "Eins", two: "Zwei verschoben" }));
    await fx.write("b/de.json", json({}));
    await fx.commitAll("move two");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available && history.revisions.map((revision) => revision.subject)).toEqual([
      "move two",
    ]);
  });

  it("finds the history of a key deleted from the second file", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei", gone: "Weg" }));
    await fx.commitAll("add gone");
    await fx.write("b/de.json", json({ two: "Zwei" }));
    await fx.commitAll("remove gone");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "gone" });

    expect(history.available && history.revisions.map((revision) => revision.subject)).toEqual([
      "add gone",
    ]);
  });

  it("keeps the truncation of a file scanned earlier when a later file holds the history", async () => {
    const fx = await twoFileRepo();
    const filler = "x".repeat(4_300_000);
    await fx.write("a/de.json", json({ one: "Eins", gone: "Weg", filler }));
    await fx.write("b/de.json", json({ two: "Zwei", gone: "Weg" }));
    await fx.commitAll("add gone");
    await fx.write("a/de.json", json({ one: "Eins" }));
    await fx.write("b/de.json", json({ two: "Zwei" }));
    await fx.commitAll("remove gone");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "gone" });

    expect(history).toMatchObject({ available: true, truncated: true });
    expect(history.available && history.revisions.map((revision) => revision.subject)).toEqual([
      "add gone",
    ]);
    expect(history.available && history.unreadableRevisions).toBeGreaterThan(0);
  });

  it("answers a key that never existed as a single pattern does", async () => {
    const fx = await twoFileRepo();
    const single = await makeGitFixture();
    fixtures.push(single);
    await single.write("a/en.json", json({ one: "One" }));
    await single.write("a/de.json", json({ one: "Eins" }));
    await single.commitAll("first");

    const multi = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "none" });
    const alone = await keyHistory({
      config: baseConfig({ files: { pattern: "a/{locale}.json" } }),
      cwd: single.root,
      locale: "de",
      key: "none",
    });

    expect(multi).toEqual(alone);
    expect(multi).toMatchObject({ available: true, revisions: [] });
  });

  it("lists commits touching any pattern's file", async () => {
    const fx = await twoFileRepo();
    await fx.write("b/de.json", json({ two: "Zwei neu" }));
    await fx.commitAll("second file only");

    const history = await localeHistory({ config: CONFIG, cwd: fx.root });

    expect(history.available && history.commits.map((commit) => commit.subject)).toEqual([
      "second file only",
      "first",
    ]);
  });

  it("searches the target files when the source has a key conflict", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/en.json", json({ one: "One", two: "Two" }));
    await fx.write("b/de.json", json({ two: "Zwei neu" }));
    await fx.commitAll("second file");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available && history.revisions.map((revision) => revision.subject)).toEqual([
      "second file",
      "first",
    ]);
  });

  it("searches the target files when a source file is missing", async () => {
    const fx = await twoFileRepo();
    await fx.git(["rm", "-q", "b/en.json"]);
    await fx.write("b/de.json", json({ two: "Zwei neu" }));
    await fx.commitAll("second file");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available && history.revisions[0]?.value).toBe("Zwei neu");
  });

  it("takes the first holder when the source cannot decide and two target files hold the key", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/en.json", json({ one: "One", two: "Two" }));
    await fx.write("a/de.json", json({ one: "Eins", two: "aus a" }));
    await fx.commitAll("both hold it");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available && history.revisions[0]?.value).toBe("aus a");
  });

  it("is unavailable, not the first file, when ownership cannot be resolved", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/en.json", json({ one: "One", two: "Two" }));
    await fx.write("a/de.json", "{ not json");
    await fx.commitAll("broken");

    const history = await keyHistory({
      config: CONFIG,
      cwd: fx.root,
      locale: "de",
      key: "nowhere",
    });

    expect(history).toEqual({ available: false, reason: "working-file-unreadable" });
  });

  it("gives each source file its own size cap when deciding ownership", async () => {
    const fx = await twoFileRepo();
    const filler = "x".repeat(2_500_000);
    await fx.write("a/en.json", json({ one: "One", filler }));
    await fx.write("b/en.json", json({ two: "Two", filler2: filler }));
    await fx.write("b/de.json", json({ two: "Zwei neu" }));
    await fx.commitAll("big sources");

    const history = await keyHistory({ config: CONFIG, cwd: fx.root, locale: "de", key: "two" });

    expect(history.available && history.revisions[0]?.value).toBe("Zwei neu");
  });

  it("falls back to the first holder in a diff when the source has a key conflict", async () => {
    const fx = await twoFileRepo();
    await fx.write("a/en.json", json({ one: "One", two: "Two" }));
    await fx.write("a/de.json", json({ one: "Eins", two: "stray" }));
    await fx.commitAll("conflicting source");
    await fx.write("a/de.json", json({ one: "Eins", two: "stray neu" }));

    const diff = await localeGitDiff({ config: CONFIG, cwd: fx.root, locale: "de" });

    expect(diff).toMatchObject({
      available: true,
      changed: [{ key: "two", before: "stray", after: "stray neu" }],
    });
  });
});
