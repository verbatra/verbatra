import { describe, expect, it } from "vitest";
import { verbatraConfigSchema } from "./schema.js";

function parse(pattern: unknown, format = "i18next-json") {
  return verbatraConfigSchema.safeParse({
    sourceLocale: "en",
    targetLocales: ["de"],
    format,
    files: { pattern },
    provider: { id: "none" },
  });
}

function messages(pattern: unknown, format?: string): readonly string[] {
  const result = parse(pattern, format);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe("files.pattern as a list", () => {
  it("keeps a single string as it is", () => {
    const result = parse("locales/{locale}.json");
    expect(result.success && result.data.files.pattern).toBe("locales/{locale}.json");
  });

  it("accepts a list for i18next-json and keeps its order", () => {
    const result = parse(["a/{locale}.json", "b/{locale}.json"]);
    expect(result.success && result.data.files.pattern).toEqual([
      "a/{locale}.json",
      "b/{locale}.json",
    ]);
  });

  it("refuses an empty list", () => {
    expect(parse([]).success).toBe(false);
  });

  it("refuses an item without the locale token", () => {
    expect(messages(["a/{locale}.json", "b/en.json"])).toEqual([
      "files.pattern must contain the {locale} token",
    ]);
  });

  it("refuses an empty item", () => {
    expect(parse(["a/{locale}.json", ""]).success).toBe(false);
  });

  it("refuses a list for a format that is not on the allowlist, naming the format", () => {
    expect(messages(["a/{locale}.json", "b/{locale}.json"], "next-intl-json")).toEqual([
      'files.pattern as a list is not supported for the "next-intl-json" format; configure one pattern string',
    ]);
  });

  it("refuses a list for a custom format", () => {
    expect(messages(["a/{locale}.json"], "custom:acme")).toEqual([
      'files.pattern as a list is not supported for the "custom:acme" format; configure one pattern string',
    ]);
  });

  it("refuses a repeated pattern", () => {
    expect(messages(["a/{locale}.json", "a/{locale}.json"])).toEqual([
      'files.pattern repeats the pattern at index 0: "a/{locale}.json"',
    ]);
  });

  it("refuses two spellings that normalize to the same path, including backslashes", () => {
    expect(messages(["a/{locale}.json", ".\\a\\{locale}.json"])).toEqual([
      'files.pattern repeats the pattern at index 0: ".\\a\\{locale}.json"',
    ]);
  });

  it("reports the index of the second occurrence", () => {
    const result = parse(["a/{locale}.json", "b/{locale}.json", "a//{locale}.json"]);
    expect(result.success).toBe(false);
    expect(!result.success && result.error.issues[0]?.path).toEqual(["files", "pattern", 2]);
  });
});
