import { processEnvironment } from "@verbatra/ai-providers";
import type { LocaleResource } from "@verbatra/core";
import type { AdapterRegistry, FormatAdapter } from "@verbatra/format-adapters";
import { type FingerprintFor, fingerprintsFor } from "../cache/fingerprint.js";
import {
  additionsToRecord,
  applyAdditions,
  CACHE_FILE_NAME,
  cacheFilePath,
  readTranslationMemory,
  withMemoryLocalesMoved,
  writeTranslationMemory,
} from "../cache/translation-memory.js";
import type { CacheAddition, TranslationMemory } from "../cache/types.js";
import { isCancelled, signalField } from "../cancellation.js";
import { glossaryForLocale } from "../config/glossary.js";
import type { HumanEditsPolicy } from "../config/human-edits.js";
import { assertNetworkPolicyResolves } from "../config/network-policy.js";
import { projectCwd } from "../config/project-root.js";
import { isMachineProvider } from "../config/provider-config.js";
import { kindOf } from "../config/provider-kind.js";
import { type ResolvedMaxLengths, resolveMaxLengths } from "../config/resolve-max-lengths.js";
import {
  DEFAULT_BUDGET_BEHAVIOR,
  DEFAULT_FUZZY_THRESHOLD,
  DEFAULT_MAX_BATCH_SIZE,
  type VerbatraConfig,
} from "../config/schema.js";
import { toneForLocale } from "../config/tone.js";
import { SdkError } from "../errors.js";
import { defaultFs, type SdkFs } from "../fs.js";
import {
  type LayoutContext,
  readSourceLayout,
  readTargetLayout,
  type SourceLayout,
  type SourcePatternRead,
} from "../locale-path/layout-index.js";
import { createLocalePathResolver, type LocalePathResolver } from "../locale-path/resolver.js";
import { withLockEntriesDroppedNotice } from "../lock/foreign-lock-keys.js";
import {
  assertLockAcquireTimeout,
  type LocaleWriteLockOptions,
  type LockWaitListener,
  recordLockOptions,
  withLocaleWriteLock,
  writeLockKeyFor,
  writeLockOptions,
} from "../lock/locale-write-lock.js";
import {
  baselineFor,
  lockFilePath,
  readLockFile,
  updateLockFileLocale,
  withLockLocalesMoved,
} from "../lock/lock-file.js";
import { machineAttribution } from "../lock/machine-attribution.js";
import {
  isNewerProvenance,
  withNewerProvenanceNotice,
  withProvenanceWriteNotice,
} from "../lock/provenance-notice.js";
import type { LockFile } from "../lock/types.js";
import type { ProgressListener } from "../progress/types.js";
import { draftFromSummary, recordRunHistory, runLeavesNoTrace } from "../run-history/record-run.js";
import {
  buildRunStatusFile,
  runStatusFilePath,
  writeRunStatusFile,
} from "../run-status/run-status-file.js";
import { selectAdapter } from "../selection/select-adapter.js";
import {
  type CreateProvider,
  type CreateProviderHooks,
  selectProvider,
} from "../selection/select-provider.js";
import { createSensitiveGuard } from "../sensitive/guard.js";
import type { BudgetTracker } from "./budget.js";
import { createBudgetTracker, resolveRunBudget, toBudgetSummary } from "./budget.js";
import { cancelledField, unstartedLocaleError } from "./cancellation.js";
import { type EstimateForRunInput, estimateForRun } from "./estimate.js";
import { withLimitsNotice } from "./limits-notice.js";
import { assertConfiguredLocalesSupported, withCapabilityNotices } from "./locale-capabilities.js";
import {
  carryOverRefusal,
  carryOverRespelledLocales,
  type LocaleCarryOverPlan,
  type LocaleMoves,
  movedFrom,
  withCarryOverNotices,
} from "./locale-carry-over.js";
import {
  failureSummary,
  isWholeRunError,
  partition,
  withProjectRelativeMessages,
} from "./locale-failure.js";
import { type FileCommit, type FileCommitted, runLocaleFiles } from "./locale-files.js";
import {
  type LocaleFile,
  type LocaleRunMode,
  type LocaleRunParams,
  type LocaleRunResult,
  runLocale,
} from "./locale-run.js";
import {
  type ProtectionPolicy,
  protectionPolicy,
  readProvenanceView,
  readRejectedValueHashes,
} from "./protection.js";
import { selectLocales } from "./select-locales.js";
import type { LocaleSummary, RunEstimate, RunSummary, SdkNotice } from "./summary.js";
import { combineUsage } from "./usage.js";

/** Input for {@link translate}. Only `config` is required; every other field has a default. */
export interface TranslateInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /**
   * Directory the `files.pattern` is resolved against, and where the lock-file, the translation
   * memory, and the run-status file live. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}.
   */
  readonly cwd?: string;
  /**
   * Restrict the run to a subset of the configured target locales, which is how you translate one
   * locale at a time against a rate-limited provider. Defaults to every configured target. The
   * result keeps the configured order whatever order the subset is given in, and any locale named
   * here that is not a configured target fails the whole run with `UNKNOWN_LOCALE` before anything
   * is read or spent. An explicit empty array selects no locale at all rather than every locale.
   *
   * Locales left out are untouched: their files, their lock entries, and their translation-memory
   * entries all stay as they were. The run-status file always describes the most recent run alone,
   * so a subset run narrows it to that subset.
   */
  readonly locales?: readonly string[];
  /**
   * Compute the whole run but write nothing and call no provider. The returned
   * {@link RunSummary} reports what would have happened, which makes this safe to run in CI to
   * preview work without spending anything. Defaults to false. In human-only mode (provider
   * `none`) it reads the translation memory, so the plan matches a live run.
   */
  readonly dryRun?: boolean;
  /**
   * Compute a pre-run cost estimate and return it on {@link RunSummary.estimate}. Implies
   * `dryRun`: an estimate constructs no provider, reads no API key, makes no network call, and
   * writes no file, so it is safe to run anywhere. Defaults to false.
   *
   * The figure bounds the plan rather than the invoice: every provider call a live run schedules is
   * counted, plural generation included, and the prompt is measured from the request payload that
   * would be sent. Provider-side retries, a repair round, and a language that expands past the
   * allowance can each push a live run above it; {@link EstimateCaveatCode} names them all. It
   * carries a currency amount only when the config supplies a `rates` block covering the configured
   * provider and model; otherwise it reports the quantity and says why the money is missing. See
   * {@link RunEstimate}.
   */
  readonly estimate?: boolean;
  /**
   * Remove keys that no longer exist in the source. Defaults to the config's `prune`, then to
   * false, so orphaned keys are reported but kept unless removal is asked for explicitly.
   */
  readonly prune?: boolean;
  /**
   * Generate the plural categories a target language requires rather than translating each
   * category separately. Defaults to the config's `generatePlurals`, then to false. Takes effect
   * only for the `i18next-json` format with an LLM provider; any other format, a
   * machine-translation provider, and provider `none` generate nothing.
   */
  readonly generatePlurals?: boolean;
  /**
   * Called while waiting on another process's write lock, so a CLI can explain a stall instead of
   * appearing to hang. Never called for a lock this process holds itself, such as the lock-file
   * guard a sibling locale holds on a concurrent run. Fires first once a wait has lasted a second.
   * The SDK writes no output itself.
   */
  readonly onLockWait?: LockWaitListener;
  /** Called as locales and sub-batches start and finish, for progress reporting. The SDK writes no output itself. */
  readonly onProgress?: ProgressListener;
  /**
   * How long, in milliseconds, to wait for a locale's write lock before that locale fails with
   * `LOCK_CONTENDED`, and for the lock-file guard before a locale whose respelled state could not be
   * moved fails with `LOCALE_STATE_NOT_CARRIED_OVER`. Both waits happen before any provider call.
   * Defaults to ten minutes. It does not bound the lock-file guard a locale takes to record its
   * result once its target file is written: that wait always allows the ten-minute default, so a
   * written file is not left unrecorded. Not used on a dry run, which takes no lock.
   */
  readonly lockAcquireTimeoutMs?: number;
  /**
   * How many locales to run at once. Must be an integer of at least 1; defaults to 1. On a live
   * run it cannot be combined with a token budget, configured or passed as `maxTokens`: the
   * ceiling would still hold, but which locale loses its remaining work would depend on the order
   * the locales interleave, so the run would not be reproducible. A whole-run error raised once
   * locales are running starts no further locale, and the locales in flight finish and release
   * their write locks before `translate` rejects, so the rejection arrives after the slowest one.
   */
  readonly concurrency?: number;
  /**
   * Consult and update the translation memory, fuzzy reuse included. Defaults to true. Turning it
   * off forces every key through the provider, which is what to do when you want to re-pay for a
   * fresh translation. A dry run never reads the memory, whatever this says, except in human-only
   * mode (provider `none`), where the memory is all a live run would use. The memory is the local
   * {@link CACHE_FILE_NAME} file; `false` is the CLI's `--no-cache`.
   */
  readonly cache?: boolean;
  /**
   * Overrides the config's `humanEdits` for this run only (see {@link HumanEditsPolicy}). Set
   * `overwrite` to retranslate stale keys a person wrote, as the CLI's `--include-human` flag does.
   * Keys matching the config's `pinnedKeys` stay protected whatever this says. A dry run reads the
   * provenance file too, unless this resolves to `overwrite`.
   */
  readonly humanEdits?: HumanEditsPolicy;
  /**
   * A token ceiling for this run alone, as the CLI's `--max-tokens` flag sets it. It is always a
   * hard stop: a provider request that would pass it is withheld rather than sent, whatever the
   * config's `budgetBehavior` says, and its keys are listed in
   * {@link LocaleSummary.budgetWithheld}. When the config also sets `maxTokens`, the lower of the
   * two applies, so this can tighten the configured budget but never loosen it. Must be a whole
   * number of at least 1. Defaults to the config's `maxTokens` and `budgetBehavior` alone.
   */
  readonly maxTokens?: number;
  /**
   * Cancels the run when aborted. No further locale starts, and a wait for a write lock stops. The
   * locales running at the time send no further request, and an in-flight request is abandoned
   * rather than counted as a provider failure, unless the provider reported a failure of its own.
   * What already arrived is still written and recorded, the keys left over get no lock-file entry
   * and stay pending for the next run, the run status is recorded, and every lock is released.
   * The call then resolves rather than rejects: the result carries {@link RunSummary.cancelled},
   * each locale kept from starting is `failed` with the `RUN_CANCELLED` error code, and locales
   * stopped while running carry a `RUN_CANCELLED` notice and are `partial`, or `failed` when no
   * key landed and others were withheld. A dry run only stops early. Defaults to none.
   */
  readonly signal?: AbortSignal;
}

/** Injectable dependencies for {@link translate}. Every field has a working default. */
export interface TranslateDeps {
  /** Format-adapter registry to resolve the configured format. Defaults to the built-in registry. */
  readonly adapterRegistry?: AdapterRegistry;
  /** Provider factory. Defaults to constructing the provider named in the config. */
  readonly createProvider?: CreateProvider;
  /** File-system port. Defaults to the real file system. */
  readonly fs?: SdkFs;
}

async function recordRunStatus(
  cwd: string,
  dryRun: boolean,
  summary: RunSummary,
  fs: SdkFs,
): Promise<void> {
  if (dryRun) {
    return;
  }
  try {
    await writeRunStatusFile(runStatusFilePath(cwd), buildRunStatusFile(summary), fs);
  } catch {}
}

async function recordTranslateHistory(
  run: {
    readonly config: VerbatraConfig;
    readonly cwd: string;
    readonly fs: SdkFs;
    readonly deps: TranslateDeps;
  },
  dryRun: boolean,
  summary: RunSummary,
  source: LocaleResource,
): Promise<void> {
  if (dryRun || runLeavesNoTrace(summary)) {
    return;
  }
  await recordRunHistory(
    {
      config: run.config,
      cwd: run.cwd,
      fs: run.fs,
      adapterRegistry: run.deps.adapterRegistry,
    },
    draftFromSummary(summary, source, run.config),
  );
}

interface RunCacheState {
  readonly memory: TranslationMemory;
  readonly fingerprintFor: FingerprintFor;
  readonly fuzzy?: { readonly threshold: number };
  readonly additions: Map<string, Record<string, CacheAddition>>;
  readonly writable: boolean;
}

function usesTranslationMemory(
  input: TranslateInput,
  config: VerbatraConfig,
  dryRun: boolean,
): boolean {
  return !((dryRun && isMachineProvider(config.provider)) || input.cache === false);
}

async function createRunCacheState(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  carryOver: LocaleCarryOverPlan,
): Promise<RunCacheState> {
  const { memory, writable } = await readTranslationMemory(cacheFilePath(cwd), fs);
  return {
    memory: withMemoryLocalesMoved(memory, carryOver.memory),
    writable,
    fingerprintFor: fingerprintsFor(config),
    additions: new Map(),
    ...(config.fuzzyCache?.enabled === true
      ? { fuzzy: { threshold: config.fuzzyCache.threshold ?? DEFAULT_FUZZY_THRESHOLD } }
      : {}),
  };
}

function withCacheNotices(
  summaries: readonly LocaleSummary[],
  cache: RunCacheState | undefined,
): LocaleSummary[] {
  if (cache === undefined || cache.writable) {
    return [...summaries];
  }
  const notice: SdkNotice = {
    code: "CACHE_VERSION_UNRECOGNIZED",
    message:
      `${CACHE_FILE_NAME} carries a version this build does not recognize, so it was written by a ` +
      "newer verbatra. It was left untouched and this run used no cache. Upgrade verbatra, or " +
      "delete the file to rebuild it in this build's format.",
  };
  return summaries.map((summary) => ({ ...summary, notices: [...summary.notices, notice] }));
}

async function recordCacheAdditions(
  cwd: string,
  cache: RunCacheState | undefined,
  fs: SdkFs,
): Promise<void> {
  if (cache === undefined || cache.additions.size === 0 || !cache.writable) {
    return;
  }
  try {
    const merged = applyAdditions(cache.memory, cache.fingerprintFor, cache.additions);
    await writeTranslationMemory(cacheFilePath(cwd), merged, fs);
  } catch {}
}

interface LocaleRunContext {
  readonly sourceLayout: SourceLayout;
  readonly layout: LayoutContext;
  readonly adapter: FormatAdapter;
  readonly mode: LocaleRunMode;
  readonly cwd: string;
  readonly config: VerbatraConfig;
  readonly maxLengths: ResolvedMaxLengths;
  readonly resolver: LocalePathResolver;
  readonly prune: boolean;
  readonly generatePlurals: boolean;
  readonly maxBatchSize: number;
  readonly fs: SdkFs;
  readonly budget: BudgetTracker;
  readonly cache: RunCacheState | undefined;
  readonly machine: ReturnType<typeof machineAttribution>;
  readonly protection: ProtectionPolicy;
  readonly provenanceMoves: LocaleMoves;
  readonly lockOptions: LocaleWriteLockOptions;
  readonly recordLockOptions: LocaleWriteLockOptions;
  readonly onProgress?: ProgressListener;
  readonly signal?: AbortSignal;
}

async function buildLocaleRunParams(
  context: LocaleRunContext,
  targetLocale: string,
  baseline: ReadonlyMap<string, string>,
  pattern: SourcePatternRead,
  file: LocaleFile,
): Promise<LocaleRunParams> {
  const provenanceLocale = movedFrom(context.provenanceMoves, targetLocale);
  const provenance = await readProvenanceView(
    context.protection,
    context.cwd,
    context.fs,
    provenanceLocale,
  );
  return {
    file,
    source: pattern.read.resource,
    sourceInvalidIcuKeys: pattern.read.invalidIcuKeys,
    baseline,
    adapter: context.adapter,
    mode: context.mode,
    cwd: context.cwd,
    resolver: context.resolver,
    sourceLocale: context.config.sourceLocale,
    targetLocale,
    format: context.config.format,
    glossary: glossaryForLocale(context.config.glossary, targetLocale),
    maxLength: context.maxLengths.limits,
    tone: toneForLocale(context.config.tone, targetLocale),
    prune: context.prune,
    generatePlurals: context.generatePlurals,
    maxBatchSize: context.maxBatchSize,
    fs: context.fs,
    budget: context.budget,
    ...(context.machine !== undefined ? { machine: context.machine } : {}),
    protection: { policy: context.protection, provenance },
    rejected: await readRejectedValueHashes(
      context.protection,
      provenance,
      context.cwd,
      context.fs,
      provenanceLocale,
    ),
    ...(context.cache !== undefined
      ? {
          cache: {
            snapshot: context.cache.memory,
            fingerprint: context.cache.fingerprintFor(targetLocale),
            ...(context.cache.fuzzy !== undefined ? { fuzzy: context.cache.fuzzy } : {}),
          },
        }
      : {}),
    ...(context.onProgress !== undefined ? { onProgress: context.onProgress } : {}),
    ...signalField(context.signal),
  };
}

async function runDryLocale(
  context: LocaleRunContext,
  targetLocale: string,
  lock: LockFile,
): Promise<LocaleSummary> {
  const target = await readTargetLayout({
    ...context.layout,
    source: context.sourceLayout,
    locale: targetLocale,
  });
  const { summary } = await runLocaleFiles({
    locale: targetLocale,
    source: context.sourceLayout,
    target,
    baseline: baselineFor(lock, targetLocale),
    generatePlurals: context.generatePlurals,
    build: (pattern, file, baseline) =>
      buildLocaleRunParams(context, targetLocale, baseline, pattern, file),
    run: runLocale,
  });
  return summary;
}

function entriesRetained(
  baseline: ReadonlyMap<string, string>,
  held: (key: string) => boolean,
  owned: Record<string, string>,
): Record<string, string> {
  const kept = [...baseline].filter(([key]) => held(key));
  return { ...Object.fromEntries(kept), ...owned };
}

async function commitLocaleFile(
  context: LocaleRunContext,
  targetLocale: string,
  result: LocaleRunResult,
  commit: FileCommit,
): Promise<FileCommitted> {
  const { baseline, keep } = commit;
  const retain =
    commit.retain === undefined
      ? undefined
      : new Set([...commit.retain, ...[...baseline.keys()].filter(keep)]);
  const update = await updateLockFileLocale(
    context.cwd,
    context.fs,
    targetLocale,
    {
      mode: "replace",
      entries:
        retain === undefined
          ? result.lockEntries
          : entriesRetained(baseline, (key) => retain.has(key), result.lockEntries),
    },
    retain === undefined ? result.provenance : { ...result.provenance, retain },
    context.recordLockOptions,
  );
  return {
    summary: withProvenanceWriteNotice(result.summary, update.provenance),
    baseline: baselineFor(update.lock, targetLocale),
  };
}

async function runLiveLocale(
  context: LocaleRunContext,
  targetLocale: string,
): Promise<LocaleSummary> {
  return withLocaleWriteLock(
    context.cwd,
    writeLockKeyFor(context.config.format, targetLocale),
    context.fs,
    async () => {
      const lock = await readLockFile(lockFilePath(context.cwd), context.fs);
      const target = await readTargetLayout({
        ...context.layout,
        source: context.sourceLayout,
        locale: targetLocale,
      });
      const output = await runLocaleFiles({
        locale: targetLocale,
        source: context.sourceLayout,
        target,
        baseline: baselineFor(lock, targetLocale),
        generatePlurals: context.generatePlurals,
        build: (pattern, file, baseline) =>
          buildLocaleRunParams(context, targetLocale, baseline, pattern, file),
        run: runLocale,
        commit: (result, commit) => commitLocaleFile(context, targetLocale, result, commit),
      });
      if (context.cache !== undefined && output.cacheAdditions.length > 0) {
        context.cache.additions.set(targetLocale, additionsToRecord(output.cacheAdditions));
      }
      return withLockEntriesDroppedNotice(
        output.summary,
        output.foreignLockKeys,
        context.sourceLayout.patterns.length > 1,
      );
    },
    context.lockOptions,
  );
}

async function runOneLocale(
  targetLocale: string,
  run: () => Promise<LocaleSummary>,
): Promise<LocaleSummary> {
  try {
    return await run();
  } catch (error) {
    if (isWholeRunError(error)) {
      throw error;
    }
    return failureSummary(targetLocale, error);
  }
}

async function runLocaleAt(
  context: LocaleRunContext,
  targetLocales: readonly string[],
  localeIndex: number,
  runOne: (targetLocale: string) => Promise<LocaleSummary>,
  results: (LocaleSummary | undefined)[],
): Promise<void> {
  const targetLocale = targetLocales[localeIndex];
  if (targetLocale === undefined) {
    return;
  }
  context.onProgress?.({
    type: "locale-started",
    locale: targetLocale,
    localeIndex,
    totalLocales: targetLocales.length,
  });
  const summary = await runOneLocale(targetLocale, () => runOne(targetLocale));
  results[localeIndex] = summary;
  context.onProgress?.({
    type: "locale-finished",
    locale: targetLocale,
    status: summary.status,
    translated: summary.translated.length,
    localeIndex,
    totalLocales: targetLocales.length,
  });
}

async function runLocalesWithProgress(
  context: LocaleRunContext,
  targetLocales: readonly string[],
  runOne: (targetLocale: string) => Promise<LocaleSummary>,
  concurrency: number,
): Promise<LocaleSummary[]> {
  const totalLocales = targetLocales.length;
  const results: (LocaleSummary | undefined)[] = new Array<LocaleSummary | undefined>(totalLocales);
  let nextIndex = 0;
  let abort: { readonly reason: unknown } | undefined;

  async function worker(): Promise<void> {
    while (abort === undefined && !isCancelled(context.signal) && nextIndex < totalLocales) {
      const localeIndex = nextIndex;
      nextIndex += 1;
      try {
        await runLocaleAt(context, targetLocales, localeIndex, runOne, results);
      } catch (error) {
        abort ??= { reason: error };
      }
    }
  }

  const workerCount = Math.min(concurrency, totalLocales);
  const workers: Promise<void>[] = [];
  for (let index = 0; index < workerCount; index += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  if (abort !== undefined) {
    throw abort.reason;
  }
  return results.filter((summary): summary is LocaleSummary => summary !== undefined);
}

function withUnstartedCancelled(
  targetLocales: readonly string[],
  summaries: readonly LocaleSummary[],
): LocaleSummary[] {
  const ran = new Map(summaries.map((summary) => [summary.locale, summary]));
  return targetLocales.map(
    (locale) => ran.get(locale) ?? failureSummary(locale, unstartedLocaleError()),
  );
}

function unlessWithheld(
  carryOver: LocaleCarryOverPlan,
  dryRun: boolean,
  run: (targetLocale: string) => Promise<LocaleSummary>,
): (targetLocale: string) => Promise<LocaleSummary> {
  return async (targetLocale) => {
    const refusal = carryOverRefusal(carryOver, targetLocale, dryRun ? "dry-run" : "run");
    if (refusal !== undefined) {
      throw refusal;
    }
    return run(targetLocale);
  };
}

async function runAllLocalesDry(
  context: LocaleRunContext,
  targetLocales: readonly string[],
  concurrency: number,
  carryOver: LocaleCarryOverPlan,
): Promise<LocaleSummary[]> {
  const lock = withLockLocalesMoved(
    await readLockFile(lockFilePath(context.cwd), context.fs),
    carryOver.lock,
  );
  return runLocalesWithProgress(
    context,
    targetLocales,
    unlessWithheld(carryOver, true, (targetLocale) => runDryLocale(context, targetLocale, lock)),
    concurrency,
  );
}

async function runAllLocalesLive(
  context: LocaleRunContext,
  targetLocales: readonly string[],
  concurrency: number,
  carryOver: LocaleCarryOverPlan,
): Promise<LocaleSummary[]> {
  return runLocalesWithProgress(
    context,
    targetLocales,
    unlessWithheld(carryOver, false, (targetLocale) => runLiveLocale(context, targetLocale)),
    concurrency,
  );
}

function resolveConcurrency(value: number | undefined): number {
  if (value === undefined) {
    return 1;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new SdkError(
      "CONCURRENCY_INVALID",
      `The concurrency option must be an integer of at least 1, got ${value}.`,
    );
  }
  return value;
}

export function resolveRunConcurrency(
  value: number | undefined,
  dryRun: boolean,
  maxTokens: number | undefined,
  dryRunAvailable = true,
): number {
  const concurrency = resolveConcurrency(value);
  if (!dryRun && concurrency > 1 && maxTokens !== undefined) {
    const remedy = dryRunAvailable
      ? "Set concurrency to 1, remove maxTokens, or use --dry-run."
      : "Set concurrency to 1 or remove maxTokens.";
    throw new SdkError(
      "CONCURRENCY_BUDGET_CONFLICT",
      "A token budget (maxTokens) and concurrency greater than 1 cannot be combined on a live run: " +
        "the ceiling still holds, but which locale loses its remaining work would depend on the " +
        "order the locales happen to interleave, so the same project would not produce the same " +
        `run twice. ${remedy}`,
    );
  }
  return concurrency;
}

/**
 * Whether a set of run options resolves to a dry run. `estimate` implies `dryRun`, and this is the
 * one place that implication is decided: {@link translate} calls it, and so should any caller that
 * has to know before the run starts whether anything will be written or spent, rather than
 * re-deriving the rule and drifting from it.
 *
 * @param input - The `dryRun` and `estimate` options as the caller received them.
 * @returns True when the run will construct no provider, write no file, and spend nothing.
 *
 * @example
 * ```ts
 * import { loadConfig, resolveDryRun, type TranslateInput, translate } from "@verbatra/sdk";
 *
 * declare const options: Omit<TranslateInput, "config">;
 * declare function prepareWorkspaceForWrites(): Promise<void>;
 *
 * const config = await loadConfig();
 * if (!resolveDryRun(options)) {
 *   await prepareWorkspaceForWrites();
 * }
 * const summary = await translate({ config, ...options });
 * ```
 */
export function resolveDryRun(input: {
  /** The caller's {@link TranslateInput.dryRun}. */
  readonly dryRun?: boolean | undefined;
  /** The caller's {@link TranslateInput.estimate}, which implies a dry run. */
  readonly estimate?: boolean | undefined;
}): boolean {
  return input.dryRun === true || input.estimate === true;
}

function retryHooks(onProgress: ProgressListener | undefined): {
  readonly hooks?: CreateProviderHooks;
} {
  return onProgress === undefined
    ? {}
    : { hooks: { onRetry: (retry) => onProgress({ type: "provider-retry", ...retry }) } };
}

function selectRunMode(
  config: VerbatraConfig,
  dryRun: boolean,
  createProvider: CreateProvider | undefined,
  onProgress: ProgressListener | undefined,
): LocaleRunMode {
  const machineProvider = isMachineProvider(config.provider) ? config.provider : undefined;
  if (machineProvider === undefined) {
    return { kind: "memory-only", write: !dryRun };
  }
  const providerKind = kindOf(machineProvider.id);
  const sensitive = createSensitiveGuard(config.sensitiveData, providerKind);
  const guarded = sensitive === undefined ? {} : { sensitive };
  if (dryRun) {
    assertNetworkPolicyResolves(config.network, processEnvironment());
  }
  return dryRun
    ? { kind: "plan", providerKind, ...guarded }
    : {
        kind: "translate",
        provider: selectProvider(machineProvider, createProvider, {
          network: config.network,
          ...guarded,
          ...retryHooks(onProgress),
        }),
        providerKind,
        ...guarded,
      };
}

function estimateFields(
  requested: boolean,
  params: EstimateForRunInput,
): { estimate?: RunEstimate } {
  return requested ? { estimate: estimateForRun(params) } : {};
}

/**
 * Runs the one-shot translation flow over every configured target locale, or over the subset named
 * by `locales`: read the source, diff
 * each locale against the lock-file baseline, translate what is missing or stale, verify placeholder
 * and ICU integrity, write the locale files, and update the lock-file, the provenance file, and
 * the translation memory. A
 * live run also records its summary in the run-status file that {@link runStatus} reads and, unless
 * it left no trace, appends a record to the run-history file that {@link runHistory} reads; a
 * failure to write the run-status file, the run-history file or the translation memory is
 * swallowed rather than failing the run.
 *
 * Failure handling is the contract worth understanding. Whole-run problems, such as an unreadable
 * source file or a provider that cannot be constructed, throw an {@link SdkError} before any locale
 * runs. Once locales are running, a per-locale failure is recorded on that locale's
 * {@link LocaleSummary} and the other locales continue, so one unreachable provider or one
 * unwritable file never discards work that succeeded. A locale whose write lock stays contended is
 * one of these per-locale failures: it is recorded with code `LOCK_CONTENDED` on that locale's
 * summary rather than thrown. Callers should therefore inspect {@link RunSummary.failed} and
 * {@link RunSummary.partial} rather than relying on a thrown error to detect trouble. A partial
 * locale is a locale whose file was written with some keys missing, so treating it as clean would
 * ship an incomplete translation; the CLI exits `1` for it exactly as it does for a failed one.
 *
 * A corrupt lock-file is the one exception. The run reads the lock-file once before any locale
 * starts, so a lock-file that is already corrupt throws `LOCK_FILE_INVALID` before any locale runs.
 * On a live run each locale also reads it inside its own write lock, so a lock-file that turns
 * corrupt during the run escapes as a thrown error even after earlier locales have already
 * translated and written. No further locale is started, and the locales in flight finish and
 * release their write locks before the call rejects.
 *
 * Each locale takes its own write lock for the read-modify-write, so concurrent runs and
 * single-key edits cannot interleave on one file. Translations that fail the integrity gate are
 * refused rather than written, leaving the previous value intact.
 *
 * Set `dryRun` to compute the whole plan without writing or spending anything.
 *
 * A locale code respelled in the config, such as `pt_BR` renamed to `pt-BR`, keeps its history.
 * When a selected target locale has no state of its own in the lock file, the translation memory,
 * or the provenance file, and that file holds state under exactly one underscore spelling of it
 * (compared case-insensitively), a live run moves that state to the configured code once, before
 * any locale runs, and reports `LOCALE_STATE_CARRIED_OVER` on the locale. State the configured code
 * already has is never overwritten, and two candidate spellings move nothing; {@link doctor} lists
 * what is left behind. The lock-file guard is taken only when there is something to move, with the
 * same `lockAcquireTimeoutMs` and `onLockWait` as the locale write locks. When the guard stays
 * contended or the lock file or the provenance file cannot be written, the state stays where it
 * is and the locale does not run: it fails with `LOCALE_STATE_NOT_CARRIED_OVER` and reports
 * `LOCALE_STATE_CARRY_OVER_SKIPPED`, nothing is recorded under its code, and the next run tries
 * the move again. The other locales run as usual, and neither case throws. A translation memory
 * that cannot be written only costs the locale those cached translations; it still runs. A dry run
 * plans with the moved lock-file, provenance, and memory state and reports it, but writes nothing,
 * and reports the locale as failed in the same way when another process holds the lock-file guard
 * at the time.
 *
 * A stale key whose current value a person wrote is protected by default: its origin in the
 * provenance file is `human` or `import`, or its value changed outside verbatra since it was
 * recorded. The key is not translated, keeps its value and its lock-file baseline, so it stays
 * stale for {@link check}, and is listed in {@link LocaleSummary.protected}. The config's
 * `humanEdits` (or {@link TranslateInput.humanEdits} for one run) changes this: `suggest` also sends
 * the key to the provider and returns the answer as a suggestion without writing it, and
 * `overwrite` retranslates it. A key matching `pinnedKeys` is never sent or written, whatever the
 * setting. When the provenance file was written by a newer verbatra, every stale key with a value
 * is protected, since its origin cannot be read. Protected keys do not change a locale's status.
 *
 * A translation-memory hit, exact or fuzzy, is never reused for a key whose `rejected` provenance
 * record, left by {@link rejectEntry}, holds the hash of that same text, so another machine's memory
 * cannot reinstate a value a reviewer refused. The key goes to the provider instead, or stays
 * unfilled in human-only mode. This holds under every `humanEdits` setting.
 *
 * A config whose provider is `none` runs in human-only mode. No provider is constructed and no API
 * key is read, whatever `deps.createProvider` says. Keys the translation memory covers are written
 * as usual; every other missing or stale key is left untouched, keeps its lock-file baseline, and is
 * listed in {@link LocaleSummary.unfilled} for a human to translate, through `exportWorkbook` and
 * {@link importWorkbook} for instance. Only exact memory hits are written: fuzzy reuse is never
 * applied in this mode, even with `fuzzyCache` on, because only a person can confirm a translation
 * of text that has changed. Such keys do not change a locale's status.
 * A human-only dry run reads the memory too, without writing anything, so its plan matches a live
 * run, and an estimate reports nothing to send and nothing billed.
 *
 * @param input - The config and the per-run options.
 * @param deps - Optional adapter registry, provider factory, and file-system overrides.
 * @returns The per-locale account of the run, including usage and budget.
 *
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: `locales` names a locale that is not a configured
 * target. Thrown before anything is read, written, or spent.
 * @throws {@link SdkError} `LOCALE_UNSUPPORTED_BY_PROVIDER`: the configured machine-translation
 * provider does not support the source locale or a selected target locale, according to its
 * language table. Thrown before anything is read, written, or spent, so no locale is started, on a
 * dry run and an estimate too. Leave the locale out with `locales` to translate the others. Warnings
 * from the same assessment (a locale only partly verified, a glossary or tone the provider cannot
 * apply, a language outside an LLM's well-tested list) are reported as notices on the affected
 * {@link LocaleSummary} instead.
 * @throws {@link SdkError} `UNKNOWN_FORMAT`: no adapter is registered for the configured format.
 * @throws {@link SdkError} `CONCURRENCY_INVALID`: `concurrency` is not an integer of at least 1.
 * @throws {@link SdkError} `CONCURRENCY_BUDGET_CONFLICT`: a live run combined a `concurrency` above
 * 1 with a token budget, configured or passed as `maxTokens`. A dry run is exempt.
 * @throws {@link SdkError} `MAX_TOKENS_INVALID`: `maxTokens` is not a whole number of at least 1.
 * @throws {@link SdkError} `LOCK_TIMEOUT_INVALID`: `lockAcquireTimeoutMs` is not a whole number of
 * milliseconds of at least 0.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or a configured locale has no valid path spelling under that style.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 * @throws {@link SdkError} `SOURCE_UNREADABLE`: the source locale file does not exist.
 * @throws {@link SdkError} `SOURCE_INVALID`: the source locale file could not be parsed.
 * @throws {@link SdkError} `PROVIDER_CONSTRUCTION_FAILED`: the provider could not be constructed,
 * most often because its API key environment variable is unset. Not thrown on a dry run, which
 * never constructs a provider.
 * @throws {@link SdkError} `NETWORK_POLICY_VIOLATION`: the effective network policy does not permit
 * the configured provider's endpoint or its proxy. Thrown before the provider is constructed or any
 * API key is read. Not thrown on a dry run.
 * @throws {@link SdkError} `CONFIG_INVALID`: `VERBATRA_NETWORK_POLICY` or
 * `VERBATRA_NETWORK_ALLOWED_HOSTS` holds a value that is not valid, on a dry run too, so a dry run
 * or estimate fails where the live run would. Not checked under the provider `none`.
 * @throws {@link SdkError} `LOCK_FILE_INVALID`: the lock-file is corrupt, oversized, or at an
 * unsupported version. Both a dry run and a live run read it once before any locale runs; a live
 * run also reads it per locale, so a lock-file that turns corrupt mid-run can abort the run after
 * other locales have already been written.
 * @throws {@link SdkError} `PROVENANCE_FILE_INVALID`: the provenance file is corrupt, oversized, or
 * structurally wrong. A live run reads it before any locale runs and again as each locale records
 * its result, so, like a corrupt lock-file, it can abort the run after other locales have been
 * written. A dry run reads it too, once per locale, unless `humanEdits` resolves to `overwrite`.
 *
 * @example
 * ```ts
 * import { loadConfig, translate } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * const summary = await translate({
 *   config,
 *   onProgress: (event) => {
 *     if (event.type === "locale-finished") {
 *       console.log(`${event.locale}: ${event.translated} keys`);
 *     }
 *   },
 * });
 *
 * if (summary.failed.length > 0 || summary.partial.length > 0) {
 *   for (const locale of summary.locales.filter((entry) => entry.status !== "succeeded")) {
 *     console.error(`${locale.locale}: ${locale.status} ${locale.error?.message ?? ""}`);
 *   }
 *   process.exitCode = 1;
 * }
 * ```
 */
export async function translate(
  input: TranslateInput,
  deps: TranslateDeps = {},
): Promise<RunSummary> {
  const config = input.config;
  const cwd = projectCwd(input);
  const estimateRequested = input.estimate ?? false;
  const dryRun = resolveDryRun(input);
  assertLockAcquireTimeout(input.lockAcquireTimeoutMs);
  const targetLocales = selectLocales(config, input.locales);
  const capabilities = assertConfiguredLocalesSupported(config, targetLocales);
  const runBudget = resolveRunBudget(config, DEFAULT_BUDGET_BEHAVIOR, input.maxTokens);
  const concurrency = resolveRunConcurrency(input.concurrency, dryRun, runBudget.maxTokens);
  const prune = input.prune ?? config.prune ?? false;
  const generatePlurals = input.generatePlurals ?? config.generatePlurals ?? false;
  const maxBatchSize = config.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
  const fs = deps.fs ?? defaultFs;
  const budget = createBudgetTracker(runBudget.maxTokens, runBudget.behavior, runBudget.source);

  const resolver = createLocalePathResolver(cwd, config);
  const adapter = selectAdapter(config.format, deps.adapterRegistry, deps.fs);
  const mode = selectRunMode(config, dryRun, deps.createProvider, input.onProgress);

  const layout: LayoutContext = { config, cwd, resolver, fs, adapter };
  const sourceLayout = await readSourceLayout(layout);
  const source = sourceLayout.merged;
  const usesMemory = usesTranslationMemory(input, config, dryRun);
  const lockOptions = writeLockOptions(input);
  const carryOver = await carryOverRespelledLocales(cwd, fs, targetLocales, {
    dryRun,
    memory: usesMemory,
    lock: lockOptions,
  });
  const cache = usesMemory ? await createRunCacheState(config, cwd, fs, carryOver) : undefined;
  const newerProvenance = !dryRun && (await isNewerProvenance(cwd, fs));
  const maxLengths = await resolveMaxLengths({ config, cwd, fs });
  const context: LocaleRunContext = {
    sourceLayout,
    layout,
    adapter,
    mode,
    cwd,
    config,
    maxLengths,
    resolver,
    prune,
    generatePlurals,
    maxBatchSize,
    fs,
    budget,
    cache,
    machine: machineAttribution(
      config.provider,
      mode.kind === "translate" ? mode.provider.id : undefined,
    ),
    protection: protectionPolicy(config, input.humanEdits),
    provenanceMoves: dryRun ? carryOver.provenance : new Map(),
    lockOptions,
    recordLockOptions: recordLockOptions(input),
    ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    ...signalField(input.signal),
  };

  const ran = dryRun
    ? await runAllLocalesDry(context, targetLocales, concurrency, carryOver)
    : await runAllLocalesLive(context, targetLocales, concurrency, carryOver);
  input.onProgress?.({
    type: "run-finished",
    localesCompleted: ran.length,
    localesFailed: ran.filter((summary) => summary.status === "failed").length,
  });
  const summaries = withUnstartedCancelled(targetLocales, ran);

  const locales = withCarryOverNotices(
    withNewerProvenanceNotice(
      withLimitsNotice(
        withCacheNotices(withCapabilityNotices(summaries, capabilities), cache),
        maxLengths.unusable,
      ),
      newerProvenance,
    ),
    carryOver,
    dryRun,
  ).map((summary) => withProjectRelativeMessages(summary, cwd));
  const { succeeded, partial, failed } = partition(locales);
  const usage = summaries.reduce<ReturnType<typeof combineUsage>>(
    (total, summary) => combineUsage(total, summary.usage),
    undefined,
  );
  const budgetSummary = toBudgetSummary(budget);
  const summary: RunSummary = {
    dryRun,
    locales,
    succeeded,
    partial,
    failed,
    ...(usage !== undefined ? { usage } : {}),
    ...(budgetSummary !== undefined ? { budget: budgetSummary } : {}),
    ...estimateFields(estimateRequested, {
      summaries: locales,
      source: source.resource,
      config,
      maxBatchSize,
      patternCount: sourceLayout.patterns.length,
      ownerOfKey: sourceLayout.ownerOfKey,
    }),
    ...cancelledField(input.signal, locales),
  };

  await recordCacheAdditions(cwd, cache, fs);
  await recordRunStatus(cwd, dryRun, summary, fs);
  await recordTranslateHistory({ config, cwd, fs, deps }, dryRun, summary, source.resource);

  return summary;
}
