import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createAnthropicProvider,
  ProviderError,
  type TranslateResult,
  type TranslationProvider,
} from "@verbatra/ai-providers";
import type { LocaleResource, PlaceholderIntegrityResult } from "@verbatra/core";
import {
  createAndroidXmlAdapter,
  createDefaultRegistry,
  createGettextAdapter,
  createNextIntlJsonAdapter,
  type FormatAdapter,
} from "@verbatra/format-adapters";
import { describe, expect, it } from "vitest";
import { defaultFs } from "../fs.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import type { ProgressEvent } from "../progress/types.js";
import {
  makeIntegrityProvider,
  makeStubProvider,
  makeTempDir,
  readJsonFile,
  readTextFile,
  writeJsonFile,
} from "../test-support.js";
import { createBudgetTracker, projectBatchTokens, toBudgetSummary } from "./budget.js";
import { payloadContextOf } from "./estimate.js";
import { type LocaleRunParams, runLocale } from "./locale-run.js";

function anthropicStubProvider(
  translations: ReadonlyArray<{ key: string; value: string }>,
): TranslationProvider {
  return createAnthropicProvider(
    { model: "claude-sonnet-4-5", maxTokens: 1024 },
    {
      client: {
        messages: {
          create: () =>
            Promise.resolve({
              content: [{ type: "text", text: JSON.stringify({ translations }) }],
            }),
        },
      },
    },
  );
}

function i18nextAdapter(): FormatAdapter {
  const resolution = createDefaultRegistry().resolve("", { format: "i18next-json" });
  if (resolution.status !== "resolved") {
    throw new Error("i18next adapter did not resolve");
  }
  return resolution.adapter;
}

const adapter = i18nextAdapter();

async function setup(
  source: Record<string, unknown>,
  target?: Record<string, unknown>,
): Promise<{ dir: string; sourceResource: LocaleResource }> {
  const dir = await makeTempDir();
  await mkdir(join(dir, "locales"));
  await writeJsonFile(join(dir, "locales", "en.json"), source);
  if (target !== undefined) {
    await writeJsonFile(join(dir, "locales", "de.json"), target);
  }
  const sourceResource = (await adapter.read(join(dir, "locales", "en.json"), "en")).resource;
  return { dir, sourceResource };
}

async function setupWithAdapter(
  targetAdapter: FormatAdapter,
  source: Record<string, unknown>,
): Promise<{ dir: string; sourceResource: LocaleResource }> {
  const dir = await makeTempDir();
  await mkdir(join(dir, "locales"));
  await writeJsonFile(join(dir, "locales", "en.json"), source);
  const sourceResource = (await targetAdapter.read(join(dir, "locales", "en.json"), "en")).resource;
  return { dir, sourceResource };
}

function makeParams(
  base: { source: LocaleResource; cwd: string },
  overrides: Partial<LocaleRunParams> = {},
): LocaleRunParams {
  return {
    source: base.source,
    sourceInvalidIcuKeys: [],
    baseline: new Map(),
    adapter,
    mode: { kind: "translate", provider: makeStubProvider().provider, providerKind: "llm" },
    maxLength: undefined,
    cwd: base.cwd,
    resolver: createLocalePathResolver(base.cwd, {
      sourceLocale: "en",
      targetLocales: ["de"],
      format: "i18next-json",
      files: { pattern: "locales/{locale}.json" },
    }),
    sourceLocale: "en",
    targetLocale: "de",
    format: "i18next-json",
    glossary: undefined,
    tone: undefined,
    prune: false,
    generatePlurals: false,
    maxBatchSize: 50,
    fs: defaultFs,
    budget: createBudgetTracker(undefined, "warn"),
    ...overrides,
  };
}

function targetPath(dir: string, locale: string): string {
  return join(dir, "locales", `${locale}.json`);
}

describe("runLocale: lock entries of keys the source file lacks", () => {
  const STRAY_HASH = "1111111111111111";

  async function lockEntriesFor(
    ownerOfKey: (key: string) => number | undefined,
  ): Promise<Record<string, string>> {
    const { dir, sourceResource } = await setup({ a: "A" }, { a: "da", x: "ex" });
    const resource = (await adapter.read(targetPath(dir, "de"), "de")).resource;
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        baseline: new Map([["x", STRAY_HASH]]),
        file: {
          path: targetPath(dir, "de"),
          sourcePath: join(dir, "locales", "en.json"),
          label: "locales/de.json",
          existed: true,
          resource,
          layout: { index: 0, ownerOfKey },
        },
      },
    );
    return (await runLocale(params)).lockEntries;
  }

  it("carries the entry of a key no pattern owns", async () => {
    expect(await lockEntriesFor(() => undefined)).toHaveProperty("x", STRAY_HASH);
  });

  it("carries the entry of a key this pattern owns", async () => {
    expect(await lockEntriesFor(() => 0)).toHaveProperty("x", STRAY_HASH);
  });

  it("leaves the entry of a key another pattern owns to that pattern", async () => {
    expect(await lockEntriesFor(() => 1)).not.toHaveProperty("x");
  });
});

describe("runLocale: dry-run", () => {
  it("reports what would be translated and writes nothing, with no lock entries", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" }, { a: "da" });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "plan", providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["b"]);
    expect(summary.unchanged).toEqual(["a"]);
    expect(lockEntries).toEqual({});
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de).toEqual({ a: "da" });
  });

  it("reports the plural forms generation would send, which are provider calls of their own", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await writeJsonFile(targetPath(dir, "pl"), {
      items_one: "[pl] item",
      items_other: "[pl] items",
    });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "plan", providerKind: "llm" }, targetLocale: "pl", generatePlurals: true },
    );

    const { summary } = await runLocale(params);

    expect(summary.translated).toEqual([]);
    expect(summary.generated).toEqual(["items_few", "items_many"]);
  });

  it("reports no generation for a machine-translation provider, which never generates", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "plan", providerKind: "machine-translation" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.generated).toEqual([]);
  });

  it("reports no generation for a form the target already carries at the current hash", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await writeJsonFile(targetPath(dir, "pl"), {
      items_one: "[pl] item",
      items_other: "[pl] items",
    });
    const live = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: makeStubProvider().provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );
    const { lockEntries } = await runLocale(live);

    const dry = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "plan", providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
        baseline: new Map(Object.entries(lockEntries)),
      },
    );

    expect((await runLocale(dry)).summary.generated).toEqual([]);
  });

  it("drops the source-side plural warning once it reports the forms it would generate", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await writeJsonFile(targetPath(dir, "pl"), {
      items_one: "[pl] item",
      items_other: "[pl] items",
    });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "plan", providerKind: "llm" }, targetLocale: "pl", generatePlurals: true },
    );

    const { summary } = await runLocale(params);

    expect(summary.notices).toEqual([]);
  });
});

describe("runLocale: translate and write", () => {
  it("translates the missing keys, writes the file, and locks every written key", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect([...summary.translated].sort()).toEqual(["a", "b"]);
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de).toEqual({ a: "[de] A", b: "[de] B" });
    expect(Object.keys(lockEntries).sort()).toEqual(["a", "b"]);
  });
});

describe("runLocale: new-key append order", () => {
  it("appends new keys after the target's existing keys in source-document order, not alphabetically", async () => {
    const { dir, sourceResource } = await setup(
      { zebra: "Z", alpha: "A", mango: "M" },
      { mango: "[de] M" },
    );
    expect([...sourceResource.entries.keys()]).toEqual(["zebra", "alpha", "mango"]);
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    await runLocale(params);

    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(Object.keys(de)).toEqual(["mango", "zebra", "alpha"]);
    expect(de.mango).toBe("[de] M");
  });
});

describe("runLocale: withholding", () => {
  it("reports a thrown provider call under providerFailures, not integrityMismatches", async () => {
    const { dir, sourceResource } = await setup({ a: "A" });
    const throwing = makeStubProvider({ throwForLocales: new Set(["de"]) });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: throwing.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual([]);
    expect(summary.providerFailures).toEqual(["a"]);
    expect(summary.integrityMismatches).toEqual([]);
    expect(summary.notices.map((n) => n.code)).toContain("SUB_BATCH_FAILED");
    expect(lockEntries).toEqual({});
  });

  it("carries a thrown ProviderError's secret-free code and message onto the notice", async () => {
    const { dir, sourceResource } = await setup({ a: "A" });
    const error = new ProviderError(
      "MISSING_API_KEY",
      "The ANTHROPIC_API_KEY variable is not set.",
    );
    const throwing = makeStubProvider({ throwForLocales: new Set(["de"]), error });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: throwing.provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect(summary.providerFailures).toEqual(["a"]);
    const notice = summary.notices.find((n) => n.code === "SUB_BATCH_FAILED");
    expect(notice?.message).toContain("MISSING_API_KEY");
    expect(notice?.message).toContain("The ANTHROPIC_API_KEY variable is not set.");
  });

  it("never leaks a raw non-ProviderError message onto the notice", async () => {
    const { dir, sourceResource } = await setup({ a: "A" });
    const error = Object.assign(new Error("secret request body leaked here"), {
      code: "PROVIDER_ERROR",
    });
    const throwing = makeStubProvider({ throwForLocales: new Set(["de"]), error });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: throwing.provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect(summary.providerFailures).toEqual(["a"]);
    const noticeText = summary.notices.map((n) => n.message).join(" ");
    expect(noticeText).not.toContain("secret request body leaked here");
    expect(noticeText).toContain("PROVIDER_CALL_FAILED");
  });

  it("withholds a key still missing from the response under providerFailures, not integrityMismatches", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" });
    const stub = makeStubProvider({ missingValues: new Set(["a"]) });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["b"]);
    expect(summary.providerFailures).toEqual(["a"]);
    expect(summary.integrityMismatches).toEqual([]);
    expect(lockEntries.a).toBeUndefined();
    expect(lockEntries.b).toBeDefined();
  });

  it("carries the prior baseline hash for a key still missing from the response (withheld-carry)", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" }, { a: "[de] old", b: "[de] B" });
    const stub = makeStubProvider({ missingValues: new Set(["a"]) });
    const baseline = new Map([
      ["a", "stale-hash"],
      ["b", "matches-but-unused"],
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" }, baseline },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.providerFailures).toEqual(["a"]);
    expect(lockEntries.a).toBe("stale-hash");
  });

  it("withholds a key whose translation fails the integrity check", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" });
    const stub = makeStubProvider({ failIntegrity: new Set(["a"]) });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["b"]);
    expect(summary.integrityMismatches).toEqual(["a"]);
    expect(lockEntries.a).toBeUndefined();
    expect(lockEntries.b).toBeDefined();
  });

  it("carries the prior baseline hash for a withheld changed key (withheld-carry)", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" }, { a: "[de] old", b: "[de] B" });
    const stub = makeStubProvider({ failIntegrity: new Set(["a"]) });
    const baseline = new Map([
      ["a", "stale-hash"],
      ["b", "matches-but-unused"],
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" }, baseline },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["a"]);
    expect(lockEntries.a).toBe("stale-hash");
  });

  it("withholds a degenerate provider value, keeps the prior good value on disk, and carries its lock hash", async () => {
    const { dir, sourceResource } = await setup(
      { greeting: "Something went wrong here", farewell: "See you soon everyone" },
      { greeting: "[de] known good greeting" },
    );
    const degenerate = `//* ${"error: ".repeat(24)}[]`;
    const provider = makeIntegrityProvider((value, key) =>
      key === "greeting" ? degenerate : `[de] ${value}`,
    );
    const baseline = new Map([["greeting", "stale-hash"]]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" }, baseline },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["greeting"]);
    expect(summary.translated).toEqual(["farewell"]);
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de.greeting).toBe("[de] known good greeting");
    expect(lockEntries.greeting).toBe("stale-hash");
  });
});

describe("runLocale: reordered placeholders", () => {
  it("accepts and writes a translation that reorders the same placeholder multiset", async () => {
    const { dir, sourceResource } = await setup({ pair: "{{a}} {{b}}" });
    const provider = makeIntegrityProvider((value) =>
      value.replace("{{a}} {{b}}", "{{b}} und {{a}}"),
    );
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["pair"]);
    expect(summary.integrityMismatches).toEqual([]);
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de.pair).toBe("{{b}} und {{a}}");
    expect(lockEntries.pair).toBeDefined();
  });
});

describe("runLocale: invalid-ICU source keys", () => {
  it("skips invalid-ICU candidate keys, reports them, and never locks them", async () => {
    const { dir, sourceResource } = await setup({ a: "A", b: "B" });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        sourceInvalidIcuKeys: ["a"],
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.invalidIcuSource).toEqual(["a"]);
    expect(summary.translated).toEqual(["b"]);
    expect(stub.calls.flatMap((c) => c.request.entries.map((e) => e.key))).toEqual(["b"]);
    expect(lockEntries.a).toBeUndefined();
    expect(lockEntries.b).toBeDefined();
  });
});

describe("runLocale: pruning and orphans", () => {
  it("prunes an orphaned key from the file and the lock when prune is on", async () => {
    const { dir, sourceResource } = await setup({ a: "A" }, { a: "da", orphan: "x" });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" }, prune: true },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.orphaned).toEqual(["orphan"]);
    expect(summary.pruned).toEqual(["orphan"]);
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de.orphan).toBeUndefined();
    expect(lockEntries.orphan).toBeUndefined();
  });

  it("keeps an orphaned key when prune is off and never gives it a lock entry", async () => {
    const { dir, sourceResource } = await setup({ a: "A" }, { a: "da", orphan: "x" });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.orphaned).toEqual(["orphan"]);
    expect(summary.pruned).toEqual([]);
    const de = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(de.orphan).toBe("x");
    expect(lockEntries.orphan).toBeUndefined();
  });

  it("keeps a target-only gettext plural index (a target needing more plural forms than the source declares) when prune is off (default)", async () => {
    const gettext = createGettextAdapter();
    const dir = await makeTempDir();
    await mkdir(join(dir, "locales"));
    const enPo = [
      'msgid ""',
      'msgstr ""',
      '"Content-Type: text/plain; charset=UTF-8\\n"',
      '"Plural-Forms: nplurals=2; plural=(n != 1);\\n"',
      "",
      'msgid "one item"',
      'msgid_plural "%d items"',
      'msgstr[0] "one item"',
      'msgstr[1] "%d items"',
      "",
      'msgid "Hello"',
      'msgstr "Hello"',
      "",
    ].join("\n");
    const plPo = [
      'msgid ""',
      'msgstr ""',
      '"Content-Type: text/plain; charset=UTF-8\\n"',
      '"Plural-Forms: nplurals=3; plural=(n==1 ? 0 : n%10>=2 && n%10<=4 && ' +
        '(n%100<10 || n%100>=20) ? 1 : 2);\\n"',
      "",
      'msgid "one item"',
      'msgid_plural "%d items"',
      'msgstr[0] "jeden element"',
      'msgstr[1] "kilka elementow"',
      'msgstr[2] "wiele elementow"',
      "",
    ].join("\n");
    await writeFile(join(dir, "locales", "en.po"), enPo, "utf8");
    await writeFile(join(dir, "locales", "pl.po"), plPo, "utf8");
    const sourceResource = (await gettext.read(join(dir, "locales", "en.po"), "en")).resource;
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        adapter: gettext,
        format: "gettext-po",
        targetLocale: "pl",
        resolver: createLocalePathResolver(dir, {
          sourceLocale: "en",
          targetLocales: ["pl"],
          format: "gettext-po",
          files: { pattern: "locales/{locale}.po" },
        }),
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["Hello"]);
    expect(summary.orphaned).toEqual(["one item[2]"]);
    expect(summary.pruned).toEqual([]);
    expect(lockEntries["one item[2]"]).toBeUndefined();
    const written = await readTextFile(join(dir, "locales", "pl.po"));
    expect(written).toContain('msgstr[2] "wiele elementow"');
    const rewritten = await gettext.read(join(dir, "locales", "pl.po"), "pl");
    expect(rewritten.resource.entries.get("one item[2]")?.value).toBe("wiele elementow");
  });

  it("keeps a target-only android-xml plural quantity (a target needing more plural forms than the source declares) when prune is off (default)", async () => {
    const androidXml = createAndroidXmlAdapter();
    const dir = await makeTempDir();
    await mkdir(join(dir, "locales"));
    const enXml =
      '<?xml version="1.0" encoding="utf-8"?>\n' +
      "<resources>\n" +
      '  <plurals name="count">\n' +
      '    <item quantity="one">%d song</item>\n' +
      '    <item quantity="other">%d songs</item>\n' +
      "  </plurals>\n" +
      '  <string name="hello">Hello</string>\n' +
      "</resources>\n";
    const plXml =
      '<?xml version="1.0" encoding="utf-8"?>\n' +
      "<resources>\n" +
      '  <plurals name="count">\n' +
      '    <item quantity="one">1 utwor</item>\n' +
      '    <item quantity="few">kilka utworow</item>\n' +
      '    <item quantity="other">wiele utworow</item>\n' +
      "  </plurals>\n" +
      "</resources>\n";
    await writeFile(join(dir, "locales", "en.xml"), enXml, "utf8");
    await writeFile(join(dir, "locales", "pl.xml"), plXml, "utf8");
    const sourceResource = (await androidXml.read(join(dir, "locales", "en.xml"), "en")).resource;
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        adapter: androidXml,
        format: "android-xml",
        targetLocale: "pl",
        resolver: createLocalePathResolver(dir, {
          sourceLocale: "en",
          targetLocales: ["pl"],
          format: "android-xml",
          files: { pattern: "locales/{locale}.xml" },
        }),
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["hello"]);
    expect(summary.orphaned).toEqual(["count[few]"]);
    expect(summary.pruned).toEqual([]);
    expect(lockEntries["count[few]"]).toBeUndefined();
    const written = await readTextFile(join(dir, "locales", "pl.xml"));
    expect(written).toContain('quantity="few"');
    const rewritten = await androidXml.read(join(dir, "locales", "pl.xml"), "pl");
    expect(rewritten.resource.entries.get("count[few]")?.value).toBe("kilka utworow");
  });
});

describe("runLocale: plural generation", () => {
  it("decides generation from the configured provider kind, not from the injected provider object", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider({ kind: "machine-translation" });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.generated).toEqual(["items_few", "items_many"]);
  });

  it("skips generation when the configured provider kind cannot generate, whatever the object reports", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider({ kind: "llm" });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "machine-translation" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.generated).toEqual([]);
    const sentKeys = stub.calls.flatMap(({ request }) => request.entries.map((entry) => entry.key));
    expect(sentKeys).not.toContain("items_few");
    expect(sentKeys).not.toContain("items_many");
  });

  it("synthesizes the missing CLDR plural forms a richer target needs and locks them", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.generated).toEqual(["items_few", "items_many"]);
    const pl = (await readJsonFile(targetPath(dir, "pl"))) as Record<string, string>;
    expect(pl.items_few).toBeDefined();
    expect(pl.items_many).toBeDefined();
    expect(lockEntries.items_few).toBeDefined();
    expect(lockEntries.items_many).toBeDefined();
  });

  it("keeps an orphaned generated-plural-shaped target key out of orphaned and pruned", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await writeJsonFile(targetPath(dir, "pl"), { items_few: "x", orphan: "y" });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.orphaned).toEqual(["orphan"]);
    expect(summary.pruned).toEqual([]);
    expect(lockEntries.orphan).toBeUndefined();
    const pl = (await readJsonFile(targetPath(dir, "pl"))) as Record<string, string>;
    expect(pl.items_few).toBe("x");
    expect(lockEntries.items_few).toBeUndefined();
  });

  it("carries the prior baseline lock hash for a previously generated plural key not regenerated", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider();
    const firstParams = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );
    const first = await runLocale(firstParams);
    expect(first.summary.generated).toEqual(["items_few", "items_many"]);

    const baseline = new Map(Object.entries(first.lockEntries));
    const secondParams = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
        baseline,
      },
    );
    const second = await runLocale(secondParams);

    expect(second.summary.generated).toEqual([]);
    expect(second.lockEntries.items_few).toBe(first.lockEntries.items_few);
    expect(second.lockEntries.items_many).toBe(first.lockEntries.items_many);
  });

  it("carries the prior baseline lock hash for a generated plural key when generation is off", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await writeJsonFile(targetPath(dir, "pl"), {
      items_one: "{{count}} przedmiot",
      items_other: "{{count}} przedmiotow",
      items_few: "{{count}} przedmioty",
      items_many: "{{count}} przedmiotow",
    });
    const stub = makeStubProvider();
    const baseline = new Map([
      ["items_few", "generated-few-hash"],
      ["items_many", "generated-many-hash"],
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: false,
        baseline,
      },
    );

    const { lockEntries } = await runLocale(params);

    expect(lockEntries.items_few).toBe("generated-few-hash");
    expect(lockEntries.items_many).toBe("generated-many-hash");
  });

  it("drops the baseline hash of a source-less key the user deleted from the target file", async () => {
    const { dir, sourceResource } = await setup({ a: "A" }, { a: "da" });
    const stub = makeStubProvider();
    const baseline = new Map([["deleted_few", "generated-few-hash"]]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" }, baseline },
    );

    const { lockEntries } = await runLocale(params);

    expect(lockEntries.deleted_few).toBeUndefined();
  });

  it("re-emits the incomplete warning when generation cannot complete the plural set", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider({ failIntegrity: new Set(["items_many"]) });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        targetLocale: "pl",
        generatePlurals: true,
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.generated).toEqual(["items_few"]);
    expect(summary.integrityMismatches).toContain("items_many");
    expect(summary.notices.map((n) => n.code)).toContain("PLURAL_CATEGORIES_INCOMPLETE");
  });

  it("emits no plural warning for a non-i18next format when generation is on", async () => {
    const { dir, sourceResource } = await setup({
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        format: "vue-i18n-json",
        generatePlurals: true,
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.notices.map((n) => n.code)).not.toContain("PLURAL_CATEGORIES_INCOMPLETE");
  });
});

describe("runLocale: ICU branch-aware comparePlaceholders wiring (real ai-providers call site)", () => {
  const nextIntl = createNextIntlJsonAdapter();

  it("flags a placeholder invented in a single target branch as an integrity mismatch, not accepted", async () => {
    const { dir, sourceResource } = await setupWithAdapter(nextIntl, {
      items: "{count, plural, one {# item} other {# items}}",
    });
    const provider = anthropicStubProvider([
      { key: "items", value: "{count, plural, one {# item} other {# items by {author}}}" },
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider, providerKind: "llm" },
        adapter: nextIntl,
        format: "next-intl-json",
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual([]);
    expect(summary.integrityMismatches).toEqual(["items"]);
    expect(lockEntries.items).toBeUndefined();
  });

  it("still flags a placeholder dropped from a single target branch as an integrity mismatch", async () => {
    const { dir, sourceResource } = await setupWithAdapter(nextIntl, {
      items: "{count, plural, one {# by {author}} other {# by {author}}}",
    });
    const provider = anthropicStubProvider([
      { key: "items", value: "{count, plural, one {# by {author}} other {#}}" },
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider, providerKind: "llm" },
        adapter: nextIntl,
        format: "next-intl-json",
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["items"]);
  });

  it("accepts a correct translation that keeps a source-only-partial placeholder in its matching branch", async () => {
    const { dir, sourceResource } = await setupWithAdapter(nextIntl, {
      msg: "{count, plural, one {One msg from {sender}} other {# messages}}",
    });
    const provider = anthropicStubProvider([
      {
        key: "msg",
        value: "{count, plural, one {Eine Nachricht von {sender}} other {# Nachrichten}}",
      },
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider, providerKind: "llm" },
        adapter: nextIntl,
        format: "next-intl-json",
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual(["msg"]);
    expect(summary.integrityMismatches).toEqual([]);
    expect(lockEntries.msg).toBeDefined();
    const de = (await readJsonFile(join(dir, "locales", "de.json"))) as Record<string, string>;
    expect(de.msg).toBe("{count, plural, one {Eine Nachricht von {sender}} other {# Nachrichten}}");
  });
});

describe("runLocale: gateCandidateValue's validateMessage delta", () => {
  const nextIntl = createNextIntlJsonAdapter();

  it("withholds a candidate that passes placeholder comparison but fails ICU syntax validation", async () => {
    const { dir, sourceResource } = await setupWithAdapter(nextIntl, { greeting: "Hello world" });
    const provider = anthropicStubProvider([{ key: "greeting", value: "Hallo {name" }]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider, providerKind: "llm" },
        adapter: nextIntl,
        format: "next-intl-json",
      },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toEqual([]);
    expect(summary.integrityMismatches).toEqual(["greeting"]);
    expect(lockEntries.greeting).toBeUndefined();
  });

  it("keeps the placeholder dimension unchanged: a well-formed ICU candidate is still accepted or withheld purely on its placeholders", async () => {
    const { dir, sourceResource } = await setupWithAdapter(nextIntl, {
      dropped: "{count, plural, one {# by {author}} other {# by {author}}}",
      matching: "{count, plural, one {One} other {# items}}",
    });
    const provider = anthropicStubProvider([
      { key: "dropped", value: "{count, plural, one {# by {author}} other {#}}" },
      { key: "matching", value: "{count, plural, one {Eins} other {# Elemente}}" },
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider, providerKind: "llm" },
        adapter: nextIntl,
        format: "next-intl-json",
      },
    );

    const { summary } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["dropped"]);
    expect(summary.translated).toEqual(["matching"]);
  });

  it("keeps the non-ICU placeholder dimension unchanged: validateMessage is unconditionally true and never withholds", async () => {
    const { dir, sourceResource } = await setup({ a: "Hello {{name}}" });
    const stub = makeStubProvider({ failIntegrity: new Set(["a"]) });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["a"]);
  });
});

describe("runLocale: needsReview (real ai-providers reviewFlags call site)", () => {
  it("folds reviewFlags into needsReview, sorted by key", async () => {
    const { dir, sourceResource } = await setup({ b: "Hello there", a: "Good day" });
    const provider = anthropicStubProvider([
      { key: "b", value: "Hello there" },
      { key: "a", value: "Good day" },
    ]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect([...summary.translated].sort()).toEqual(["a", "b"]);
    expect(summary.needsReview).toEqual([
      { key: "a", reasons: ["EQUALS_SOURCE"] },
      { key: "b", reasons: ["EQUALS_SOURCE"] },
    ]);
  });

  it("never reports a key withheld by the integrity check, even if it also carried a review flag", async () => {
    const { dir, sourceResource } = await setup({
      long: "This is a fairly long source with {{ph}} inside",
    });
    const provider = anthropicStubProvider([{ key: "long", value: "hi" }]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect(summary.integrityMismatches).toEqual(["long"]);
    expect(summary.translated).toEqual([]);
    expect(summary.needsReview).toEqual([]);
  });

  it("reports an empty needsReview when the provider flags nothing", async () => {
    const { dir, sourceResource } = await setup({ a: "Hi there" });
    const provider = anthropicStubProvider([{ key: "a", value: "Hallo dort" }]);
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" } },
    );

    const { summary } = await runLocale(params);

    expect(summary.translated).toEqual(["a"]);
    expect(summary.needsReview).toEqual([]);
  });

  it("merges reviewFlags across multiple sub-batches, each with its own TranslateResult", async () => {
    const { dir, sourceResource } = await setup({ b: "Hello there", a: "Good day" });
    const provider: TranslationProvider = {
      id: "stub",
      kind: "llm",
      supportsGlossary: false,
      translateBatch: async (request) => {
        const values = new Map<string, string>();
        const integrity = new Map<string, PlaceholderIntegrityResult>();
        const reviewFlags = new Map<
          string,
          { status: "review"; reasons: readonly ["EQUALS_SOURCE"] }
        >();
        for (const entry of request.entries) {
          values.set(entry.key, entry.value);
          integrity.set(entry.key, { matches: true, missing: [], extra: [], reordered: false });
          reviewFlags.set(entry.key, { status: "review", reasons: ["EQUALS_SOURCE"] });
        }
        return { values, integrity, reviewFlags };
      },
    };
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider, providerKind: "llm" }, maxBatchSize: 1 },
    );

    const { summary } = await runLocale(params);

    expect(summary.needsReview).toEqual([
      { key: "a", reasons: ["EQUALS_SOURCE"] },
      { key: "b", reasons: ["EQUALS_SOURCE"] },
    ]);
  });
});

describe("runLocale: lock entries for prototype-shaped keys", () => {
  it("records a lock entry for a top-level key named __proto__", async () => {
    const { dir, sourceResource } = await setup(
      Object.fromEntries([
        ["__proto__", "A"],
        ["b", "B"],
      ]),
    );
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      { mode: { kind: "translate", provider: stub.provider, providerKind: "llm" } },
    );

    const { summary, lockEntries } = await runLocale(params);

    expect(summary.translated).toContain("__proto__");
    expect(Object.keys(lockEntries).sort()).toEqual(["__proto__", "b"]);
    expect(Object.getPrototypeOf(lockEntries)).toBe(Object.prototype);
  });

  it("carries a __proto__ baseline forward for a source-less target key", async () => {
    const { dir, sourceResource } = await setup({ a: "A" }, { a: "da" });
    await writeJsonFile(
      targetPath(dir, "de"),
      Object.fromEntries([
        ["a", "da"],
        ["__proto__", "kept"],
      ]),
    );
    const stub = makeStubProvider();
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        baseline: new Map([["__proto__", "prior-hash"]]),
      },
    );

    const { lockEntries } = await runLocale(params);

    expect(Object.keys(lockEntries).sort()).toEqual(["__proto__", "a"]);
  });
});

describe("runLocale: the token budget is a pre-call reservation, not a post-hoc count", () => {
  const twelveKeys = Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => {
      const suffix = String(index).padStart(2, "0");
      return [`k${suffix}`, `v${suffix}`];
    }),
  );

  it("issues no sub-batch whose projected cost would cross the ceiling", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 90, outputTokens: 60 } });
    const budget = createBudgetTracker(1170, "stop");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(3);
    expect(budget.tokensUsed).toBe(450);
    expect(
      projectBatchTokens(
        [...sourceResource.entries.values()].slice(6, 8),
        payloadContextOf(params),
      ),
    ).toBeGreaterThan(1170 - 450);
    expect(result.summary.translated).toEqual(["k00", "k01", "k02", "k03", "k04", "k05"]);
    expect(result.summary.budgetWithheld).toEqual(["k06", "k07", "k08", "k09", "k10", "k11"]);
  });

  it("writes and locks only the keys it actually paid for, never a withheld one", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 90, outputTokens: 60 } });
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget: createBudgetTracker(1170, "stop"),
      },
    );

    const result = await runLocale(params);

    const written = (await readJsonFile(targetPath(dir, "de"))) as Record<string, string>;
    expect(Object.keys(written)).toEqual(["k00", "k01", "k02", "k03", "k04", "k05"]);
    expect(Object.keys(result.lockEntries)).toEqual(["k00", "k01", "k02", "k03", "k04", "k05"]);
    for (const key of result.summary.budgetWithheld) {
      expect(written[key]).toBeUndefined();
      expect(result.lockEntries[key]).toBeUndefined();
    }
  });

  it("stops after one call when reported usage overruns its projection, leaving only that residual", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 4_000, outputTokens: 1_000 } });
    const budget = createBudgetTracker(900, "stop");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(1);
    expect(budget.tokensUsed).toBe(5_000);
    expect(result.summary.translated).toEqual(["k00", "k01"]);
    expect(result.summary.budgetWithheld).toHaveLength(10);
  });

  it("frees an over-estimate back to the run, so a cheap provider gets every batch", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 6, outputTokens: 4 } });
    const budget = createBudgetTracker(1000, "stop");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(6);
    expect(budget.tokensUsed).toBe(60);
    expect(result.summary.budgetWithheld).toEqual([]);
  });

  it("counts a projection for a provider that reports no usage, so the ceiling still bites", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ kind: "machine-translation" });
    const budget = createBudgetTracker(1_750, "stop");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "machine-translation" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(2);
    expect(budget.tokensUsed).toBe(1_730);
    expect(budget.usageSeen).toBe(false);
    expect(result.summary.translated).toEqual(["k00", "k01", "k02", "k03"]);
    expect(result.summary.budgetWithheld).toHaveLength(8);
  });

  it("withholds nothing under the warn default, however far past the ceiling the run goes", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 90, outputTokens: 60 } });
    const budget = createBudgetTracker(1, "warn");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(6);
    expect(result.summary.budgetWithheld).toEqual([]);
    expect(budget.exceeded).toBe(true);
  });

  it("projects nothing and calls nothing extra when no ceiling is configured", async () => {
    const { dir, sourceResource } = await setup(twelveKeys);
    const stub = makeStubProvider({ usage: { inputTokens: 90, outputTokens: 60 } });
    const budget = createBudgetTracker(undefined, "warn");
    const params = makeParams(
      { source: sourceResource, cwd: dir },
      {
        mode: { kind: "translate", provider: stub.provider, providerKind: "llm" },
        maxBatchSize: 2,
        budget,
      },
    );

    const result = await runLocale(params);

    expect(stub.calls).toHaveLength(6);
    expect(budget.tokensUsed).toBe(900);
    expect(result.summary.budgetWithheld).toEqual([]);
  });
});

describe("runLocale: a truncation split reserves every half it sends", () => {
  const fourKeys = Object.fromEntries(
    Array.from({ length: 4 }, (_, index) => {
      const suffix = String(index).padStart(2, "0");
      return [`k${suffix}`, `v${suffix}`];
    }),
  );

  function splittingProvider(
    usageFor: (call: number) => { inputTokens: number; outputTokens: number },
  ): { provider: TranslationProvider; calls: { keys: readonly string[] }[] } {
    const calls: { keys: readonly string[] }[] = [];
    const provider: TranslationProvider = {
      id: "splitter",
      kind: "llm",
      supportsGlossary: true,
      translateBatch: (request): Promise<TranslateResult> => {
        calls.push({ keys: request.entries.map((entry) => entry.key) });
        if (calls.length === 1) {
          return Promise.reject(new ProviderError("OUTPUT_TRUNCATED", "output was cut off"));
        }
        const values = new Map<string, string>();
        const integrity = new Map<string, PlaceholderIntegrityResult>();
        for (const entry of request.entries) {
          values.set(entry.key, `[${request.targetLocale}] ${entry.value}`);
          integrity.set(entry.key, { matches: true, missing: [], extra: [], reordered: false });
        }
        return Promise.resolve({ values, integrity, usage: usageFor(calls.length) });
      },
    };
    return { provider, calls };
  }

  it("charges each half its own projection and keeps the truncated parent's, never refunding it", async () => {
    const { dir, sourceResource } = await setup(fourKeys);
    const splitter = splittingProvider(() => ({ inputTokens: 5, outputTokens: 5 }));
    const budget = createBudgetTracker(100_000, "stop");

    await runLocale(
      makeParams(
        { source: sourceResource, cwd: dir },
        {
          mode: { kind: "translate", provider: splitter.provider, providerKind: "llm" },
          maxBatchSize: 4,
          budget,
        },
      ),
    );

    expect(splitter.calls).toHaveLength(3);
    expect(budget.tokensUsed).toBe(914);
  });

  it("reports the split before retrying the halves, and one batch-finished for the parent", async () => {
    const { dir, sourceResource } = await setup(fourKeys);
    const splitter = splittingProvider(() => ({ inputTokens: 5, outputTokens: 5 }));
    const events: ProgressEvent[] = [];

    await runLocale(
      makeParams(
        { source: sourceResource, cwd: dir },
        {
          mode: { kind: "translate", provider: splitter.provider, providerKind: "llm" },
          maxBatchSize: 4,
          onProgress: (event) => events.push(event),
        },
      ),
    );

    expect(events.map((event) => event.type)).toEqual([
      "locale-planned",
      "sub-batch",
      "split-retry",
      "batch-finished",
      "writing",
    ]);
    expect(events).toContainEqual({ type: "split-retry", locale: "de", keys: 4 });
  });

  it("keeps a failed call's projection charged and marks the count estimated", async () => {
    const { dir, sourceResource } = await setup(fourKeys);
    let call = 0;
    const provider: TranslationProvider = {
      id: "flaky",
      kind: "llm",
      supportsGlossary: true,
      translateBatch: (request): Promise<TranslateResult> => {
        call += 1;
        if (call === 2) {
          return Promise.reject(new Error("transport died"));
        }
        const values = new Map<string, string>();
        const integrity = new Map<string, PlaceholderIntegrityResult>();
        for (const entry of request.entries) {
          values.set(entry.key, `[${request.targetLocale}] ${entry.value}`);
          integrity.set(entry.key, { matches: true, missing: [], extra: [], reordered: false });
        }
        return Promise.resolve({ values, integrity, usage: { inputTokens: 5, outputTokens: 5 } });
      },
    };
    const budget = createBudgetTracker(100_000, "stop");

    const result = await runLocale(
      makeParams(
        { source: sourceResource, cwd: dir },
        { mode: { kind: "translate", provider, providerKind: "llm" }, maxBatchSize: 2, budget },
      ),
    );

    expect(budget.tokensUsed).toBe(875);
    expect(toBudgetSummary(budget)?.supported).toBe(false);
    expect(result.summary.providerFailures).toEqual(["k02", "k03"]);
  });

  it("declines the second half once the first half has already crossed the ceiling", async () => {
    const { dir, sourceResource } = await setup(fourKeys);
    const splitter = splittingProvider((call) =>
      call === 2
        ? { inputTokens: 500_000, outputTokens: 500_000 }
        : { inputTokens: 1, outputTokens: 1 },
    );
    const budget = createBudgetTracker(1_000_000, "stop");

    const result = await runLocale(
      makeParams(
        { source: sourceResource, cwd: dir },
        {
          mode: { kind: "translate", provider: splitter.provider, providerKind: "llm" },
          maxBatchSize: 4,
          budget,
        },
      ),
    );

    expect(splitter.calls).toHaveLength(2);
    expect(result.summary.translated).toEqual(["k00", "k01"]);
    expect(result.summary.budgetWithheld).toEqual(["k02", "k03"]);
  });

  it("sends no half at all when the ceiling cannot take one after the truncated parent", async () => {
    const { dir, sourceResource } = await setup(fourKeys);
    const splitter = splittingProvider(() => ({ inputTokens: 5, outputTokens: 5 }));
    const budget = createBudgetTracker(920, "stop");

    const result = await runLocale(
      makeParams(
        { source: sourceResource, cwd: dir },
        {
          mode: { kind: "translate", provider: splitter.provider, providerKind: "llm" },
          maxBatchSize: 4,
          budget,
        },
      ),
    );

    expect(splitter.calls).toHaveLength(1);
    expect(budget.tokensUsed).toBe(894);
    expect(result.summary.budgetWithheld).toEqual(["k00", "k01", "k02", "k03"]);
  });
});
