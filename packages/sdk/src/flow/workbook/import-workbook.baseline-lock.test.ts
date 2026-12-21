import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { contentHash, type TranslationEntry } from "@verbatra/core";
import { buildDelimited, readDelimited } from "@verbatra/exchange";
import { describe, expect, it } from "vitest";
import { localeLockPath } from "../../lock/locale-write-lock.js";
import { lockFilePath } from "../../lock/lock-file.js";
import { baseConfig, makeTempDir, readJsonFile, writeJsonFile } from "../../test-support.js";
import { exportWorkbook } from "./export-workbook.js";
import { importWorkbook } from "./import-workbook.js";

const config = () => baseConfig({ targetLocales: ["de"], format: "i18next-json" });

function entryOf(value: string): TranslationEntry {
  return { key: "k", namespace: "en", value, placeholders: [], isPlural: false };
}

async function handoffWithBlankRow(): Promise<string> {
  const dir = await makeTempDir();
  await mkdir(join(dir, "locales"));
  await writeJsonFile(join(dir, "locales", "en.json"), { a: "A", b: "B new" });
  await writeJsonFile(join(dir, "locales", "de.json"), { a: "Aa", b: "Bb" });
  await writeJsonFile(lockFilePath(dir), {
    version: 1,
    locales: { de: { a: contentHash(entryOf("A")), b: contentHash(entryOf("B old")) } },
  });
  await exportWorkbook({ config: config(), cwd: dir, format: "csv", out: "handoff" });
  const path = join(dir, "handoff", "de.csv");
  const data = readDelimited({ text: await readFile(path, "utf8"), locale: "de", format: "csv" });
  const rows = (data.sheets[0]?.rows ?? []).map((row) =>
    row.key === "b" ? { ...row, translation: "" } : { ...row, translation: "Aneu" },
  );
  await writeFile(path, buildDelimited({ locale: "de", rows }, "csv"), "utf8");
  return dir;
}

describe("importWorkbook: the baseline is read under the locale write lock", () => {
  it("keeps a lock entry another writer recorded while the import waited for the lock", async () => {
    const dir = await handoffWithBlankRow();
    const guard = localeLockPath(dir, "de");
    await mkdir(dirname(guard), { recursive: true });
    await writeFile(
      guard,
      JSON.stringify({ pid: 9999, acquiredAt: "2026-07-18T00:00:00.000Z" }),
      "utf8",
    );
    const recordedByOther = contentHash(entryOf("B new"));
    const waits: string[] = [];
    let concurrentWriter: Promise<void> | undefined;
    const releaseWriter = (lockPath: string): void => {
      waits.push(lockPath);
      concurrentWriter ??= writeJsonFile(lockFilePath(dir), {
        version: 1,
        locales: { de: { a: contentHash(entryOf("A")), b: recordedByOther } },
      }).then(() => rm(guard, { force: true }));
    };

    const summary = await importWorkbook({
      config: config(),
      cwd: dir,
      workbook: "handoff",
      format: "csv",
      onLockWait: (event) => releaseWriter(event.lockPath),
    });
    await concurrentWriter;

    expect(waits.length).toBeGreaterThan(0);
    expect(waits.every((lockPath) => lockPath === guard)).toBe(true);
    expect(summary.succeeded).toEqual(["de"]);
    expect(await readJsonFile(lockFilePath(dir))).toMatchObject({
      locales: { de: { b: recordedByOther } },
    });
  });
});
