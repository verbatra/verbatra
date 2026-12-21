import { relative, sep } from "node:path";
import type { LocaleResource, TranslationEntry } from "@verbatra/core";
import type { FormatAdapter, ReadResult } from "@verbatra/format-adapters";
import type { VerbatraConfig } from "../config/schema.js";
import { readTargetFile, readTargetResource } from "../flow/read-target.js";
import { readSourceFile, readSourceResource } from "../flow/source.js";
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
}

export interface TargetPatternRead {
  readonly index: number;
  readonly path: string;
  readonly label: string;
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

function patternList(config: VerbatraConfig): readonly string[] {
  const configured = config.files.pattern;
  return typeof configured === "string" ? [configured] : configured;
}

function projectRelative(cwd: string, path: string): string {
  return relative(cwd, path).split(sep).join("/");
}

function ownerIndex(
  source: ReadonlyMap<string, TranslationEntry>,
  index: number,
): Map<string, number> {
  const owner = new Map<string, number>();
  for (const key of source.keys()) {
    owner.set(key, index);
  }
  return owner;
}

function mergeSource(
  context: LayoutContext,
  patterns: readonly SourcePatternRead[],
): { owner: Map<string, number>; merged: ReadResult } {
  const entries = new Map<string, TranslationEntry>();
  const owner = new Map<string, number>();
  const invalidIcuKeys: string[] = [];
  const excludedLeafPaths: string[] = [];
  for (const pattern of patterns) {
    for (const [key, entry] of pattern.read.resource.entries) {
      entries.set(key, entry);
      owner.set(key, pattern.index);
    }
    invalidIcuKeys.push(...pattern.read.invalidIcuKeys);
    excludedLeafPaths.push(...pattern.read.excludedLeafPaths);
  }
  const first = patterns[0]?.read.resource;
  const resource: LocaleResource = {
    locale: context.config.sourceLocale,
    namespace: first?.namespace ?? "",
    format: context.config.format,
    entries,
  };
  return { owner, merged: { resource, invalidIcuKeys, excludedLeafPaths } };
}

async function readSourcePatterns(context: LayoutContext): Promise<SourcePatternRead[]> {
  const { config, cwd, resolver, fs, adapter } = context;
  const patterns = patternList(config);
  const paths = resolver.pathsFor(config.sourceLocale);
  const reads: SourcePatternRead[] = [];
  for (const [index, pattern] of patterns.entries()) {
    const path = paths[index] ?? "";
    const label = projectRelative(cwd, path);
    const read = await readSourceFile(path, label, config.sourceLocale, fs, adapter);
    reads.push({ index, pattern, path, label, read });
  }
  return reads;
}

export async function readSourceLayout(context: LayoutContext): Promise<SourceLayout> {
  const { config, resolver, fs, adapter } = context;
  if (patternList(config).length === 1) {
    const read = await readSourceResource(config, resolver, fs, adapter);
    const path = resolver.pathFor(config.sourceLocale);
    const [pattern = ""] = patternList(config);
    return {
      patterns: [{ index: 0, pattern, path, label: path, read }],
      owner: ownerIndex(read.resource.entries, 0),
      merged: read,
    };
  }
  const patterns = await readSourcePatterns(context);
  assertSourceFilesDisjoint(patterns);
  const { owner, merged } = mergeSource(context, patterns);
  return { patterns, owner, merged };
}

function emptyTarget(locale: string, context: LayoutContext): LocaleResource {
  return { locale, namespace: "", format: context.config.format, entries: new Map() };
}

async function readTargetPatterns(context: TargetLayoutContext): Promise<TargetPatternRead[]> {
  const { config, cwd, resolver, fs, adapter, locale } = context;
  const reads: TargetPatternRead[] = [];
  for (const [index, path] of resolver.pathsFor(locale).entries()) {
    const label = projectRelative(cwd, path);
    const resource = await readTargetFile({
      path,
      label,
      format: config.format,
      locale,
      adapter,
      fs,
    });
    reads.push({ index, path, label, resource });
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

function mergeTarget(
  context: TargetLayoutContext,
  patterns: readonly TargetPatternRead[],
): LocaleResource {
  const entries = new Map<string, TranslationEntry>();
  for (const pattern of patterns) {
    for (const [key, entry] of pattern.resource.entries) {
      if (!entries.has(key) || context.source.owner.get(key) === pattern.index) {
        entries.set(key, entry);
      }
    }
  }
  const base = patterns[0]?.resource ?? emptyTarget(context.locale, context);
  return { ...base, entries };
}

function findingsOf(
  owner: ReadonlyMap<string, number>,
  holders: ReadonlyMap<string, readonly number[]>,
): TargetFindings {
  const misplaced: MisplacedKey[] = [];
  const strayCopies: StrayCopy[] = [];
  const orphans: OrphanKey[] = [];
  for (const [key, heldBy] of holders) {
    const ownerOfKey = owner.get(key);
    if (ownerOfKey === undefined) {
      orphans.push({ key, heldBy });
    } else if (!heldBy.includes(ownerOfKey)) {
      misplaced.push({ key, ownerIndex: ownerOfKey, heldBy });
    } else if (heldBy.length > 1) {
      const copies = heldBy.filter((held) => held !== ownerOfKey);
      strayCopies.push({ key, ownerIndex: ownerOfKey, copies });
    }
  }
  return { misplaced, strayCopies, orphans };
}

export async function readTargetLayout(context: TargetLayoutContext): Promise<TargetLayout> {
  const { config, resolver, fs, adapter, locale, source } = context;
  if (patternList(config).length === 1) {
    const path = resolver.pathFor(locale);
    const resource = await readTargetResource({
      resolver,
      format: config.format,
      locale,
      adapter,
      fs,
    });
    const patterns = [{ index: 0, path, label: path, resource }];
    const holders = holdersOf(patterns);
    return {
      locale,
      patterns,
      holders,
      merged: resource,
      findings: findingsOf(source.owner, holders),
    };
  }
  const patterns = await readTargetPatterns(context);
  const holders = holdersOf(patterns);
  return {
    locale,
    patterns,
    holders,
    merged: mergeTarget(context, patterns),
    findings: findingsOf(source.owner, holders),
  };
}
