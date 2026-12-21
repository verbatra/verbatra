import type { LocaleResource, TranslationEntry } from "@verbatra/core";
import { type FormatAdapter, pluralBaseKey, type ReadResult } from "@verbatra/format-adapters";
import type { VerbatraConfig } from "../config/schema.js";
import { readTargetFile } from "../flow/read-target.js";
import { readSourceFile, readSourceResource } from "../flow/source.js";
import { displayPath } from "../flow/write-target.js";
import type { SdkFs } from "../fs.js";
import type { LocalePathResolver } from "./resolver.js";
import { assertSourceFilesDisjoint } from "./source-conflicts.js";

export interface LayoutContext {
  readonly config: VerbatraConfig;
  readonly cwd: string;
  readonly resolver: LocalePathResolver;
  readonly fs: SdkFs;
  readonly adapter: FormatAdapter;
}

export interface SourcePatternRead {
  readonly index: number;
  readonly pattern: string;
  readonly path: string;
  readonly label: string;
  readonly read: ReadResult;
}

export interface SourceLayout {
  readonly patterns: readonly SourcePatternRead[];
  readonly owner: ReadonlyMap<string, number>;
  readonly merged: ReadResult;
  ownerOfKey(key: string): number | undefined;
}

export interface TargetPatternRead {
  readonly index: number;
  readonly pattern: string;
  readonly path: string;
  readonly label: string;
  readonly existed: boolean;
  readonly resource: LocaleResource;
}

export interface MisplacedKey {
  readonly key: string;
  readonly ownerIndex: number;
  readonly heldBy: readonly number[];
}

export interface StrayCopy {
  readonly key: string;
  readonly ownerIndex: number;
  readonly copies: readonly number[];
}

export interface OrphanKey {
  readonly key: string;
  readonly heldBy: readonly number[];
}

export interface TargetFindings {
  readonly misplaced: readonly MisplacedKey[];
  readonly strayCopies: readonly StrayCopy[];
  readonly orphans: readonly OrphanKey[];
}

export interface TargetLayout {
  readonly locale: string;
  readonly patterns: readonly TargetPatternRead[];
  readonly holders: ReadonlyMap<string, readonly number[]>;
  readonly merged: LocaleResource;
  readonly findings: TargetFindings;
}

export interface TargetLayoutContext extends LayoutContext {
  readonly source: SourceLayout;
  readonly locale: string;
}

interface ConfiguredFile {
  readonly index: number;
  readonly pattern: string;
  readonly path: string;
}

function configuredFiles(context: LayoutContext, locale: string): ConfiguredFile[] {
  const configured = context.config.files.pattern;
  const patterns = typeof configured === "string" ? [configured] : configured;
  const paths = context.resolver.pathsFor(locale);
  return patterns.flatMap((pattern, index) => {
    const path = paths[index];
    /* v8 ignore next 3 -- the resolver returns exactly one path per configured pattern. */
    if (path === undefined) {
      return [];
    }
    return [{ index, pattern, path }];
  });
}

function createSourceLayout(
  patterns: readonly SourcePatternRead[],
  merged: ReadResult,
): SourceLayout {
  const owner = new Map<string, number>();
  const familyOwner = new Map<string, number>();
  for (const pattern of patterns) {
    for (const key of pattern.read.resource.entries.keys()) {
      owner.set(key, pattern.index);
      const base = pluralBaseKey(key);
      if (base !== undefined) {
        familyOwner.set(base, pattern.index);
      }
    }
  }
  const ownerOfKey = (key: string): number | undefined => {
    const base = pluralBaseKey(key);
    return owner.get(key) ?? (base === undefined ? undefined : familyOwner.get(base));
  };
  return { patterns, owner, merged, ownerOfKey };
}

function mergeSource(context: LayoutContext, patterns: readonly SourcePatternRead[]): ReadResult {
  const entries = new Map<string, TranslationEntry>();
  const invalidIcuKeys: string[] = [];
  const excludedLeafPaths: string[] = [];
  for (const pattern of patterns) {
    for (const [key, entry] of pattern.read.resource.entries) {
      entries.set(key, entry);
    }
    invalidIcuKeys.push(...pattern.read.invalidIcuKeys);
    excludedLeafPaths.push(...pattern.read.excludedLeafPaths);
  }
  const resource: LocaleResource = {
    locale: context.config.sourceLocale,
    namespace: "",
    format: context.config.format,
    entries,
  };
  return { resource, invalidIcuKeys, excludedLeafPaths };
}

async function readSourcePatterns(context: LayoutContext): Promise<SourcePatternRead[]> {
  const { config, cwd, fs, adapter } = context;
  const reads: SourcePatternRead[] = [];
  for (const { index, pattern, path } of configuredFiles(context, config.sourceLocale)) {
    const label = displayPath(path, cwd);
    const read = await readSourceFile({ path, label, locale: config.sourceLocale, fs, adapter });
    reads.push({ index, pattern, path, label, read });
  }
  return reads;
}

export async function readSourceLayout(context: LayoutContext): Promise<SourceLayout> {
  const { config, resolver, fs, adapter } = context;
  const files = configuredFiles(context, config.sourceLocale);
  const [only] = files;
  if (files.length === 1 && only !== undefined) {
    const read = await readSourceResource(config, resolver, fs, adapter);
    const { pattern, path } = only;
    return createSourceLayout([{ index: 0, pattern, path, label: path, read }], read);
  }
  const patterns = await readSourcePatterns(context);
  assertSourceFilesDisjoint(patterns);
  return createSourceLayout(patterns, mergeSource(context, patterns));
}

async function readTargetPatterns(context: TargetLayoutContext): Promise<TargetPatternRead[]> {
  const { config, cwd, fs, adapter, locale } = context;
  const reads: TargetPatternRead[] = [];
  for (const { index, pattern, path } of configuredFiles(context, locale)) {
    const label = displayPath(path, cwd);
    const { resource, existed } = await readTargetFile({
      path,
      label,
      format: config.format,
      locale,
      adapter,
      fs,
    });
    reads.push({ index, pattern, path, label, existed, resource });
  }
  return reads;
}

function holdersOf(patterns: readonly TargetPatternRead[]): Map<string, number[]> {
  const holders = new Map<string, number[]>();
  for (const pattern of patterns) {
    for (const key of pattern.resource.entries.keys()) {
      const held = holders.get(key) ?? [];
      held.push(pattern.index);
      holders.set(key, held);
    }
  }
  return holders;
}

export function emittingHolder(
  held: readonly number[],
  owner: number | undefined,
): number | undefined {
  return owner !== undefined && held.includes(owner) ? owner : held[0];
}

function emitsKey(
  key: string,
  index: number,
  holders: ReadonlyMap<string, readonly number[]>,
  source: SourceLayout,
): boolean {
  return emittingHolder(holders.get(key) ?? [], source.ownerOfKey(key)) === index;
}

function mergeTarget(
  context: TargetLayoutContext,
  patterns: readonly TargetPatternRead[],
  holders: ReadonlyMap<string, readonly number[]>,
): LocaleResource {
  const entries = new Map<string, TranslationEntry>();
  for (const pattern of patterns) {
    for (const [key, entry] of pattern.resource.entries) {
      if (emitsKey(key, pattern.index, holders, context.source)) {
        entries.set(key, entry);
      }
    }
  }
  return { locale: context.locale, namespace: "", format: context.config.format, entries };
}

function findingsOf(
  source: SourceLayout,
  holders: ReadonlyMap<string, readonly number[]>,
): TargetFindings {
  const misplaced: MisplacedKey[] = [];
  const strayCopies: StrayCopy[] = [];
  const orphans: OrphanKey[] = [];
  for (const [key, heldBy] of holders) {
    const ownerIndex = source.ownerOfKey(key);
    if (ownerIndex === undefined) {
      orphans.push({ key, heldBy });
    } else if (!heldBy.includes(ownerIndex)) {
      misplaced.push({ key, ownerIndex, heldBy });
    } else if (heldBy.length > 1) {
      const copies = heldBy.filter((held) => held !== ownerIndex);
      strayCopies.push({ key, ownerIndex, copies });
    }
  }
  return { misplaced, strayCopies, orphans };
}

export async function readTargetLayout(context: TargetLayoutContext): Promise<TargetLayout> {
  const { config, fs, adapter, locale, source } = context;
  const files = configuredFiles(context, locale);
  const [only] = files;
  if (files.length === 1 && only !== undefined) {
    const { pattern, path } = only;
    const { resource, existed } = await readTargetFile({
      path,
      label: path,
      format: config.format,
      locale,
      adapter,
      fs,
    });
    const patterns = [{ index: 0, pattern, path, label: path, existed, resource }];
    const holders = holdersOf(patterns);
    return { locale, patterns, holders, merged: resource, findings: findingsOf(source, holders) };
  }
  const patterns = await readTargetPatterns(context);
  const holders = holdersOf(patterns);
  return {
    locale,
    patterns,
    holders,
    merged: mergeTarget(context, patterns, holders),
    findings: findingsOf(source, holders),
  };
}
