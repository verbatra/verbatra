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

  it("refuses an empty list and names the reason", () => {
    expect(messages([])).toEqual(["files.pattern must list at least one pattern"]);
  });

  it.each([
    ["a missing pattern", undefined],
    ["a number", 3],
    ["an object", {}],
  ])("refuses %s with the shape message", (_label, pattern) => {
    expect(messages(pattern)).toEqual([
      "files.pattern must be a pattern string or a non-empty list of pattern strings",
    ]);
  });

  it("names the typo key and the missing pattern for a misspelt files key", () => {
    const result = verbatraConfigSchema.safeParse({
      sourceLocale: "en",
      targetLocales: ["de"],
      format: "i18next-json",
      files: { patern: "locales/{locale}.json" },
      provider: { id: "none" },
    });
    expect(!result.success && result.error.issues.map((issue) => issue.message)).toEqual([
      "files.pattern must be a pattern string or a non-empty list of pattern strings",
      'Unrecognized key: "patern"',
    ]);
  });

  it("keeps the single-string token message", () => {
    expect(messages("locales/en.json")).toEqual(["files.pattern must contain the {locale} token"]);
  });

  it("refuses an item without the locale token", () => {
    expect(messages(["a/{locale}.json", "b/en.json"])).toEqual([
      "files.pattern must contain the {locale} token",
    ]);
  });

  it("refuses an empty item", () => {
    expect(messages(["a/{locale}.json", ""])).toEqual([
      "Too small: expected string to have >=1 characters",
      "files.pattern must contain the {locale} token",
    ]);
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

  const SAME = "files.pattern entry";

  it("refuses a repeated pattern, quoting both spellings with their indexes", () => {
    expect(messages(["a/{locale}.json", "a/{locale}.json"])).toEqual([
      `${SAME} 1 ("a/{locale}.json") names the same path as entry 0 ("a/{locale}.json"), ignoring case and separator spelling`,
    ]);
  });

  it("refuses two spellings that normalize to the same path, including backslashes", () => {
    expect(messages(["a/{locale}.json", ".\\a\\{locale}.json"])).toEqual([
      `${SAME} 1 (".\\a\\{locale}.json") names the same path as entry 0 ("a/{locale}.json"), ignoring case and separator spelling`,
    ]);
  });

  it("refuses patterns that differ only by a trailing separator", () => {
    expect(messages(["a/{locale}/", "a/{locale}"])).toEqual([
      `${SAME} 1 ("a/{locale}") names the same path as entry 0 ("a/{locale}/"), ignoring case and separator spelling`,
    ]);
  });

  it("refuses patterns that differ only in case", () => {
    expect(messages(["Locales/{locale}.json", "locales/{locale}.json"])).toEqual([
      `${SAME} 1 ("locales/{locale}.json") names the same path as entry 0 ("Locales/{locale}.json"), ignoring case and separator spelling`,
    ]);
  });

  it("reports the index of the second occurrence", () => {
    const result = parse(["a/{locale}.json", "b/{locale}.json", "a//{locale}.json"]);
    expect(result.success).toBe(false);
    expect(!result.success && result.error.issues[0]?.path).toEqual(["files", "pattern", 2]);
  });
});
