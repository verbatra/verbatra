import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createI18nextJsonAdapter } from "@verbatra/format-adapters";
import { describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { defaultFs } from "../fs.js";
import {
  baseConfig,
  makeStubProvider,
  makeTempDir,
  readJsonFile,
  writeJsonFile,
} from "../test-support.js";
import { check } from "./check.js";
import { checkFile } from "./check-file.js";
import { buildDataFlowManifest } from "./data-flow.js";
import { diff } from "./diff.js";
import { diffLocalesWithSource } from "./diff-locales.js";
import { keyContext } from "./key-context.js";
import { keyIntegrity } from "./key-integrity.js";
import { keyValue } from "./key-value.js";
import { describeLimits } from "./limits-doctor.js";
import { localeIntegrity } from "./locale-integrity.js";
import { readLocaleFileSnapshot } from "./locale-snapshot.js";
import { localeValues } from "./locale-values.js";
import { describePluralCompleteness } from "./plural-completeness-doctor.js";
import { translate } from "./translate-project.js";

const PATTERNS = ["locales/{locale}/common.json", "locales/{locale}/admin.json"];
const COMMON_DE = "locales/de/common.json";
const ADMIN_DE = "locales/de/admin.json";

function multiConfig(): VerbatraConfig {
  return baseConfig({ files: { pattern: PATTERNS } });
}

async function put(dir: string, path: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeJsonFile(join(dir, path), value);
}

async function project(de: { common: unknown; admin: unknown }): Promise<string> {
  const dir = await makeTempDir();
  await put(dir, "locales/en/common.json", { alpha: "Alpha", beta: "Beta" });
  await put(dir, "locales/en/admin.json", { gamma: "Gamma" });
  await put(dir, COMMON_DE, de.common);
  await put(dir, ADMIN_DE, de.admin);
  return dir;
}

async function messy(): Promise<string> {
  return project({
    common: { alpha: "A", gamma: "G-moved" },
    admin: { alpha: "A-stray", old: "O" },
  });
}

describe("check over several patterns", () => {
  it("reports a misplaced key with both files, keeps it out of up-to-date, and is out of sync", async () => {
    const cwd = await messy();

    const summary = await check({ config: multiConfig(), cwd });

    expect(summary.inSync).toBe(false);
    const [de] = summary.locales;
    expect(de).toMatchObject({ missing: 1, stale: 0, upToDate: 1, inSync: false });
    expect(de?.misplaced).toEqual([{ key: "gamma", expectedIn: ADMIN_DE, foundIn: [COMMON_DE] }]);
  });

  it("is in sync, with no misplaced field, once every key sits in its owning file", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B" },
      admin: { gamma: "G" },
    });

    const summary = await check({ config: multiConfig(), cwd });

    expect(summary.inSync).toBe(true);
    expect(summary.locales[0]).not.toHaveProperty("misplaced");
  });

  it("is out of sync for a misplaced key alone", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B", gamma: "G" },
      admin: {},
    });

    const summary = await check({ config: multiConfig(), cwd });

    expect(summary.inSync).toBe(false);
    expect(summary.locales[0]).toMatchObject({ missing: 0, stale: 0, upToDate: 2, inSync: false });
  });
});

describe("diff over several patterns", () => {
  it("lists misplaced keys, stray copies and the file of each orphan", async () => {
    const cwd = await messy();

    const summary = await diff({ config: multiConfig(), cwd });

    const [de] = summary.locales;
    expect(summary.hasPendingChanges).toBe(true);
    expect(de?.missing).toEqual(["beta"]);
    expect(de?.orphaned).toEqual(["old"]);
    expect(de?.orphanedIn).toEqual([{ key: "old", files: [ADMIN_DE] }]);
    expect(de?.misplaced).toEqual([{ key: "gamma", expectedIn: ADMIN_DE, foundIn: [COMMON_DE] }]);
    expect(de?.strayCopies).toEqual([{ key: "alpha", keptIn: COMMON_DE, copiesIn: [ADMIN_DE] }]);
  });

  it("a misplaced key alone is pending work", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B", gamma: "G" },
      admin: {},
    });

    const summary = await diff({ config: multiConfig(), cwd });

    expect(summary.hasPendingChanges).toBe(true);
    expect(summary.locales[0]?.misplaced).toHaveLength(1);
  });
});

describe("value readers over several patterns", () => {
  it("localeValues lists keys in merged order and reads each value from the owning file", async () => {
    const cwd = await messy();

    const [de] = await localeValues({ config: multiConfig(), cwd });

    expect(de?.keys).toEqual(["alpha", "beta", "gamma", "old"]);
    expect(de?.values.alpha?.target).toBe("A");
    expect(de?.values.gamma?.target).toBe("G-moved");
  });

  it("keyValue finds a value in the file that holds it", async () => {
    const cwd = await messy();

    const result = await keyValue({ config: multiConfig(), cwd, locale: "de", key: "gamma" });

    expect(result).toMatchObject({ source: "Gamma", target: "G-moved" });
  });

  it("keyIntegrity and localeIntegrity run over the merged view", async () => {
    const cwd = await messy();

    await expect(keyIntegrity({ config: multiConfig(), cwd, keys: ["alpha"] })).resolves.toEqual([
      { locale: "de", entries: [] },
    ]);
    await expect(localeIntegrity({ config: multiConfig(), cwd })).resolves.toEqual([
      { locale: "de", entries: [] },
    ]);
  });

  it("the plural doctor reads the merged source and target", async () => {
    const cwd = await project({ common: {}, admin: {} });
    await put(cwd, "locales/en/admin.json", { item_one: "one", item_other: "many" });
    await put(cwd, ADMIN_DE, { item_one: "eins" });
    await put(cwd, COMMON_DE, {});
    await put(cwd, "locales/en/common.json", { alpha: "Alpha" });

    const finding = await describePluralCompleteness(
      multiConfig(),
      cwd,
      defaultFs,
      createI18nextJsonAdapter(),
    );

    expect(finding.status).toBe("warn");
    expect(finding.detail).toContain("de: item (other)");
  });

  it("the limits doctor accepts a limit for a key of any source file", async () => {
    const cwd = await messy();
    await put(cwd, "verbatra.limits.json", { version: 1, maxLength: { gamma: 10 } });

    const finding = await describeLimits(multiConfig(), cwd, defaultFs, createI18nextJsonAdapter());

    expect(finding.status).toBe("pass");
  });

  it("the data-flow manifest counts the keys of every source file", async () => {
    const cwd = await messy();

    const manifest = await buildDataFlowManifest(multiConfig(), {
      cwd,
      fs: defaultFs,
      env: {},
    });

    expect(manifest.sent.counts?.sourceKeys).toBe(3);
  });
});

describe("locale snapshot over several patterns", () => {
  it("changes when only a shadowed copy is edited", async () => {
    const cwd = await messy();
    const before = await readLocaleFileSnapshot({ config: multiConfig(), cwd, locale: "de" });

    await put(cwd, ADMIN_DE, { alpha: "A-stray-edited", old: "O" });
    const after = await readLocaleFileSnapshot({ config: multiConfig(), cwd, locale: "de" });

    expect(after.hashes.get("alpha")).not.toBe(before.hashes.get("alpha"));
    expect(after.hashes.get("gamma")).toBe(before.hashes.get("gamma"));
    expect([...after.hashes.keys()]).toEqual(["alpha", "gamma", "old"]);
  });
});

describe("locale snapshot over several patterns without a readable source", () => {
  it("still hashes the target files when a source file is missing", async () => {
    const cwd = await messy();
    await rm(join(cwd, "locales/en/admin.json"));

    const snapshot = await readLocaleFileSnapshot({ config: multiConfig(), cwd, locale: "de" });

    expect([...snapshot.hashes.keys()].sort()).toEqual(["alpha", "gamma", "old"]);
    expect(snapshot.hashes.get("alpha")?.split("+")).toHaveLength(2);
  });

  it("reads an absent target file as an empty snapshot", async () => {
    const cwd = await makeTempDir();

    const snapshot = await readLocaleFileSnapshot({ config: multiConfig(), cwd, locale: "de" });

    expect(snapshot.hashes.size).toBe(0);
  });
});

describe("diff orphanedIn over several patterns", () => {
  it("names the files of every orphaned key, an extra plural form included", async () => {
    const dir = await makeTempDir();
    await put(dir, "locales/en/common.json", { item_one: "one", item_other: "many" });
    await put(dir, "locales/en/admin.json", { gamma: "Gamma" });
    await put(dir, COMMON_DE, { item_one: "eins", item_other: "viele", item_few: "wenige" });
    await put(dir, ADMIN_DE, { gamma: "G" });

    const summary = await diff({ config: multiConfig(), cwd: dir });

    const [de] = summary.locales;
    expect(de?.orphaned).toEqual(["item_few"]);
    expect(de?.orphanedIn).toEqual([{ key: "item_few", files: [COMMON_DE] }]);
  });
});

describe("checkFile over several patterns", () => {
  it("checks a target file against its own pattern and reports a misplaced key without other files' keys missing", async () => {
    const cwd = await messy();

    const summary = await checkFile({ config: multiConfig(), cwd, file: COMMON_DE });

    expect(summary.file).toBe(COMMON_DE);
    expect(summary.role).toBe("target");
    expect(summary.locales[0]?.misplaced).toEqual([
      { key: "gamma", expectedIn: ADMIN_DE, foundIn: [COMMON_DE] },
    ]);
    expect(summary.qa.errors).toBe(0);
  });

  it("does not call a stray copy misplaced when the owning file also holds the key", async () => {
    const cwd = await messy();

    const summary = await checkFile({ config: multiConfig(), cwd, file: ADMIN_DE });

    expect(summary.locales[0]).not.toHaveProperty("misplaced");
  });

  it("still checks a file when a sibling target file is malformed", async () => {
    const cwd = await project({ common: { alpha: "A", beta: "B" }, admin: { gamma: "G" } });
    await writeFile(join(cwd, ADMIN_DE), "{ not json", "utf8");

    const summary = await checkFile({ config: multiConfig(), cwd, file: COMMON_DE });

    expect(summary.qa.errors).toBe(0);
    expect(summary.locales[0]).not.toHaveProperty("misplaced");
  });

  it("a clean target file carries no misplaced field", async () => {
    const cwd = await project({ common: { alpha: "A", beta: "B" }, admin: { gamma: "G" } });

    const summary = await checkFile({ config: multiConfig(), cwd, file: ADMIN_DE });

    expect(summary.locales[0]).not.toHaveProperty("misplaced");
  });

  it("a source file also runs the cross-file duplicate check", async () => {
    const cwd = await messy();
    await put(cwd, "locales/en/admin.json", { gamma: "Gamma", alpha: "Dup" });

    await expect(
      checkFile({ config: multiConfig(), cwd, file: "locales/en/common.json" }),
    ).rejects.toMatchObject({ name: "SdkError", code: "SOURCE_KEY_CONFLICT" });
  });

  it("refuses a file no pattern owns", async () => {
    const cwd = await messy();
    await put(cwd, "locales/de/other.json", {});

    await expect(
      checkFile({ config: multiConfig(), cwd, file: "locales/de/other.json" }),
    ).rejects.toMatchObject({ code: "NOT_A_LOCALE_FILE" });
  });
});

describe("the merged view every paging flow reads", () => {
  it("orders keys by owning pattern in config order, then document order, whatever the copies", async () => {
    const cwd = await project({
      common: { gamma: "G-moved", beta: "B", alpha: "A" },
      admin: { alpha: "A-stray" },
    });

    const { source, results } = await diffLocalesWithSource({ config: multiConfig(), cwd });

    expect([...source.entries.keys()]).toEqual(["alpha", "beta", "gamma"]);
    expect([...(results[0]?.target.entries.keys() ?? [])]).toEqual(["gamma", "beta", "alpha"]);
    expect(results[0]?.target.entries.get("alpha")?.value).toBe("A");
  });
});

describe("states a misplaced or stray key never takes part in", () => {
  it("counts a misplaced key in none of missing, stale, upToDate or orphaned, even with an old baseline", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B", gamma: "G-moved" },
      admin: {},
    });
    await put(cwd, "verbatra.lock.json", { version: 1, locales: { de: { gamma: "stale-hash" } } });

    const checked = await check({ config: multiConfig(), cwd });
    const listed = await diff({ config: multiConfig(), cwd });

    expect(checked.locales[0]).toMatchObject({ missing: 0, stale: 0, upToDate: 2, inSync: false });
    expect(listed.locales[0]).toMatchObject({ changed: [], orphaned: [], missing: [] });
    expect(listed.locales[0]?.misplaced).toHaveLength(1);
  });

  it("reports a generated plural form in a non-owner file as misplaced only, never orphaned", async () => {
    const cwd = await makeTempDir();
    await put(cwd, "locales/en/common.json", { item_one: "one", item_other: "many" });
    await put(cwd, "locales/en/admin.json", { gamma: "Gamma" });
    await put(cwd, COMMON_DE, { item_one: "eins", item_other: "viele" });
    await put(cwd, ADMIN_DE, { gamma: "G", item_few: "wenige" });

    const checked = await check({ config: multiConfig(), cwd });
    const listed = await diff({ config: multiConfig(), cwd });

    expect(checked.inSync).toBe(false);
    expect(checked.locales[0]?.misplaced).toEqual([
      { key: "item_few", expectedIn: COMMON_DE, foundIn: [ADMIN_DE] },
    ]);
    expect(listed.locales[0]?.orphaned).toEqual([]);
    expect(listed.locales[0]?.orphanedIn).toBeUndefined();
  });

  it("a stray copy keeps check and check --file in agreement: neither fails", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B" },
      admin: { gamma: "G", alpha: "A-stray" },
    });

    const checked = await check({ config: multiConfig(), cwd });
    const file = await checkFile({ config: multiConfig(), cwd, file: ADMIN_DE });

    expect(checked.inSync).toBe(true);
    expect(file.locales[0]).not.toHaveProperty("misplaced");
    expect(file.qa.errors).toBe(0);
  });

  it("a misplaced key fails check and check --file alike, naming the same files", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B", gamma: "G" },
      admin: {},
    });

    const checked = await check({ config: multiConfig(), cwd });
    const file = await checkFile({ config: multiConfig(), cwd, file: COMMON_DE });

    expect(checked.inSync).toBe(false);
    expect(file.locales[0]?.misplaced).toEqual(checked.locales[0]?.misplaced);
  });

  it("translate relocates the key check named, and check is green afterwards", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const cwd = await project({
      common: { alpha: "A", beta: "B", gamma: "G-moved" },
      admin: {},
    });
    const [named] = (await check({ config: multiConfig(), cwd })).locales[0]?.misplaced ?? [];

    const stub = makeStubProvider();
    await translate({ config: multiConfig(), cwd }, { createProvider: () => stub.provider });

    expect(named?.key).toBe("gamma");
    expect(stub.calls).toHaveLength(0);
    expect(await readJsonFile(join(cwd, named?.expectedIn ?? ""))).toMatchObject({
      gamma: "G-moved",
    });
    expect((await check({ config: multiConfig(), cwd })).inSync).toBe(true);
    vi.unstubAllEnvs();
  });
});

describe("keyContext over several patterns", () => {
  it("reads the source and the owning target value of a key from either file", async () => {
    const cwd = await project({
      common: { alpha: "A", beta: "B" },
      admin: { gamma: "G" },
    });

    const context = await keyContext({
      loaded: { config: multiConfig(), glossary: { source: "inline" } },
      cwd,
      locale: "de",
      key: "gamma",
    });

    expect(context).toMatchObject({ source: "Gamma", target: "G" });
  });
});
