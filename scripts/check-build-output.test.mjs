import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DECLARATION_SPECIFIER,
  dynamicImportPattern,
  findEagerProviderImports,
  findExportTypeMismatches,
  findForbiddenSpecifiersInText,
  findIndirectSdkReexport,
  findNodeOnlyTokens,
  findRenamedDeclarations,
  findSchemaDocumentProblems,
  findSchemaSetProblems,
  findUndocumentedExports,
  findUnexportedLinks,
  getConfigSchemaFilesPattern,
  getConfigSchemaProviderRequired,
  hasZodJitlessConfig,
  PUBLISHED_DECLARATIONS,
  PUBLISHED_PACKAGES,
  referencedScripts,
  staticImportPattern,
  staticRequirePattern,
} from "./check-build-output.mjs";

function matchSpecifiers(text) {
  return [...text.matchAll(DECLARATION_SPECIFIER)].map((match) => match[1]);
}

describe("DECLARATION_SPECIFIER", () => {
  it("matches a named export re-export specifier", () => {
    expect(matchSpecifiers('export { foo } from "@verbatra/sdk";')).toEqual(["@verbatra/sdk"]);
  });

  it("matches a static import specifier", () => {
    expect(matchSpecifiers('import { foo } from "@verbatra/core";')).toEqual(["@verbatra/core"]);
  });

  it("matches a dynamic import specifier", () => {
    expect(matchSpecifiers('const mod = await import("@verbatra/studio");')).toEqual([
      "@verbatra/studio",
    ]);
  });

  it("matches multiple specifiers on separate lines", () => {
    const text = ['import { a } from "@verbatra/core";', 'export { b } from "@verbatra/sdk";'].join(
      "\n",
    );
    expect(matchSpecifiers(text)).toEqual(["@verbatra/core", "@verbatra/sdk"]);
  });

  it("does not match a non-verbatra package specifier", () => {
    expect(matchSpecifiers('import { z } from "zod";')).toEqual([]);
  });

  it("does not match a package name with uppercase characters, which the specifier class excludes", () => {
    expect(matchSpecifiers('import { z } from "@verbatra/SDK";')).toEqual([]);
  });

  it("does not match a bare string mentioning a package name without a from/import keyword", () => {
    expect(matchSpecifiers('const note = "@verbatra/sdk is great";')).toEqual([]);
  });

  it("does not match an unquoted specifier", () => {
    expect(matchSpecifiers("import { z } from verbatraSdk;")).toEqual([]);
  });
});

describe("dynamicImportPattern", () => {
  it("matches a realistic dynamic import call", () => {
    const pattern = dynamicImportPattern("@verbatra/studio");
    expect(pattern.test('const studio = await import("@verbatra/studio");')).toBe(true);
  });

  it("matches a dynamic import with extra internal whitespace", () => {
    const pattern = dynamicImportPattern("@verbatra/mcp");
    expect(pattern.test("import(  '@verbatra/mcp'  )")).toBe(true);
  });

  it("does not match a static import of the same package", () => {
    const pattern = dynamicImportPattern("@verbatra/studio");
    expect(pattern.test('import { start } from "@verbatra/studio";')).toBe(false);
  });

  it("does not match a dynamic import of a different package", () => {
    const pattern = dynamicImportPattern("@verbatra/studio");
    expect(pattern.test('await import("@verbatra/mcp");')).toBe(false);
  });
});

describe("staticImportPattern", () => {
  it("matches a realistic static import statement", () => {
    const pattern = staticImportPattern("@verbatra/studio");
    expect(pattern.test('import { startStudio } from "@verbatra/studio";')).toBe(true);
  });

  it("matches a realistic static re-export statement", () => {
    const pattern = staticImportPattern("@verbatra/mcp");
    expect(pattern.test('export { runServer } from "@verbatra/mcp";')).toBe(true);
  });

  it("does not match a dynamic import of the same package", () => {
    const pattern = staticImportPattern("@verbatra/studio");
    expect(pattern.test('await import("@verbatra/studio");')).toBe(false);
  });

  it("does not match a static import of a different package", () => {
    const pattern = staticImportPattern("@verbatra/studio");
    expect(pattern.test('import { runServer } from "@verbatra/mcp";')).toBe(false);
  });

  it("matches a minified static import", () => {
    expect(staticImportPattern("openai").test('let a=1;import x from"openai";')).toBe(true);
    expect(staticImportPattern("openai").test('}import{a as b}from"openai";')).toBe(true);
  });

  it("matches a side-effect import", () => {
    expect(staticImportPattern("openai").test('import "openai";')).toBe(true);
    expect(staticImportPattern("openai").test('a();import"openai";')).toBe(true);
  });

  it("matches a static import of a subpath", () => {
    expect(staticImportPattern("openai").test('import x from "openai/resources";')).toBe(true);
    expect(staticImportPattern("@google/genai").test('import{a}from"@google/genai/node"')).toBe(
      true,
    );
  });

  it("does not match a package that only shares a prefix", () => {
    expect(staticImportPattern("openai").test('import x from "openai-compatible";')).toBe(false);
  });
});

describe("staticRequirePattern", () => {
  it("matches a CommonJS require of the package", () => {
    expect(staticRequirePattern("openai").test("var OpenAI = require('openai');")).toBe(true);
  });

  it("does not match a require resolved through createRequire", () => {
    expect(staticRequirePattern("loglevel").test('createRequire(entry)("loglevel")')).toBe(false);
  });

  it("matches a minified require", () => {
    expect(staticRequirePattern("openai").test('var a=1,b=require("openai");')).toBe(true);
  });

  it("matches a require of a subpath", () => {
    expect(staticRequirePattern("openai").test("require('openai/resources')")).toBe(true);
    expect(staticRequirePattern("@google/genai").test('require("@google/genai/node")')).toBe(true);
  });

  it("matches a side-effect require", () => {
    expect(staticRequirePattern("loglevel").test('require("loglevel");')).toBe(true);
  });

  it("does not match a method named require or a different package", () => {
    expect(staticRequirePattern("openai").test("requireFn.require('openai')")).toBe(false);
    expect(staticRequirePattern("openai").test("require('@scope/openai')")).toBe(false);
  });
});

const LAZY_ENTRY = [
  "await import('@anthropic-ai/sdk');",
  "await import('openai');",
  "await import('@google/genai');",
  "await import('deepl-node');",
  "await import('loglevel');",
].join("\n");

describe("findEagerProviderImports", () => {
  it("accepts an entry that loads every provider SDK through import()", () => {
    expect(findEagerProviderImports(LAZY_ENTRY, "index.js")).toEqual([]);
  });

  it("reports a static ESM import of a provider SDK", () => {
    const text = `import OpenAI from 'openai';\n${LAZY_ENTRY}`;
    expect(findEagerProviderImports(text, "index.js")).toEqual([
      "index.js: loads openai at startup",
    ]);
  });

  it("reports a CommonJS require of a provider SDK", () => {
    const text = `var deepl = require('deepl-node');\n${LAZY_ENTRY}`;
    expect(findEagerProviderImports(text, "index.cjs")).toEqual([
      "index.cjs: loads deepl-node at startup",
    ]);
  });

  it("reports a minified side-effect import of a provider SDK subpath", () => {
    const text = `${LAZY_ENTRY};import"@google/genai/node";`;
    expect(findEagerProviderImports(text, "index.js")).toEqual([
      "index.js: loads @google/genai at startup",
    ]);
  });

  it("reports a provider SDK that is no longer imported at all", () => {
    const text = LAZY_ENTRY.replace("await import('loglevel');", "");
    expect(findEagerProviderImports(text, "index.js")).toEqual([
      'index.js: has no import("loglevel")',
    ]);
  });
});

describe("findForbiddenSpecifiersInText", () => {
  const allowed = new Set(["@verbatra/sdk", "@verbatra/studio"]);

  it("returns no hits when every specifier is on the allow list", () => {
    const text = ['import type { Config } from "@verbatra/sdk";'].join("\n");
    expect(findForbiddenSpecifiersInText(text, "dist/index.d.ts", allowed)).toEqual([]);
  });

  it("reports a specifier that is not on the allow list, with file and line number", () => {
    const text = [
      'import type { Config } from "@verbatra/sdk";',
      'import type { Entry } from "@verbatra/core";',
    ].join("\n");
    expect(findForbiddenSpecifiersInText(text, "dist/index.d.ts", allowed)).toEqual([
      "dist/index.d.ts:2: @verbatra/core",
    ]);
  });

  it("reports every forbidden hit across multiple lines", () => {
    const text = [
      'import type { A } from "@verbatra/core";',
      'import type { B } from "@verbatra/ai-providers";',
    ].join("\n");
    expect(findForbiddenSpecifiersInText(text, "dist/index.d.ts", allowed)).toEqual([
      "dist/index.d.ts:1: @verbatra/core",
      "dist/index.d.ts:2: @verbatra/ai-providers",
    ]);
  });
});

describe("findRenamedDeclarations", () => {
  it("returns no hits for declarations that keep their own name", () => {
    const text = [
      "type TranslationEntry = Readonly<Entry>;",
      "declare const PLURAL_CATEGORIES: readonly string[];",
      "interface LocaleResource {}",
    ].join("\n");
    expect(findRenamedDeclarations(text, "dist/index.d.ts")).toEqual([]);
  });

  it("reports every declaration the bundler renamed with a numeric suffix", () => {
    const text = [
      "type TranslationEntry$2 = Readonly<Entry>;",
      "declare const PLURAL_CATEGORIES$1: readonly string[];",
      "interface PlaceholderIntegrityResult$1 {}",
    ].join("\n");
    expect(findRenamedDeclarations(text, "dist/index.d.ts")).toEqual([
      "dist/index.d.ts:1: TranslationEntry$2",
      "dist/index.d.ts:2: PLURAL_CATEGORIES$1",
      "dist/index.d.ts:3: PlaceholderIntegrityResult$1",
    ]);
  });

  it("ignores a dollar sign that is not a numeric rename suffix", () => {
    const text = "type Strip = z.core.$strip;\ndeclare const $schema: string;";
    expect(findRenamedDeclarations(text, "dist/index.d.ts")).toEqual([]);
  });
});

describe("findUndocumentedExports", () => {
  it("reports an exported function whose JSDoc a helper pushed away", () => {
    const text = [
      "/** Documented. */",
      "declare function documented(): void;",
      "",
      "declare function stripped(): void;",
      "declare function internal(): void;",
      "export { documented, stripped };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual(["index.d.ts:4: stripped"]);
  });

  it("checks a value exported under an alias by its local declaration", () => {
    const text = [
      "declare function local(): void;",
      "/** Documented. */",
      "declare const shown: string;",
      "export { local as renamed, shown as alsoShown };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual(["index.d.ts:1: local"]);
  });

  it("covers abstract classes, enums, let and var, and inline exports", () => {
    const text = [
      "declare abstract class Base {}",
      "declare enum Mode { A }",
      "declare const enum Flag { B }",
      "declare let counter: number;",
      "declare var legacy: string;",
      "export declare function inline(): void;",
      "export { Base, Mode, Flag, counter, legacy };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual([
      "index.d.ts:1: Base",
      "index.d.ts:2: Mode",
      "index.d.ts:3: Flag",
      "index.d.ts:4: counter",
      "index.d.ts:5: legacy",
      "index.d.ts:6: inline",
    ]);
  });

  it("accepts overloads, multi-line ones included, after a documented first signature", () => {
    const text = [
      "/**",
      " * Documented.",
      " */",
      "declare function load(",
      "  path: string,",
      "): void;",
      "declare function load(",
      "  path: URL,",
      "): void;",
      "export { load };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual([]);
  });

  it("does not take an overload of another name or after a type for a documented one", () => {
    const text = [
      "/** Documented. */",
      "declare function first(): void;",
      "declare function second(): void;",
      "/** A type. */",
      "type Shape = string;",
      "declare function second(): void;",
      "export { first, second };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual([
      "index.d.ts:3: second",
      "index.d.ts:6: second",
    ]);
  });

  it("accepts a JSDoc block whose body holds a glob", () => {
    const text = [
      "/**",
      " * Reads every file matching locales/*.json, and a/**/b.",
      " */",
      "declare function load(): void;",
      "export { load };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual([]);
  });

  it("requires a real JSDoc block, not a plain comment", () => {
    const text = [
      "/* plain */",
      "declare function plain(): void;",
      "// line",
      "declare function line(): void;",
      "/**/",
      "declare function empty(): void;",
      "export { plain, line, empty };",
    ].join("\n");

    expect(findUndocumentedExports(text, "index.d.ts")).toEqual([
      "index.d.ts:2: plain",
      "index.d.ts:4: line",
      "index.d.ts:6: empty",
    ]);
  });
});

describe("findUnexportedLinks", () => {
  it("accepts a link to an exported name, including one exported under an alias", () => {
    const text = [
      "/** See {@link Tone} and {@link Renamed}. */",
      "type Tone = string;",
      "type Local = string;",
      "export { type Tone, type Local as Renamed };",
    ].join("\n");
    expect(findUnexportedLinks(text, "dist/index.d.ts")).toEqual([]);
  });

  it("accepts a link to a name exported inline by its declaration", () => {
    const text = [
      "/** See {@link Tone} and {@link load}. */",
      "export type Tone = string;",
      "export declare function load(): Tone;",
    ].join("\n");
    expect(findUnexportedLinks(text, "dist/index.d.ts")).toEqual([]);
  });

  it("reports a link to a top-level declaration the bundle does not export", () => {
    const text = [
      "declare const SCHEMA: string;",
      "/** The inferred type of {@link SCHEMA}. */",
      "type Shape = string;",
      "export { type Shape };",
    ].join("\n");
    expect(findUnexportedLinks(text, "dist/index.d.ts")).toEqual(["dist/index.d.ts:2: SCHEMA"]);
  });

  it("reports a link to a name declared nowhere in the bundle", () => {
    const text = [
      "/** See {@linkcode Missing}. */",
      "type Shape = string;",
      "export { Shape };",
    ].join("\n");
    expect(findUnexportedLinks(text, "dist/index.d.ts")).toEqual(["dist/index.d.ts:1: Missing"]);
  });

  it("accepts a link to a sibling member of the documented declaration", () => {
    const text = [
      "interface Values {",
      "    readonly entries: readonly string[];",
      "    /** The length of {@link entries}. */",
      "    readonly total: number;",
      "}",
      "export { type Values };",
    ].join("\n");
    expect(findUnexportedLinks(text, "dist/index.d.ts")).toEqual([]);
  });
});

describe("hasZodJitlessConfig", () => {
  it.each([
    "function mc(e,t){return ma(e,t)}We({jitless:!0});var hc=1",
    "z.config({ jitless: true });",
  ])("finds the jitless config call in %s", (text) => {
    expect(hasZodJitlessConfig(text)).toBe(true);
  });

  it.each([
    "if(e.jitless||typeof navigator<`u`)return!1",
    "t.jitless!==!0?(s||=o(t.shape))",
    "We({jitless:!1});",
    "",
  ])("finds no jitless config call in %s", (text) => {
    expect(hasZodJitlessConfig(text)).toBe(false);
  });
});

describe("getConfigSchemaFilesPattern", () => {
  const single = { type: "string", minLength: 1, pattern: "\\{locale\\}" };
  const withPattern = (pattern) => ({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      files: {
        type: "object",
        properties: {
          pattern,
          localeStyle: { type: "string", enum: ["literal", "posix", "android"] },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
    },
  });

  it("digs out the pattern from a realistic emitted config schema", () => {
    const document = withPattern({
      anyOf: [single, { type: "array", minItems: 1, items: single }],
    });

    expect(getConfigSchemaFilesPattern(document)).toBe("\\{locale\\}");
  });

  it("still reads a plain string pattern node", () => {
    expect(getConfigSchemaFilesPattern(withPattern(single))).toBe("\\{locale\\}");
  });

  it("returns undefined when the list branch lost the regex", () => {
    const document = withPattern({
      anyOf: [single, { type: "array", minItems: 1, items: { type: "string", minLength: 1 } }],
    });

    expect(getConfigSchemaFilesPattern(document)).toBeUndefined();
  });

  it("returns undefined when the two branches disagree", () => {
    const document = withPattern({
      anyOf: [single, { type: "array", items: { type: "string", pattern: "locale" } }],
    });

    expect(getConfigSchemaFilesPattern(document)).toBeUndefined();
  });

  it("returns undefined, not a throw, when files.properties.pattern.pattern is missing", () => {
    const document = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        files: {
          type: "object",
          properties: {
            localeStyle: {
              type: "string",
              enum: ["literal", "posix", "android"],
            },
          },
        },
      },
    };

    expect(getConfigSchemaFilesPattern(document)).toBeUndefined();
  });

  it("returns undefined, not a throw, when the files property is missing entirely", () => {
    const document = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
    };

    expect(getConfigSchemaFilesPattern(document)).toBeUndefined();
  });
});

describe("getConfigSchemaProviderRequired", () => {
  const document = {
    properties: {
      provider: {
        oneOf: [
          {
            type: "object",
            properties: { id: { type: "string", const: "gemini" }, options: { type: "object" } },
            required: ["id", "options"],
          },
          {
            type: "object",
            properties: { id: { type: "string", const: "none" }, options: { type: "object" } },
            required: ["id"],
          },
        ],
      },
    },
  };

  it("returns the required keys of the provider variant with the given id", () => {
    expect(getConfigSchemaProviderRequired(document, "none")).toEqual(["id"]);
    expect(getConfigSchemaProviderRequired(document, "gemini")).toEqual(["id", "options"]);
  });

  it("returns undefined, not a throw, for an unknown id or a document without providers", () => {
    expect(getConfigSchemaProviderRequired(document, "deepl")).toBeUndefined();
    expect(getConfigSchemaProviderRequired({ properties: {} }, "none")).toBeUndefined();
  });
});

describe("findExportTypeMismatches", () => {
  it("flags a shared types condition that hands ESM declarations to a require consumer", () => {
    const manifest = {
      type: "module",
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          import: "./dist/index.js",
          require: "./dist/index.cjs",
        },
      },
    };

    expect(findExportTypeMismatches(manifest)).toEqual([
      "exports > . > require: ./dist/index.cjs (cjs) is typed by ./dist/index.d.ts (esm)",
    ]);
  });

  it("accepts per-condition types that match each JavaScript file's module format", () => {
    const manifest = {
      type: "module",
      exports: {
        ".": {
          import: { types: "./dist/index.d.ts", default: "./dist/index.js" },
          require: { types: "./dist/index.d.cts", default: "./dist/index.cjs" },
        },
        "./config-schema.json": "./dist/config-schema.json",
      },
    };

    expect(findExportTypeMismatches(manifest)).toEqual([]);
  });

  it("accepts an ESM-only package whose single types entry matches its import", () => {
    const manifest = {
      type: "module",
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
    };

    expect(findExportTypeMismatches(manifest)).toEqual([]);
  });

  it("flags .d.mts declarations paired with a .js file in a CommonJS package", () => {
    const manifest = { exports: { ".": { types: "./index.d.mts", default: "./index.js" } } };

    expect(findExportTypeMismatches(manifest)).toEqual([
      "exports > . > default: ./index.js (cjs) is typed by ./index.d.mts (esm)",
    ]);
  });

  it("ignores JavaScript targets that no types condition covers", () => {
    expect(findExportTypeMismatches({ type: "module", exports: "./index.cjs" })).toEqual([]);
    expect(findExportTypeMismatches({ type: "module" })).toEqual([]);
  });

  it("does not report the shipped package manifests", () => {
    for (const dir of ["sdk", "cli", "studio", "mcp"]) {
      const manifest = JSON.parse(
        readFileSync(new URL(`../packages/${dir}/package.json`, import.meta.url), "utf8"),
      );
      expect(findExportTypeMismatches(manifest), dir).toEqual([]);
    }
  });
});

describe("published manifests", () => {
  it.each(["sdk", "cli", "studio", "mcp"])("the %s package exports its own package.json", (dir) => {
    const manifest = JSON.parse(readFileSync(`packages/${dir}/package.json`, "utf8"));
    expect(manifest.exports["./package.json"]).toBe("./package.json");
  });
});

function publishedManifests() {
  return readdirSync("packages")
    .map((dir) => ({
      dir,
      manifest: JSON.parse(readFileSync(`packages/${dir}/package.json`, "utf8")),
    }))
    .filter(({ manifest }) => manifest.private !== true);
}

function declarationPaths(node) {
  if (typeof node !== "object" || node === null) {
    return [];
  }
  return Object.entries(node).flatMap(([key, value]) =>
    key === "types" && typeof value === "string" ? [value] : declarationPaths(value),
  );
}

describe("the declaration check covers every published package", () => {
  it("allows a reference to each published package and no other", () => {
    const names = publishedManifests().map(({ manifest }) => manifest.name);

    expect([...PUBLISHED_PACKAGES].sort()).toEqual([...names].sort());
  });

  it.each(publishedManifests().map(({ dir, manifest }) => [manifest.name, dir, manifest]))(
    "scans every declaration file %s publishes",
    (_name, dir, manifest) => {
      const published = [manifest.types, ...declarationPaths(manifest.exports)]
        .filter((path) => typeof path === "string")
        .map((path) => `packages/${dir}/${path.replace(/^\.\//, "")}`);

      expect(published.length).toBeGreaterThan(0);
      for (const path of published) {
        expect(PUBLISHED_DECLARATIONS).toContain(path);
      }
    },
  );
});

describe("findSchemaDocumentProblems", () => {
  const base = "https://verbatra.kreitz-webdev.de/schema/v1/";
  const valid = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `${base}diff-summary.json`,
    title: "verbatra diff summary",
    type: "object",
    properties: { locales: { type: "array", items: { type: "object" } } },
  };

  it("accepts an open result document with its dialect, URL and title", () => {
    expect(findSchemaDocumentProblems("diff-summary", valid)).toEqual([]);
  });

  it("names every missing meta key and a closed nested object", () => {
    const broken = {
      type: "object",
      properties: { locales: { items: { type: "object", additionalProperties: false } } },
    };

    const problems = findSchemaDocumentProblems("diff-summary", broken).join("\n");

    expect(problems).toMatch(/\$schema/);
    expect(problems).toMatch(/\$id/);
    expect(problems).toMatch(/no title/);
    expect(problems).toMatch(/additionalProperties: false/);
  });

  it("lets the config stay closed, since a typo in a config should be flagged", () => {
    const config = { ...valid, $id: `${base}config.json`, additionalProperties: false };

    expect(findSchemaDocumentProblems("config", config)).toEqual([]);
  });
});

describe("findSchemaSetProblems", () => {
  it("names a missing document and one the expected list does not know", () => {
    expect(findSchemaSetProblems(["a", "c"], ["a", "b"])).toEqual([
      "b.json is missing",
      "c.json is not in the expected list in scripts/check-build-output.mjs",
    ]);
  });
});

describe("findNodeOnlyTokens", () => {
  it("finds the Node-only code a leaked sdk value brings into the browser bundle", () => {
    expect(findNodeOnlyTokens("var r=os.homedir();var f=fs.readFileSync(p)")).toEqual([
      "homedir",
      "readFileSync",
    ]);
  });

  it("finds nothing in an ordinary client bundle", () => {
    expect(findNodeOnlyTokens("function mc(e,t){return ma(e,t)}We({jitless:!0});")).toEqual([]);
  });
});

describe("findNodeOnlyTokens by import form", () => {
  it.each([
    'import{join}from"node:path";',
    'import { createHash } from "node:crypto";',
    "const u = await import('node:url');",
    'const fs = require("node:fs/promises");',
  ])("finds a node: import in %s", (text) => {
    expect(findNodeOnlyTokens(text)).toContain("node: import");
  });

  it.each([
    'const path = "node:path is a word in this string";',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: scanner fixture text holding a literal template placeholder, not a template literal.
    "const label = `nodes: ${count}`;",
    'import{useState}from"react";',
    'if(typeof process<"u")return process.versions.node;',
  ])("finds no node: import in %s", (text) => {
    expect(findNodeOnlyTokens(text)).not.toContain("node: import");
  });
});

describe("referencedScripts", () => {
  const HTML =
    '<script type="module" src="/assets/index-A.js"></script><link rel="modulepreload" href="/assets/react-B.js">';

  it("follows the page's scripts and the chunks they import, and nothing else", () => {
    const files = {
      "index-A.js": 'import{a}from"./chunk-C.js";const l=()=>import("./lazy-D.js");',
      "react-B.js": "export{}",
      "chunk-C.js": "export{}",
      "lazy-D.js": "export{}",
      "stale-E.js": "homedir",
    };

    expect(referencedScripts(HTML, (name) => files[name]).sort()).toEqual([
      "chunk-C.js",
      "index-A.js",
      "lazy-D.js",
      "react-B.js",
    ]);
  });

  it("ignores a reference to a file that is not there and survives a cycle", () => {
    const files = { "index-A.js": 'import"./index-A.js";import"./gone.js";', "react-B.js": "" };

    expect(referencedScripts(HTML, (name) => files[name]).sort()).toEqual([
      "index-A.js",
      "react-B.js",
    ]);
  });
});

describe("findIndirectSdkReexport", () => {
  it("accepts a direct re-export of defineConfig from the sdk", () => {
    const text = 'export { defineConfig } from "@verbatra/sdk";\nconst a = 1;';
    expect(findIndirectSdkReexport(text)).toBe(true);
  });

  it("rejects the import plus local export form that Turbopack cannot tree-shake", () => {
    const text = 'import { defineConfig } from "@verbatra/sdk";\nexport { defineConfig };';
    expect(findIndirectSdkReexport(text)).toBe(false);
  });

  it("rejects an output that does not re-export defineConfig at all", () => {
    expect(findIndirectSdkReexport("const a = 1;")).toBe(false);
  });
});
