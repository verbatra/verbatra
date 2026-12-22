import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { baseConfig, makeStubProvider, makeTempDir, writeJsonFile } from "../test-support.js";
import { localeValuesPage } from "./locale-values-page.js";
import { provenanceReport } from "./provenance-report.js";
import { provenanceReportPage } from "./provenance-report-page.js";
import { reviewQueue } from "./review-queue.js";
import { translate } from "./translate-project.js";

const PATTERNS = ["locales/{locale}/common.json", "locales/{locale}/admin.json"];
const MERGED_ORDER = ["alpha", "beta", "gamma", "delta"];

function multiConfig(): VerbatraConfig {
  return baseConfig({ files: { pattern: PATTERNS } });
}

async function put(dir: string, path: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeJsonFile(join(dir, path), value);
}

async function translatedProject(): Promise<string> {
  const dir = await makeTempDir();
  await put(dir, "locales/en/common.json", { alpha: "Alpha", beta: "Beta" });
  await put(dir, "locales/en/admin.json", { gamma: "Gamma", delta: "Delta" });
  await translate(
    { config: multiConfig(), cwd: dir },
    { createProvider: () => makeStubProvider().provider },
  );
  return dir;
}

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "paging-test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flows that page or queue over several patterns", () => {
  it("reviewQueue lists the machine values in merged order", async () => {
    const cwd = await translatedProject();

    const queue = await reviewQueue({ config: multiConfig(), cwd });

    expect(queue.available).toBe(true);
    const keys = queue.available ? queue.locales[0]?.needsReview.map((entry) => entry.key) : [];
    expect(keys).toEqual(MERGED_ORDER);
  });

  it("provenanceReport and its pages walk the same merged order, the cursor stable across pages", async () => {
    const cwd = await translatedProject();
    const whole = await provenanceReport({ config: multiConfig(), cwd });
    const wholeKeys = whole.available
      ? (whole.locales[0]?.entries.map((entry) => entry.key) ?? [])
      : [];

    const walked: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await provenanceReportPage({
        config: multiConfig(),
        cwd,
        limit: 3,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      if (!page.available) {
        throw new Error("expected a report");
      }
      const entries = page.locales[0]?.entries ?? [];
      sizes.push(entries.length);
      walked.push(...entries.map((entry) => entry.key));
      cursor = page.nextCursor;
    } while (cursor !== undefined);

    expect(wholeKeys).toEqual(MERGED_ORDER);
    expect(walked).toEqual(MERGED_ORDER);
    expect(sizes).toEqual([3, 1]);
  });

  it("localeValuesPage walks the merged keys once, in merged order, across pages", async () => {
    const cwd = await translatedProject();

    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await localeValuesPage({
        config: multiConfig(),
        cwd,
        limit: 3,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      walked.push(...page.locales.flatMap((locale) => locale.entries.map((entry) => entry.key)));
      cursor = page.nextCursor;
    } while (cursor !== undefined);

    expect(walked).toEqual(MERGED_ORDER);
  });
});
