import type { LocaleResource, TranslationEntry } from "@verbatra/core";
import {
  type ExtractedKey,
  type KeyConflict,
  type ScanDiagnostic,
  type SourceExtractor,
  type SourceFramework,
  type SourceLocation,
  toReportedPath,
} from "@verbatra/extract";
import type { AdapterRegistry, FormatAdapter } from "@verbatra/format-adapters";
import { projectCwd } from "../config/project-root.js";
import type { VerbatraConfig } from "../config/schema.js";
import { errorMessage, SdkError } from "../errors.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { readMergedSource } from "../locale-path/merged-view.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import {
  assertLockAcquireTimeout,
  type LockWaitListener,
  withLocaleWriteLock,
  writeLockKeyFor,
  writeLockOptions,
} from "../lock/locale-write-lock.js";
import { assertLocksHeld } from "../lock/lock-ownership.js";
import type { ScanProgressListener } from "../progress/types.js";
import { selectAdapter } from "../selection/select-adapter.js";
import { requiredAt } from "./required-at.js";
import { requireExtractionConfig, runScan } from "./source-scan.js";
import { callSiteKeysOf } from "./unused-key-forms.js";
import { outsideProjectMessage, writesOutsideProject } from "./write-target.js";

/** One key the run added to the source catalog, and the call site it was found at. */
export interface AddedKey {
  /** The key as written at the call site. */
  readonly key: string;
  /** The value written into the catalog: the call site's default, or the empty string when it had none. */
  readonly value: string;
  /** The source file of the key's first call site, relative to the run's working directory. */
  readonly file: string;
  /** The one-based line of the key's first call site. */
  readonly line: number;
}

/**
 * The result of {@link extract}. Everything it reports is a key, a value, or a file and line: a
 * source file's contents never travel in it.
 */
export interface ExtractResult {
  /** The source locale file the run targeted, relative to the run's working directory. */
  readonly sourcePath: string;
  /**
   * Every source locale file the run read, in config order, relative to the run's working
   * directory. Present only when `files.pattern` lists several patterns, where
   * {@link ExtractResult.sourcePath} is the first of them. Such a config only runs as a dry run.
   */
  readonly sourcePaths?: readonly string[];
  /** How many source files were read and scanned. */
  readonly scannedFiles: number;
  /** Keys that were not in the catalog and were added, in the order they were found. */
  readonly added: readonly AddedKey[];
  /** How many of the keys found were already in the catalog and were left untouched. */
  readonly existingKeys: number;
  /** Added keys whose call site carried no default, so they were written with an empty value. */
  readonly withoutDefault: readonly string[];
  /** Call sites whose key argument was not a static string, reported rather than guessed at. */
  readonly dynamic: readonly SourceLocation[];
  /** Keys found at more than one call site with different default values. None of the values is written. */
  readonly conflicts: readonly KeyConflict[];
  /** Files and directories the scan could not read, which never abort the run. */
  readonly diagnostics: readonly ScanDiagnostic[];
  /** Whether the source catalog was actually written. False for a dry run and for a run that added nothing. */
  readonly written: boolean;
  /** Whether this was a dry run. */
  readonly dryRun: boolean;
}

/** Input for {@link extract}. */
export interface ExtractInput {
  /** A resolved config whose `extract` block names the framework and the source roots. */
  readonly config: VerbatraConfig;
  /** Directory the roots and locale paths are resolved against. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}. */
  readonly cwd?: string;
  /** Report what would be added without writing anything. */
  readonly dryRun?: boolean;
  /**
   * Called once after each application source file the scan reads, with the running count and the
   * total, for progress reporting.
   */
  readonly onProgress?: ScanProgressListener;
  /**
   * Called while waiting on another process's write lock for the source locale, so a CLI can
   * explain a stall instead of appearing to hang. Never called for a lock this process holds itself.
   */
  readonly onLockWait?: LockWaitListener;
  /**
   * How long, in milliseconds, to wait for the source locale's write lock before the run fails with
   * `LOCK_CONTENDED`. Defaults to ten minutes. Not used on a dry run, which takes no lock.
   */
  readonly lockAcquireTimeoutMs?: number;
}

/** Injectable dependencies for {@link extract}. Every field has a working default. */
export interface ExtractDeps {
  /** Format-adapter registry to resolve the configured format against. Defaults to the built-in registry. */
  readonly adapterRegistry?: AdapterRegistry;
  /**
   * File-system port. It backs both the source scan and the catalog write, so its `readDirectory`
   * member must be implemented. Defaults to the real file system.
   */
  readonly fs?: SdkFs;
  /** Extractor factory. Defaults to the built-in table keyed by the configured framework. */
  readonly createExtractor?: (framework: SourceFramework) => SourceExtractor;
}

async function readExistingResource(
  sourcePath: string,
  config: VerbatraConfig,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<LocaleResource> {
  if (!(await fs.fileExists(sourcePath))) {
    return {
      locale: config.sourceLocale,
      namespace: "",
      format: config.format,
      entries: new Map(),
    };
  }
  try {
    return (await adapter.read(sourcePath, config.sourceLocale)).resource;
  } catch (error) {
    throw new SdkError(
      "SOURCE_INVALID",
      `The source locale file at ${sourcePath} could not be read: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

function multiPatternWriteMessage(count: number): string {
  return `extract cannot write with ${count} files.pattern entries: a new key found in code has no owning file. Use a separate config per location (CLI: --cwd), or preview over the merged source with a dry run.`;
}

function presentCallSiteKeys(
  resource: LocaleResource,
  framework: SourceFramework,
): ReadonlySet<string> {
  const rules = { framework, format: resource.format };
  return new Set(
    [...resource.entries].flatMap(([catalogKey, entry]) =>
      callSiteKeysOf(rules, catalogKey, entry.isPlural),
    ),
  );
}

function toEntry(
  key: ExtractedKey,
  resource: LocaleResource,
  adapter: FormatAdapter,
): TranslationEntry {
  return {
    key: key.key,
    namespace: resource.namespace,
    value: key.value,
    placeholders: adapter.extractPlaceholders(key.value),
    isPlural: false,
  };
}

function mergedResource(
  resource: LocaleResource,
  added: readonly ExtractedKey[],
  adapter: FormatAdapter,
): LocaleResource {
  const entries = new Map(resource.entries);
  for (const key of added) {
    entries.set(key.key, toEntry(key, resource, adapter));
  }
  return { ...resource, entries };
}

async function writeResource(
  resource: LocaleResource,
  sourcePath: string,
  adapter: FormatAdapter,
  cwd: string,
  fs: SdkFs,
): Promise<void> {
  if (await writesOutsideProject(cwd, sourcePath, fs)) {
    throw new SdkError("SOURCE_UNWRITABLE", outsideProjectMessage(sourcePath, cwd));
  }
  try {
    await adapter.write(resource, sourcePath, { sourcePath });
  } catch (error) {
    throw new SdkError(
      "SOURCE_UNWRITABLE",
      `The source locale file at ${sourcePath} could not be written: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

function toAddedKey(key: ExtractedKey): AddedKey {
  return { key: key.key, value: key.value, file: key.file, line: key.line };
}

/**
 * Scans a project's own source for translation call sites and merges what it finds into the source
 * locale catalog. It is the one entry point that reads application code rather than a locale file,
 * which is what makes verbatra usable on a project that has no catalog yet.
 *
 * It spends nothing: no provider is constructed, no API key environment variable is read, and no
 * network request is made. A run with no key set succeeds.
 *
 * Only the source locale file is ever written, and only keys that are genuinely new are added: a
 * key already in the catalog keeps its value exactly as it stands, so an editorial fix is never
 * reverted by a stale default left at a call site. A key the catalog holds only as its plural
 * forms (`cart.items_one` and `cart.items_other` for `t("cart.items", { count })`, a gettext
 * `msgid_plural` entry, an Android `<plurals>` resource) counts as present, so no empty base key is
 * written next to them. A key in the catalog that no call site mentions is left alone. A run that finds nothing new writes nothing at all, so it leaves the file
 * byte-identical and its modification time untouched.
 *
 * Everything the scan cannot resolve is reported as data rather than thrown. A call site whose key
 * argument is not a static string is reported in `dynamic` and never written with a guessed key; a
 * key found at more than one call site with different defaults is reported in `conflicts` and none
 * of its values is written; a file or directory that cannot be read is reported in `diagnostics` and the scan
 * carries on. The result never carries a source file's contents, only keys, values, and locations.
 *
 * @param input - The config (whose `extract` block names the framework and roots), the working
 *   directory, and whether this is a dry run.
 * @param deps - Optional adapter registry, file-system, and extractor-factory overrides.
 * @returns What was added, what was already there, and everything the scan could not resolve.
 *
 * @throws {@link SdkError} `EXTRACT_NOT_CONFIGURED`: the config carries no `extract` block.
 * @throws {@link SdkError} `EXTRACT_FS_UNSUPPORTED`: the supplied `deps.fs` implements no
 * `readDirectory`, so no source file can be discovered.
 * @throws {@link SdkError} `UNKNOWN_FORMAT`: no adapter is registered for the configured format.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined or a configured locale has no valid path spelling under that style.
 * @throws {@link SdkError} `EXTRACT_MULTI_PATTERN_UNSUPPORTED`: a write run (no `dryRun`) over a
 * config that lists several `files.pattern` entries. Thrown before any source root is read.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 * @throws {@link SdkError} `SOURCE_INVALID`: a source catalog exists but could not be parsed.
 * @throws {@link SdkError} `SOURCE_UNWRITABLE`: the source catalog could not be written. The
 * `xliff` and `apple-xcstrings` formats reach this when no catalog exists yet: neither is created
 * from nothing, here or anywhere else in verbatra.
 * @throws {@link SdkError} `LOCK_TIMEOUT_INVALID`: `lockAcquireTimeoutMs` is not a whole number of
 * milliseconds of at least 0. Thrown before anything is read.
 * @throws {@link SdkError} `LOCK_CONTENDED`: the source locale's write lock could not be acquired
 * before the timeout elapsed, in which case nothing was written, or another process took it over:
 * when that is noticed after the write, at release, the write may already have happened.
 * @throws {@link SdkError} `RUN_CANCELLED`: {@link releaseHeldLocks} was running when the call
 * went to take the write lock, so that lock was refused.
 *
 * @example
 * ```ts
 * import { extract, loadConfig } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * const result = await extract({ config, dryRun: true });
 * console.log(`${result.added.length} new keys, ${result.dynamic.length} dynamic call sites`);
 * ```
 */
export async function extract(input: ExtractInput, deps: ExtractDeps = {}): Promise<ExtractResult> {
  assertLockAcquireTimeout(input.lockAcquireTimeoutMs);
  const extraction = requireExtractionConfig(input.config);
  const cwd = projectCwd(input);
  const fs = deps.fs ?? defaultFs;
  const adapter = selectAdapter(input.config.format, deps.adapterRegistry, fs);
  const resolver = createLocalePathResolver(cwd, input.config);
  const sourcePaths = resolver.pathsFor(input.config.sourceLocale);
  const sourcePath = requiredAt(sourcePaths, 0);
  const merged = sourcePaths.length > 1;
  const dryRun = input.dryRun === true;
  if (merged && !dryRun) {
    throw new SdkError(
      "EXTRACT_MULTI_PATTERN_UNSUPPORTED",
      multiPatternWriteMessage(sourcePaths.length),
    );
  }
  const scan = await runScan(extraction, cwd, fs, deps.createExtractor, input.onProgress);
  const mergeMissingKeys = async (): Promise<readonly ExtractedKey[]> => {
    const resource = merged
      ? (await readMergedSource({ config: input.config, cwd, resolver, fs, adapter })).resource
      : await readExistingResource(sourcePath, input.config, fs, adapter);
    const present = presentCallSiteKeys(resource, extraction.framework);
    const missing = scan.keys.filter((key) => !present.has(key.key));
    if (missing.length > 0 && !dryRun) {
      await assertLocksHeld();
      await writeResource(mergedResource(resource, missing, adapter), sourcePath, adapter, cwd, fs);
    }
    return missing;
  };
  const added = dryRun
    ? await mergeMissingKeys()
    : await withLocaleWriteLock(
        cwd,
        writeLockKeyFor(input.config.format, input.config.sourceLocale),
        fs,
        mergeMissingKeys,
        writeLockOptions(input),
      );
  const written = added.length > 0 && !dryRun;
  return {
    sourcePath: toReportedPath(cwd, sourcePath),
    ...(merged ? { sourcePaths: sourcePaths.map((path) => toReportedPath(cwd, path)) } : {}),
    scannedFiles: scan.scannedFiles,
    added: added.map(toAddedKey),
    existingKeys: scan.keys.length - added.length,
    withoutDefault: added.filter((key) => !key.hasDefault).map((key) => key.key),
    dynamic: scan.dynamic,
    conflicts: scan.conflicts,
    diagnostics: scan.diagnostics,
    written,
    dryRun,
  };
}
