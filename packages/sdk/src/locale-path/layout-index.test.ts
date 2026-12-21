import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createI18nextJsonAdapter, type FormatAdapter } from "@verbatra/format-adapters";
import { describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { SdkError } from "../errors.js";
import * as targetModule from "../flow/read-target.js";
import * as sourceModule from "../flow/source.js";
import { defaultFs } from "../fs.js";
import { baseConfig, makeTempDir, writeJsonFile } from "../test-support.js";
import {
  type LayoutContext,
  readSourceLayout,
  readTargetLayout,
  type SourceLayout,
} from "./layout-index.js";
import { createLocalePathResolver } from "./resolver.js";

vi.mock("../flow/source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../flow/source.js")>();
  return { ...original, readSourceResource: vi.fn(original.readSourceResource) };
});
vi.mock("../flow/read-target.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../flow/read-target.js")>();
  return { ...original, readTargetFile: vi.fn(original.readTargetFile) };
});

const MULTI = ["locales/{locale}/common.json", "locales/{locale}/admin.json"];

function configFor(pattern: string | string[]): VerbatraConfig {
  return baseConfig({ files: { pattern } });
}

async function put(dir: string, path: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeJsonFile(join(dir, path), value);
}

function contextFor(
  dir: string,
  config: VerbatraConfig,
  adapter: FormatAdapter = createI18nextJsonAdapter(),
): LayoutContext {
  return {
    config,
    cwd: dir,
    resolver: createLocalePathResolver(dir, config),
    fs: defaultFs,
    adapter,
  };
}

async function sourceError(context: LayoutContext): Promise<SdkError> {
  try {
    await readSourceLayout(context);
  } catch (error) {
    if (error instanceof SdkError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected an SdkError");
}

async function multiProject(
  common: unknown,
  admin: unknown,
): Promise<{ dir: string; context: LayoutContext }> {
  const dir = await makeTempDir();
  await put(dir, "locales/en/common.json", common);
  await put(dir, "locales/en/admin.json", admin);
  return { dir, context: contextFor(dir, configFor(MULTI)) };
}

describe("readSourceLayout with several patterns", () => {
  it("merges in config order then document order and records each key's owner", async () => {
    const { context } = await multiProject(
      { zeta: "Z", alpha: "A" },
      { beta: "B", nested: { deep: "D" } },
    );
    const layout = await readSourceLayout(context);
    expect([...layout.merged.resource.entries.keys()]).toEqual([
      "zeta",
      "alpha",
      "beta",
      "nested.deep",
    ]);
    expect([...layout.owner]).toEqual([
      ["zeta", 0],
      ["alpha", 0],
      ["beta", 1],
      ["nested.deep", 1],
    ]);
    expect(layout.patterns.map((pattern) => pattern.label)).toEqual([
      "locales/en/common.json",
      "locales/en/admin.json",
    ]);
  });

  it.each([
    {
      name: "the same key",
      common: { title: "A" },
      admin: { title: "B" },
      message:
        'The source key "title" is defined in both locales/en/common.json and locales/en/admin.json. Each source key must live in exactly one source file.',
    },
    {
      name: "a dotted key against a nested path",
      common: { "a.b": "A" },
      admin: { a: { b: "B" } },
      message:
        'The source key "a.b" is defined in both locales/en/common.json and locales/en/admin.json. Each source key must live in exactly one source file.',
    },
    {
      name: "a leaf against a branch",
      common: { a: "A" },
      admin: { a: { b: "B" } },
      message:
        'The source key "a" in locales/en/common.json is a value, but the key "a.b" in locales/en/admin.json is nested under it. Each source key must live in exactly one source file.',
    },
    {
      name: "a branch against a leaf",
      common: { a: { b: "B" } },
      admin: { a: "A" },
      message:
        'The source key "a" in locales/en/admin.json is a value, but the key "a.b" in locales/en/common.json is nested under it. Each source key must live in exactly one source file.',
    },
    {
      name: "a nested path against a dotted key",
      common: { a: { b: "B" } },
      admin: { "a.b": "A" },
      message:
        'The source key "a.b" is defined in both locales/en/common.json and locales/en/admin.json. Each source key must live in exactly one source file.',
    },
    {
      name: "a dotted excluded leaf against a nested excluded leaf",
      common: { "a.b": null },
      admin: { a: { b: null } },
      message:
        'The source key "a.b" is defined in both locales/en/common.json and locales/en/admin.json. Each source key must live in exactly one source file.',
    },
    {
      name: "an excluded leaf against a branch",
      common: { a: null },
      admin: { a: { b: "B" } },
      message:
        'The source key "a" in locales/en/common.json is a value, but the key "a.b" in locales/en/admin.json is nested under it. Each source key must live in exactly one source file.',
    },
    {
      name: "an excluded leaf against a string",
      common: { count: 3 },
      admin: { count: "three" },
      message:
        'The source key "count" is defined in both locales/en/common.json and locales/en/admin.json. Each source key must live in exactly one source file.',
    },
  ])("refuses $name (E1)", async ({ common, admin, message }) => {
    const { context } = await multiProject(common, admin);
    const error = await sourceError(context);
    expect(error.code).toBe("SOURCE_KEY_CONFLICT");
    expect(error.message).toBe(message);
  });

  it.each([
    {
      name: "a dotted key against a deeper nested path",
      common: { "a.b": "A" },
      admin: { a: { b: { c: "C" } } },
    },
    {
      name: "a deeper nested path against a dotted key",
      common: { a: { b: { c: "C" } } },
      admin: { "a.b": "A" },
    },
    { name: "a shared branch", common: { a: { x: "X" } }, admin: { a: { y: "Y" } } },
    { name: "excluded leaves with the same key", common: { count: 3 }, admin: { count: 4 } },
    {
      name: "a bare key and a plural family elsewhere",
      common: { x: "X" },
      admin: { x_one: "1", x_other: "2" },
    },
    {
      name: "a cardinal and an ordinal family",
      common: { n_one: "1", n_other: "2" },
      admin: { n_ordinal_one: "1st", n_ordinal_other: "nth" },
    },
  ])("accepts $name", async ({ common, admin }) => {
    const { context } = await multiProject(common, admin);
    await expect(readSourceLayout(context)).resolves.toBeDefined();
  });

  it("refuses a plural family split across files (E2)", async () => {
    const { context } = await multiProject(
      { item_one: "one item" },
      { item_other: "many items", item_few: "few" },
    );
    const error = await sourceError(context);
    expect(error.code).toBe("SOURCE_KEY_CONFLICT");
    expect(error.message).toBe(
      'The plural family "item" has forms in both locales/en/common.json and locales/en/admin.json. A plural family must live in one source file.',
    );
  });

  it("refuses a plural family split across a dotted key and a nested path (E2)", async () => {
    const { context } = await multiProject({ "a.b_one": "one" }, { a: { b_other: "many" } });
    const error = await sourceError(context);
    expect(error.code).toBe("SOURCE_KEY_CONFLICT");
    expect(error.message).toContain("A plural family must live in one source file.");
  });

  it("accepts plural families that each live in one file", async () => {
    const { context } = await multiProject(
      { item_one: "one", item_other: "many" },
      { cat_one: "cat", cat_other: "cats" },
    );
    const layout = await readSourceLayout(context);
    expect(layout.owner.get("cat_one")).toBe(1);
  });

  it("treats keys that differ only in case as distinct (E28)", async () => {
    const { context } = await multiProject({ Title: "A" }, { title: "B" });
    const layout = await readSourceLayout(context);
    expect([...layout.merged.resource.entries.keys()]).toEqual(["Title", "title"]);
  });

  it("fails with SOURCE_UNREADABLE naming the missing second file (E6)", async () => {
    const dir = await makeTempDir();
    await put(dir, "locales/en/common.json", { a: "A" });
    const error = await sourceError(contextFor(dir, configFor(MULTI)));
    expect(error.code).toBe("SOURCE_UNREADABLE");
    expect(error.message).toBe("The source locale file was not found at locales/en/admin.json.");
  });

  it("fails with SOURCE_INVALID naming the failing file relative to the project (E27)", async () => {
    const { dir, context } = await multiProject({ a: "A" }, {});
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "locales/en/admin.json"), "{ not json");
    const error = await sourceError(context);
    expect(error.code).toBe("SOURCE_INVALID");
    expect(error.message).toContain(
      "The source locale file at locales/en/admin.json could not be read: ",
    );
  });
});

describe("readSourceLayout with one pattern", () => {
  it("takes the single-pattern path for a one-element array", async () => {
    const dir = await makeTempDir();
    await put(dir, "locales/en.json", { a: "A" });
    const spy = vi.mocked(sourceModule.readSourceResource);
    spy.mockClear();
    await readSourceLayout(contextFor(dir, configFor(["locales/{locale}.json"])));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("delegates to readSourceResource and keeps the absolute-path message", async () => {
    const dir = await makeTempDir();
    await put(dir, "locales/en.json", { a: "A", b: "B" });
    const context = contextFor(dir, configFor("locales/{locale}.json"));
    const spy = vi.mocked(sourceModule.readSourceResource);
    spy.mockClear();
    const layout = await readSourceLayout(context);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(layout.merged).toBe(await spy.mock.results[0]?.value);
    expect([...layout.owner]).toEqual([
      ["a", 0],
      ["b", 0],
    ]);
    const missing = contextFor(await makeTempDir(), configFor("locales/{locale}.json"));
    const error = await sourceError(missing);
    expect(error.message).toBe(
      `The source locale file was not found at ${missing.resolver.pathFor("en")}.`,
    );
  });
});

async function layouts(): Promise<{ dir: string; context: LayoutContext; source: SourceLayout }> {
  const { dir, context } = await multiProject(
    { one: "1", two: "2" },
    { three: "3", four: "4", five: "5" },
  );
  return { dir, context, source: await readSourceLayout(context) };
}

describe("readTargetLayout with several patterns", () => {
  it("orders the merged view by each key's position in its owner file (first holder when the owner lacks it) and reports findings", async () => {
    const { dir, context, source } = await layouts();
    await put(dir, "locales/de/common.json", {
      one: "eins",
      three: "drei-misplaced",
      four: "vier-stray",
      gone: "weg",
    });
    await put(dir, "locales/de/admin.json", { four: "vier", five: "fuenf", one: "eins-stray" });
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect([...layout.merged.entries].map(([key, entry]) => [key, entry.value])).toEqual([
      ["one", "eins"],
      ["three", "drei-misplaced"],
      ["gone", "weg"],
      ["four", "vier"],
      ["five", "fuenf"],
    ]);
    expect(layout.holders.get("four")).toEqual([0, 1]);
    expect(layout.findings.misplaced).toEqual([{ key: "three", ownerIndex: 1, heldBy: [0] }]);
    expect(layout.findings.strayCopies).toEqual([
      { key: "one", ownerIndex: 0, copies: [1] },
      { key: "four", ownerIndex: 1, copies: [0] },
    ]);
    expect(layout.findings.orphans).toEqual([{ key: "gone", heldBy: [0] }]);
    expect(layout.patterns.map((pattern) => pattern.label)).toEqual([
      "locales/de/common.json",
      "locales/de/admin.json",
    ]);
  });

  it("owns generated plural forms through the family and records pattern and existence", async () => {
    const { dir, context } = await multiProject(
      { item_one: "1", item_other: "n", count_one: "1", count_other: "n" },
      { place_ordinal_one: "1st", place_ordinal_other: "nth" },
    );
    const source = await readSourceLayout(context);
    expect(source.ownerOfKey("item_few")).toBe(0);
    expect(source.ownerOfKey("count_zero")).toBe(0);
    expect(source.ownerOfKey("place_ordinal_few")).toBe(1);
    expect(source.ownerOfKey("item_one")).toBe(0);
    expect(source.ownerOfKey("nothing")).toBeUndefined();
    await put(dir, "locales/de/common.json", { item_one: "1", item_few: "f", count_zero: "z" });
    await put(dir, "locales/de/admin.json", {
      item_many: "m",
      item_other: "n",
      place_ordinal_few: "f",
    });
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect(layout.findings.orphans).toEqual([]);
    expect(layout.findings.misplaced).toEqual([
      { key: "item_many", ownerIndex: 0, heldBy: [1] },
      { key: "item_other", ownerIndex: 0, heldBy: [1] },
    ]);
    expect(layout.patterns.map((p) => [p.pattern, p.existed])).toEqual([
      [MULTI[0], true],
      [MULTI[1], true],
    ]);
  });

  it("reports a missing target file as not existing", async () => {
    const { context, source } = await layouts();
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect(layout.patterns.map((p) => p.existed)).toEqual([false, false]);
  });

  it("reads a missing target file as empty for that pattern only", async () => {
    const { dir, context, source } = await layouts();
    await put(dir, "locales/de/admin.json", { three: "drei" });
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect(layout.patterns[0]?.resource.entries.size).toBe(0);
    expect([...layout.merged.entries.keys()]).toEqual(["three"]);
    expect(layout.findings.misplaced).toEqual([]);
  });

  it("returns an empty merged view when no target file exists", async () => {
    const { context, source } = await layouts();
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect(layout.merged.entries.size).toBe(0);
    expect(layout.merged.locale).toBe("de");
  });

  it("names the failing file in a target read error (E27)", async () => {
    const { dir, context, source } = await layouts();
    const { writeFile } = await import("node:fs/promises");
    await put(dir, "locales/de/common.json", { one: "eins" });
    await writeFile(join(dir, "locales/de/admin.json"), "{ not json");
    await expect(readTargetLayout({ ...context, source, locale: "de" })).rejects.toThrow(
      /^The de locale file at locales\/de\/admin\.json could not be read: /,
    );
  });
});

describe("readTargetLayout with one pattern", () => {
  it("reads through readTargetFile with the absolute path as label and finds orphans", async () => {
    const dir = await makeTempDir();
    await put(dir, "locales/en.json", { a: "A" });
    await put(dir, "locales/de.json", { a: "a", stale: "x" });
    const context = contextFor(dir, configFor("locales/{locale}.json"));
    const source = await readSourceLayout(context);
    const spy = vi.mocked(targetModule.readTargetFile);
    spy.mockClear();
    const layout = await readTargetLayout({ ...context, source, locale: "de" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0].label).toBe(context.resolver.pathFor("de"));
    const read = await spy.mock.results[0]?.value;
    expect(layout.merged).toBe(read?.resource);
    expect(layout.patterns[0]?.existed).toBe(true);
    const missing = await readTargetLayout({ ...context, source, locale: "fr" });
    expect(missing.patterns[0]?.existed).toBe(false);
    expect(layout.findings).toEqual({
      misplaced: [],
      strayCopies: [],
      orphans: [{ key: "stale", heldBy: [0] }],
    });
  });
});

describe("determinism", () => {
  it("gives the same merged order whatever order the files finish reading in", async () => {
    const { dir } = await multiProject({ a: "A", b: "B" }, { c: "C", d: "D" });
    await put(dir, "locales/de/common.json", { b: "b", a: "a" });
    await put(dir, "locales/de/admin.json", { d: "d", c: "c" });
    const real = createI18nextJsonAdapter();
    const delayed = (delays: Record<string, number>): FormatAdapter => ({
      ...real,
      read: async (path, locale) => {
        const name = path.endsWith("common.json") ? "common" : "admin";
        await new Promise((done) => setTimeout(done, delays[name] ?? 0));
        return real.read(path, locale);
      },
    });
    const run = async (delays: Record<string, number>): Promise<string> => {
      const context = contextFor(dir, configFor(MULTI), delayed(delays));
      const source = await readSourceLayout(context);
      const target = await readTargetLayout({ ...context, source, locale: "de" });
      return JSON.stringify([
        [...source.merged.resource.entries.keys()],
        [...target.merged.entries.keys()],
      ]);
    };
    const first = await run({ common: 20, admin: 0 });
    const second = await run({ common: 0, admin: 20 });
    expect(first).toBe(second);
    expect(first).toBe(
      JSON.stringify([
        ["a", "b", "c", "d"],
        ["b", "a", "d", "c"],
      ]),
    );
  });
});
