import type { TranslationEntry } from "@verbatra/core";
import type { CacheAddition } from "../cache/types.js";
import { describeError } from "../errors.js";
import type {
  SourceLayout,
  SourcePatternRead,
  TargetLayout,
  TargetPatternRead,
} from "../locale-path/layout-index.js";
import { foreignLockKeys } from "../lock/foreign-lock-keys.js";
import { deriveLocaleStatus, failureSummary, isWholeRunError } from "./locale-failure.js";
import type { LocaleFile, LocaleRunParams, LocaleRunResult } from "./locale-run.js";
import { isGeneratedPluralKey, sourcePluralBaseKeys } from "./plural-categories.js";
import type {
  FuzzyCacheHit,
  IntegrityRefusal,
  LocaleNotice,
  LocaleSummary,
  NeedsReviewEntry,
  ProtectedKey,
} from "./summary.js";
import { combineUsage } from "./usage.js";

export interface FileCommit {
  readonly retain: ReadonlySet<string> | undefined;
  readonly keep: (key: string) => boolean;
  readonly baseline: ReadonlyMap<string, string>;
}

export interface FileCommitted {
  readonly summary: LocaleSummary;
  readonly baseline: ReadonlyMap<string, string>;
}

export interface LocaleFilesInput {
  readonly locale: string;
  readonly source: SourceLayout;
  readonly target: TargetLayout;
  readonly baseline: ReadonlyMap<string, string>;
  readonly generatePlurals: boolean;
  readonly build: (
    pattern: SourcePatternRead,
    file: LocaleFile,
    baseline: ReadonlyMap<string, string>,
  ) => Promise<LocaleRunParams>;
  readonly run: (params: LocaleRunParams) => Promise<LocaleRunResult>;
  readonly commit?: (
    result: LocaleRunResult,
    commit: FileCommit,
    pattern: SourcePatternRead,
  ) => Promise<FileCommitted>;
}

export interface LocaleFilesOutput {
  readonly summary: LocaleSummary;
  readonly foreignLockKeys: readonly string[];
  readonly cacheAdditions: readonly CacheAddition[];
}

function relocatable(input: LocaleFilesInput, ownerIndex: number, key: string): boolean {
  const owner = (input.source.patterns[ownerIndex] as SourcePatternRead).read.resource;
  return (
    owner.entries.has(key) ||
    (input.generatePlurals && isGeneratedPluralKey(key, sourcePluralBaseKeys(owner)))
  );
}

function relocationsFor(
  input: LocaleFilesInput,
  index: number,
  own: TargetPatternRead,
): Map<string, TranslationEntry> {
  const { target } = input;
  const moved = new Map<string, TranslationEntry>();
  for (const misplaced of target.findings.misplaced) {
    const [holder] = misplaced.heldBy;
    const entry =
      misplaced.ownerIndex === index &&
      holder !== undefined &&
      relocatable(input, index, misplaced.key)
        ? target.patterns[holder]?.resource.entries.get(misplaced.key)
        : undefined;
    if (entry !== undefined) {
      moved.set(misplaced.key, { ...entry, namespace: own.resource.namespace });
    }
  }
  return moved;
}

function deferredPrunes(
  input: LocaleFilesInput,
  index: number,
  held: ReadonlyMap<number, ReadonlySet<string>>,
): Set<string> {
  const deferred = new Set<string>();
  for (const key of held.get(index) ?? []) {
    const owner = input.source.ownerOfKey(key);
    if (
      owner !== undefined &&
      owner !== index &&
      held.get(owner)?.has(key) !== true &&
      relocatable(input, owner, key)
    ) {
      deferred.add(key);
    }
  }
  return deferred;
}

export function unionOf(held: ReadonlyMap<number, ReadonlySet<string>>): Set<string> {
  const all = new Set<string>();
  for (const keys of held.values()) {
    for (const key of keys) {
      all.add(key);
    }
  }
  return all;
}

export function retainedKeys(
  held: ReadonlySet<string>,
  baseline: ReadonlyMap<string, string>,
  keep: (key: string) => boolean,
): Set<string> {
  return new Set([...held, ...[...baseline.keys()].filter(keep)]);
}

export function entriesRetained(
  baseline: ReadonlyMap<string, string>,
  retain: ReadonlySet<string>,
  owned: Record<string, string>,
): Record<string, string> {
  const kept = [...baseline].filter(([key]) => retain.has(key));
  return { ...Object.fromEntries(kept), ...owned };
}

function sortedUnique(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())].sort();
}

function inOrderUnique(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}

function byKey<T extends { readonly key: string }>(lists: readonly (readonly T[])[]): T[] {
  return lists.flat().sort((left, right) => (left.key < right.key ? -1 : 1));
}

function uniqueNotices(lists: readonly (readonly LocaleNotice[])[]): LocaleNotice[] {
  const seen = new Set<string>();
  const notices: LocaleNotice[] = [];
  for (const notice of lists.flat()) {
    const id = `${notice.code}\u0000${notice.message}`;
    if (!seen.has(id)) {
      seen.add(id);
      notices.push(notice);
    }
  }
  return notices;
}

function fuzzyByKey(lists: readonly (readonly FuzzyCacheHit[])[]): FuzzyCacheHit[] {
  return lists.flat().sort((left, right) => left.key.localeCompare(right.key));
}

function aggregateStatus(
  parts: readonly LocaleSummary[],
  merged: Parameters<typeof deriveLocaleStatus>[0],
): LocaleSummary["status"] {
  const derived = deriveLocaleStatus(merged);
  const cancelled = parts.some((part) =>
    part.notices.some((notice) => notice.code === "RUN_CANCELLED"),
  );
  return cancelled && derived !== "failed" ? "partial" : derived;
}

export function aggregateSummaries(locale: string, parts: readonly LocaleSummary[]): LocaleSummary {
  const pick = (
    field: (part: LocaleSummary) => readonly string[],
  ): readonly (readonly string[])[] => parts.map(field);
  const translated = inOrderUnique(pick((part) => part.translated));
  const cacheHits = sortedUnique(pick((part) => part.cacheHits));
  const fuzzyHits = fuzzyByKey(parts.map((part) => part.fuzzyHits));
  const generated = sortedUnique(pick((part) => part.generated));
  const integrityMismatches = sortedUnique(pick((part) => part.integrityMismatches));
  const providerFailures = sortedUnique(pick((part) => part.providerFailures));
  const budgetWithheld = sortedUnique(pick((part) => part.budgetWithheld));
  const sensitiveWithheld = sortedUnique(pick((part) => part.sensitiveWithheld));
  const relocated = sortedUnique(pick((part) => part.relocated ?? []));
  const usage = parts.reduce<LocaleSummary["usage"]>(
    (total, part) => combineUsage(total, part.usage),
    undefined,
  );
  const refusals: IntegrityRefusal[] = byKey(parts.map((part) => part.integrityRefusals ?? []));
  const needsReview: NeedsReviewEntry[] = byKey(parts.map((part) => part.needsReview));
  const protectedKeys: ProtectedKey[] = byKey(parts.map((part) => part.protected));
  return {
    locale,
    status: aggregateStatus(parts, {
      translated,
      cacheHits,
      fuzzyHits,
      generated,
      integrityMismatches,
      providerFailures,
      budgetWithheld,
      sensitiveWithheld,
    }),
    translated,
    unchanged: sortedUnique(pick((part) => part.unchanged)),
    orphaned: sortedUnique(pick((part) => part.orphaned)),
    pruned: sortedUnique(pick((part) => part.pruned)),
    invalidIcuSource: inOrderUnique(pick((part) => part.invalidIcuSource)),
    emptySource: sortedUnique(pick((part) => part.emptySource ?? [])),
    cacheHits,
    fuzzyHits,
    integrityMismatches,
    integrityRefusals: refusals,
    providerFailures,
    budgetWithheld,
    sensitiveWithheld,
    generated,
    notices: uniqueNotices(parts.map((part) => part.notices)),
    needsReview,
    unfilled: sortedUnique(pick((part) => part.unfilled)),
    protected: protectedKeys,
    malformedRows: [],
    duplicateKeys: [],
    ...(relocated.length > 0 ? { relocated } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
}

type FailedSummary = LocaleSummary & { readonly error: NonNullable<LocaleSummary["error"]> };

function namedFailure(locale: string, label: string, error: unknown): FailedSummary {
  const failed = failureSummary(locale, error);
  const { code, message } = describeError(error, "LOCALE_FAILED");
  const named = message.includes(label) ? message : `${label}: ${message}`;
  return { ...failed, error: { code, message: named } };
}

function failedAfterCommits(
  locale: string,
  committed: readonly LocaleSummary[],
  failure: FailedSummary,
): LocaleSummary {
  return { ...aggregateSummaries(locale, committed), status: "failed", error: failure.error };
}

function fileFor(
  input: LocaleFilesInput,
  pattern: SourcePatternRead,
  held: ReadonlyMap<number, ReadonlySet<string>>,
): LocaleFile {
  const own = input.target.patterns[pattern.index] as TargetPatternRead;
  const base = {
    path: own.path,
    sourcePath: pattern.path,
    label: own.label,
    existed: own.existed,
    resource: own.resource,
  };
  if (input.source.patterns.length === 1) {
    return base;
  }
  return {
    ...base,
    relocate: relocationsFor(input, pattern.index, own),
    deferPrune: deferredPrunes(input, pattern.index, held),
    layout: { index: pattern.index, ownerOfKey: input.source.ownerOfKey },
  };
}

export async function runLocaleFiles(input: LocaleFilesInput): Promise<LocaleFilesOutput> {
  const multi = input.source.patterns.length > 1;
  const held = new Map<number, ReadonlySet<string>>(
    input.target.patterns.map((read) => [read.index, new Set(read.resource.entries.keys())]),
  );
  const parts: LocaleSummary[] = [];
  const additions: CacheAddition[] = [];
  let baseline = input.baseline;
  let single: LocaleRunResult | undefined;
  let failure: FailedSummary | undefined;
  const waiting = new Set(input.source.patterns.map((pattern) => pattern.index));
  for (const pattern of input.source.patterns) {
    waiting.delete(pattern.index);
    const label = input.target.patterns[pattern.index]?.label ?? pattern.label;
    try {
      const file = fileFor(input, pattern, held);
      const result = await input.run(await input.build(pattern, file, baseline));
      held.set(pattern.index, result.heldKeys);
      additions.push(...result.cacheAdditions);
      single = result;
      if (input.commit === undefined) {
        parts.push(result.summary);
        continue;
      }
      const committed = await input.commit(
        result,
        {
          retain: multi ? unionOf(held) : undefined,
          keep: (key) => waiting.has(input.source.ownerOfKey(key) ?? -1),
          baseline,
        },
        pattern,
      );
      baseline = committed.baseline;
      parts.push(committed.summary);
    } catch (error) {
      if (isWholeRunError(error) || !multi) {
        throw error;
      }
      failure = namedFailure(input.locale, label, error);
      break;
    }
  }
  return {
    cacheAdditions: additions,
    foreignLockKeys: foreignKeysFor(input, parts.length, multi, single, baseline),
    summary: summaryOf(input, parts, failure, multi ? undefined : single),
  };
}

function foreignKeysFor(
  input: LocaleFilesInput,
  committed: number,
  multi: boolean,
  single: LocaleRunResult | undefined,
  settled: ReadonlyMap<string, string>,
): readonly string[] {
  if (!multi) {
    return single?.foreignLockKeys ?? [];
  }
  return committed === 0
    ? []
    : foreignKeysOf(input.baseline, input.source, input.target).filter((key) => !settled.has(key));
}

function summaryOf(
  input: LocaleFilesInput,
  parts: readonly LocaleSummary[],
  failure: FailedSummary | undefined,
  single: LocaleRunResult | undefined,
): LocaleSummary {
  if (failure !== undefined) {
    return parts.length === 0 ? failure : failedAfterCommits(input.locale, parts, failure);
  }
  const [only] = parts;
  return single !== undefined && only !== undefined
    ? only
    : aggregateSummaries(input.locale, parts);
}

export function foreignKeysOf(
  baseline: ReadonlyMap<string, string>,
  source: SourceLayout,
  target: TargetLayout,
): readonly string[] {
  const held = new Set([...source.merged.resource.entries.keys(), ...target.holders.keys()]);
  return foreignLockKeys(baseline, held);
}
