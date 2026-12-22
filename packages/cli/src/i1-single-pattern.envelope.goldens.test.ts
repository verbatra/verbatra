import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  check,
  checkFile,
  diff,
  doctor,
  exportTmx,
  exportWorkbook,
  extract,
  generateTypes,
  importTmx,
  importWorkbook,
  loadConfigWithMeta,
  provenanceReport,
  pseudolocalize,
  translate,
  watch,
} from "@verbatra/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./run.js";
import { captureStreams } from "./test-support.js";
import type { CliDeps } from "./types.js";

const GOLDEN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "i1-goldens");
const FIXTURE = "i18next-json";
const FORBIDDEN_KEYS = ["paths", "patterns", "sourcePaths", "misplaced", "relocated"];

const CONFIG = {
  sourceLocale: "en",
  targetLocales: ["de", "fr"],
  format: "i18next-json",
  files: { pattern: "locales/{locale}.json" },
  provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
};

const SOURCE = `${JSON.stringify(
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

const DE = `${JSON.stringify({ farewell: "Tschuess", legacy: "Alt" }, null, 2)}\n`;

const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const ICU_VERSIONS = /ICU \d+(?:\.\d+)* \(CLDR \d+(?:\.\d+)*\)/g;
const DURATION = /"durationMs":\s*\d+/g;

const deps: CliDeps = {
  translate,
  watch,
  exportWorkbook,
  importWorkbook,
  check,
  checkFile,
  diff,
  doctor,
  loadConfigWithMeta,
  pseudolocalize,
  importStudio: () => Promise.reject(new Error("not used")),
  importMcp: () => Promise.reject(new Error("not used")),
  extract,
  generateTypes,
  importTmx,
  exportTmx,
  provenanceReport,
};

const COMMANDS: readonly (readonly [string, readonly string[]])[] = [
  ["check", ["check", "--json"]],
  ["check-qa", ["check", "--qa", "--json"]],
  ["diff", ["diff", "--json"]],
  ["translate-dry-run", ["translate", "--dry-run", "--json"]],
  ["doctor", ["doctor", "--json"]],
  ["types", ["types", "--json"]],
  ["pseudo", ["pseudo", "--json"]],
  ["export", ["export", "--format", "csv", "--include-unchanged", "--json"]],
];

let projectDir: string;
let aliases: readonly string[];

function normalize(text: string): string {
  let out = text;
  for (const alias of aliases) {
    out = out.split(alias).join("<ROOT>");
  }
  return out
    .replace(TIMESTAMP, "<TIMESTAMP>")
    .replace(ICU_VERSIONS, "ICU <VERSION> (CLDR <VERSION>)")
    .replace(DURATION, '"durationMs":0');
}

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, into);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      collectKeys(child, into);
    }
  }
}

async function golden(name: string, actual: string): Promise<void> {
  const path = join(GOLDEN_ROOT, FIXTURE, `${name}.golden`);
  expect(actual).toBe(await readFile(path, "utf8"));
}

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), "verbatra-cli-i1-"));
  aliases = [...new Set([await realpath(projectDir), projectDir])].sort(
    (a, b) => b.length - a.length,
  );
  await mkdir(join(projectDir, "locales"), { recursive: true });
  await writeFile(join(projectDir, "locales", "en.json"), SOURCE, "utf8");
  await writeFile(join(projectDir, "locales", "de.json"), DE, "utf8");
  await writeFile(join(projectDir, ".verbatrarc.json"), JSON.stringify(CONFIG), "utf8");
  vi.stubEnv("ANTHROPIC_API_KEY", "i1-golden-key");
  vi.stubEnv("ANTHROPIC_BASE_URL", undefined);
  vi.stubEnv("VERBATRA_NETWORK_POLICY", undefined);
  vi.stubEnv("VERBATRA_NETWORK_ALLOWED_HOSTS", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(projectDir, { recursive: true, force: true });
});

describe("I1 single-pattern CLI envelope goldens", () => {
  it.each(COMMANDS)("pins the --json envelope of %s", async (name, args) => {
    const cap = captureStreams();

    const code = await run([...args, "--cwd", projectDir], deps, cap.streams);

    const out = normalize(cap.out());
    const keys = new Set<string>();
    collectKeys(JSON.parse(out), keys);
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(keys.has(forbidden)).toBe(false);
    }
    expect(code).toBeLessThanOrEqual(1);
    await golden(`${name}.json`, out);
    await golden(`${name}.exit`, `${code}\n`);
  });
});
