import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDelimited, readDelimited } from "@verbatra/exchange";
import { describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config/load-config.js";
import type { VerbatraConfig } from "../config/schema.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { baseConfig, makeStubProvider, makeTempDir, writeJsonFile } from "../test-support.js";
import { doctor } from "./doctor.js";
import type { LocaleNotice, LocaleSummary } from "./summary.js";
import { translate } from "./translate-project.js";
import { exportWorkbook } from "./workbook/export-workbook.js";
import { importWorkbook } from "./workbook/import-workbook.js";

const configFor = (folder: string, targetLocales?: readonly string[]): VerbatraConfig =>
  baseConfig({
    files: { pattern: `locales/${folder}/{locale}.json`, localeStyle: "posix" },
    ...(targetLocales === undefined ? {} : { targetLocales: [...targetLocales] }),
  });

const alerting = configFor("alerting");
const general = configFor("general");

async function sharedRoot(): Promise<string> {
  const dir = await makeTempDir();
  await mkdir(join(dir, "locales", "alerting"), { recursive: true });
  await mkdir(join(dir, "locales", "general"), { recursive: true });
  await writeJsonFile(join(dir, "locales", "alerting", "en.json"), { a1: "One", a2: "Two" });
  await writeJsonFile(join(dir, "locales", "general", "en.json"), { g1: "Hello" });
  return dir;
}

async function run(dir: string, config: VerbatraConfig): Promise<readonly LocaleNotice[]> {
  const { provider } = makeStubProvider();
  const summary = await translate({ config, cwd: dir }, { createProvider: () => provider });
  return droppedOf(summary.locales);
}

function droppedOf(locales: readonly LocaleSummary[]): readonly LocaleNotice[] {
  return locales.flatMap((locale) =>
    locale.notices.filter((notice) => notice.code === "LOCK_ENTRIES_DROPPED"),
  );
}

async function doctorOf(dir: string, config: VerbatraConfig) {
  const loaded: LoadedConfig = {
    config,
    source: { kind: "override" },
    glossary: { source: "none" },
  };
  return doctor({ cwd: dir }, { loadConfig: async () => loaded });
}

async function lockBytes(dir: string): Promise<string> {
  return readFile(join(dir, "verbatra.lock.json"), "utf8");
}

async function localeStateCheck(dir: string, config: VerbatraConfig) {
  const result = await doctorOf(dir, config);
  const found = result.checks.find((entry) => entry.id === "locale-state");
  if (found === undefined) {
    throw new Error("no locale-state check");
  }
  return found;
}

async function importFilled(dir: string, config: VerbatraConfig): Promise<readonly LocaleNotice[]> {
  await exportWorkbook({ config, cwd: dir, format: "csv", out: "handoff" });
  const path = join(dir, "handoff", "de.csv");
  const data = readDelimited({ text: await readFile(path, "utf8"), locale: "de", format: "csv" });
  const rows = (data.sheets[0]?.rows ?? []).map((row) => ({ ...row, translation: "Hallo" }));
  await writeFile(path, buildDelimited({ locale: "de", rows }, "csv"), "utf8");
  const summary = await importWorkbook({ config, cwd: dir, workbook: "handoff", format: "csv" });
  return droppedOf(summary.locales);
}

describe("two configs sharing one project root", () => {
  it("emits the notice with the other config's key count when translate replaces the lock", async () => {
    const dir = await sharedRoot();
    expect(await run(dir, alerting)).toEqual([]);

    const notices = await run(dir, general);

    expect(notices).toHaveLength(1);
    expect(notices[0]?.message).toContain('2 keys recorded for "de" in verbatra.lock.json');
    expect(notices[0]?.message).toContain("deleted from both files");
    expect(notices[0]?.message).toContain("belong to another config in this directory");
    expect(notices[0]?.message).toContain("--cwd");
  });

  it("emits the notice when a workbook import replaces the lock", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);

    const notices = await importFilled(dir, general);

    expect(notices).toHaveLength(1);
    expect(notices[0]?.message).toContain("2 keys recorded");
  });

  it("warns under the config that did not write the lock, before any run erases the entries", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await run(dir, general);
    const underAlerting = await localeStateCheck(dir, alerting);
    const underGeneral = await localeStateCheck(dir, general);

    expect(underAlerting.status).toBe("warn");
    expect(underAlerting.detail).toContain('"de" 1');
    expect(underAlerting.detail).toContain("except those it regenerates");
    expect(underAlerting.detail).toContain("--cwd");
    expect(underGeneral.status).toBe("pass");

    await run(dir, alerting);
    const reversed = await localeStateCheck(dir, general);
    expect(reversed.status).toBe("warn");
    expect(reversed.detail).toContain('"de" 2');
  });

  it("warns under locale-state without adding or removing a check id", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await run(dir, general);
    const single = await sharedRoot();
    await run(single, general);

    const shared = await doctorOf(dir, alerting);
    const alone = await doctorOf(single, general);

    expect(shared.checks.map((entry) => entry.id)).toEqual(alone.checks.map((entry) => entry.id));
    expect(shared.checks.find((entry) => entry.id === "locale-state")?.status).toBe("warn");
    expect(
      shared.checks.filter((entry) => entry.detail.includes("--cwd")).map((entry) => entry.id),
    ).toEqual(["locale-state"]);
  });

  it("names a locale whose file cannot be read and still warns for the others", async () => {
    const dir = await sharedRoot();
    const wide = configFor("alerting", ["de", "fr"]);
    await run(dir, wide);
    await run(dir, configFor("general", ["de", "fr"]));
    await writeFile(join(dir, "locales", "alerting", "fr.json"), "{ not json", "utf8");

    const check = await localeStateCheck(dir, wide);

    expect(check.status).toBe("warn");
    expect(check.detail).toContain('"de" 1');
    expect(check.detail).toContain(join("locales", "alerting", "fr.json"));
  });
});

describe("a dry run in a shared root", () => {
  it("emits no notice and leaves the lock bytes unchanged for translate", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await run(dir, general);
    const before = await lockBytes(dir);
    const { provider } = makeStubProvider();

    const summary = await translate(
      { config: alerting, cwd: dir, dryRun: true },
      { createProvider: () => provider },
    );

    expect(droppedOf(summary.locales)).toEqual([]);
    expect(await lockBytes(dir)).toBe(before);
  });

  it("emits no notice and leaves the lock bytes unchanged for a workbook import", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await exportWorkbook({ config: general, cwd: dir, format: "csv", out: "handoff" });
    const before = await lockBytes(dir);

    const summary = await importWorkbook({
      config: general,
      cwd: dir,
      workbook: "handoff",
      format: "csv",
      dryRun: true,
    });

    expect(droppedOf(summary.locales)).toEqual([]);
    expect(await lockBytes(dir)).toBe(before);
  });
});

describe("an import that waits for the locale lock", () => {
  it("counts the entries another config committed while it waited", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await exportWorkbook({ config: general, cwd: dir, format: "csv", out: "handoff" });
    const path = join(dir, "handoff", "de.csv");
    const data = readDelimited({ text: await readFile(path, "utf8"), locale: "de", format: "csv" });
    const rows = (data.sheets[0]?.rows ?? []).map((row) => ({ ...row, translation: "Hallo" }));
    await writeFile(path, buildDelimited({ locale: "de", rows }, "csv"), "utf8");
    const lockPath = join(dir, "verbatra.lock.json");
    let committed = false;
    const racing: SdkFs = {
      ...defaultFs,
      createExclusive: async (path, data) => {
        if (!committed && path.endsWith("de.lock")) {
          committed = true;
          const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
            locales: { de: Record<string, string> };
          };
          lock.locales.de.late = "0".repeat(16);
          await writeFile(lockPath, JSON.stringify(lock), "utf8");
        }
        return defaultFs.createExclusive(path, data);
      },
    };

    const summary = await importWorkbook(
      { config: general, cwd: dir, workbook: "handoff", format: "csv" },
      { fs: racing },
    );

    const notices = droppedOf(summary.locales);
    expect(notices[0]?.message).toContain('3 keys recorded for "de"');
  });
});

describe("a locale file that cannot be read", () => {
  it("names the file in the doctor warning and keeps the counts of the readable locales", async () => {
    const dir = await sharedRoot();
    const wide = baseConfig({
      targetLocales: ["de", "fr"],
      files: { pattern: "locales/alerting/{locale}.json", localeStyle: "posix" },
    });
    await run(dir, wide);
    await run(dir, general);
    await writeFile(join(dir, "locales", "alerting", "fr.json"), "{ not json", "utf8");

    const check = await localeStateCheck(dir, wide);

    expect(check.status).toBe("warn");
    expect(check.detail).toContain('"de" 1');
    expect(check.detail).toContain(join("locales", "alerting", "fr.json"));
    expect(check.detail).not.toContain("provenance");
  });

  it("stays quiet for an unreadable file whose locale has no lock entries", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await writeFile(join(dir, "locales", "alerting", "de.json"), "{ not json", "utf8");
    const wide = baseConfig({
      targetLocales: ["de", "fr"],
      files: { pattern: "locales/alerting/{locale}.json", localeStyle: "posix" },
    });
    await writeFile(join(dir, "locales", "alerting", "fr.json"), "{ not json", "utf8");

    const check = await localeStateCheck(dir, wide);

    expect(check.detail).not.toContain("fr.json");
  });
});

describe("a regenerated plural form", () => {
  it("is not counted as a dropped lock entry", async () => {
    const dir = await makeTempDir();
    await mkdir(join(dir, "locales"), { recursive: true });
    const config = baseConfig({ targetLocales: ["pl"] });
    const translateOnce = async () => {
      const { provider } = makeStubProvider();
      return translate(
        { config, cwd: dir, generatePlurals: true },
        { createProvider: () => provider },
      );
    };
    await writeJsonFile(join(dir, "locales", "en.json"), {
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    await translateOnce();
    await writeJsonFile(join(dir, "locales", "en.json"), {
      items_one: "{{count}} thing",
      items_other: "{{count}} things",
    });
    const pl = JSON.parse(await readFile(join(dir, "locales", "pl.json"), "utf8")) as Record<
      string,
      string
    >;
    delete pl.items_few;
    await writeJsonFile(join(dir, "locales", "pl.json"), pl);

    const summary = await translateOnce();

    expect(summary.locales[0]?.generated).toContain("items_few");
    expect(droppedOf(summary.locales)).toEqual([]);
  });
});

describe("a single config", () => {
  it("emits nothing and the doctor passes", async () => {
    const dir = await sharedRoot();

    expect(await run(dir, alerting)).toEqual([]);
    expect(await run(dir, alerting)).toEqual([]);
    expect((await localeStateCheck(dir, alerting)).status).toBe("pass");
  });

  it("fires once with the neutral wording for a key deleted by hand from both files", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await writeJsonFile(join(dir, "locales", "alerting", "en.json"), { a1: "One" });
    await writeJsonFile(join(dir, "locales", "alerting", "de.json"), { a1: "Eins" });

    expect((await localeStateCheck(dir, alerting)).status).toBe("warn");
    const first = await run(dir, alerting);
    const second = await run(dir, alerting);

    expect(first).toHaveLength(1);
    expect(first[0]?.message).toContain('1 key recorded for "de"');
    expect(first[0]?.message).toContain(
      "either deleted from both files or belong to another config",
    );
    expect(second).toEqual([]);
  });

  it("does not count a key this run pruned", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await writeJsonFile(join(dir, "locales", "alerting", "en.json"), { a1: "One" });
    const { provider } = makeStubProvider();

    const summary = await translate(
      { config: alerting, cwd: dir, prune: true },
      { createProvider: () => provider },
    );

    expect(summary.locales.flatMap((locale) => locale.pruned)).toEqual(["a2"]);
    expect(droppedOf(summary.locales)).toEqual([]);
    expect(await run(dir, alerting)).toEqual([]);
  });

  it("counts generated plural forms whose target file was deleted, because the run really removes them", async () => {
    const dir = await makeTempDir();
    await mkdir(join(dir, "locales"));
    await writeJsonFile(join(dir, "locales", "en.json"), {
      items_one: "{{count}} item",
      items_other: "{{count}} items",
    });
    const plural = baseConfig({ targetLocales: ["ru"], generatePlurals: true });
    await run(dir, plural);
    const before = Object.keys(
      (JSON.parse(await lockBytes(dir)) as { locales: { ru: Record<string, string> } }).locales.ru,
    );
    await rm(join(dir, "locales", "ru.json"));

    const notices = await run(dir, plural);

    const after = Object.keys(
      (JSON.parse(await lockBytes(dir)) as { locales: { ru: Record<string, string> } }).locales.ru,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.message).toContain("2 keys recorded");
    expect(before.length - after.length).toBe(2);
  });

  it("keeps the write semantics: a key deleted from both files and re-added by hand is adopted", async () => {
    const dir = await sharedRoot();
    await run(dir, alerting);
    await writeJsonFile(join(dir, "locales", "alerting", "en.json"), { a1: "One" });
    await writeJsonFile(join(dir, "locales", "alerting", "de.json"), { a1: "Eins" });
    await run(dir, alerting);
    await writeJsonFile(join(dir, "locales", "alerting", "en.json"), { a1: "One", a2: "Second" });
    await writeJsonFile(join(dir, "locales", "alerting", "de.json"), {
      a1: "Eins",
      a2: "Zweite",
    });

    const { provider, calls } = makeStubProvider();
    const summary = await translate(
      { config: alerting, cwd: dir },
      { createProvider: () => provider },
    );

    const de = summary.locales[0];
    expect(de?.protected).toEqual([]);
    expect(de?.translated).toEqual([]);
    expect(calls).toHaveLength(0);
    const lock = JSON.parse(await readFile(join(dir, "verbatra.lock.json"), "utf8")) as {
      locales: { de: Record<string, string> };
    };
    expect(Object.keys(lock.locales.de).sort()).toEqual(["a1", "a2"]);
  });
});
