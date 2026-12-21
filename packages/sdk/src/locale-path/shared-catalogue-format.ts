import type { FormatId } from "@verbatra/core";

const SHARED_CATALOGUE_FORMATS: ReadonlySet<FormatId> = new Set<FormatId>(["apple-xcstrings"]);

export function isSharedCatalogueFormat(format: FormatId): boolean {
  return SHARED_CATALOGUE_FORMATS.has(format);
}

const MULTI_PATTERN_FORMATS: ReadonlySet<FormatId> = new Set<FormatId>(["i18next-json"]);

export function acceptsPatternArray(format: FormatId): boolean {
  return MULTI_PATTERN_FORMATS.has(format);
}
