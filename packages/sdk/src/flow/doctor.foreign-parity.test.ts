import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedConfig } from "../config/load-config.js";
import type { VerbatraConfig } from "../config/schema.js";
import { makeStubProvider } from "../test-support.js";
import { doctor } from "./doctor.js";
import { translate } from "./translate-project.js";

const config = {
  sourceLocale: "de",
  targetLocales: ["en"],
  format: "i18next-json",
  files: { pattern: ["a/{locale}.json", "b/{locale}.json"] },
  provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
} as VerbatraConfig;

let root: string;

beforeEach(async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "parity-key");
  root = await mkdtemp(join(tmpdir(), "verbatra-doctor-parity-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, content: unknown): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), JSON.stringify(content), "utf8");
}

describe("doctor and translate agree on the lock entries a list config drops", () => {
  it("counts the same keys with a misplaced key and a stray copy present", async () => {
    await put("a/de.json", { x: "Ex" });
    await put("b/de.json", { y: "Why" });
    await put("a/en.json", { y: "Why", x: "Ex" });
    await put("b/en.json", { x: "Ex" });
    await put("verbatra.lock.json", {
      version: 1,
      locales: { en: { x: "0".repeat(16), y: "0".repeat(16), ghost: "0".repeat(16), ghost2: "1" } },
    });
    const loaded: LoadedConfig = {
      config,
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const advice = await doctor({ cwd: root }, { loadConfig: async () => loaded });
    const detail = advice.checks.find((entry) => entry.id === "locale-state")?.detail ?? "";
    const doctorCount = Number(/"en" (\d+)/.exec(detail)?.[1]);
    const summary = await translate(
      { config, cwd: root },
      { createProvider: () => makeStubProvider().provider },
    );
    const notice = summary.locales[0]?.notices.find(
      (entry) => entry.code === "LOCK_ENTRIES_DROPPED",
    );
    const translateCount = Number(/^(\d+) key/.exec(notice?.message ?? "")?.[1]);

    expect(doctorCount).toBe(2);
    expect(translateCount).toBe(doctorCount);
  });
});
