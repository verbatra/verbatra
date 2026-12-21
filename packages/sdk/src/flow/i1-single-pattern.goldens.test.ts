import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import { makeStubProvider, makeTempDir } from "../test-support.js";
import { check } from "./check.js";
import { diff } from "./diff.js";
import { doctor } from "./doctor.js";
import { generateTypes } from "./generate-types.js";
import { pseudolocalize } from "./pseudo.js";
import { translate } from "./translate-project.js";
import { exportWorkbook } from "./workbook/export-workbook.js";

const GOLDEN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "i1-goldens");

interface Fixture {
  readonly name: string;
  readonly config: VerbatraConfig;
  readonly files: Readonly<Record<string, string>>;
  readonly localeFiles: readonly string[];
}

const I18NEXT_SOURCE = `${JSON.stringify(
  {
    greeting: "Hello {{name}}",
    farewell: "Goodbye",
    nested: { title: "Title", body: "Read <b>this</b> now" },
    items_one: "{{count}} item",
    items_other: "{{count}} items",
  },
  null,
  2,
)}\n`;

const I18NEXT_DE = `${JSON.stringify({ farewell: "Tschuess", legacy: "Alt" }, null, 2)}\n`;

const PROPERTIES_SOURCE = [
  "greeting=Hello {0}",
  "farewell=Goodbye",
  "menu.title=Title",
  "menu.body=Read this now",
  "",
].join("\n");

const PROPERTIES_DE = ["farewell=Tschuess", "legacy=Alt", ""].join("\n");

const FIXTURES: readonly Fixture[] = [
  {
    name: "i18next-json",
    config: {
      sourceLocale: "en",
      targetLocales: ["de", "fr"],
      format: "i18next-json",
      files: { pattern: "locales/{locale}.json" },
      provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
    },
    files: { "locales/en.json": I18NEXT_SOURCE, "locales/de.json": I18NEXT_DE },
    localeFiles: ["locales/en.json", "locales/de.json", "locales/fr.json"],
  },
  {
    name: "properties",
    config: {
      sourceLocale: "en",
      targetLocales: ["de", "fr"],
      format: "properties",
      files: { pattern: "i18n/messages_{locale}.properties" },
      provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
    },
    files: {
      "i18n/messages_en.properties": PROPERTIES_SOURCE,
      "i18n/messages_de.properties": PROPERTIES_DE,
    },
    localeFiles: [
      "i18n/messages_en.properties",
      "i18n/messages_de.properties",
      "i18n/messages_fr.properties",
    ],
  },
];

const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

const ICU_VERSIONS = /ICU \d+(?:\.\d+)* \(CLDR \d+(?:\.\d+)*\)/g;

let projectDir: string;
let aliases: readonly string[];

function normalize(text: string): string {
  let out = text;
  for (const alias of aliases) {
    out = out.split(alias).join("<ROOT>");
  }
  return out
    .replace(TIMESTAMP, "<TIMESTAMP>")
    .replace(ICU_VERSIONS, "ICU <VERSION> (CLDR <VERSION>)");
}

function asJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function readIfPresent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "<ABSENT>\n";
  }
}

async function listFiles(dir: string): Promise<readonly string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

async function expectGolden(fixture: string, name: string, actual: string): Promise<void> {
  const path = join(GOLDEN_ROOT, fixture, `${name}.golden`);
  expect(actual).toBe(await readFile(path, "utf8"));
}

async function seed(fixture: Fixture): Promise<void> {
  for (const [file, content] of Object.entries(fixture.files)) {
    await mkdir(dirname(join(projectDir, file)), { recursive: true });
    await writeFile(join(projectDir, file), content, "utf8");
  }
  await writeFile(join(projectDir, ".verbatrarc.json"), JSON.stringify(fixture.config), "utf8");
}

async function pinTree(fixture: string, prefix: string, dir: string): Promise<void> {
  const actual = await listFiles(join(projectDir, dir));
  const pinned = (await listFiles(join(GOLDEN_ROOT, fixture, prefix))).map((file) =>
    file.replace(/\.golden$/, ""),
  );
  expect(actual).toEqual(pinned);
  for (const file of actual) {
    const text = await readFile(join(projectDir, dir, file), "utf8");
    await expectGolden(fixture, `${prefix}/${file}`, normalize(text));
  }
}

beforeEach(async () => {
  projectDir = await makeTempDir();
  aliases = [...new Set([await realpath(projectDir), projectDir])].sort(
    (a, b) => b.length - a.length,
  );
  vi.stubEnv("ANTHROPIC_API_KEY", "i1-golden-key");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(projectDir, { recursive: true, force: true });
});

describe.each(FIXTURES)("I1 single-pattern goldens: $name", (fixture) => {
  it("pins every output byte of a single-string files.pattern", async () => {
    await seed(fixture);
    const stub = makeStubProvider();
    const deps = { createProvider: () => stub.provider };
    const pin = async (name: string, value: unknown): Promise<void> =>
      expectGolden(fixture.name, name, normalize(asJson(value)));
    const { config } = fixture;
    const cwd = projectDir;

    await pin("before/check.json", await check({ config, cwd }));
    await pin("before/check-qa.json", await check({ config, cwd, qa: true }));
    await pin("before/diff.json", await diff({ config, cwd }));
    await pin(
      "before/translate-dry-run.json",
      await translate({ config, cwd, dryRun: true }, deps),
    );
    await pin("before/doctor.json", await doctor({ cwd }));

    const run = await translate({ config, cwd }, deps);
    await pin("after/translate.json", run);
    for (const file of fixture.localeFiles) {
      await expectGolden(fixture.name, `after/files/${file}`, await readIfPresent(join(cwd, file)));
    }
    for (const file of ["verbatra.lock.json", "verbatra.provenance.json"]) {
      await expectGolden(
        fixture.name,
        `after/${file}`,
        normalize(await readIfPresent(join(cwd, file))),
      );
    }

    await pin("after/check.json", await check({ config, cwd }));
    await pin("after/diff.json", await diff({ config, cwd }));
    await pin("after/translate-dry-run.json", await translate({ config, cwd, dryRun: true }, deps));

    await pin("after/types.json", await generateTypes({ config, cwd }));
    await expectGolden(
      fixture.name,
      "after/verbatra-types.d.ts",
      normalize(await readFile(join(cwd, "verbatra-types.d.ts"), "utf8")),
    );

    await pin("after/pseudo-accented.json", await pseudolocalize({ config, cwd }));
    await pin("after/pseudo-bidi.json", await pseudolocalize({ config, cwd, mode: "bidi" }));
    await pinTree(fixture.name, "after/pseudo", ".verbatra-local/pseudo");

    await pin(
      "after/export-csv.json",
      await exportWorkbook({ config, cwd, format: "csv", includeUnchanged: true }),
    );
    await pinTree(fixture.name, "after/export-csv", "verbatra-translations");
  });
});
