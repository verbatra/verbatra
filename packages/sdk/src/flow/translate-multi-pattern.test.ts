import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDefaultRegistry, type FormatAdapter } from "@verbatra/format-adapters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import type { ProgressEvent } from "../progress/types.js";
import { makeStubProvider, type StubOptions } from "../test-support.js";
import { translate } from "./translate-project.js";

const gate = vi.hoisted(() => ({ failNext: false }));

vi.mock("../lock/lock-ownership.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lock/lock-ownership.js")>();
  return {
    ...original,
    assertLocksHeld: async (): Promise<void> => {
      if (gate.failNext) {
        throw new Error("the write lock was taken over");
      }
      await original.assertLocksHeld();
    },
  };
});

type Tree = Readonly<Record<string, string>>;

function configFor(
  patterns: readonly string[],
  extra: Partial<VerbatraConfig> = {},
): VerbatraConfig {
  return {
    sourceLocale: "de",
    targetLocales: ["en"],
    format: "i18next-json",
    files: { pattern: patterns.length === 1 ? patterns[0] : patterns },
    provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
    ...extra,
  } as VerbatraConfig;
}

const A = "a/{locale}/m.json";
const B = "b/{locale}/m.json";
const C = "c/{locale}/m.json";

let root: string;

beforeEach(async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "multi-pattern-key");
  root = await mkdtemp(join(tmpdir(), "verbatra-translate-multi-"));
  gate.failNext = false;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, content: unknown): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  const text = typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`;
  await writeFile(join(root, file), text, "utf8");
}

async function read(file: string): Promise<Record<string, string> | undefined> {
  try {
    return JSON.parse(await readFile(join(root, file), "utf8"));
  } catch {
    return undefined;
  }
}

async function lockOf(locale = "en"): Promise<Record<string, string>> {
  const lock = JSON.parse(await readFile(join(root, "verbatra.lock.json"), "utf8"));
  return lock.locales[locale] ?? {};
}

async function provenanceOf(locale = "en"): Promise<Record<string, unknown>> {
  const text = await readFile(join(root, "verbatra.provenance.json"), "utf8").catch(() => "{}");
  return JSON.parse(text).locales?.[locale] ?? {};
}

async function run(
  config: VerbatraConfig,
  options: StubOptions = {},
  extra: Parameters<typeof translate>[0] extends infer T ? Partial<T> : never = {},
) {
  const stub = makeStubProvider(options);
  const summary = await translate(
    { config, cwd: root, ...extra },
    { createProvider: () => stub.provider },
  );
  return { summary, stub };
}

async function referenceLock(source: Tree): Promise<Record<string, string>> {
  const reference = await mkdtemp(join(tmpdir(), "verbatra-translate-ref-"));
  try {
    await mkdir(join(reference, "a/de"), { recursive: true });
    await writeFile(join(reference, "a/de/m.json"), JSON.stringify(source));
    await translate(
      { config: configFor([A]), cwd: reference },
      { createProvider: () => makeStubProvider().provider },
    );
    const lock = JSON.parse(await readFile(join(reference, "verbatra.lock.json"), "utf8"));
    return lock.locales.en;
  } finally {
    await rm(reference, { recursive: true, force: true });
  }
}

function sentKeys(stub: ReturnType<typeof makeStubProvider>): string[] {
  return stub.calls.flatMap((call) => call.request.entries.map((entry) => entry.key)).sort();
}

describe("translate with several patterns", () => {
  it("relocates a moved key without a provider call, then prunes the stray copy only with --prune", async () => {
    await put("a/de/m.json", { k: "Kay", x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const config = configFor([A, B]);
    await run(config);
    const lockBefore = await lockOf();
    const provenanceBefore = await provenanceOf();

    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why", k: "Kay" });
    const { summary, stub } = await run(config);

    expect(stub.calls).toHaveLength(0);
    expect(summary.locales[0]?.relocated).toEqual(["k"]);
    expect(await read("b/en/m.json")).toMatchObject({ k: "[en] Kay" });
    expect(await read("a/en/m.json")).toMatchObject({ k: "[en] Kay" });
    expect(await lockOf()).toEqual(lockBefore);
    expect(await provenanceOf()).toEqual(provenanceBefore);

    const pruned = await run(config, {}, { prune: true });
    expect(pruned.summary.locales[0]?.pruned).toEqual(["k"]);
    expect(pruned.summary.locales[0]?.relocated).toBeUndefined();
    expect(await read("a/en/m.json")).not.toHaveProperty("k");
    expect(await read("b/en/m.json")).toMatchObject({ k: "[en] Kay" });
    expect(await lockOf()).toEqual(lockBefore);
    expect(await provenanceOf()).toEqual(provenanceBefore);
  });

  it("does not list a moved key as provider-free when its changed source went to the provider and failed", async () => {
    await put("a/de/m.json", { k: "Kay", x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const config = configFor([A, B]);
    await run(config);
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why", k: "Kay changed" });

    const { summary, stub } = await run(config, { missingValues: new Set(["k"]) });

    expect(sentKeys(stub)).toEqual(["k"]);
    expect(summary.locales[0]?.providerFailures).toEqual(["k"]);
    expect(summary.locales[0]?.relocated).toBeUndefined();
  });

  it("keeps the donor copy until the owner holds the key, even with --prune", async () => {
    await put("a/de/m.json", { k: "Kay" });
    await put("b/de/m.json", { y: "Why" });
    const config = configFor([A, B]);
    await run(config);
    await put("a/de/m.json", {});
    await put("b/de/m.json", { y: "Why", k: "Kay" });

    const { summary } = await run(config, {}, { prune: true });

    expect(summary.locales[0]?.relocated).toEqual(["k"]);
    expect(summary.locales[0]?.pruned).toEqual([]);
    expect(await read("a/en/m.json")).toMatchObject({ k: "[en] Kay" });
    expect(await read("b/en/m.json")).toMatchObject({ k: "[en] Kay" });
  });

  it.each([
    ["donor first", [A, B]],
    ["owner first", [B, A]],
  ])("moves a key with an edited source to its new owner: %s", async (_name, order) => {
    await put("a/de/m.json", { k: "Kay", x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await run(configFor(order));
    const before = await lockOf();

    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why", k: "Kay edited" });
    const { stub } = await run(configFor(order));

    expect(sentKeys(stub)).toEqual(["k"]);
    expect(await read("b/en/m.json")).toMatchObject({ k: "[en] Kay edited" });
    const reference = await mkdtemp(join(tmpdir(), "verbatra-translate-ref-"));
    try {
      await mkdir(join(reference, "b/de"), { recursive: true });
      await writeFile(join(reference, "b/de/m.json"), JSON.stringify({ k: "Kay edited" }));
      await translate(
        { config: configFor([B]), cwd: reference },
        { createProvider: () => makeStubProvider().provider },
      );
      const expected = JSON.parse(await readFile(join(reference, "verbatra.lock.json"), "utf8"));
      expect((await lockOf()).k).toBe(expected.locales.en.k);
    } finally {
      await rm(reference, { recursive: true, force: true });
    }
    expect((await lockOf()).k).not.toBe(before.k);
    expect(Object.keys(await lockOf()).sort()).toEqual(["k", "x", "y"]);
  });

  it("removes the entries of a pattern left out of the array and reports them", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await run(configFor([A, B]));

    const { summary } = await run(configFor([A]));

    expect(await lockOf()).toEqual({ x: expect.any(String) });
    expect(await provenanceOf()).not.toHaveProperty("y");
    expect(summary.locales[0]?.notices.map((notice) => notice.code)).toContain(
      "LOCK_ENTRIES_DROPPED",
    );
  });

  it("raises no dropped-entries notice when every key is held by some file of the config", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await run(configFor([A, B]));

    const { summary } = await run(configFor([A, B]));

    expect(summary.locales[0]?.notices.map((notice) => notice.code)).not.toContain(
      "LOCK_ENTRIES_DROPPED",
    );
  });

  it("does not count a plural form the run regenerated as a dropped entry", async () => {
    const config = configFor([A, B], { sourceLocale: "en", targetLocales: ["pl"] });
    await put("a/en/m.json", { items_one: "{{count}} item", items_other: "{{count}} items" });
    await put("b/en/m.json", { y: "Why" });
    await run(config, {}, { generatePlurals: true });
    await put("a/en/m.json", { items_one: "{{count}} thing", items_other: "{{count}} things" });
    const pl = (await read("a/pl/m.json")) ?? {};
    delete pl.items_few;
    await put("a/pl/m.json", pl);

    const { summary } = await run(config, {}, { generatePlurals: true });

    expect(summary.locales[0]?.generated).toContain("items_few");
    expect(summary.locales[0]?.notices.map((notice) => notice.code)).not.toContain(
      "LOCK_ENTRIES_DROPPED",
    );
  });

  it("keeps file 1 committed when file 2 fails, and names file 2", async () => {
    if (process.getuid?.() === 0) {
      return;
    }
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await put("a/en/m.json", {});
    await put("b/en/m.json", {});
    const config = configFor([A, B]);
    await chmod(join(root, "b/en"), 0o555);
    await chmod(join(root, "b/en/m.json"), 0o444);
    try {
      const { summary } = await run(config);
      const locale = summary.locales[0];

      expect(locale?.status).toBe("failed");
      expect(locale?.error?.message).toContain("b/en/m.json");
      expect(summary.failed).toEqual(["en"]);
      expect(locale?.translated).toEqual(["x"]);
      expect(await read("a/en/m.json")).toEqual({ x: "[en] Ex" });
      expect(await lockOf()).toEqual(await referenceLock({ x: "Ex" }));
      expect(await provenanceOf()).toMatchObject({ x: { origin: "machine" } });
    } finally {
      await chmod(join(root, "b/en"), 0o755);
      await chmod(join(root, "b/en/m.json"), 0o644);
    }

    const retry = await run(config);
    expect(sentKeys(retry.stub)).toEqual(["y"]);
    expect(await read("b/en/m.json")).toEqual({ y: "[en] Why" });
  });

  it("reports no dropped entries when the first file fails before any commit", async () => {
    if (process.getuid?.() === 0) {
      return;
    }
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await run(configFor([A, B]));
    await put("a/de/m.json", { x: "Ex", z: "Zed" });
    await put("b/de/m.json", {});
    await put("b/en/m.json", {});
    await chmod(join(root, "a/en"), 0o555);
    await chmod(join(root, "a/en/m.json"), 0o444);
    try {
      const { summary } = await run(configFor([A, B]));

      expect(summary.locales[0]?.status).toBe("failed");
      expect(summary.locales[0]?.notices.map((notice) => notice.code)).not.toContain(
        "LOCK_ENTRIES_DROPPED",
      );
      expect(await lockOf()).toHaveProperty("y");
    } finally {
      await chmod(join(root, "a/en"), 0o755);
      await chmod(join(root, "a/en/m.json"), 0o644);
    }
  });

  it("stops before the next file when the write lock was taken over", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const onProgress = (event: ProgressEvent): void => {
      if (event.type === "writing" && event.path === "b/en/m.json") {
        gate.failNext = true;
      }
    };

    const { summary } = await run(configFor([A, B]), {}, { onProgress });

    expect(summary.locales[0]?.status).toBe("failed");
    expect(await read("a/en/m.json")).toEqual({ x: "[en] Ex" });
    expect(await read("b/en/m.json")).toBeUndefined();
    gate.failNext = false;
    expect(Object.keys(await lockOf())).toEqual(["x"]);
  });

  it("stops the locale when the budget runs out in pattern 2", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await put("c/de/m.json", { z: "Zed" });

    const { summary, stub } = await run(
      configFor([A, B, C]),
      { usage: { inputTokens: 5000, outputTokens: 10 } },
      { maxTokens: 5500 },
    );

    const locale = summary.locales[0];
    expect(sentKeys(stub)).toEqual(["x"]);
    expect(locale?.translated).toEqual(["x"]);
    expect(locale?.budgetWithheld).toEqual(["y", "z"]);
    expect(locale?.status).toBe("partial");
    expect(await read("a/en/m.json")).toEqual({ x: "[en] Ex" });
    expect(await read("b/en/m.json")).toBeUndefined();
  });

  it("creates pattern 2's file although a key of pattern 1 was withheld", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });

    const { summary } = await run(configFor([A, B]), { missingValues: new Set(["x"]) });

    expect(summary.locales[0]?.providerFailures).toEqual(["x"]);
    expect(await read("a/en/m.json")).toBeUndefined();
    expect(await read("b/en/m.json")).toEqual({ y: "[en] Why" });
  });

  it("writes every file with its own namespace, never the merged one", async () => {
    await put("a/de/one.json", { x: "Ex" });
    await put("b/de/two.json", { y: "Why" });
    await put("a/en/one.json", {});
    await put("b/en/two.json", {});
    const written: { path: string; namespace: string }[] = [];
    const real = createDefaultRegistry().resolve("", { format: "i18next-json" });
    if (real.status !== "resolved") {
      throw new Error("the default registry must resolve i18next-json");
    }
    const adapter: FormatAdapter = {
      ...real.adapter,
      read: real.adapter.read.bind(real.adapter),
      write: async (resource, path, context) => {
        written.push({ path, namespace: resource.namespace });
        return real.adapter.write(resource, path, context);
      },
    };
    await translate(
      { config: configFor(["a/{locale}/one.json", "b/{locale}/two.json"]), cwd: root },
      {
        createProvider: () => makeStubProvider().provider,
        adapterRegistry: { resolve: () => ({ status: "resolved", adapter }) } as never,
      },
    );

    expect(written).toHaveLength(2);
    for (const entry of written) {
      const own = await adapter.read(entry.path, "en");
      expect(entry.namespace).toBe(own.resource.namespace);
      expect(entry.namespace).not.toBe("");
    }
    expect(new Set(written.map((entry) => entry.namespace)).size).toBe(2);
  });

  it("emits the written file on the writing event for a list config only", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const listed: ProgressEvent[] = [];
    await run(configFor([A, B]), {}, { onProgress: (event) => listed.push(event) });
    expect(listed.filter((event) => event.type === "writing")).toEqual([
      { type: "writing", locale: "en", path: "a/en/m.json" },
      { type: "writing", locale: "en", path: "b/en/m.json" },
    ]);

    await rm(join(root, "a/en"), { recursive: true });
    const single: ProgressEvent[] = [];
    await run(configFor([A]), {}, { onProgress: (event) => single.push(event) });
    expect(single.find((event) => event.type === "writing")).toEqual({
      type: "writing",
      locale: "en",
    });
  });

  it("estimates one request per pattern, as the live run batches", async () => {
    const keys = (prefix: string): Tree =>
      Object.fromEntries(
        Array.from({ length: 5 }, (_, i) => [`${prefix}${i}`, `Text ${prefix}${i}`]),
      );
    const patterns = [A, B, C];
    for (const [index, file] of ["a", "b", "c"].entries()) {
      await put(`${file}/de/m.json`, keys(`k${index}_`));
    }
    const config = configFor(patterns, { maxBatchSize: 40 });

    const estimated = await run(config, {}, { estimate: true });
    const estimate = estimated.summary.estimate;
    const live = await run(config);

    expect(estimate?.requests).toBe(3);
    expect(live.stub.calls).toHaveLength(3);

    const singles: Awaited<ReturnType<typeof translate>>["estimate"][] = [];
    for (const [index, file] of ["a", "b", "c"].entries()) {
      const reference = await mkdtemp(join(tmpdir(), "verbatra-estimate-ref-"));
      try {
        await mkdir(join(reference, "a/de"), { recursive: true });
        await writeFile(join(reference, "a/de/m.json"), JSON.stringify(keys(`k${index}_`)));
        const result = await translate(
          { config: configFor([A], { maxBatchSize: 40 }), cwd: reference, estimate: true },
          { createProvider: () => makeStubProvider().provider },
        );
        singles.push(result.estimate);
      } finally {
        await rm(reference, { recursive: true, force: true });
      }
      expect(file).toBeDefined();
    }
    const sum = (pick: (value: NonNullable<typeof estimate>) => number): number =>
      singles.reduce((total, value) => total + (value === undefined ? 0 : pick(value)), 0);
    expect(estimate?.keys).toBe(sum((value) => value.keys));
    expect(estimate?.requests).toBe(sum((value) => value.requests));
    expect((estimate as { inputTokens?: number }).inputTokens).toBe(
      sum((value) => (value as { inputTokens: number }).inputTokens),
    );
    expect((estimate as { outputTokens?: number }).outputTokens).toBe(
      sum((value) => (value as { outputTokens: number }).outputTokens),
    );
  });

  it("raises no dropped-entries notice when the first file failed before anything was committed", async () => {
    if (process.getuid?.() === 0) {
      return;
    }
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await put("a/en/m.json", {});
    await put("verbatra.lock.json", {
      version: 1,
      locales: { en: { ghost: "0".repeat(16) } },
    });
    await chmod(join(root, "a/en"), 0o555);
    await chmod(join(root, "a/en/m.json"), 0o444);
    try {
      const { summary } = await run(configFor([A, B]));

      expect(summary.locales[0]?.status).toBe("failed");
      expect(summary.locales[0]?.error?.message).toContain("a/en/m.json");
      expect(summary.locales[0]?.notices.map((notice) => notice.code)).not.toContain(
        "LOCK_ENTRIES_DROPPED",
      );
      expect(await lockOf()).toEqual({ ghost: "0".repeat(16) });
    } finally {
      await chmod(join(root, "a/en"), 0o755);
      await chmod(join(root, "a/en/m.json"), 0o644);
    }
  });

  it("words the dropped-entries notice for several files when a list config drops keys", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await put("verbatra.lock.json", {
      version: 1,
      locales: { en: { ghost: "0".repeat(16) } },
    });

    const { summary } = await run(configFor([A, B]));

    const notice = summary.locales[0]?.notices.find(
      (entry) => entry.code === "LOCK_ENTRIES_DROPPED",
    );
    expect(notice?.message).toBe(
      '1 key recorded for "en" in verbatra.lock.json appear in neither the source files nor the "en" files, so this run removed its lock entry. They were either removed from all of them or belong to another config in this directory. If another config shares this directory, give each config its own project root with --cwd so they stop sharing verbatra.lock.json.',
    );
  });

  it.each([
    ["donor first", [A, B]],
    ["owner first", [B, A]],
  ])(
    "prunes a stray plural form the owner would call an orphan in one run: %s",
    async (_name, order) => {
      await put("a/de/m.json", { z: "Zed" });
      await put("b/de/m.json", { x_one: "One", x_other: "Many" });
      await put("a/ru/m.json", { x_few: "stray", z: "old" });
      await put("b/ru/m.json", { x_one: "b-one", x_other: "b-other" });
      const config = configFor(order, { targetLocales: ["ru"] });
      const before = await read("b/ru/m.json");

      const first = await run(config, {}, { prune: true });

      expect(first.summary.locales[0]?.relocated).toBeUndefined();
      expect(first.summary.locales[0]?.pruned).toEqual(["x_few"]);
      expect(await read("a/ru/m.json")).not.toHaveProperty("x_few");
      expect(await read("b/ru/m.json")).toEqual(before);

      const second = await run(config, {}, { prune: true });
      expect(second.summary.locales[0]?.relocated).toBeUndefined();
      expect(second.summary.locales[0]?.pruned).toEqual([]);
    },
  );
});
