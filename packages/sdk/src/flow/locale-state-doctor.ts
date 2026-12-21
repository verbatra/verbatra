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
import {
  type LayoutContext,
  readSourceLayout,
  type SourceLayout,
} from "../locale-path/layout-index.js";
import { readLocaleView } from "../locale-path/merged-view.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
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
import { foreignKeysOf } from "./locale-files.js";
import { displayPath } from "./write-target.js";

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

interface ForeignOutcome {
  readonly count: number;
  readonly unreadable?: string;
}

function projectRelative(message: string, locale: string, context: LayoutContext): string {
  return context.resolver
    .pathsFor(locale)
    .reduce((text, path) => text.split(path).join(displayPath(path, context.cwd)), message);
}

async function foreignCountFor(
  locale: string,
  lock: LockFile,
  source: SourceLayout,
  context: LayoutContext,
): Promise<ForeignOutcome> {
  const baseline = baselineFor(lock, locale);
  try {
    const { target, layout } = await readLocaleView(context, source, locale);
    const foreign =
      layout === undefined
        ? foreignLockKeys(baseline, heldKeysOf(source.merged.resource, target))
        : foreignKeysOf(baseline, source, layout);
    return { count: foreign.length };
  } catch (error) {
    return baseline.size === 0
      ? { count: 0 }
      : { count: 0, unreadable: projectRelative(errorMessage(error), locale, context) };
  }
}

function foreignLockText(counts: readonly string[], several: boolean): string {
  const where = several
    ? "keys in none of the source files or the locale's files"
    : "keys in neither the source file nor the locale's file";
  const gone = several
    ? "They were removed from all of them, a pattern was removed from files.pattern,"
    : "They were deleted from both files,";
  return (
    `${LOCK_FILE_NAME} holds entries for ${where}: ${counts.join(", ")}. The next translate or import ` +
    `run removes their lock entries, except those it regenerates. ${gone} ` +
    "or belong to another config in this directory; if so, give each config its own project " +
    "root with --cwd so they stop sharing the file."
  );
}

async function foreignLockLines(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter | undefined,
): Promise<readonly string[]> {
  if (adapter === undefined) {
    return [];
  }
  let lock: LockFile;
  let source: SourceLayout;
  let context: LayoutContext;
  try {
    const resolver = createLocalePathResolver(cwd, config);
    context = { config, cwd, resolver, fs, adapter };
    lock = await readLockFile(lockFilePath(cwd), fs);
    source = await readSourceLayout(context);
  } catch {
    return [];
  }
  const counts: string[] = [];
  const unreadable: string[] = [];
  for (const locale of config.targetLocales) {
    const outcome = await foreignCountFor(locale, lock, source, context);
    if (outcome.unreadable !== undefined) {
      unreadable.push(
        `The "${locale}" locale could not be checked against ${LOCK_FILE_NAME}: ${outcome.unreadable}`,
      );
    } else if (outcome.count > 0) {
      counts.push(`"${locale}" ${outcome.count}`);
    }
  }
  return [
    ...(counts.length === 0 ? [] : [foreignLockText(counts, source.patterns.length > 1)]),
    ...unreadable,
  ];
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
  const foreign = await foreignLockLines(config, cwd, fs, adapter);
  if (lines.length === 0 && foreign.length === 0) {
    return passFinding(ALL_CONFIGURED);
  }
  const orphanText =
    lines.length === 0
      ? undefined
      : `State recorded for locales that are not configured. ${lines.join(" ")} ${REMEDY}`;
  return warnFinding([orphanText, ...foreign].filter((part) => part !== undefined).join(" "));
}
