import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AdapterRegistry, createI18nextJsonAdapter } from "@verbatra/format-adapters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { localeLockPath } from "../lock/locale-write-lock.js";
import { baseConfig, makeStubProvider, makeTempDir, writeJsonFile } from "../test-support.js";
import { editEntry } from "./edit-entry.js";
import { approveEntries, retranslateEntries } from "./entry-batch.js";
import { lockState } from "./lock-state.js";
import { reservedProjectPaths } from "./reserved-output.js";
import { retranslateEntry } from "./retranslate-entry.js";
import { approveEntry, rejectEntry } from "./review-decision.js";
import { setKeyLengthLimit } from "./set-key-length-limit.js";
import { importTmx } from "./tmx/import-tmx.js";
import { translate } from "./translate-project.js";
import { applyValueReplace, previewValueReplace } from "./value-replace.js";
import { exportWorkbook } from "./workbook/export-workbook.js";
import { importWorkbook } from "./workbook/import-workbook.js";

const PATTERN_A = "a/{locale}/m.json";
const PATTERN_B = "b/{locale}/m.json";
const A_DE = "a/de/m.json";
const B_DE = "b/de/m.json";
const A_EN = "a/en/m.json";
const B_EN = "b/en/m.json";
const LOCK = "verbatra.lock.json";
const PROVENANCE = "verbatra.provenance.json";

function arrayConfig(
  extra: Partial<VerbatraConfig> = {},
  patterns: readonly string[] = [PATTERN_A, PATTERN_B],
): VerbatraConfig {
  return baseConfig({ files: { pattern: [...patterns] }, ...extra });
}

async function put(dir: string, file: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeJsonFile(join(dir, file), value);
}

async function text(dir: string, file: string): Promise<string> {
  return readFile(join(dir, file), "utf8");
}

async function tree(dir: string, file: string): Promise<Record<string, string>> {
  return JSON.parse(await text(dir, file)) as Record<string, string>;
}

async function translated(patterns?: readonly string[]): Promise<string> {
  const dir = await makeTempDir();
  await put(dir, A_EN, { alpha: "Alpha", beta: "Beta" });
  await put(dir, B_EN, { gamma: "Gamma", delta: "Delta" });
  await translate({ config: arrayConfig({}, patterns), cwd: dir }, { createProvider: stubCreate });
  return dir;
}

const stubCreate = (): ReturnType<typeof makeStubProvider>["provider"] =>
  makeStubProvider().provider;

interface Bytes {
  readonly [file: string]: string;
}

async function bytesOf(dir: string, files: readonly string[]): Promise<Bytes> {
  const entries = await Promise.all(files.map(async (file) => [file, await text(dir, file)]));
  return Object.fromEntries(entries);
}

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "key-addressed-multi");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("editEntry over several patterns", () => {
  it("writes the owning file only and leaves every other file byte-identical", async () => {
    const dir = await translated();
    const before = await bytesOf(dir, [A_DE, A_EN, B_EN]);

    const result = await editEntry({
      config: arrayConfig(),
      cwd: dir,
      locale: "de",
      key: "gamma",
      value: "Gamma von Hand",
    });

    expect(result).toEqual({ accepted: true, value: "Gamma von Hand" });
    expect(await tree(dir, B_DE)).toMatchObject({ gamma: "Gamma von Hand" });
    expect(await bytesOf(dir, [A_DE, A_EN, B_EN])).toEqual(before);
    const lock = JSON.parse(await text(dir, LOCK)) as { locales: { de: Record<string, string> } };
    expect(Object.keys(lock.locales.de).sort()).toEqual(["alpha", "beta", "delta", "gamma"]);
  });

  it("writes the owner when the key sits only in a non-owner file, keeping that copy", async () => {
    const dir = await translated();
    await put(dir, B_DE, { delta: "[de] Delta" });
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "verirrt" });
    const copy = await text(dir, A_DE);

    await editEntry({ config: arrayConfig(), cwd: dir, locale: "de", key: "gamma", value: "Neu" });

    expect(await tree(dir, B_DE)).toEqual({ delta: "[de] Delta", gamma: "Neu" });
    expect(await text(dir, A_DE)).toBe(copy);
  });

  it("records provenance for the written key under the actor", async () => {
    const dir = await translated();

    await editEntry({
      config: arrayConfig(),
      cwd: dir,
      locale: "de",
      key: "beta",
      value: "Beta von Agent",
      actor: "agent",
    });

    const provenance = JSON.parse(await text(dir, PROVENANCE)) as {
      locales: { de: Record<string, { origin: string }> };
    };
    expect(provenance.locales.de.beta?.origin).toBe("agent");
    expect(provenance.locales.de.gamma?.origin).toBe("machine");
  });
});

describe("retranslateEntry over several patterns", () => {
  it("writes the owning file only", async () => {
    const dir = await translated();
    await editEntry({ config: arrayConfig(), cwd: dir, locale: "de", key: "alpha", value: "x" });
    const before = await bytesOf(dir, [A_DE, A_EN, B_EN]);
    const provider = makeStubProvider({ translate: (value) => `neu ${value}` });

    const result = await retranslateEntry(
      { config: arrayConfig(), cwd: dir, locale: "de", key: "delta", includeHuman: true },
      { createProvider: () => provider.provider },
    );

    expect(result).toMatchObject({ accepted: true, value: "neu Delta" });
    expect(await tree(dir, B_DE)).toMatchObject({ delta: "neu Delta" });
    expect(await bytesOf(dir, [A_DE, A_EN, B_EN])).toEqual(before);
  });

  it("reports a failed second file on its own entry while the first entry succeeds", async () => {
    const dir = await translated();
    const provider = makeStubProvider({ translate: (value) => `neu ${value}` });
    await chmod(join(dir, "b/de"), 0o500);
    try {
      const batch = await retranslateEntries(
        {
          config: arrayConfig(),
          cwd: dir,
          entries: [
            { locale: "de", key: "alpha" },
            { locale: "de", key: "gamma" },
          ],
          includeHuman: true,
        },
        { createProvider: () => provider.provider },
      );

      expect(batch.results[0]).toMatchObject({ ok: true });
      expect(batch.results[1]).toMatchObject({
        ok: false,
        code: "TARGET_UNWRITABLE",
        message: expect.stringContaining("b/de/m.json"),
      });
      expect(await tree(dir, A_DE)).toMatchObject({ alpha: "neu Alpha" });
    } finally {
      await chmod(join(dir, "b/de"), 0o700);
    }
  });

  it("retranslates a batch spanning both files, each into its owner", async () => {
    const dir = await translated();
    const provider = makeStubProvider({ translate: (value) => `neu ${value}` });

    const batch = await retranslateEntries(
      {
        config: arrayConfig(),
        cwd: dir,
        entries: [
          { locale: "de", key: "alpha" },
          { locale: "de", key: "gamma" },
        ],
        includeHuman: true,
      },
      { createProvider: () => provider.provider },
    );

    expect(batch.results.map((result) => result.ok)).toEqual([true, true]);
    expect(await tree(dir, A_DE)).toMatchObject({ alpha: "neu Alpha", beta: "[de] Beta" });
    expect(await tree(dir, B_DE)).toMatchObject({ gamma: "neu Gamma", delta: "[de] Delta" });
  });
});

describe("approve and reject over several patterns", () => {
  it("approves a value in the second file by writing provenance only", async () => {
    const dir = await translated();
    const before = await bytesOf(dir, [A_DE, B_DE, A_EN, B_EN, LOCK]);

    const result = await approveEntry({
      config: arrayConfig(),
      cwd: dir,
      locale: "de",
      key: "gamma",
      expectedValue: "[de] Gamma",
    });

    expect(result.provenance).toMatchObject({ reviewState: "approved" });
    expect(await bytesOf(dir, [A_DE, B_DE, A_EN, B_EN, LOCK])).toEqual(before);
  });

  it("approves a batch across both files", async () => {
    const dir = await translated();

    const batch = await approveEntries({
      config: arrayConfig(),
      cwd: dir,
      entries: [
        { locale: "de", key: "alpha", expectedValue: "[de] Alpha" },
        { locale: "de", key: "delta", expectedValue: "[de] Delta" },
      ],
    });

    expect(batch.results.map((result) => result.ok)).toEqual([true, true]);
  });

  it("rejects by removing the key from the owning file and its stray copy, nothing else", async () => {
    const dir = await translated();
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "[de] Gamma" });
    const keptB = await bytesOf(dir, [A_EN, B_EN]);

    const result = await rejectEntry({
      config: arrayConfig(),
      cwd: dir,
      locale: "de",
      key: "gamma",
      expectedValue: "[de] Gamma",
    });

    expect(result.provenance).toMatchObject({ reviewState: "rejected" });
    expect(await tree(dir, A_DE)).toEqual({ alpha: "[de] Alpha", beta: "[de] Beta" });
    expect(await tree(dir, B_DE)).toEqual({ delta: "[de] Delta" });
    expect(await bytesOf(dir, [A_EN, B_EN])).toEqual(keptB);
    const lock = JSON.parse(await text(dir, LOCK)) as { locales: { de: Record<string, string> } };
    expect(lock.locales.de).not.toHaveProperty("gamma");
    expect(lock.locales.de).toHaveProperty("delta");
  });

  it("writes each holder file with the source path of its own pattern", async () => {
    const dir = await translated();
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "[de] Gamma" });
    const real = createI18nextJsonAdapter();
    const write = vi.fn(real.write.bind(real));
    const adapterRegistry = new AdapterRegistry().register({ ...real, write });

    await rejectEntry(
      {
        config: arrayConfig(),
        cwd: dir,
        locale: "de",
        key: "gamma",
        expectedValue: "[de] Gamma",
      },
      { adapterRegistry },
    );

    const calls = write.mock.calls.map(([, path, context]) => [path, context?.sourcePath]);
    expect(calls).toEqual([
      [join(dir, A_DE), join(dir, A_EN)],
      [join(dir, B_DE), join(dir, B_EN)],
    ]);
  });

  it("refuses to reject while a stray copy holds a different value, naming that file", async () => {
    const dir = await translated();
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "anderer Wert" });
    const before = await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE]);

    await expect(
      rejectEntry({
        config: arrayConfig(),
        cwd: dir,
        locale: "de",
        key: "gamma",
        expectedValue: "[de] Gamma",
      }),
    ).rejects.toMatchObject({
      code: "REVIEW_REJECT_UNSUPPORTED",
      message: expect.stringContaining("a/de/m.json"),
    });
    expect(await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE])).toEqual(before);
  });

  it("refuses to reject while a stray copy in a later file holds a different value, naming that file", async () => {
    const dir = await translated();
    await put(dir, B_DE, { delta: "[de] Delta", alpha: "anderer Wert" });
    const before = await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE]);

    await expect(
      rejectEntry({
        config: arrayConfig(),
        cwd: dir,
        locale: "de",
        key: "alpha",
        expectedValue: "[de] Alpha",
      }),
    ).rejects.toMatchObject({
      code: "REVIEW_REJECT_UNSUPPORTED",
      message: expect.stringContaining("b/de/m.json"),
    });
    expect(await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE])).toEqual(before);
  });

  it("names every file it could not put back when a later step fails", async () => {
    const dir = await translated();
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "[de] Gamma" });
    const fs = {
      ...defaultFs,
      writeFile: async (path: string, data: string): Promise<void> => {
        if (path.endsWith(LOCK)) {
          throw new Error("lock write failed");
        }
        await defaultFs.writeFile(path, data);
      },
      writeBytes: async (): Promise<void> => {
        throw new Error("restore failed");
      },
    };

    await expect(
      rejectEntry(
        {
          config: arrayConfig(),
          cwd: dir,
          locale: "de",
          key: "gamma",
          expectedValue: "[de] Gamma",
        },
        { fs },
      ),
    ).rejects.toMatchObject({
      code: "REVIEW_RESTORE_FAILED",
      message: expect.stringContaining("a/de/m.json and b/de/m.json"),
    });
  });

  it("restores the first file when removing the key from the second fails", async () => {
    const dir = await translated();
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "[de] Gamma" });
    const before = await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE]);
    await chmod(join(dir, "b/de"), 0o500);
    try {
      await expect(
        rejectEntry({
          config: arrayConfig(),
          cwd: dir,
          locale: "de",
          key: "gamma",
          expectedValue: "[de] Gamma",
        }),
      ).rejects.toMatchObject({ code: "TARGET_UNWRITABLE" });
    } finally {
      await chmod(join(dir, "b/de"), 0o700);
    }

    expect(await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE])).toEqual(before);
  });
});

describe("value replace over several patterns", () => {
  it("previews both files and applies each entry into its owner", async () => {
    const dir = await translated();
    const config = arrayConfig();

    const preview = await previewValueReplace({ config, cwd: dir, find: "[de]", replace: "DE" });

    expect(preview.entries.map((entry) => entry.key).sort()).toEqual([
      "alpha",
      "beta",
      "delta",
      "gamma",
    ]);
    const before = await bytesOf(dir, [A_DE, A_EN, B_EN]);
    const refs = preview.entries
      .filter((entry) => entry.key === "gamma")
      .map(({ locale, key, valueHash }) => ({ locale, key, valueHash }));

    const applied = await applyValueReplace({
      config,
      cwd: dir,
      find: "[de]",
      replace: "DE",
      actor: "human",
      entries: refs,
    });

    expect(applied.counts.applied).toBe(1);
    expect(await tree(dir, B_DE)).toMatchObject({ gamma: "DE Gamma" });
    expect(await bytesOf(dir, [A_DE, A_EN, B_EN])).toEqual(before);
  });

  it("names which files were written when a later file fails", async () => {
    const dir = await translated();
    const config = arrayConfig();
    const preview = await previewValueReplace({ config, cwd: dir, find: "[de]", replace: "DE" });
    const refs = preview.entries.map(({ locale, key, valueHash }) => ({ locale, key, valueHash }));
    await chmod(join(dir, "b/de"), 0o500);
    try {
      const applied = await applyValueReplace({
        config,
        cwd: dir,
        find: "[de]",
        replace: "DE",
        actor: "human",
        entries: refs,
      });

      expect(applied.localeFailures).toEqual([
        expect.objectContaining({
          locale: "de",
          code: "TARGET_UNWRITABLE",
          fileWritten: true,
          files: [
            { file: A_DE, written: true },
            { file: B_DE, written: false },
          ],
        }),
      ]);
      expect(applied.outcomes.filter((outcome) => outcome.status === "applied")).toHaveLength(2);
      expect(await tree(dir, A_DE)).toMatchObject({ alpha: "DE Alpha", beta: "DE Beta" });
      expect(await tree(dir, B_DE)).toMatchObject({ gamma: "[de] Gamma" });
    } finally {
      await chmod(join(dir, "b/de"), 0o700);
    }
  });
});

describe("value replace over several patterns: a lock lost after every file was written", () => {
  it("still names every written file", async () => {
    const dir = await translated();
    const config = arrayConfig();
    const preview = await previewValueReplace({ config, cwd: dir, find: "[de]", replace: "DE" });
    const refs = preview.entries.map(({ locale, key, valueHash }) => ({ locale, key, valueHash }));
    let provenanceWrites = 0;
    const fs: SdkFs = {
      ...defaultFs,
      writeFile: async (path, data) => {
        await defaultFs.writeFile(path, data);
        if (path.endsWith("verbatra.provenance.json")) {
          provenanceWrites += 1;
          if (provenanceWrites === 2) {
            await rm(localeLockPath(dir, "de"), { force: true });
          }
        }
      },
    };

    const applied = await applyValueReplace(
      { config, cwd: dir, find: "[de]", replace: "DE", actor: "human", entries: refs },
      { fs },
    );

    expect(applied.localeFailures).toEqual([
      expect.objectContaining({
        locale: "de",
        code: "LOCK_CONTENDED",
        fileWritten: true,
        files: [
          { file: A_DE, written: true },
          { file: B_DE, written: true },
        ],
      }),
    ]);
  });
});

describe("lock state, key limits and reserved paths over several patterns", () => {
  it("reads lock state over the merged key set", async () => {
    const dir = await translated();

    const state = await lockState({ config: arrayConfig(), cwd: dir });

    expect(state).toMatchObject({ exists: true });
    expect(state.exists && state.locales[0]).toMatchObject({ locale: "de", keyCount: 4 });
  });

  it("accepts a key limit for a key of the second source file", async () => {
    const dir = await translated();

    const result = await setKeyLengthLimit({
      config: arrayConfig(),
      cwd: dir,
      key: "gamma",
      maxLength: 40,
    });

    expect(result).toMatchObject({ key: "gamma", maxLength: 40 });
    await expect(
      setKeyLengthLimit({ config: arrayConfig(), cwd: dir, key: "nope", maxLength: 40 }),
    ).rejects.toMatchObject({ code: "UNKNOWN_KEY" });
  });

  it("reserves every pattern's file for every locale", () => {
    const config = arrayConfig();
    const resolver = createLocalePathResolver("/proj", config);

    const reserved = [...reservedProjectPaths({ cwd: "/proj", config, resolver }).values()]
      .filter((entry) => entry.kind === "locale-file")
      .map((entry) => entry.path)
      .sort();

    expect(reserved).toEqual([
      "/proj/a/de/m.json",
      "/proj/a/en/m.json",
      "/proj/b/de/m.json",
      "/proj/b/en/m.json",
    ]);
  });
});

async function lockKeys(dir: string): Promise<Record<string, string>> {
  const lock = JSON.parse(await text(dir, LOCK)) as { locales: { de: Record<string, string> } };
  return lock.locales.de;
}

async function misplacedGamma(patterns: readonly string[]): Promise<string> {
  const dir = await translated(patterns);
  await put(dir, B_DE, { delta: "[de] Delta" });
  await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "[de] Gamma" });
  const { gamma: _gamma, ...rest } = await lockKeys(dir);
  await put(dir, LOCK, { version: 1, locales: { de: rest } });
  return dir;
}

async function filledHandoff(
  dir: string,
  keys: readonly string[],
  patterns?: readonly string[],
): Promise<string> {
  const out = join(dir, "handoff");
  await exportWorkbook({
    config: arrayConfig({}, patterns),
    cwd: dir,
    format: "csv",
    includeUnchanged: true,
    out,
  });
  for (const file of (await readdir(out)).filter((name) => name.endsWith(".csv"))) {
    const [header = "", ...rows] = (await text(out, file))
      .split("\n")
      .filter((line) => line !== "");
    const filled = rows.map((row) => {
      const cells = row.split(",");
      if (keys.includes(cells[0] ?? "")) {
        cells[4] = `IMPORT ${cells[1] ?? ""}`;
      }
      return cells.join(",");
    });
    await writeFile(join(out, file), `${[header, ...filled].join("\n")}\n`, "utf8");
  }
  return out;
}

describe("workbook exchange over several patterns", () => {
  it("exports rows for the keys of both source files, sorted by key", async () => {
    const dir = await translated();
    const out = join(dir, "handoff");

    await exportWorkbook({
      config: arrayConfig(),
      cwd: dir,
      format: "csv",
      includeUnchanged: true,
      out,
    });

    const keys = (await text(out, "de.csv"))
      .split("\n")
      .slice(1)
      .filter((line) => line !== "")
      .map((line) => line.split(",")[0]);
    expect(keys).toEqual(["alpha", "beta", "delta", "gamma"]);
  });

  it("imports a row into its owning file and leaves the other target file untouched", async () => {
    const dir = await translated();
    const handoff = await filledHandoff(dir, ["gamma"]);
    const before = await bytesOf(dir, [A_DE, A_EN, B_EN]);

    const summary = await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });

    expect(summary.failed).toEqual([]);
    expect(await tree(dir, B_DE)).toMatchObject({ gamma: "IMPORT Gamma" });
    expect(await bytesOf(dir, [A_DE, A_EN, B_EN])).toEqual(before);
    const lock = JSON.parse(await text(dir, LOCK)) as { locales: { de: Record<string, string> } };
    expect(Object.keys(lock.locales.de).sort()).toEqual(["alpha", "beta", "delta", "gamma"]);
    const provenance = JSON.parse(await text(dir, PROVENANCE)) as {
      locales: { de: Record<string, { origin: string }> };
    };
    expect(provenance.locales.de.gamma?.origin).toBe("import");
    expect(provenance.locales.de.alpha?.origin).toBe("machine");
  });

  it("imports a row for a key that sits only in a non-owner file into the owner", async () => {
    const dir = await translated();
    await put(dir, B_DE, { delta: "[de] Delta" });
    await put(dir, A_DE, { alpha: "[de] Alpha", beta: "[de] Beta", gamma: "verirrt" });
    const handoff = await filledHandoff(dir, ["gamma"]);
    const copy = await text(dir, A_DE);

    const summary = await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });

    expect(summary.failed).toEqual([]);
    expect(await tree(dir, B_DE)).toEqual({ delta: "[de] Delta", gamma: "IMPORT Gamma" });
    expect(await text(dir, A_DE)).toBe(copy);
  });

  it("refuses a row whose key neither source file holds, writing nothing", async () => {
    const dir = await translated();
    const handoff = await filledHandoff(dir, []);
    const csv = await text(handoff, "de.csv");
    await writeFile(
      join(handoff, "de.csv"),
      `${csv}ghost,Ghost,,new,Geist,0000000000000000,,ok,\n`,
      "utf8",
    );
    const before = await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE]);

    const summary = await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });

    expect(summary.failed).toEqual(["de"]);
    expect(await bytesOf(dir, [A_DE, B_DE, LOCK, PROVENANCE])).toEqual(before);
  });

  it("yields the same lock and provenance whichever order the patterns are listed in, recording no entry for a misplaced key without one", async () => {
    const results: string[][] = [];
    for (const patterns of [
      [PATTERN_A, PATTERN_B],
      [PATTERN_B, PATTERN_A],
    ]) {
      const dir = await misplacedGamma(patterns);
      const handoff = await filledHandoff(dir, ["alpha"], patterns);
      const summary = await importWorkbook({
        config: arrayConfig({}, patterns),
        cwd: dir,
        workbook: handoff,
      });
      expect(summary.failed).toEqual([]);
      expect(Object.keys(await lockKeys(dir))).not.toContain("gamma");
      results.push(await Promise.all([text(dir, LOCK), text(dir, PROVENANCE)]));
    }

    expect(results[1]).toEqual(results[0]);
  });

  it("records no lock entry for a key held only in a file that does not own it", async () => {
    const dir = await misplacedGamma([PATTERN_A, PATTERN_B]);
    const handoff = await filledHandoff(dir, ["alpha"]);

    await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });

    const keys = await lockKeys(dir);
    expect(Object.keys(keys).sort()).toEqual(["alpha", "beta", "delta"]);
  });

  it("keeps the lock entry of a key a later pattern owns but its file lacks when that file fails", async () => {
    const dir = await translated();
    await put(dir, B_DE, { delta: "[de] Delta" });
    const handoff = await filledHandoff(dir, ["alpha", "gamma"]);
    await chmod(join(dir, "b/de"), 0o500);
    let summary: Awaited<ReturnType<typeof importWorkbook>>;
    try {
      summary = await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });
    } finally {
      await chmod(join(dir, "b/de"), 0o700);
    }

    expect(summary.failed).toEqual(["de"]);
    expect(summary.locales[0]?.error?.message).toContain(B_DE);
    expect(await tree(dir, A_DE)).toMatchObject({ alpha: "IMPORT Alpha" });
    expect(await tree(dir, B_DE)).not.toHaveProperty("gamma");
    const lock = JSON.parse(await text(dir, LOCK)) as { locales: { de: Record<string, string> } };
    expect(Object.keys(lock.locales.de).sort()).toEqual(["alpha", "beta", "delta", "gamma"]);
  });

  it("drops the stale lock entry of an owned key no target file holds, whichever pattern owns it", async () => {
    const single = await makeTempDir();
    await put(single, "x/en/m.json", {
      alpha: "Alpha",
      beta: "Beta",
      gamma: "Gamma",
      delta: "Delta",
    });
    const singleConfig = baseConfig({ files: { pattern: "x/{locale}/m.json" } });
    await translate({ config: singleConfig, cwd: single }, { createProvider: stubCreate });
    await put(single, "x/de/m.json", {
      alpha: "[de] Alpha",
      beta: "[de] Beta",
      delta: "[de] Delta",
    });
    const singleOut = join(single, "handoff");
    await exportWorkbook({
      config: singleConfig,
      cwd: single,
      format: "csv",
      includeUnchanged: true,
      out: singleOut,
    });
    const csv = (await text(singleOut, "de.csv")).split("\n");
    const filled = csv.map((row, index) => {
      const cells = row.split(",");
      if (index > 0 && cells[0] === "alpha") {
        cells[4] = "IMPORT Alpha";
      }
      return cells.join(",");
    });
    await writeFile(join(singleOut, "de.csv"), filled.join("\n"), "utf8");
    await importWorkbook({ config: singleConfig, cwd: single, workbook: singleOut });
    const expected = Object.keys(await lockKeys(single)).sort();
    expect(expected).not.toContain("gamma");

    for (const patterns of [
      [PATTERN_B, PATTERN_A],
      [PATTERN_A, PATTERN_B],
    ]) {
      const dir = await translated(patterns);
      await put(dir, B_DE, { delta: "[de] Delta" });
      const handoff = await filledHandoff(dir, ["alpha"], patterns);

      const summary = await importWorkbook({
        config: arrayConfig({}, patterns),
        cwd: dir,
        workbook: handoff,
      });

      expect(summary.failed).toEqual([]);
      expect(Object.keys(await lockKeys(dir)).sort()).toEqual(expected);
    }
  });

  it("keeps the first file committed when the second file cannot be written", async () => {
    const dir = await translated();
    const handoff = await filledHandoff(dir, ["alpha", "gamma"]);
    await chmod(join(dir, "b/de"), 0o500);
    try {
      const summary = await importWorkbook({ config: arrayConfig(), cwd: dir, workbook: handoff });

      expect(summary.failed).toEqual(["de"]);
      expect(await tree(dir, A_DE)).toMatchObject({ alpha: "IMPORT Alpha" });
      expect(await tree(dir, B_DE)).toMatchObject({ gamma: "[de] Gamma" });
      const lock = JSON.parse(await text(dir, LOCK)) as {
        locales: { de: Record<string, string> };
      };
      expect(Object.keys(lock.locales.de).sort()).toEqual(["alpha", "beta", "delta", "gamma"]);
    } finally {
      await chmod(join(dir, "b/de"), 0o700);
    }
  });
});

describe("tmx import over several patterns", () => {
  it("reads the merged source for the plural flags and writes no locale file", async () => {
    const dir = await translated();
    await writeFile(
      join(dir, "memory.tmx"),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<tmx version="1.4">',
        '  <header srclang="en" creationtool="probe" creationtoolversion="1" segtype="block" o-tmf="probe" adminlang="en" datatype="plaintext"/>',
        "  <body>",
        '    <tu><tuv xml:lang="en"><seg>Gamma</seg></tuv><tuv xml:lang="de"><seg>Gamma aus TM</seg></tuv></tu>',
        "  </body>",
        "</tmx>",
      ].join("\n"),
      "utf8",
    );
    const before = await bytesOf(dir, [A_DE, B_DE, A_EN, B_EN]);

    const result = await importTmx({ config: arrayConfig(), file: "memory.tmx", cwd: dir });

    expect(result).toMatchObject({ units: 1 });
    expect(await bytesOf(dir, [A_DE, B_DE, A_EN, B_EN])).toEqual(before);
  });
});
