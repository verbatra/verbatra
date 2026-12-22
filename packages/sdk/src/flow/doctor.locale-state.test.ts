import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config/load-config.js";
import type { VerbatraConfig } from "../config/schema.js";
import { baseConfig, makeTempDir, writeJsonFile } from "../test-support.js";
import { type DoctorResult, doctor } from "./doctor.js";

const config: VerbatraConfig = baseConfig({
  targetLocales: ["de", "pt-BR"],
  files: { pattern: "locales/{locale}.json", localeStyle: "posix" },
});

async function projectWith(files: Readonly<Record<string, unknown>>): Promise<string> {
  const dir = await makeTempDir();
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeJsonFile(join(dir, name), content);
  }
  return dir;
}

const lockOf = (locales: Record<string, Record<string, string>>) => ({ version: 1, locales });

async function localeState(dir: string): Promise<DoctorResult["checks"][number] | undefined> {
  const loaded: LoadedConfig = {
    config,
    source: { kind: "override" },
    glossary: { source: "none" },
  };
  const result = await doctor({ cwd: dir }, { loadConfig: async () => loaded });
  return result.checks.find((entry) => entry.id === "locale-state");
}

describe("doctor: the locale-state check", () => {
  it("passes and says so when every locale with state is configured", async () => {
    const dir = await projectWith({ "verbatra.lock.json": lockOf({ de: { a: "h" } }) });

    expect(await localeState(dir)).toEqual({
      id: "locale-state",
      title: "Locale state",
      status: "pass",
      detail:
        "Every locale with state in verbatra.lock.json, verbatra.cache.json, and " +
        "verbatra.provenance.json is configured.",
    });
  });

  it("warns and names an underscore spelling the next translate run will carry over", async () => {
    const dir = await projectWith({ "verbatra.lock.json": lockOf({ pt_BR: { a: "h" } }) });

    const check = await localeState(dir);

    expect(check?.status).toBe("warn");
    expect(check?.detail).toBe(
      "State recorded for locales that are not configured. verbatra.lock.json: " +
        '"pt_BR" (carried over to "pt-BR" by the next translate run). Remove the state of a ' +
        "locale you no longer translate, or respell the configured locale to match it.",
    );
  });

  it("names a locale that matches no configured code", async () => {
    const dir = await projectWith({ "verbatra.lock.json": lockOf({ fr: { a: "h" }, de: {} }) });

    expect((await localeState(dir))?.detail).toContain(
      'verbatra.lock.json: "fr" (not a configured locale).',
    );
  });

  it("names a spelling left behind because the configured code already has state", async () => {
    const dir = await projectWith({
      "verbatra.lock.json": lockOf({ pt_BR: { a: "h" }, "pt-BR": { a: "h" } }),
    });

    expect((await localeState(dir))?.detail).toContain(
      '"pt_BR" (a spelling of "pt-BR", which already has its own state)',
    );
  });

  it("names both spellings when two compete for one configured code", async () => {
    const dir = await projectWith({
      "verbatra.lock.json": lockOf({ pt_BR: { a: "h" }, pt_br: { a: "h" } }),
    });

    expect((await localeState(dir))?.detail).toContain(
      'verbatra.lock.json: "pt_BR" (one of several spellings of "pt-BR", so none is carried ' +
        'over), "pt_br" (one of several spellings of "pt-BR", so none is carried over).',
    );
  });

  it("reads the translation memory and the provenance file too", async () => {
    const dir = await projectWith({
      "verbatra.cache.json": {
        version: 2,
        entries: { fp: { pt_BR: { h: "Olá" }, fr: {} } },
        sources: {},
      },
      "verbatra.provenance.json": {
        version: 1,
        locales: { it: { a: { origin: "human", valueHash: "v" } } },
      },
    });

    const detail = (await localeState(dir))?.detail;

    expect(detail).toContain(
      'verbatra.cache.json: "pt_BR" (carried over to "pt-BR" by the next translate run).',
    );
    expect(detail).toContain('verbatra.provenance.json: "it" (not a configured locale).');
    expect(detail).not.toContain('"fr"');
  });

  it("warns with the read error when the lock file cannot be read", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, "verbatra.lock.json"), "{ not json", "utf8");

    const check = await localeState(dir);

    expect(check?.status).toBe("warn");
    expect(check?.detail).toMatch(
      /^The locale state could not be read: The lock-file at .* is not valid JSON\.$/,
    );
  });
});

describe("doctor: array config", () => {
  const arrayConfig: VerbatraConfig = baseConfig({
    targetLocales: ["de"],
    files: { pattern: ["a/{locale}.json", "b/{locale}.json"], localeStyle: "posix" },
  });

  async function run(dir: string, cfg: VerbatraConfig = arrayConfig): Promise<DoctorResult> {
    const loaded: LoadedConfig = {
      config: cfg,
      source: { kind: "override" },
      glossary: { source: "none" },
    };
    return doctor({ cwd: dir }, { loadConfig: async () => loaded });
  }

  it("names every source file and raises no foreign-key warning when pattern b holds the key", async () => {
    const dir = await projectWith({
      "a/en.json": { x: "X" },
      "b/en.json": { y: "Y" },
      "a/de.json": { x: "X" },
      "b/de.json": { y: "Y" },
      "verbatra.lock.json": lockOf({ de: { x: "h", y: "h" } }),
    });

    const result = await run(dir);

    const source = result.checks.find((entry) => entry.id === "source-file");
    expect(source?.status).toBe("pass");
    expect(source?.detail).toContain("a/en.json");
    expect(source?.detail).toContain("b/en.json");
    expect(result.checks.find((entry) => entry.id === "locale-state")?.status).toBe("pass");
  });

  it("warns before the run about lock entries held by no file of the config", async () => {
    const dir = await projectWith({
      "a/en.json": { x: "X" },
      "b/en.json": { y: "Y" },
      "verbatra.lock.json": lockOf({ de: { x: "h", gone: "h" } }),
    });

    const check = (await run(dir)).checks.find((entry) => entry.id === "locale-state");

    expect(check?.status).toBe("warn");
    expect(check?.detail).toContain('"de" 1');
    expect(check?.detail).toContain("none of the source files");
  });

  it("fails the source-file check naming the missing file", async () => {
    const dir = await projectWith({ "a/en.json": { x: "X" } });

    const source = (await run(dir)).checks.find((entry) => entry.id === "source-file");

    expect(source?.status).toBe("fail");
    expect(source?.detail).toContain("b/en.json");
  });

  it("passes the existence fallback when every file exists and no adapter resolves", async () => {
    const dir = await projectWith({ "a/en.json": { x: "X" }, "b/en.json": { y: "Y" } });
    const loaded: LoadedConfig = {
      config: { ...arrayConfig, format: "nope" as never },
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const result = await doctor({ cwd: dir }, { loadConfig: async () => loaded });
    const source = result.checks.find((entry) => entry.id === "source-file");

    expect(source?.status).toBe("pass");
    expect(source?.detail).toContain("a/en.json");
    expect(source?.detail).toContain("b/en.json");
  });

  it("surfaces a key held by two source files as a finding, not a crash", async () => {
    const dir = await projectWith({ "a/en.json": { x: "X" }, "b/en.json": { x: "Y" } });

    const source = (await run(dir)).checks.find((entry) => entry.id === "source-file");

    expect(source).toEqual({
      id: "source-file",
      title: "Source locale file",
      status: "fail",
      detail: expect.stringContaining('"x"'),
      fix: expect.stringContaining("one source file"),
    });
    expect(source?.detail).toContain("a/en.json");
    expect(source?.detail).toContain("b/en.json");
  });

  it("falls back to existence of every file when the format resolves to no adapter", async () => {
    const dir = await projectWith({ "a/en.json": { x: "X" } });
    const loaded: LoadedConfig = {
      config: { ...arrayConfig, format: "nope" as never },
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const result = await doctor({ cwd: dir }, { loadConfig: async () => loaded });
    const source = result.checks.find((entry) => entry.id === "source-file");

    expect(source?.status).toBe("fail");
    expect(source?.detail).toContain("b/en.json");
  });
});

describe("doctor: an unreadable target file", () => {
  async function stateOf(
    cfg: VerbatraConfig,
    files: Readonly<Record<string, string>>,
  ): Promise<DoctorResult["checks"][number] | undefined> {
    const dir = await makeTempDir();
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, "utf8");
    }
    const loaded: LoadedConfig = {
      config: cfg,
      source: { kind: "override" },
      glossary: { source: "none" },
    };
    const result = await doctor({ cwd: dir }, { loadConfig: async () => loaded });
    return result.checks.find((entry) => entry.id === "locale-state");
  }

  const lock = JSON.stringify(lockOf({ de: { a: "h" }, fr: { gone: "h" } }));

  it("warns naming the project-relative file for a single pattern and keeps other locales", async () => {
    const cfg: VerbatraConfig = baseConfig({
      format: "properties",
      targetLocales: ["de", "fr"],
      files: { pattern: "i18n/{locale}.properties", localeStyle: "posix" },
    });

    const check = await stateOf(cfg, {
      "i18n/en.properties": "a=A\n",
      "i18n/de.properties": "a=\\u12\n",
      "i18n/fr.properties": "a=A\n",
      "verbatra.lock.json": lock,
    });

    expect(check?.status).toBe("warn");
    expect(check?.detail).toContain(
      'The "de" locale could not be checked against verbatra.lock.json',
    );
    expect(check?.detail).toContain("i18n/de.properties");
    expect(check?.detail).not.toContain(join("/", "i18n"));
    expect(check?.detail).toContain('"fr" 1');
  });

  it("warns naming the file for an array config", async () => {
    const cfg: VerbatraConfig = baseConfig({
      targetLocales: ["de"],
      files: { pattern: ["a/{locale}.json", "b/{locale}.json"], localeStyle: "posix" },
    });

    const check = await stateOf(cfg, {
      "a/en.json": '{"x":"X"}',
      "b/en.json": '{"y":"Y"}',
      "a/de.json": "{broken",
      "verbatra.lock.json": lock,
    });

    expect(check?.status).toBe("warn");
    expect(check?.detail).toContain("a/de.json");
  });

  const singleCfg: VerbatraConfig = baseConfig({
    format: "properties",
    targetLocales: ["de"],
    files: { pattern: "i18n/{locale}.properties", localeStyle: "posix" },
  });
  const brokenTarget = { "i18n/en.properties": "a=A\n", "i18n/de.properties": "a=\\u12\n" };

  it("passes without a lock file even when a target file is malformed", async () => {
    const check = await stateOf(singleCfg, brokenTarget);

    expect(check?.status).toBe("pass");
  });

  it("passes when the lock holds no entries for the unreadable locale", async () => {
    const check = await stateOf(singleCfg, {
      ...brokenTarget,
      "verbatra.lock.json": JSON.stringify(lockOf({ fr: { gone: "h" } })),
    });

    expect(check?.detail).not.toContain("could not be checked");
  });
});
