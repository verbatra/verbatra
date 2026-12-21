import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", ".source", "dist", "coverage"]);
const SOURCE_FILE = /\.(?:ts|tsx|mjs)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|mjs)$/;

const PATTERN_ACCESS = String.raw`files\s*(?:\??\.\s*pattern\b|\[\s*["']pattern["']\s*\])`;
const FORMS = [
  {
    name: "template interpolation",
    expression: new RegExp(
      String.raw`\$\{[^}]*(?<!formatPatterns\(\s*[\w$.?]*)${PATTERN_ACCESS}[^}]*\}`,
      "g",
    ),
  },
  {
    name: "String() call",
    expression: new RegExp(String.raw`\bString\(\s*[\w$.?]*${PATTERN_ACCESS}\s*\)`, "g"),
  },
  {
    name: "string concatenation",
    expression: new RegExp(
      String.raw`(?:\+\s*[\w$.?]*${PATTERN_ACCESS}|[\w$.?]*${PATTERN_ACCESS}\s*\+\s*["'\x60])`,
      "g",
    ),
  },
  {
    name: "destructured pattern",
    expression: /\{[^}]*\bpattern\b[^}]*\}\s*=\s*[\w$.?]*\bfiles\b(?!\s*\.\s*\w)/g,
  },
];

export function findRawPatternUses(text) {
  const found = [];
  for (const { name, expression } of FORMS) {
    for (const match of text.matchAll(expression)) {
      const line = text.slice(0, match.index).split("\n").length;
      found.push({ name, line, text: match[0] });
    }
  }
  return found;
}

function sourcesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourcesUnder(path);
    }
    return SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
  });
}

function scannedFiles() {
  const packages = readdirSync(join(REPO_ROOT, "packages"))
    .map((name) => join(REPO_ROOT, "packages", name, "src"))
    .filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
  return [...packages, join(REPO_ROOT, "apps/docs")].flatMap(sourcesUnder);
}

const inTemplate = (expression) => `const m = \`under \${${expression}}\`;`;

describe("raw files.pattern use", () => {
  it.each([
    ["a template interpolation", inTemplate("config.files.pattern")],
    ["an optional chain", inTemplate("config?.files?.pattern")],
    ["a bracket access", inTemplate('config.files["pattern"]')],
    ["String()", "const m = String(config.files.pattern);"],
    ["a leading concatenation", 'const m = "under " + config.files.pattern;'],
    ["a trailing concatenation", 'const m = config.files.pattern + " is used";'],
    ["a destructured pattern", "const { pattern } = config.files;"],
    ["a multi-line template", `const m = \`a\n\${options.config.files.pattern}\nb\`;`],
    [
      "a raw branch beside a formatted one",
      inTemplate("compact ? config.files.pattern : formatPatterns(config.files.pattern)"),
    ],
    [
      "a formatted access followed by a raw one",
      `const m = \`\${formatPatterns(a.files.pattern)} \${b.files.pattern}\`;`,
    ],
  ])("is detected in %s", (_label, text) => {
    expect(findRawPatternUses(text)).not.toEqual([]);
  });

  it("reports one entry per occurrence, not per line", () => {
    const text = `const m = \`\${a.files.pattern} and \${b.files.pattern}\`;`;
    expect(findRawPatternUses(text)).toHaveLength(2);
  });

  it.each([
    inTemplate("formatPatterns(config.files.pattern)"),
    "const configured = config.files.pattern;",
    "const { localeStyle } = config.files;",
  ])("allows %s", (text) => {
    expect(findRawPatternUses(text)).toEqual([]);
  });

  it("never occurs in a package source or the docs app", () => {
    const files = scannedFiles();
    expect(files.map((file) => relative(REPO_ROOT, file))).toEqual(
      expect.arrayContaining([
        "packages/sdk/src/flow/check-file.ts",
        "packages/cli/src/watch-session.ts",
      ]),
    );
    const offenders = files.flatMap((file) =>
      findRawPatternUses(readFileSync(file, "utf8")).map(
        (use) => `${relative(REPO_ROOT, file)}:${use.line} (${use.name})`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
