import { relative } from "node:path";
import type { LocaleResource } from "@verbatra/core";
import type { FormatAdapter } from "@verbatra/format-adapters";
import {
  CACHE_FILE_NAME,
  cacheFilePath,
  memoryLocalesWithState,
  readTranslationMemory,
} from "../cache/translation-memory.js";
import type { VerbatraConfig } from "../config/schema.js";
import { errorMessage } from "../errors.js";
import type { SdkFs } from "../fs.js";
import { createLocalePathResolver, type LocalePathResolver } from "../locale-path/resolver.js";
import { foreignLockKeys, heldKeysOf } from "../lock/foreign-lock-keys.js";
import {
  baselineFor,
  LOCK_FILE_NAME,
  lockFilePath,
  lockLocalesWithState,
  readLockFile,
} from "../lock/lock-file.js";
import {
  PROVENANCE_FILE_NAME,
  provenanceFilePath,
  provenanceLocalesWithState,
  readProvenanceFile,
} from "../lock/provenance-file.js";
import { type DoctorFinding, passFinding, warnFinding } from "./doctor-finding.js";
import { type LocaleStateFile, planLocaleMoves, respellingsOf } from "./locale-carry-over.js";
import { readTargetResource } from "./read-target.js";
import { readSourceResource } from "./source.js";

async function stateLocalesByFile(
  cwd: string,
  fs: SdkFs,
): Promise<ReadonlyArray<readonly [LocaleStateFile, ReadonlySet<string>]>> {
  const lock = await readLockFile(lockFilePath(cwd), fs);
  const memory = await readTranslationMemory(cacheFilePath(cwd), fs);
  const provenance = await readProvenanceFile(provenanceFilePath(cwd), fs);
  return [
    [LOCK_FILE_NAME, lockLocalesWithState(lock)],
    [CACHE_FILE_NAME, memoryLocalesWithState(memory.memory)],
    [PROVENANCE_FILE_NAME, provenanceLocalesWithState(provenance.file)],
  ];
}

function describeOrphan(
  orphan: string,
  targetLocales: readonly string[],
  stateLocales: ReadonlySet<string>,
): string {
  const carriedTo = planLocaleMoves(targetLocales, stateLocales).get(orphan);
  if (carriedTo !== undefined) {
    return `"${orphan}" (carried over to "${carriedTo}" by the next translate run)`;
  }
  const respelled = targetLocales.find((target) => respellingsOf(target, [orphan]).length > 0);
  if (respelled === undefined) {
    return `"${orphan}" (not a configured locale)`;
  }
  return stateLocales.has(respelled)
    ? `"${orphan}" (a spelling of "${respelled}", which already has its own state)`
    : `"${orphan}" (one of several spellings of "${respelled}", so none is carried over)`;
}

function describeFile(
  file: LocaleStateFile,
  stateLocales: ReadonlySet<string>,
  config: VerbatraConfig,
): string | undefined {
  const configured = new Set([config.sourceLocale, ...config.targetLocales]);
  const orphans = [...stateLocales].filter((locale) => !configured.has(locale)).sort();
  if (orphans.length === 0) {
    return undefined;
  }
  const described = orphans.map((orphan) =>
    describeOrphan(orphan, config.targetLocales, stateLocales),
  );
  return `${file}: ${described.join(", ")}.`;
}

const ALL_CONFIGURED =
  `Every locale with state in ${LOCK_FILE_NAME}, ${CACHE_FILE_NAME}, and ${PROVENANCE_FILE_NAME} ` +
  "is configured.";

const REMEDY =
  "Remove the state of a locale you no longer translate, or respell the configured locale to " +
  "match it.";

type LockFile = Awaited<ReturnType<typeof readLockFile>>;

interface ForeignCountContext {
  readonly resolver: LocalePathResolver;
  readonly config: VerbatraConfig;
  readonly adapter: FormatAdapter;
  readonly fs: SdkFs;
  readonly cwd: string;
}

interface LocaleScan {
  readonly count?: string;
  readonly unreadable?: string;
}

async function scanLocale(
  locale: string,
  lock: LockFile,
  source: LocaleResource,
  context: ForeignCountContext,
): Promise<LocaleScan> {
  const baseline = baselineFor(lock, locale);
  let target: LocaleResource;
  try {
    target = await readTargetResource({
      resolver: context.resolver,
      format: context.config.format,
      locale,
      adapter: context.adapter,
      fs: context.fs,
    });
  } catch {
    return baseline.size === 0
      ? {}
      : { unreadable: `"${locale}" (${relative(context.cwd, context.resolver.pathFor(locale))})` };
  }
  const foreign = foreignLockKeys(baseline, heldKeysOf(source, target)).length;
  return foreign > 0 ? { count: `"${locale}" ${foreign}` } : {};
}

function foreignLockText(
  counts: readonly string[],
  unreadable: readonly string[],
): string | undefined {
  const parts: string[] = [];
  if (counts.length > 0) {
    parts.push(
      `${LOCK_FILE_NAME} holds entries for keys in neither ` +
        `the source file nor the locale's file: ${counts.join(", ")}. The next translate or import ` +
        "run removes their lock entries, except those it regenerates. They were deleted from both files, " +
        "or belong to another config in this directory; if so, give each config its own project " +
        "root with --cwd so they stop sharing the file.",
    );
  }
  if (unreadable.length > 0) {
    parts.push(
      `${LOCK_FILE_NAME} holds entries for locale files that could not be read, so their keys ` +
        `could not be checked: ${unreadable.join(", ")}.`,
    );
  }
  return parts.length === 0 ? undefined : parts.join(" ");
}

async function foreignLockLine(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter | undefined,
): Promise<string | undefined> {
  if (adapter === undefined) {
    return undefined;
  }
  let lock: LockFile;
  let source: LocaleResource;
  let resolver: LocalePathResolver;
  try {
    resolver = createLocalePathResolver(cwd, config);
    lock = await readLockFile(lockFilePath(cwd), fs);
    source = (await readSourceResource(config, resolver, fs, adapter)).resource;
  } catch {
    return undefined;
  }
  const counts: string[] = [];
  const unreadable: string[] = [];
  for (const locale of config.targetLocales) {
    const found = await scanLocale(locale, lock, source, { resolver, config, adapter, fs, cwd });
    if (found.count !== undefined) {
      counts.push(found.count);
    }
    if (found.unreadable !== undefined) {
      unreadable.push(found.unreadable);
    }
  }
  return foreignLockText(counts, unreadable);
}

export async function describeLocaleState(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter?: FormatAdapter,
): Promise<DoctorFinding> {
  let byFile: Awaited<ReturnType<typeof stateLocalesByFile>>;
  try {
    byFile = await stateLocalesByFile(cwd, fs);
  } catch (error) {
    return warnFinding(`The locale state could not be read: ${errorMessage(error)}`);
  }
  const lines = byFile
    .map(([file, locales]) => describeFile(file, locales, config))
    .filter((line): line is string => line !== undefined);
  const foreign = await foreignLockLine(config, cwd, fs, adapter);
  if (lines.length === 0 && foreign === undefined) {
    return passFinding(ALL_CONFIGURED);
  }
  const orphanText =
    lines.length === 0
      ? undefined
      : `State recorded for locales that are not configured. ${lines.join(" ")} ${REMEDY}`;
  return warnFinding([orphanText, foreign].filter((part) => part !== undefined).join(" "));
}
