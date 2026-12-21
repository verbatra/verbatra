export type { FormatAdapter, ReadResult, WriteContext } from "./adapter.js";
export { createAndroidXmlAdapter } from "./android-xml/android-xml-adapter.js";
export { androidPluralBaseKey, androidPluralCategoryOf } from "./android-xml/plural.js";
export { createAppleStringsAdapter } from "./apple-strings/apple-strings-adapter.js";
export { createArbAdapter } from "./arb/arb-adapter.js";
export { createDefaultRegistry } from "./default-registry.js";
export { AdapterError, type AdapterErrorCode, type SyntaxPosition } from "./errors.js";
export {
  createFlatFileAdapter,
  type FlatFileAdapterOptions,
  type FlatParseOutcome,
  type FlatParseResult,
} from "./flat/flat-file-adapter.js";
export { type AdapterFs, type BoundedReadOutcome, nodeAdapterFs } from "./fs-port.js";
export { createGettextAdapter } from "./gettext/gettext-adapter.js";
export {
  decomposeKey as decomposeGettextKey,
  gettextKeyContext,
  gettextKeyPluralIndex,
} from "./gettext/key-encoding.js";
export { createI18nextJsonAdapter } from "./i18next/i18next-adapter.js";
export {
  type I18nextPluralCategory,
  isPluralKey,
  makePluralKey,
  pluralBaseKey,
  pluralCategoryOf,
} from "./i18next/plural.js";
export {
  type IcuArgumentKind,
  type IcuMessageArgument,
  type IcuMessageArguments,
  icuMessageArguments,
} from "./icu/arguments.js";
export {
  type IcuAxisKind,
  type IcuAxisOccurrence,
  type IcuAxisPath,
  type IcuAxisStep,
  type IcuVariationAxis,
  icuExactArmValue,
  icuVariationAxesOf,
} from "./icu/axes.js";
export {
  createIcuRenderBudget,
  type IcuPluralSample,
  type IcuPreparedMessage,
  type IcuPrepareResult,
  type IcuRenderArguments,
  type IcuRenderBudget,
  type IcuRenderFailure,
  type IcuRenderResult,
  type IcuSampleValue,
  type IcuSegment,
  type IcuSegmentKind,
  icuPluralSampleOf,
  prepareIcuMessage,
  renderIcuMessage,
  renderPreparedIcuMessage,
} from "./icu/render.js";
export { icuStructureChanges } from "./icu/structure.js";
export { createIniAdapter } from "./ini/ini-adapter.js";
export type { DeriveEntry, KeyMode } from "./json/flatten.js";
export type { JsonLeaf, JsonRecord, JsonTree } from "./json/json-tree.js";
export { decodeKeyToSegments, decodePathKey } from "./json/key-encoding.js";
export type { OrderedRecord, OrderedValue } from "./json/ordered-json.js";
export {
  type BuildWriteTree,
  createTreeFileAdapter,
  type DeriveDescriptions,
  type TreeFileAdapterOptions,
} from "./json/tree-file-adapter.js";
export { createNextIntlJsonAdapter } from "./next-intl/next-intl-adapter.js";
export { createNgxTranslateJsonAdapter } from "./ngx-translate/ngx-translate-adapter.js";
export { type PluralFormSet, pluralFormSets, tracksPluralCategories } from "./plural-forms.js";
export {
  extractPrintfPlaceholders,
  type PrintfPlaceholderOptions,
} from "./printf/printf-placeholders.js";
export { createPropertiesAdapter } from "./properties/properties-adapter.js";
export { AdapterRegistry, type AdapterResolution, type ResolveOptions } from "./registry.js";
export { createResxAdapter } from "./resx/resx-adapter.js";
export type {
  CompareBranchArms,
  ComparePlaceholders,
  ComputeInvalidIcuKeys,
  ExtractPlaceholders,
  PluralCategoryLookup,
  Sniff,
  ValidateMessage,
  ValidateTree,
} from "./shell.js";
export { createVueI18nJsonAdapter } from "./vue-i18n/vue-i18n-adapter.js";
export { createAppleXcstringsAdapter } from "./xcstrings/xcstrings-adapter.js";
export { createXliffAdapter } from "./xliff/xliff-adapter.js";
export { createYamlAdapter } from "./yaml/yaml-adapter.js";
