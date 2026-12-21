import { SUPPORTED_FORMATS, type SupportedFormat } from "@verbatra/core";
import { describe, expect, it } from "vitest";
import { acceptsPatternArray } from "./shared-catalogue-format.js";

const PATTERN_ARRAY_VERDICT: Readonly<Record<SupportedFormat, boolean>> = {
  "i18next-json": true,
  "vue-i18n-json": false,
  "next-intl-json": false,
  "ngx-translate-json": false,
  xliff: false,
  yaml: false,
  arb: false,
  properties: false,
  "apple-strings": false,
  "apple-xcstrings": false,
  "android-xml": false,
  "gettext-po": false,
  ini: false,
  resx: false,
};

describe("acceptsPatternArray", () => {
  it.each(SUPPORTED_FORMATS)("takes a position on %s", (format) => {
    expect(acceptsPatternArray(format)).toBe(PATTERN_ARRAY_VERDICT[format]);
  });

  it("lists every supported format, so a new format must take a position", () => {
    expect(Object.keys(PATTERN_ARRAY_VERDICT).sort()).toEqual([...SUPPORTED_FORMATS].sort());
  });

  it("refuses a custom format", () => {
    expect(acceptsPatternArray("custom:acme")).toBe(false);
  });
});
