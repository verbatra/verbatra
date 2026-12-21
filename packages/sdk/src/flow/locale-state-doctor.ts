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
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { foreignLockKeys, heldKeysOf } from "../lock/foreign-lock-keys.js";
import {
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
import { readTarget } from "./diff-locales.js";
import { type DoctorFinding, passFinding, warnFinding } from "./doctor-finding.js";
import { type LocaleStateFile, planLocaleMoves, respellingsOf } from "./locale-carry-over.js";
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

interface LockScan {
  readonly counts: readonly string[];
  readonly unreadable: readonly string[];
}

async function scanLocale(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter,
  scan: { lock: Awaited<ReturnType<typeof readLockFile>>; source: LocaleResource },
  locale: string,
): Promise<{ count?: string; unreadable?: string }> {
  const baseline = new Map(Object.entries(scan.lock.locales[locale] ?? {}));
  let target: LocaleResource;
  try {
    target = await readTarget(cwd, config, adapter, fs, locale);
  } catch {
    if (baseline.size === 0) {
      return {};
    }
    const path = createLocalePathResolver(cwd, config).pathFor(locale);
    return { unreadable: `"${locale}" (${relative(cwd, path)})` };
  }
  const foreign = foreignLockKeys(baseline, heldKeysOf(scan.source, target));
  return foreign.length > 0 ? { count: `"${locale}" ${foreign.length}` } : {};
}

async function scanLocales(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<LockScan> {
  const lock = await readLockFile(lockFilePath(cwd), fs);
  const resolver = createLocalePathResolver(cwd, config);
  const { resource: source } = await readSourceResource(config, resolver, fs, adapter);
  const counts: string[] = [];
  const unreadable: string[] = [];
  for (const locale of config.targetLocales) {
    const found = await scanLocale(config, cwd, fs, adapter, { lock, source }, locale);
    if (found.count !== undefined) {
      counts.push(found.count);
    }
    if (found.unreadable !== undefined) {
      unreadable.push(found.unreadable);
    }
  }
  return { counts, unreadable };
}

function foreignLockText(scan: LockScan): string | undefined {
  const parts: string[] = [];
  if (scan.counts.length > 0) {
    parts.push(
      `${LOCK_FILE_NAME} holds entries for keys in neither ` +
        `the source file nor the locale's file: ${scan.counts.join(", ")}. The next translate or import ` +
        "run removes their lock entries, except those it regenerates. They were deleted from both files, " +
        "or belong to another config in this directory; if so, give each config its own project " +
        "root with --cwd so they stop sharing the file.",
    );
  }
  if (scan.unreadable.length > 0) {
    parts.push(
      `${LOCK_FILE_NAME} holds entries for locale files that could not be read, so their keys ` +
        `could not be checked: ${scan.unreadable.join(", ")}.`,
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
  try {
    return foreignLockText(await scanLocales(config, cwd, fs, adapter));
  } catch {
    return undefined;
  }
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
