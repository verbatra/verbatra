import { resolve } from "node:path";
import { contentHash, normalizeText, type TranslationEntry } from "@verbatra/core";
import {
  DEFAULT_TMX_LIMITS,
  ExchangeError,
  type ExchangeErrorLocation,
  readTmx,
  type TmxUnit,
} from "@verbatra/exchange";
import type { AdapterRegistry, FormatAdapter } from "@verbatra/format-adapters";
import { type FingerprintFor, fingerprintsFor } from "../../cache/fingerprint.js";
import {
  applyAdditions,
  cacheFilePath,
  writeTranslationMemory,
} from "../../cache/translation-memory.js";
import type { CacheAddition, TranslationMemory } from "../../cache/types.js";
import { projectCwd } from "../../config/project-root.js";
import type { VerbatraConfig } from "../../config/schema.js";
import { errorMessage, InputFileError, SdkError } from "../../errors.js";
import { defaultFs, type SdkFs } from "../../fs.js";
import { selectAdapter } from "../../selection/select-adapter.js";
import {
  gateCandidateValue,
  type IntegrityGateReason,
  type IntegrityGateRejection,
} from "../integrity-gate.js";
import { readSourceMerged } from "../layout-source.js";
import { readCarriedOverMemory } from "../locale-carry-over.js";
import { selectLocales } from "../select-locales.js";
import { unwritableFileMessage } from "../write-target.js";
import { assertDistinctLocales, matchLanguageTag } from "./locale-match.js";

/**
 * Why one translation unit in an imported TMX file was refused. The first five are the shared
 * integrity gate's own reasons, so an imported unit is held to exactly the standard a provider's
 * output and a filled translator handoff already face. `sourceBlank` is the one reason particular
 * to interchange: a unit whose source segment is blank identifies no string, so it could never be
 * matched and is never stored.
 */
export type TmxRejectionReason = IntegrityGateReason | "sourceBlank";

/**
 * Where in a TMX file a `SOURCE_INVALID` refusal from {@link importTmx} happened: the 1-based `line`
 * and `column`, and the 1-based `unit` ordinal when the problem sits inside a translation unit. Read
 * it from a caught error with {@link tmxErrorLocation}; the same place is named in the message.
 */
export type TmxErrorLocation = ExchangeErrorLocation;

/**
 * Reads where in a TMX file a refusal from {@link importTmx} happened, without casting the error or
 * its `cause`.
 *
 * @param error - Whatever was caught from `importTmx`.
 * @returns The {@link TmxErrorLocation} when `error` is an {@link SdkError} wrapping a TMX parse
 * failure that has a place in the file; `undefined` for any other error, including a refusal with
 * no place in the file such as a missing or oversized file.
 *
 * @example
 * ```ts
 * import { importTmx, loadConfig, tmxErrorLocation } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * try {
 *   await importTmx({ config, file: "legacy.tmx" });
 * } catch (error) {
 *   const at = tmxErrorLocation(error);
 *   if (at !== undefined) console.error(`line ${at.line}, column ${at.column}`);
 * }
 * ```
 */
export function tmxErrorLocation(error: unknown): TmxErrorLocation | undefined {
  if (!(error instanceof SdkError) || !(error.cause instanceof ExchangeError)) {
    return undefined;
  }
  return error.cause.location;
}

/** How many units were refused, by reason. See {@link TmxRejectionReason}. */
export type TmxRejectionCounts = Readonly<Record<TmxRejectionReason, number>>;

/**
 * One translation unit the integrity gate refused for a locale, in an {@link ImportTmxLocaleResult}.
 */
export interface TmxUnitRefusal {
  /** The 1-based ordinal of the unit in the file's first `body`, counting every `tu`. */
  readonly unit: number;
  /** The gate check the unit's translation failed, one of {@link INTEGRITY_GATE_REASONS}. */
  readonly reason: IntegrityGateReason;
  /**
   * What is wrong, when the check can name it: for `placeholder`, each placeholder the translation
   * dropped prefixed with `-` and each one it added prefixed with `+`; for `markup`, the offending
   * tags in the same notation; for `icu`, each plural, ordinal, or select arm that does not fit the
   * target language. Absent when no single part is at fault.
   */
  readonly details?: readonly string[];
}

/** What an import did to the memory for one target locale. */
export interface ImportTmxLocaleResult {
  /** The configured target locale, spelled as the config spells it. */
  readonly locale: string;
  /**
   * Units stored for the first time. On a dry run, or when {@link ImportTmxResult.memoryWritable}
   * is false, this counts what the file would have stored, and nothing was written.
   */
  readonly added: number;
  /** Units the memory already held with the same translation, so nothing changed. */
  readonly unchanged: number;
  /**
   * Units that replaced a different existing translation, which needs `overwrite`. Like
   * {@link ImportTmxLocaleResult.added}, it counts what would have been replaced when nothing was
   * written.
   */
  readonly overwritten: number;
  /** Units refused because the memory already held a different translation and `overwrite` was off. */
  readonly kept: number;
  /** Later units in the same file repeating a source the file had already translated. */
  readonly duplicates: number;
  /**
   * Units carrying two segments of equal standing for this locale with different values, such as
   * `de-CH` and `de-AT` in a project configured for `de`. Which one is right cannot be known, so
   * neither is stored. An exact tag always outranks one that only reaches the locale by subtag
   * prefix, and two segments carrying the same value are not a conflict.
   */
  readonly conflicting: number;
  /** Units refused before they could be stored, by reason. */
  readonly rejected: TmxRejectionCounts;
  /**
   * Every unit counted under an integrity gate reason in {@link ImportTmxLocaleResult.rejected},
   * in file order, with what is wrong. Units refused as `sourceBlank` are counted only.
   */
  readonly refusals: readonly TmxUnitRefusal[];
}

/** A language tag in the file that no configured locale could be resolved to. */
export interface TmxLanguageReport {
  /** The tag exactly as the file spelled it. */
  readonly language: string;
  /** How many segments carried that tag. A unit that repeats a tag counts once per repeat. */
  readonly units: number;
}

/** What {@link importTmx} read and what it wrote. */
export interface ImportTmxResult {
  /** Whether the run was a dry run, in which case the memory file was not written. */
  readonly dryRun: boolean;
  /** The resolved path the file was read from. */
  readonly file: string;
  /** The `srclang` the file's header declared, or undefined if it declared none. */
  readonly sourceLanguage: string | undefined;
  /**
   * How many translation units the reader accepted, not counting
   * {@link ImportTmxResult.skippedUnits}. Units refused later, per locale, are counted here too;
   * see {@link ImportTmxLocaleResult.rejected}.
   */
  readonly units: number;
  /** Per-target-locale account of what was stored. */
  readonly locales: readonly ImportTmxLocaleResult[];
  /** Units the reader could not use at all, such as a unit with no segment. */
  readonly skippedUnits: number;
  /** `tu` elements outside the file's first `body`, which the reader never walked. */
  readonly unreachableUnits: number;
  /**
   * The header's `srclang` when it does not resolve to the configured source locale, so a file
   * exported from a project with a different source language is visible rather than silently
   * yielding nothing. Undefined when it matches, when the header declares none, or when it is the
   * TMX `*all*` wildcard, which declares that the source varies per unit.
   */
  readonly sourceLanguageMismatch: string | undefined;
  /** Units carrying no segment in the configured source locale, so nothing could be keyed. */
  readonly unmatchedSourceUnits: number;
  /**
   * Units carrying two segments of equal standing that resolve to the configured source locale with
   * different values, such as an `en-US` "Color" and an `en-GB` "Colour" segment in a project
   * configured for `en`. An exact tag outranks a prefix match and identical values agree, so neither
   * counts here. Which value the translations belong to cannot be known, so the unit is refused
   * rather than attributed to whichever came last.
   */
  readonly conflictingSourceUnits: number;
  /** Units whose segments carried inline markup, which is flattened to its text. */
  readonly markupStrippedUnits: number;
  /**
   * Units whose inline markup carried a `sub` element, a sub-flow such as a tooltip or alternative
   * text embedded in the markup. Its text is not part of the segment's own string, so it is left out
   * of the segment rather than flattened into it.
   */
  readonly subflowDroppedUnits: number;
  /** Language tags that resolved to no configured locale, with how many segments carried each. */
  readonly unmatchedLanguages: readonly TmxLanguageReport[];
  /** Language tags that two or more configured locales could claim, so none was chosen. */
  readonly ambiguousLanguages: readonly TmxLanguageReport[];
  /**
   * Segments that resolved cleanly to a configured target locale this run left out, because
   * {@link ImportTmxInput.locales} narrowed it. Nothing is wrong with them; they are reported so a
   * narrowed run does not look like a file that held less than it did.
   */
  readonly notImported: readonly TmxLanguageReport[];
  /**
   * Whether the memory file could be written. False when the project's cache was written by a newer
   * build, which is left untouched rather than downgraded. The per-locale counts are still reported
   * then, as on a dry run, so they describe what the file holds for this project rather than what
   * was stored: when this is false, nothing was.
   */
  readonly memoryWritable: boolean;
}

/** Input for {@link importTmx}. */
export interface ImportTmxInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /** Path to the TMX file, resolved against `cwd`. */
  readonly file: string;
  /** Directory the file and the memory are resolved against. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}. */
  readonly cwd?: string;
  /** Read and validate the file but write nothing. Defaults to false. */
  readonly dryRun?: boolean;
  /**
   * Let an imported unit replace a translation the memory already holds for the same source and
   * locale. Off by default, so the project's own memory wins a collision.
   */
  readonly overwrite?: boolean;
  /** Subset of configured target locales to import. Defaults to all of them. */
  readonly locales?: readonly string[];
}

/** Injectable dependencies for {@link importTmx}. Every field has a working default. */
export interface ImportTmxDeps {
  /** Format-adapter registry that resolves the configured format, used to read the source catalog and for placeholder extraction and ICU validation. Defaults to the built-in registry. */
  readonly adapterRegistry?: AdapterRegistry;
  /** File-system port. Defaults to the real file system. */
  readonly fs?: SdkFs;
}

const NO_REJECTIONS: TmxRejectionCounts = {
  placeholder: 0,
  markup: 0,
  icu: 0,
  degenerate: 0,
  empty: 0,
  sourceBlank: 0,
};

interface LocaleTally {
  added: number;
  unchanged: number;
  overwritten: number;
  kept: number;
  duplicates: number;
  conflicting: number;
  rejected: Record<TmxRejectionReason, number>;
  refusals: TmxUnitRefusal[];
  additions: Record<string, CacheAddition>;
  seenHashes: Set<string>;
}

function emptyTally(): LocaleTally {
  return {
    added: 0,
    unchanged: 0,
    overwritten: 0,
    kept: 0,
    duplicates: 0,
    conflicting: 0,
    rejected: { ...NO_REJECTIONS },
    refusals: [],
    additions: {},
    seenHashes: new Set<string>(),
  };
}

type PluralFlagsByText = ReadonlyMap<string, readonly boolean[]>;

const UNMATCHED_SOURCE_FLAGS: readonly boolean[] = [false];

async function readPluralFlagsByText(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<PluralFlagsByText> {
  const byText = new Map<string, Set<boolean>>();
  const catalog = await readSourceMerged(config, cwd, fs, adapter).catch((error: unknown) => {
    if (error instanceof SdkError && error.code === "SOURCE_UNREADABLE") {
      return undefined;
    }
    throw error;
  });
  for (const entry of catalog?.resource.entries.values() ?? []) {
    const text = normalizeText(entry.value);
    byText.set(text, (byText.get(text) ?? new Set<boolean>()).add(entry.isPlural));
  }
  return new Map([...byText].map(([text, flags]) => [text, [...flags]]));
}

function sourceEntriesFor(
  sourceText: string,
  adapter: FormatAdapter,
  pluralFlags: PluralFlagsByText,
): readonly TranslationEntry[] {
  const placeholders = adapter.extractPlaceholders(sourceText);
  return (pluralFlags.get(normalizeText(sourceText)) ?? UNMATCHED_SOURCE_FLAGS).map((isPlural) => ({
    key: "tmx",
    namespace: "",
    value: sourceText,
    placeholders,
    isPlural,
  }));
}

async function readTmxText(path: string, fs: SdkFs): Promise<string> {
  const read = await fs.readFileBounded(path, DEFAULT_TMX_LIMITS.maxInputBytes);
  if (read.kind === "missing") {
    throw new InputFileError("tmx", "SOURCE_UNREADABLE", `No TMX file was found at ${path}.`);
  }
  if (read.kind === "too-large") {
    throw new InputFileError(
      "tmx",
      "SOURCE_INVALID",
      `The TMX file at ${path} exceeds the maximum allowed size of ${DEFAULT_TMX_LIMITS.maxInputBytes} bytes.`,
    );
  }
  return read.content;
}

function parse(text: string, path: string): ReturnType<typeof readTmx> {
  try {
    return readTmx(text);
  } catch (error) {
    throw new InputFileError("tmx", "SOURCE_INVALID", `${path}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

type CensusKind = "unmatched" | "ambiguous" | "filtered";

class LanguageCensus {
  private readonly counts = new Map<CensusKind, Map<string, number>>();

  record(language: string, kind: CensusKind): void {
    const into = this.counts.get(kind) ?? new Map<string, number>();
    into.set(language, (into.get(language) ?? 0) + 1);
    this.counts.set(kind, into);
  }

  report(kind: CensusKind): readonly TmxLanguageReport[] {
    return [...(this.counts.get(kind) ?? new Map<string, number>()).entries()]
      .map(([language, units]) => ({ language, units }))
      .sort((left, right) => left.language.localeCompare(right.language));
  }
}

interface SegmentPick {
  readonly text: string;
  readonly exact: boolean;
  readonly conflicted: boolean;
}

function pickSegment(current: SegmentPick | undefined, text: string, exact: boolean): SegmentPick {
  if (current === undefined || (exact && !current.exact)) {
    return { text, exact, conflicted: false };
  }
  if (current.exact && !exact) {
    return current;
  }
  return current.text === text ? current : { ...current, conflicted: true };
}

type UnitPlan =
  | {
      readonly kind: "ok";
      readonly sourceText: string;
      readonly targets: ReadonlyMap<string, SegmentPick>;
    }
  | { readonly kind: "no-source" }
  | { readonly kind: "conflicting-source"; readonly targets: ReadonlyMap<string, SegmentPick> };

function planUnit(
  unit: TmxUnit,
  sourceLocale: string,
  configuredTargets: readonly string[],
  census: LanguageCensus,
): UnitPlan {
  const universe = [sourceLocale, ...configuredTargets];
  const targets = new Map<string, SegmentPick>();
  let source: SegmentPick | undefined;
  for (const segment of unit.segments) {
    const match = matchLanguageTag(segment.language, universe);
    if (match.kind !== "matched") {
      census.record(segment.language, match.kind);
    } else if (match.locale === sourceLocale) {
      source = pickSegment(source, segment.text, match.exact);
    } else {
      targets.set(match.locale, pickSegment(targets.get(match.locale), segment.text, match.exact));
    }
  }
  if (source === undefined) {
    return { kind: "no-source" };
  }
  return source.conflicted
    ? { kind: "conflicting-source", targets }
    : { kind: "ok", sourceText: source.text, targets };
}

type Decision = "duplicates" | "unchanged" | "kept" | "added" | "overwritten";

function decide(
  tally: LocaleTally,
  existing: string | undefined,
  hash: string,
  candidate: string,
  overwrite: boolean,
): Decision {
  if (tally.seenHashes.has(hash)) {
    return "duplicates";
  }
  tally.seenHashes.add(hash);
  if (existing === candidate) {
    return "unchanged";
  }
  if (existing === undefined) {
    return "added";
  }
  return overwrite ? "overwritten" : "kept";
}

interface ApplyContext {
  readonly memory: TranslationMemory;
  readonly fingerprintFor: FingerprintFor;
  readonly adapter: FormatAdapter;
  readonly pluralFlags: PluralFlagsByText;
  readonly overwrite: boolean;
}

const STAGED: ReadonlySet<Decision> = new Set<Decision>(["added", "overwritten"]);

function unitRefusal(unit: number, rejection: IntegrityGateRejection): TmxUnitRefusal {
  return rejection.details === undefined
    ? { unit, reason: rejection.reason }
    : { unit, reason: rejection.reason, details: rejection.details };
}

const DECISION_PRECEDENCE: readonly Decision[] = [
  "added",
  "overwritten",
  "kept",
  "unchanged",
  "duplicates",
];

function firstRejection(
  ctx: ApplyContext,
  locale: string,
  sourceEntries: readonly TranslationEntry[],
  candidate: string,
): IntegrityGateRejection | undefined {
  for (const sourceEntry of sourceEntries) {
    const gate = gateCandidateValue(sourceEntry, candidate, ctx.adapter, locale);
    if (!gate.accepted) {
      return gate;
    }
  }
  return undefined;
}

function decideKeying(
  ctx: ApplyContext,
  tally: LocaleTally,
  locale: string,
  sourceEntry: TranslationEntry,
  candidate: string,
): Decision {
  const hash = contentHash(sourceEntry);
  const existing = ctx.memory.entries[ctx.fingerprintFor(locale)]?.[locale]?.[hash];
  const decision = decide(tally, existing, hash, candidate, ctx.overwrite);
  if (STAGED.has(decision)) {
    tally.additions[hash] = { contentHash: hash, value: candidate, source: sourceEntry.value };
  }
  return decision;
}

function applyTranslations(
  ctx: ApplyContext,
  tally: LocaleTally,
  unit: number,
  locale: string,
  sourceEntries: readonly TranslationEntry[],
  candidate: string,
): void {
  const rejection = firstRejection(ctx, locale, sourceEntries, candidate);
  if (rejection !== undefined) {
    tally.rejected[rejection.reason] += 1;
    tally.refusals.push(unitRefusal(unit, rejection));
    return;
  }
  const decisions = new Set(
    sourceEntries.map((sourceEntry) => decideKeying(ctx, tally, locale, sourceEntry, candidate)),
  );
  const counted = DECISION_PRECEDENCE.find((decision) => decisions.has(decision));
  if (counted !== undefined) {
    tally[counted] += 1;
  }
}

interface ScanTotals {
  readonly unmatchedSourceUnits: number;
  readonly conflictingSourceUnits: number;
  readonly markupStrippedUnits: number;
  readonly subflowDroppedUnits: number;
}

function importUnit(
  ctx: ApplyContext,
  unit: number,
  plan: UnitPlan,
  tallies: ReadonlyMap<string, LocaleTally>,
  census: LanguageCensus,
): UnitPlan["kind"] {
  if (plan.kind === "no-source") {
    return plan.kind;
  }
  const refused = plan.kind === "conflicting-source";
  const blankSource = plan.kind === "ok" && plan.sourceText.trim() === "";
  const sourceEntries =
    plan.kind === "ok" && !blankSource
      ? sourceEntriesFor(plan.sourceText, ctx.adapter, ctx.pluralFlags)
      : [];
  for (const [locale, pick] of plan.targets) {
    const tally = tallies.get(locale);
    if (tally === undefined) {
      census.record(locale, "filtered");
    } else if (blankSource) {
      tally.rejected.sourceBlank += 1;
    } else if (!refused && pick.conflicted) {
      tally.conflicting += 1;
    } else {
      applyTranslations(ctx, tally, unit, locale, sourceEntries, pick.text);
    }
  }
  return plan.kind;
}

function scanUnits(
  ctx: ApplyContext,
  units: readonly TmxUnit[],
  sourceLocale: string,
  configuredTargets: readonly string[],
  census: LanguageCensus,
  tallies: ReadonlyMap<string, LocaleTally>,
): ScanTotals {
  let unmatchedSourceUnits = 0;
  let conflictingSourceUnits = 0;
  let markupStrippedUnits = 0;
  let subflowDroppedUnits = 0;
  for (const unit of units) {
    if (unit.markupStripped) {
      markupStrippedUnits += 1;
    }
    if (unit.subflowDropped) {
      subflowDroppedUnits += 1;
    }
    const outcome = importUnit(
      ctx,
      unit.ordinal,
      planUnit(unit, sourceLocale, configuredTargets, census),
      tallies,
      census,
    );
    if (outcome === "no-source") {
      unmatchedSourceUnits += 1;
    }
    if (outcome === "conflicting-source") {
      conflictingSourceUnits += 1;
    }
  }
  return {
    unmatchedSourceUnits,
    conflictingSourceUnits,
    markupStrippedUnits,
    subflowDroppedUnits,
  };
}

const SOURCE_LANGUAGE_WILDCARD = "*all*";

function sourceLanguageMismatch(
  declared: string | undefined,
  config: VerbatraConfig,
): string | undefined {
  if (declared === undefined || declared.toLowerCase() === SOURCE_LANGUAGE_WILDCARD) {
    return undefined;
  }
  const match = matchLanguageTag(declared, [config.sourceLocale, ...config.targetLocales]);
  const matchesSource = match.kind === "matched" && match.locale === config.sourceLocale;
  return matchesSource ? undefined : declared;
}

function toLocaleResult(locale: string, tally: LocaleTally): ImportTmxLocaleResult {
  return {
    locale,
    added: tally.added,
    unchanged: tally.unchanged,
    overwritten: tally.overwritten,
    kept: tally.kept,
    duplicates: tally.duplicates,
    conflicting: tally.conflicting,
    rejected: { ...tally.rejected },
    refusals: [...tally.refusals],
  };
}

function additionsByLocale(
  tallies: ReadonlyMap<string, LocaleTally>,
): Map<string, Record<string, CacheAddition>> {
  const byLocale = new Map<string, Record<string, CacheAddition>>();
  for (const [locale, tally] of tallies) {
    if (Object.keys(tally.additions).length > 0) {
      byLocale.set(locale, tally.additions);
    }
  }
  return byLocale;
}

async function persistMemory(cwd: string, fs: SdkFs, memory: TranslationMemory): Promise<void> {
  const path = cacheFilePath(cwd);
  try {
    await writeTranslationMemory(path, memory, fs);
  } catch (error) {
    throw new SdkError(
      "MEMORY_UNWRITABLE",
      unwritableFileMessage("the translation memory", path, cwd, error),
    );
  }
}

/**
 * Reads a TMX translation memory into the project's own memory, so a team arriving with years of
 * accumulated translations does not start cold. It calls no provider and needs no API key: every
 * value comes from the file.
 *
 * Nothing from the file is trusted. The XML is parsed under the interchange package's hardening
 * (entity declarations refused, size and unit bounds enforced), a language tag is resolved to a
 * configured locale by an explicit rule rather than guessed at, and every candidate translation
 * must pass the same placeholder, inline markup, ICU, degeneracy and emptiness gate that a
 * provider's output and a filled translator handoff already face before it is stored. A unit that
 * fails is counted, never written, so it can never later be served as a cache hit that was never
 * validated.
 *
 * Units are stored under the project's current configuration fingerprint, the same key a real run
 * writes. That is deliberate: an imported memory is reused exactly when the configuration that
 * would consume it matches, and stops matching when the provider, model, tone, glossary or a
 * non-empty provider `localeMap` changes, which is the protection the fingerprint layer exists to
 * give. Re-import after such a change.
 *
 * A collision is decided in favour of what the project already has: if the memory already holds a
 * different translation for the same source and locale, the imported one is refused and counted as
 * `kept` unless {@link ImportTmxInput.overwrite} is set. Importing the same file twice therefore
 * changes nothing the second time, and writes no file at all.
 *
 * One consequence is worth stating plainly, because no import-time check can police it. An accepted
 * unit's source text is written into the memory's source index, which is the same index fuzzy reuse
 * scores a changed string against. An imported source that DIFFERS from a string in the project can
 * therefore be served for that string by fuzzy reuse, which is what resemblance means.
 *
 * A unit carries no plural flag, so the flag is taken from the project's source catalog: a unit
 * whose source text a plural form holds there (`cart.items_one`, for example) is
 * stored as that plural form's translation, and as a plain string's too when the catalog holds the
 * text both ways, and is still counted once. A unit no catalog entry matches, or any unit when the
 * project has no source locale file yet, is stored as a plain string.
 *
 * An imported source that is identical to a project string but hashes differently is not reachable
 * at all. Fuzzy reuse discards any candidate whose normalized source equals the query, so a project
 * entry that carries a description or a meaning the unit cannot carry falls through to the provider
 * rather than being served: the hashes differ, and the identical text disqualifies the fuzzy
 * candidate.
 *
 * A fuzzy reuse is still held to the integrity gate against the real entry and is reported as a
 * `FUZZY_CACHE_REUSE` review flag on the run summary, so it is visible rather than silent. A project
 * that does not want an imported memory reachable that way should leave `fuzzyCache` out of its
 * config.
 *
 * @param input - The config, the file path, and the dry-run, overwrite and locale-subset switches.
 * @param deps - Optional adapter registry and file-system overrides.
 * @returns What was read, what was stored, and everything that was skipped or refused.
 *
 * @throws {@link SdkError} `UNKNOWN_FORMAT`: no adapter is registered for the configured format.
 * @throws {@link SdkError} `CONFIG_INVALID`: the source locale and one of the target locales are the
 * same language tag once case and separators are normalized, so a segment could not be attributed
 * to either.
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: a requested locale is not a configured target locale.
 * @throws {@link SdkError} `SOURCE_UNREADABLE`: no file exists at the given path.
 * @throws {@link SdkError} `SOURCE_INVALID`: the file is oversized, malformed, not a TMX document,
 * or declares an XML entity, or the project's source locale file exists but cannot be parsed. When the problem has a place in the file, the message names its line,
 * column and, inside a translation unit, the unit's 1-based ordinal, and `cause` is the interchange
 * reader's error carrying the same as a structured `location`.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or a configured locale has no valid path spelling under that style, so the
 * source locale file cannot be located.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 * @throws {@link SdkError} `MEMORY_UNWRITABLE`: on a live run, the translation-memory cache file
 * could not be written. The message names the file relative to `cwd` and the underlying
 * file-system code.
 *
 * @example
 * ```ts
 * import { importTmx, loadConfig } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * const result = await importTmx({ config, file: "legacy-memory.tmx" });
 * for (const locale of result.locales) {
 *   console.log(`${locale.locale}: ${locale.added} added, ${locale.kept} kept`);
 * }
 * ```
 */
export async function importTmx(
  input: ImportTmxInput,
  deps: ImportTmxDeps = {},
): Promise<ImportTmxResult> {
  const cwd = projectCwd(input);
  const fs = deps.fs ?? defaultFs;
  const adapter = selectAdapter(input.config.format, deps.adapterRegistry, deps.fs);
  assertDistinctLocales(input.config.sourceLocale, input.config.targetLocales);
  const locales = selectLocales(input.config, input.locales);
  const file = resolve(cwd, input.file);
  const document = parse(await readTmxText(file, fs), file);

  const { memory, writable } = await readCarriedOverMemory(cwd, fs, locales);
  const fingerprintFor = fingerprintsFor(input.config);
  const ctx: ApplyContext = {
    memory,
    fingerprintFor,
    adapter,
    pluralFlags: await readPluralFlagsByText(input.config, cwd, fs, adapter),
    overwrite: input.overwrite ?? false,
  };
  const census = new LanguageCensus();
  const tallies = new Map<string, LocaleTally>(locales.map((locale) => [locale, emptyTally()]));

  const totals = scanUnits(
    ctx,
    document.units,
    input.config.sourceLocale,
    input.config.targetLocales,
    census,
    tallies,
  );

  const dryRun = input.dryRun ?? false;
  const byLocale = additionsByLocale(tallies);
  if (!dryRun && writable && byLocale.size > 0) {
    await persistMemory(cwd, fs, applyAdditions(memory, fingerprintFor, byLocale));
  }

  return {
    dryRun,
    file,
    sourceLanguage: document.sourceLanguage,
    sourceLanguageMismatch: sourceLanguageMismatch(document.sourceLanguage, input.config),
    units: document.units.length,
    locales: locales.map((locale) => toLocaleResult(locale, tallies.get(locale) ?? emptyTally())),
    skippedUnits: document.skipped.length,
    unreachableUnits: document.unreachableUnits,
    unmatchedSourceUnits: totals.unmatchedSourceUnits,
    conflictingSourceUnits: totals.conflictingSourceUnits,
    markupStrippedUnits: totals.markupStrippedUnits,
    subflowDroppedUnits: totals.subflowDroppedUnits,
    unmatchedLanguages: census.report("unmatched"),
    ambiguousLanguages: census.report("ambiguous"),
    notImported: census.report("filtered"),
    memoryWritable: writable,
  };
}
