import { resolve } from "node:path";
import { type FormatId, type ScriptConvention, scriptConventionOf } from "@verbatra/core";
import { SdkError } from "../errors.js";
import { formatPatterns } from "./format-patterns.js";
import { expandPattern, LOCALE_TOKEN, tokenOccupiesWholeSegments } from "./pattern.js";
import { toPatternList } from "./pattern-list.js";
import { isSharedCatalogueFormat } from "./shared-catalogue-format.js";
import { isSafeSpelling, isSegmentStyle, type LocaleStyle, spellLocale } from "./style.js";

const DEFAULT_LOCALE_STYLE: LocaleStyle = "literal";

/**
 * The slice of a {@link VerbatraConfig} that determines locale-to-path mapping. It is narrower than
 * the full config on purpose, so a caller holding only these fields can build a resolver.
 */
export interface LocalePathResolverConfig {
  /** The source locale, which some styles spell differently from the targets. */
  readonly sourceLocale: string;
  /** Every target locale. All of them are mapped up front so collisions are caught immediately. */
  readonly targetLocales: readonly string[];
  /**
   * The configured format. Every format maps each locale to a distinct path except a
   * shared-catalogue format (one holding every locale in a single file, such as `apple-xcstrings`),
   * which maps every locale to the same path. A `custom:` format is always treated as one file per
   * locale. Under the `posix` locale style, the `gettext-po` format also spells a script the
   * gettext way (`sr-Latn` as `sr@latin`) rather than the ICU way (`sr_Latn`).
   */
  readonly format: FormatId;
  /** The file layout. */
  readonly files: {
    /**
     * The path pattern, which must contain the `{locale}` token, or a list of such patterns that
     * together hold each locale's keys. A list is refused for a shared-catalogue format, and the
     * resolver's `pathFor` throws for one with more than one pattern: use `pathsFor`.
     */
    readonly pattern: string | readonly string[];
    /** How a locale is spelled inside the path. Defaults to `literal`. */
    readonly localeStyle?: LocaleStyle | undefined;
  };
}

/** The configured locale and the configured pattern that own a file path. */
export interface LocalePathOwner {
  /** The configured locale whose file the path is. */
  readonly locale: string;
  /** The pattern string, exactly as configured, that produced the path. */
  readonly pattern: string;
}

/** The two-way mapping between locales and their absolute file paths. */
export interface LocalePathResolver {
  /**
   * The absolute path of a locale's file. Accepts any locale string, including ones outside the
   * configured set, so it can be used for exploratory reads.
   *
   * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the locale is outside the configured set and
   * has no valid single-segment spelling under the configured style, or the resolver was built with
   * more than one pattern, so a locale has no single path (use `pathsFor`).
   */
  pathFor(locale: string): string;
  /**
   * Every absolute path of a locale's files, one per configured pattern, in config order. A single
   * pattern yields one path, equal to `pathFor(locale)`. Accepts any locale string, like `pathFor`.
   *
   * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the locale is outside the configured set and
   * has no valid single-segment spelling under the configured style.
   */
  pathsFor(locale: string): readonly string[];
  /**
   * The configured locale and the configured pattern that own an absolute path, or `undefined` when
   * the path belongs to no configured locale. The path is resolved against the resolver's `cwd` and
   * normalized before lookup. The returned `pattern` is the pattern string as configured.
   *
   * Always `undefined` for a shared-catalogue format.
   */
  ownerOf(absolutePath: string): LocalePathOwner | undefined;
  /**
   * The configured locale owning an absolute path, or `undefined` when the path belongs to no
   * configured locale. The path is resolved against the resolver's `cwd` and normalized before
   * lookup, so a relative or non-canonical path still resolves.
   *
   * Always `undefined` for a shared-catalogue format: every configured locale resolves to the same
   * path there, so no single locale owns it.
   */
  localeFor(absolutePath: string): string | undefined;
}

function validatePattern(pattern: string, style: LocaleStyle): void {
  if (!pattern.includes(LOCALE_TOKEN)) {
    throw new SdkError(
      "LOCALE_LAYOUT_INVALID",
      `The files pattern "${pattern}" must contain the ${LOCALE_TOKEN} token.`,
    );
  }
  if (isSegmentStyle(style) && !tokenOccupiesWholeSegments(pattern)) {
    throw new SdkError(
      "LOCALE_LAYOUT_INVALID",
      `The "${style}" locale style expands ${LOCALE_TOKEN} to a whole path segment, so the token must stand alone between separators, but the pattern "${pattern}" embeds it in a segment.`,
    );
  }
}

interface SpellingContext {
  readonly style: LocaleStyle;
  readonly sourceLocale: string;
  readonly convention: ScriptConvention;
}

function safeSpelling(locale: string, context: SpellingContext): string {
  const { style } = context;
  const result = spellLocale(locale, style, locale === context.sourceLocale, context.convention);
  if (result.spelling === undefined) {
    const reason = result.reason === undefined ? "" : `: ${result.reason}`;
    throw new SdkError(
      "LOCALE_LAYOUT_INVALID",
      `The "${style}" locale style has no valid path spelling for the locale "${locale}"${reason}.`,
    );
  }
  const { spelling } = result;
  if (!isSafeSpelling(spelling)) {
    throw new SdkError(
      "LOCALE_LAYOUT_INVALID",
      `The locale "${locale}" expands to "${spelling}" under the "${style}" locale style, which is not a single path segment.`,
    );
  }
  return spelling;
}

interface IndexedOwner extends LocalePathOwner {
  readonly index: number;
}

function collisionMessage(claimed: IndexedOwner, next: IndexedOwner, path: string): string {
  if (claimed.index === next.index || claimed.pattern === next.pattern) {
    if (claimed.index !== next.index) {
      return `The pattern "${claimed.pattern}" is listed at indexes ${claimed.index} and ${next.index}, so both resolve to ${path}.`;
    }
    return `The locales "${claimed.locale}" and "${next.locale}" both resolve to ${path}.`;
  }
  return `The pattern "${claimed.pattern}" (index ${claimed.index}) for the locale "${claimed.locale}" and the pattern "${next.pattern}" (index ${next.index}) for the locale "${next.locale}" both resolve to ${path}.`;
}

function buildForwardMap(
  config: LocalePathResolverConfig,
  patterns: readonly string[],
  pathOf: (pattern: string, locale: string) => string,
): ReadonlyMap<string, IndexedOwner> {
  const forward = new Map<string, IndexedOwner>();
  for (const [index, pattern] of patterns.entries()) {
    for (const locale of [config.sourceLocale, ...config.targetLocales]) {
      const path = pathOf(pattern, locale);
      const next = { locale, pattern, index };
      const claimed = forward.get(path);
      if (claimed !== undefined && (claimed.locale !== locale || claimed.index !== index)) {
        throw new SdkError("LOCALE_PATH_COLLISION", collisionMessage(claimed, next, path));
      }
      forward.set(path, next);
    }
  }
  return forward;
}

function sharedCatalogueResolver(cwd: string, pattern: string): LocalePathResolver {
  const path = resolve(cwd, expandPattern(pattern, ""));
  return {
    pathFor: () => path,
    pathsFor: () => [path],
    localeFor: () => undefined,
    ownerOf: () => undefined,
  };
}

function multiPatternPathFor(patterns: readonly string[]): (locale: string) => string {
  return () => {
    throw new SdkError(
      "LOCALE_LAYOUT_INVALID",
      `This layout has ${patterns.length} files per locale (${formatPatterns(patterns)}), so a locale has no single path; use pathsFor.`,
    );
  };
}

/**
 * Builds the project's locale-to-path mapping from the configured pattern, locales, and
 * {@link LocaleStyle}, in both directions.
 *
 * Every SDK flow resolves paths through this, and a consumer that watches or reports on locale
 * files should use it too rather than re-deriving the mapping: a watcher that guesses at paths will
 * disagree with the SDK the moment a non-literal locale style is configured.
 *
 * The whole configured locale set, the source locale and every target locale, is mapped eagerly
 * during construction, except for a shared-catalogue format, where no locale is spelled or checked.
 * An unusable layout or a path collision is therefore reported here, before any file is read and
 * before any provider is called, rather than partway through a run.
 *
 * For a shared-catalogue format (such as `apple-xcstrings`), `pathFor` resolves every locale to the
 * same path (the `{locale}` token is still required in the pattern but substitutes to the empty
 * string), no locale style is used for spelling (though a segment style still requires the token to
 * stand alone between separators), and `localeFor` always returns `undefined` rather than
 * reporting a collision: every configured locale sharing one path is the expected shape for these
 * formats, not a configuration mistake.
 *
 * With several patterns (a list in `files.pattern`), every (pattern, locale) pair is mapped, `pathsFor`
 * returns one path per pattern in config order, `ownerOf` names the locale and pattern owning a path,
 * and `pathFor` throws because a locale has no single path.
 *
 * @param cwd - Directory the pattern is resolved against.
 * @param config - The source locale, target locales, format, and file layout.
 * @returns A resolver mapping locales to paths and paths back to locales.
 *
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the pattern lacks the `{locale}` token, a
 * segment style's token does not stand alone between separators, a configured locale has no
 * valid single-segment spelling under the declared style, the pattern list is empty, or a list is
 * given for a shared-catalogue format.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales or two patterns (the
 * source locale included) resolve to the same absolute path, for a format that is not a shared-catalogue format.
 */
export function createLocalePathResolver(
  cwd: string,
  config: LocalePathResolverConfig,
): LocalePathResolver {
  const style = config.files.localeStyle ?? DEFAULT_LOCALE_STYLE;
  const configured = config.files.pattern;
  const patterns = toPatternList(configured);
  const [first] = patterns;
  if (first === undefined) {
    throw new SdkError("LOCALE_LAYOUT_INVALID", "The files pattern list must not be empty.");
  }
  for (const pattern of patterns) {
    validatePattern(pattern, style);
  }

  if (isSharedCatalogueFormat(config.format)) {
    if (typeof configured !== "string") {
      throw new SdkError(
        "LOCALE_LAYOUT_INVALID",
        `The ${config.format} format holds every locale in one file, so it takes a single files pattern, not a list.`,
      );
    }
    return sharedCatalogueResolver(cwd, configured);
  }

  const context: SpellingContext = {
    style,
    sourceLocale: config.sourceLocale,
    convention: scriptConventionOf(config.format),
  };
  const pathOf = (pattern: string, locale: string): string =>
    resolve(cwd, expandPattern(pattern, safeSpelling(locale, context)));
  const forward = buildForwardMap(config, patterns, pathOf);
  const pathsFor = (locale: string): readonly string[] =>
    patterns.map((pattern) => pathOf(pattern, locale));
  const ownerOf = (absolutePath: string): LocalePathOwner | undefined => {
    const owner = forward.get(resolve(cwd, absolutePath));
    return owner === undefined ? undefined : { locale: owner.locale, pattern: owner.pattern };
  };
  return {
    pathFor:
      patterns.length > 1
        ? multiPatternPathFor(patterns)
        : (locale: string): string => pathOf(first, locale),
    pathsFor,
    localeFor: (absolutePath: string): string | undefined => ownerOf(absolutePath)?.locale,
    ownerOf,
  };
}
