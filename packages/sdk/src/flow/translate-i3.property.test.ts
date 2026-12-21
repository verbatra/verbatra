import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { contentHash } from "@verbatra/core";
import { createDefaultRegistry } from "@verbatra/format-adapters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { updateLockFileLocale } from "../lock/lock-file.js";
import { makeStubProvider } from "../test-support.js";
import { translate } from "./translate-project.js";

vi.mock("../lock/lock-file.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lock/lock-file.js")>();
  return { ...original, updateLockFileLocale: vi.fn(original.updateLockFileLocale) };
});

function prng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

interface Scenario extends MutableParts {
  readonly patterns: readonly string[];
  readonly prune: boolean;
}

function slot(list: Record<string, string>[], index: number): Record<string, string> {
  const found = list[index];
  if (found === undefined) {
    throw new Error(`no slot ${index}`);
  }
  return found;
}

interface MutableParts {
  readonly sources: Record<string, string>[];
  readonly targets: Record<string, string>[];
  readonly orphans: Set<string>;
  readonly prior: Record<string, string>;
}

function seedKey(
  next: () => number,
  scenario: MutableParts,
  count: number,
  key: string,
  priorHash: string,
  copy: string,
): void {
  if (next() < 0.5) {
    scenario.prior[key] = priorHash;
  }
  for (let file = 0; file < count; file += 1) {
    if (next() < 0.4) {
      slot(scenario.targets, file)[key] = `${copy} ${file} ${key}`;
    }
  }
}

function scenarioFor(seed: number): Scenario {
  const next = prng(seed);
  const count = 2 + Math.floor(next() * 2);
  const patterns = Array.from({ length: count }, (_, index) => `p${index}/{locale}/m.json`);
  const parts: MutableParts = {
    sources: patterns.map(() => ({}) as Record<string, string>),
    targets: patterns.map(() => ({}) as Record<string, string>),
    orphans: new Set<string>(),
    prior: {} as Record<string, string>,
  };
  for (let id = 0; id < 7; id += 1) {
    const key = `k${id}`;
    slot(parts.sources, Math.floor(next() * count))[key] = `Source ${key}`;
    seedKey(next, parts, count, key, "0".repeat(8), "old");
  }
  for (let id = 0; id < 3; id += 1) {
    parts.orphans.add(`o${id}`);
    seedKey(next, parts, count, `o${id}`, "1".repeat(8), "orphan");
  }
  return { patterns, ...parts, prune: next() < 0.5 };
}

let root: string;

beforeEach(async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "i3-key");
  vi.mocked(updateLockFileLocale).mockClear();
  root = await mkdtemp(join(tmpdir(), "verbatra-i3-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, content: unknown): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

async function readJson(file: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(join(root, file), "utf8"));
  } catch {
    return {};
  }
}

async function sourceHashes(scenario: Scenario): Promise<Map<string, string>> {
  const resolved = createDefaultRegistry().resolve("", { format: "i18next-json" });
  if (resolved.status !== "resolved") {
    throw new Error("i18next-json must resolve");
  }
  const hashes = new Map<string, string>();
  for (const index of scenario.patterns.keys()) {
    const { resource } = await resolved.adapter.read(join(root, `p${index}/de/m.json`), "de");
    for (const [key, entry] of resource.entries) {
      hashes.set(key, contentHash(entry));
    }
  }
  return hashes;
}

interface Outcome {
  readonly entries: Record<string, string>;
  readonly files: readonly Record<string, string>[];
  readonly heldAfter: ReadonlySet<string>;
  readonly hashes: ReadonlyMap<string, string>;
}

async function seedProject(scenario: Scenario): Promise<void> {
  for (const [index] of scenario.patterns.entries()) {
    await put(`p${index}/de/m.json`, scenario.sources[index]);
    await put(`p${index}/en/m.json`, scenario.targets[index]);
  }
  await put("verbatra.lock.json", { version: 1, locales: { en: scenario.prior } });
}

async function runScenario(scenario: Scenario): Promise<Outcome> {
  const config = {
    sourceLocale: "de",
    targetLocales: ["en"],
    format: "i18next-json",
    files: { pattern: scenario.patterns },
    provider: { id: "anthropic", options: { model: "m", maxTokens: 64 } },
  } as unknown as VerbatraConfig;
  const summary = await translate(
    { config, cwd: root, prune: scenario.prune },
    { createProvider: () => makeStubProvider().provider },
  );
  expect(summary.failed).toEqual([]);
  const lock = (await readJson("verbatra.lock.json")) as unknown as {
    locales: Record<string, Record<string, string>>;
  };
  const files = await Promise.all(
    scenario.patterns.map((_, index) => readJson(`p${index}/en/m.json`)),
  );
  return {
    entries: lock.locales.en ?? {},
    files,
    heldAfter: new Set(files.flatMap((file) => Object.keys(file))),
    hashes: await sourceHashes(scenario),
  };
}

function expectLock(scenario: Scenario, outcome: Outcome): void {
  const { entries, heldAfter, hashes } = outcome;
  for (const [key, hash] of hashes) {
    expect(entries[key], `entry of owned key ${key}`).toBe(hash);
  }
  for (const key of heldAfter) {
    const prior = scenario.prior[key];
    if (prior !== undefined && !hashes.has(key)) {
      expect(entries[key], `entry of held orphan ${key}`).toBe(prior);
    }
  }
  for (const key of Object.keys(entries)) {
    expect(hashes.has(key) || heldAfter.has(key), `entry of ${key} has a holder`).toBe(true);
  }
}

function ownerIndexOf(scenario: Scenario, key: string): number | undefined {
  const index = scenario.sources.findIndex((source) => key in source);
  return index === -1 ? undefined : index;
}

function expectCommits(scenario: Scenario): void {
  const calls = vi.mocked(updateLockFileLocale).mock.calls;
  expect(calls).toHaveLength(scenario.patterns.length);
  let previous: Record<string, string> = scenario.prior;
  for (const [index, call] of calls.entries()) {
    const [, , , patch, provenance] = call;
    const entries = patch.mode === "replace" ? patch.entries : {};
    for (const [key, hash] of Object.entries(entries)) {
      if (previous[key] !== hash) {
        const owner = ownerIndexOf(scenario, key);
        expect(owner === undefined || owner === index, `commit ${index} wrote ${key}`).toBe(true);
      }
      expect(provenance.retain?.has(key), `commit ${index} retains ${key}`).toBe(true);
    }
    for (const key of provenance.records.keys()) {
      expect(ownerIndexOf(scenario, key), `commit ${index} records ${key}`).toBe(index);
    }
    previous = entries;
  }
}

function expectFiles(scenario: Scenario, outcome: Outcome, heldBefore: ReadonlySet<string>): void {
  for (const key of scenario.orphans) {
    const expected = scenario.prune ? false : heldBefore.has(key);
    expect(outcome.heldAfter.has(key), `orphan ${key} held`).toBe(expected);
  }
  for (const [index, source] of scenario.sources.entries()) {
    for (const key of Object.keys(source)) {
      expect(outcome.files[index]?.[key], `owner file holds ${key}`).toBeDefined();
    }
  }
}

describe("I3 over random small layouts", () => {
  it.each(Array.from({ length: 40 }, (_, seed) => seed + 1))(
    "layout %i: no write drops a held key's entry or writes another pattern's key",
    async (seed) => {
      const scenario = scenarioFor(seed);
      await seedProject(scenario);
      const heldBefore = new Set(scenario.targets.flatMap((target) => Object.keys(target)));

      const outcome = await runScenario(scenario);

      expectCommits(scenario);
      expectLock(scenario, outcome);
      expectFiles(scenario, outcome, heldBefore);
    },
  );
});
