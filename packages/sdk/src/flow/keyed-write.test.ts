import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createI18nextJsonAdapter } from "@verbatra/format-adapters";
import { describe, expect, it } from "vitest";
import { defaultFs } from "../fs.js";
import { baseConfig, makeTempDir, writeJsonFile } from "../test-support.js";
import { planKeyedWrites } from "./keyed-write.js";

async function put(dir: string, file: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeJsonFile(join(dir, file), value);
}

describe("planKeyedWrites", () => {
  it("refuses a key that no source file holds", async () => {
    const dir = await makeTempDir();
    await put(dir, "a/en/m.json", { alpha: "Alpha" });
    await put(dir, "b/en/m.json", { gamma: "Gamma" });
    const config = baseConfig({ files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] } });
    const target = { locale: "de", namespace: "", format: config.format, entries: new Map() };
    const entry = { key: "ghost", namespace: "", value: "x", placeholders: [], isPlural: false };

    await expect(
      planKeyedWrites(
        { cwd: dir, config, adapter: createI18nextJsonAdapter(), fs: defaultFs, locale: "de" },
        target,
        [{ key: "ghost", entry }],
      ),
    ).rejects.toMatchObject({ code: "UNKNOWN_KEY" });
  });

  it("returns one file with no multi flag for a single pattern", async () => {
    const dir = await makeTempDir();
    const config = baseConfig();
    const target = { locale: "de", namespace: "", format: config.format, entries: new Map() };

    const plan = await planKeyedWrites(
      { cwd: dir, config, adapter: createI18nextJsonAdapter(), fs: defaultFs, locale: "de" },
      target,
      [],
    );

    expect(plan.multi).toBe(false);
    expect(plan.files.map((file) => file.label)).toEqual(["locales/de.json"]);
  });
});
