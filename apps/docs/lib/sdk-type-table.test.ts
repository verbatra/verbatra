import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Cache,
  createGenerator,
  type GeneratedDoc,
  remarkAutoTypeTable,
} from "fumadocs-typescript";
import { describe, expect, it } from "vitest";
import {
  isDefaultLibraryMember,
  readableType,
  remarkSdkTypeTable,
  remarkTypeTableMarkdown,
  SDK_DECLARATIONS,
  SDK_TYPE_TABLE_CLASS,
  sdkTypeTableCacheDirectory,
  sdkTypeTableOptions,
  transformCacheKey,
  typeTableMarkdown,
} from "@/lib/sdk-type-table";
import { llmMarkdown } from "@/test-support/llm-markdown";
import { localeSuffixes, translationFilePattern } from "./locales";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SDK_PAGES = fileURLToPath(new URL("../content/docs/sdk", import.meta.url));
const TRANSLATED_LOCALES = localeSuffixes().filter(Boolean);
const GENERATOR_TIMEOUT = 300_000;

function memoryCache(): Cache {
  const entries = new Map<string, unknown>();
  return {
    read: (hash) => entries.get(hash),
    write: (hash, value) => {
      entries.set(hash, value);
    },
  };
}

const generatedDocs = memoryCache();

type Node = {
  type: string;
  name?: string;
  attributes?: { type: string; name?: string; value?: unknown }[];
  children?: Node[];
};

function flowElement(name: string, attributes: Node["attributes"] = []): Node {
  return { type: "mdxJsxFlowElement", name, attributes, children: [] };
}

const entry = {
  name: "locales",
  description: "Restrict the run.\nSee {@link translate}; `a | b` stays one cell.",
  type: "readonly string[] | undefined",
  simplifiedType: "array",
  tags: [],
  required: false,
  deprecated: false,
};

describe("remarkSdkTypeTable", () => {
  it("points an SdkTypeTable at the bundled SDK declarations, keeping its name", () => {
    const table = flowElement("SdkTypeTable", [
      { type: "mdxJsxAttribute", name: "name", value: "TranslateInput" },
      { type: "mdxJsxAttribute", name: "path", value: "elsewhere.ts" },
    ]);
    const root: Node = { type: "root", children: [{ type: "paragraph", children: [table] }] };

    remarkSdkTypeTable()(root);

    expect(table.name).toBe("auto-type-table");
    expect(table.attributes).toEqual([
      { type: "mdxJsxAttribute", name: "name", value: "TranslateInput" },
      { type: "mdxJsxAttribute", name: "path", value: SDK_DECLARATIONS },
      { type: "mdxJsxAttribute", name: "id", value: "sdk-TranslateInput" },
      { type: "mdxJsxAttribute", name: "className", value: SDK_TYPE_TABLE_CLASS },
    ]);
  });

  it("gives a type rendered twice on one page a distinct id, so row anchors stay unique", () => {
    const first = flowElement("SdkTypeTable", [
      { type: "mdxJsxAttribute", name: "name", value: "ReviewDecisionInput" },
    ]);
    const second = flowElement("SdkTypeTable", [
      { type: "mdxJsxAttribute", name: "name", value: "ReviewDecisionInput" },
    ]);

    remarkSdkTypeTable()({ type: "root", children: [first, second] });

    const idOf = (node: Node) => node.attributes?.find((attribute) => attribute.name === "id");
    expect(idOf(first)?.value).toBe("sdk-ReviewDecisionInput");
    expect(idOf(second)?.value).toBe("sdk-ReviewDecisionInput-2");
  });

  it("leaves every other element alone", () => {
    const other = flowElement("TypeTable");

    remarkSdkTypeTable()({ type: "root", children: [other] });

    expect(other).toEqual(flowElement("TypeTable"));
  });
});

describe("readableType", () => {
  it("drops the undefined an optional property adds, keeping a short type readable", () => {
    expect(readableType(entry)).toBe("readonly string[]");
    expect(readableType({ type: "boolean | undefined", required: true })).toBe(
      "boolean | undefined",
    );
  });

  it("gives up on a type too long for a table cell", () => {
    expect(readableType({ type: `{ ${"field: string; ".repeat(8)}}`, required: true })).toBe(
      undefined,
    );
  });
});

describe("typeTableMarkdown", () => {
  it("renders one table row per property, escaping pipes and folding lines", () => {
    expect(typeTableMarkdown({ entries: [entry] })).toBe(
      [
        "| Property | Type | Required | Description |",
        "| --- | --- | --- | --- |",
        "| `locales` | `readonly string[]` | no | Restrict the run. See translate; `a \\| b` stays one cell. |",
      ].join("\n"),
    );
  });
});

describe("remarkTypeTableMarkdown", () => {
  it("prints a TypeTable written with its data as a Markdown table in the .md output", async () => {
    const markdown = await llmMarkdown(
      {
        value: `Before\n\n<TypeTable type={${JSON.stringify({ entries: [entry] })}} />\n\nAfter\n`,
      },
      [remarkTypeTableMarkdown],
    );

    expect(markdown).toBe(`Before\n\n${typeTableMarkdown({ entries: [entry] })}\n\nAfter\n`);
  });

  it("leaves a TypeTable without generated data as written", async () => {
    expect(await llmMarkdown({ value: "<TypeTable />\n" }, [remarkTypeTableMarkdown])).toBe(
      "<TypeTable />\n",
    );
  });

  it(
    "prints the rows of a generated SdkTypeTable in the .md output instead of the tag",
    async () => {
      const table = sdkTypeTableOptions(REPO_ROOT, generatedDocs);
      const markdown = await llmMarkdown({ value: '<SdkTypeTable name="LoadConfigOptions" />\n' }, [
        remarkSdkTypeTable,
        [remarkAutoTypeTable, table],
        remarkTypeTableMarkdown,
      ]);
      const docs = await table.generator.generateTypeTable(
        { path: SDK_DECLARATIONS, name: "LoadConfigOptions" },
        table.options,
      );

      expect(markdown).not.toContain("SdkTypeTable");
      expect(docs.flatMap((doc) => doc.entries).length).toBeGreaterThan(0);
      expect(markdown).toBe(`${docs.map(typeTableMarkdown).join("\n\n")}\n`);
    },
    GENERATOR_TIMEOUT,
  );

  it(
    "replaces only the SdkTypeTable inside a Callout, keeping the Callout's other text",
    async () => {
      const table = sdkTypeTableOptions(REPO_ROOT, generatedDocs);
      const value = [
        "<Callout>",
        "Before the table.",
        "",
        '<SdkTypeTable name="LoadConfigOptions" />',
        "",
        "After the table.",
        "</Callout>",
        "",
      ].join("\n");
      const markdown = await llmMarkdown({ value }, [
        remarkSdkTypeTable,
        [remarkAutoTypeTable, table],
        remarkTypeTableMarkdown,
      ]);
      const docs = await table.generator.generateTypeTable(
        { path: SDK_DECLARATIONS, name: "LoadConfigOptions" },
        table.options,
      );

      expect(markdown).not.toContain("SdkTypeTable");
      expect(markdown).toContain("<Callout>");
      expect(markdown).toContain("Before the table.");
      expect(markdown).toContain("After the table.");
      expect(markdown).toContain(docs.map(typeTableMarkdown).join("\n\n"));
    },
    GENERATOR_TIMEOUT,
  );
});

function tableNamesOf(page: string): string[] {
  const source = readFileSync(`${SDK_PAGES}/${page}`, "utf8");
  return [...source.matchAll(/<SdkTypeTable name="([^"]+)"/g)].map((match) => match[1] ?? "");
}

const englishPages = readdirSync(SDK_PAGES).filter(
  (file) => file.endsWith(".mdx") && !translationFilePattern().test(file),
);

async function generatedRows(
  props: { path?: string; name: string; type?: string },
  table = sdkTypeTableOptions(REPO_ROOT, generatedDocs),
): Promise<string[]> {
  const docs: GeneratedDoc[] = await table.generator.generateTypeTable(props, table.options);
  return docs.flatMap((doc) => doc.entries.map((entry) => entry.name));
}

describe("sdkTypeTableOptions", () => {
  it("renders the same SdkTypeTables on every locale of an sdk page", () => {
    for (const page of englishPages) {
      const english = tableNamesOf(page);
      for (const locale of TRANSLATED_LOCALES) {
        expect(tableNamesOf(page.replace(/\.mdx$/, `${locale}.mdx`)), `${page}${locale}`).toEqual(
          english,
        );
      }
    }
  });

  it(
    "lists only the members each SDK error class declares, never those inherited from Error",
    async () => {
      const table = sdkTypeTableOptions(REPO_ROOT, generatedDocs);
      const rows = (name: string) => generatedRows({ path: SDK_DECLARATIONS, name }, table);

      expect(await rows("SdkError")).toEqual(["code"]);
      expect(await rows("ProviderError")).toEqual(["code", "envVar", "status"]);
      expect(await rows("AdapterError")).toEqual(["code", "position"]);
      expect(await rows("BatchInterruptedError")).toEqual(["results", "entry"]);
    },
    GENERATOR_TIMEOUT,
  );

  it(
    "keeps no row declared only by the TypeScript default library on any sdk page",
    async () => {
      const table = sdkTypeTableOptions(REPO_ROOT, generatedDocs);
      const unfiltered = createGenerator({ cache: memoryCache() });
      let taggedRows = 0;
      for (const name of new Set(englishPages.flatMap(tableNamesOf))) {
        const props = { path: SDK_DECLARATIONS, name };
        const raw = (await unfiltered.generateTypeTable(props, table.options)).flatMap(
          (doc) => doc.entries,
        );
        const shown = (await table.generator.generateTypeTable(props, table.options)).flatMap(
          (doc) => doc.entries,
        );
        const tagged = raw.filter(isDefaultLibraryMember).map((entry) => entry.name);
        taggedRows += tagged.length;

        expect(shown.filter(isDefaultLibraryMember), name).toEqual([]);
        expect(
          shown.map((entry) => entry.name),
          name,
        ).toEqual(raw.filter((entry) => !isDefaultLibraryMember(entry)).map((entry) => entry.name));
        for (const member of tagged)
          expect(
            shown.map((entry) => entry.name),
            name,
          ).not.toContain(member);
      }
      expect(taggedRows).toBeGreaterThan(0);
    },
    GENERATOR_TIMEOUT,
  );

  it("derives the cache directory from the transform, so a changed transform misses old entries", () => {
    const table = sdkTypeTableOptions(REPO_ROOT, generatedDocs);
    const directory = sdkTypeTableCacheDirectory(REPO_ROOT);
    const key = transformCacheKey([
      table.options.transform,
      readableType,
      48,
      " | undefined",
      "sdkDefaultLibraryMember",
    ]);

    expect(directory).toBe(join(REPO_ROOT, "apps/docs/.next/fumadocs-typescript", key));
    expect(key).toMatch(/^[0-9a-f]{12}$/);
    expect(transformCacheKey([() => "a"])).toBe(transformCacheKey([() => "a"]));
    expect(transformCacheKey([() => "a"])).not.toBe(transformCacheKey([() => "b"]));
  });

  it(
    "keeps an Error member a class declares itself",
    async () => {
      const rows = await generatedRows({
        name: "OwnMessageError",
        type: "export declare class OwnMessageError extends Error {\n  message: string;\n  readonly code: string;\n}",
      });

      expect(rows).toEqual(["message", "code"]);
    },
    GENERATOR_TIMEOUT,
  );
});
