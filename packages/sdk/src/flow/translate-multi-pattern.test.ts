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

async function put(file: string, content: Tree | string): Promise<void> {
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
      expect(Object.keys(await lockOf())).toEqual(["x"]);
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
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    await put("a/en/m.json", {});
    await put("b/en/m.json", {});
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
    const stub = makeStubProvider();
    await translate(
      { config: configFor([A, B]), cwd: root },
      {
        createProvider: () => stub.provider,
        adapterRegistry: { resolve: () => ({ status: "resolved", adapter }) } as never,
      },
    );

    const own = await adapter.read(join(root, "a/en/m.json"), "en");
    expect(written.map((entry) => entry.path.split("/").slice(-3).join("/"))).toEqual([
      "a/en/m.json",
      "b/en/m.json",
    ]);
    expect(written.every((entry) => entry.namespace === own.resource.namespace)).toBe(true);
    expect(own.resource.namespace).not.toBe("");
  });

  it("emits the written file on the writing event only for several patterns", async () => {
    await put("a/de/m.json", { x: "Ex" });
    const events: ProgressEvent[] = [];
    await run(configFor([A]), {}, { onProgress: (event) => events.push(event) });
    expect(events.find((event) => event.type === "writing")).toEqual({
      type: "writing",
      locale: "en",
    });
  });
});
