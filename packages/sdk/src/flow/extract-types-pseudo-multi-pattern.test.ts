import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtractionConfig } from "../config/extraction-config.js";
import { baseConfig, makeTempDir, readJsonFile } from "../test-support.js";
import { diff } from "./diff.js";
import { doctor } from "./doctor.js";
import { extract } from "./extract.js";
import { generateTypes } from "./generate-types.js";
import { pseudolocalize } from "./pseudo.js";

const EXTRACT_CONFIG = { framework: "i18next", roots: ["src"] } satisfies ExtractionConfig;

const PATTERNS = ["a/{locale}.json", "b/{locale}.json"];

async function put(cwd: string, file: string, content: string): Promise<void> {
  await mkdir(dirname(join(cwd, file)), { recursive: true });
  await writeFile(join(cwd, file), content, "utf8");
}

async function project(): Promise<string> {
  const cwd = await makeTempDir();
  await put(cwd, "a/en.json", JSON.stringify({ home: "Home {{name}}" }));
  await put(
    cwd,
    "b/en.json",
    JSON.stringify({ footer: "Footer", item_one: "{{count}} item", item_other: "{{count}} items" }),
  );
  await put(cwd, "src/app.ts", 't("home"); t("footer"); t("brand.new", "New");');
  return cwd;
}

function arrayConfig(overrides: Record<string, unknown> = {}) {
  return baseConfig({ files: { pattern: PATTERNS }, extract: EXTRACT_CONFIG, ...overrides });
}

describe("extract with several files.pattern entries", () => {
  it("refuses a write run before any code root is read", async () => {
    const cwd = await project();
    let scanned = false;

    await expect(
      extract(
        { config: arrayConfig(), cwd },
        {
          createExtractor: () => {
            scanned = true;
            throw new Error("must not be reached");
          },
        },
      ),
    ).rejects.toMatchObject({
      code: "EXTRACT_MULTI_PATTERN_UNSUPPORTED",
      message: expect.stringContaining("2 files.pattern entries"),
    });
    expect(scanned).toBe(false);
    expect(await readJsonFile(join(cwd, "a/en.json"))).toEqual({ home: "Home {{name}}" });
  });

  it("names the workaround in the refusal for SDK callers and CLI users", async () => {
    const cwd = await project();

    const error = await extract({ config: arrayConfig(), cwd }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "EXTRACT_MULTI_PATTERN_UNSUPPORTED" });
    const { message } = error as Error;
    expect(message).toContain("a separate config per location (CLI: --cwd)");
    expect(message).toContain("dry run");
    expect(message).toContain("has no owning file");
  });

  it("refuses a dry run when one pattern's source file is missing", async () => {
    const cwd = await project();
    await rm(join(cwd, "b/en.json"));

    await expect(extract({ config: arrayConfig(), cwd, dryRun: true })).rejects.toMatchObject({
      code: "SOURCE_UNREADABLE",
      message: expect.stringContaining("b/en.json"),
    });
  });

  it("previews over the merged source: keys held by either file are present", async () => {
    const cwd = await project();

    const result = await extract({ config: arrayConfig(), cwd, dryRun: true });

    expect(result.added.map((key) => key.key)).toEqual(["brand.new"]);
    expect(result.existingKeys).toBe(2);
    expect(result.written).toBe(false);
    expect(result.sourcePath).toBe("a/en.json");
    expect(result.sourcePaths).toEqual(["a/en.json", "b/en.json"]);
  });

  it("leaves sourcePaths out for one pattern", async () => {
    const cwd = await project();

    const result = await extract({
      config: baseConfig({ files: { pattern: "a/{locale}.json" }, extract: EXTRACT_CONFIG }),
      cwd,
      dryRun: true,
    });

    expect(result).not.toHaveProperty("sourcePaths");
  });

  it("serves the read-only uses over the merged source", async () => {
    const cwd = await project();

    const summary = await diff({ config: arrayConfig(), cwd, unused: true });
    await put(
      cwd,
      ".verbatrarc.json",
      JSON.stringify({
        sourceLocale: "en",
        targetLocales: ["de"],
        format: "i18next-json",
        files: { pattern: PATTERNS },
        provider: { id: "anthropic", options: { model: "claude-test", maxTokens: 1024 } },
        extract: EXTRACT_CONFIG,
      }),
    );
    const checks = await doctor({ cwd, literals: true });

    expect(JSON.stringify(summary.unused)).not.toMatch(/"home"|"footer"/);
    expect(checks.checks.map((check) => [check.id, check.status])).toEqual([
      ["config", "pass"],
      ["untranslated-literals", "pass"],
    ]);
  });
});

describe("generateTypes with several files.pattern entries", () => {
  it("declares one flat union over the merged source and lists every file in the header", async () => {
    const cwd = await project();

    const result = await generateTypes({ config: arrayConfig(), cwd });

    expect(result.keys).toBe(5);
    expect(result.sourcePath).toBe("a/en.json");
    expect(result.sourcePaths).toEqual(["a/en.json", "b/en.json"]);
    const text = await readFile(result.path, "utf8");
    expect(text.split("\n")[0]).toContain("a/en.json, b/en.json (i18next-json)");
    expect(text).toContain('"home"');
    expect(text).toContain('"footer"');
  });

  it("keeps one pattern's header and result shape unchanged", async () => {
    const cwd = await project();

    const result = await generateTypes({
      config: baseConfig({ files: { pattern: "a/{locale}.json" } }),
      cwd,
    });

    expect(result).not.toHaveProperty("sourcePaths");
    expect((await readFile(result.path, "utf8")).split("\n")[0]).toMatch(
      / a\/en\.json \(i18next-json\)\. Do not edit by hand\.$/,
    );
  });

  it("refuses an output that is a target locale file of any pattern", async () => {
    const cwd = await project();
    await put(cwd, "b/de.json", "{}");

    await expect(
      generateTypes({ config: arrayConfig(), cwd, out: "b/de.json" }),
    ).rejects.toMatchObject({ code: "TYPES_OUTPUT_CONFLICT" });
  });

  it("refuses an output that is any pattern's locale file", async () => {
    const cwd = await project();

    await expect(
      generateTypes({ config: arrayConfig(), cwd, out: "b/en.json" }),
    ).rejects.toMatchObject({ code: "TYPES_OUTPUT_CONFLICT" });
  });
});

describe("pseudolocalize with several files.pattern entries", () => {
  it("writes one file per pattern, each holding that pattern's entries", async () => {
    const cwd = await project();

    const result = await pseudolocalize({ config: arrayConfig(), cwd });

    const root = join(cwd, ".verbatra-local/pseudo");
    expect(result.paths).toEqual([join(root, "a/en-XA.json"), join(root, "b/en-XA.json")]);
    expect(result.path).toBe(result.paths?.[0]);
    expect(Object.keys((await readJsonFile(join(root, "a/en-XA.json"))) as object)).toEqual([
      "home",
    ]);
    expect(Object.keys((await readJsonFile(join(root, "b/en-XA.json"))) as object).sort()).toEqual([
      "footer",
      "item_one",
      "item_other",
    ]);
    expect(result.entries).toBe(4);
    expect(result.written).toBe(true);

    const second = await pseudolocalize({ config: arrayConfig(), cwd });
    expect(second.written).toBe(false);
  });

  it("sends bidi generated plural forms to the file that owns the family", async () => {
    const cwd = await project();

    await pseudolocalize({ config: arrayConfig(), cwd, mode: "bidi" });

    const root = join(cwd, ".verbatra-local/pseudo");
    const a = Object.keys((await readJsonFile(join(root, "a/ar-XB.json"))) as object);
    const b = Object.keys((await readJsonFile(join(root, "b/ar-XB.json"))) as object);
    expect(a).toEqual(["home"]);
    expect(b).toEqual(expect.arrayContaining(["item_zero", "item_two", "item_few", "item_many"]));
  });

  it("refuses an output beside any pattern's locale files", async () => {
    const cwd = await project();

    await expect(pseudolocalize({ config: arrayConfig(), cwd, out: "." })).rejects.toMatchObject({
      code: "PSEUDO_OUTPUT_CONFLICT",
    });
  });

  it("refuses a link that carries only the second pattern's output into its locale directory", async () => {
    const cwd = await project();
    await mkdir(join(cwd, "pseudo"));
    await symlink(join(cwd, "b"), join(cwd, "pseudo/b"), "dir");

    await expect(
      pseudolocalize({ config: arrayConfig(), cwd, out: "pseudo" }),
    ).rejects.toMatchObject({
      code: "PSEUDO_OUTPUT_CONFLICT",
      message: expect.stringContaining('the locale file for "en"'),
    });
    expect(await readdir(join(cwd, "b"))).toEqual(["en.json"]);
  });

  it("reports which files were written, and rewrites only the one whose source changed", async () => {
    const cwd = await project();
    const config = arrayConfig();
    const root = join(cwd, ".verbatra-local/pseudo");
    await pseudolocalize({ config, cwd });
    await put(cwd, "a/en.json", JSON.stringify({ home: "Welcome {{name}}" }));

    const result = await pseudolocalize({ config, cwd });

    expect(result.writtenPaths).toEqual([join(root, "a/en-XA.json")]);
    expect(result.written).toBe(true);
    const idle = await pseudolocalize({ config, cwd });
    expect(idle.writtenPaths).toEqual([]);
  });

  it("leaves paths and writtenPaths out for one pattern", async () => {
    const cwd = await project();

    const result = await pseudolocalize({
      config: baseConfig({ files: { pattern: "a/{locale}.json" } }),
      cwd,
    });

    expect(result).not.toHaveProperty("paths");
    expect(result).not.toHaveProperty("writtenPaths");
  });
});
