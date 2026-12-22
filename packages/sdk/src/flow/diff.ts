import type { DiffResult } from "@verbatra/core";
import type { SourceExtractor, SourceFramework } from "@verbatra/extract";
import type { AdapterRegistry } from "@verbatra/format-adapters";
import { projectCwd } from "../config/project-root.js";
import type { VerbatraConfig } from "../config/schema.js";
import type { SdkFs } from "../fs.js";
import { type KeyOrigin, originsOf } from "../lock/key-provenance.js";
import type { ScanProgressListener } from "../progress/types.js";
import { diffLocalesWithSource } from "./diff-locales.js";
import type { MisplacedKeyReport, OrphanFilesReport, StrayCopyReport } from "./layout-report.js";
import { reportedProtectedKeys } from "./protection.js";
import { findUnusedKeys, type UnusedKeysReport } from "./unused-keys.js";

/** One locale's pending work in a {@link DiffSummary}, as key names rather than counts. */
export interface LocaleDiff {
  /** The target locale this entry describes. */
  readonly locale: string;
  /** Keys with a non-blank source value that are absent from this locale. */
  readonly missing: readonly string[];
  /**
   * Keys with a non-blank source value whose source text changed since this locale was last
   * translated.
   */
  readonly changed: readonly string[];
  /**
   * Keys present in this locale but no longer in the source. They are reported, never removed,
   * unless a run is asked to prune.
   */
  readonly orphaned: readonly string[];
  /**
   * True when this locale has missing, changed or misplaced keys. Orphaned keys alone do not count
   * as pending, because they need no translation work.
   */
  readonly hasPendingChanges: boolean;
  /**
   * Source keys whose value is empty or whitespace only, such as a key `extract` added without a
   * default, whatever the target or the lock-file holds. They are never in `missing` or `changed`
   * and are not pending: a {@link translate} run sends nothing for them and reports them with a
   * `SOURCE_VALUE_EMPTY` notice. {@link diff} always sets it; it is optional only so a value built
   * by hand, such as a test double, can leave it out.
   */
  readonly emptySource?: readonly string[];
  /**
   * The interpreted origin of each `changed` key's current value, read from the provenance file,
   * so a caller can see before a run whose work a retranslation would replace. See
   * {@link KeyOrigin}. Absent when that file is corrupt or was written by a newer verbatra, since a
   * report never fails over it.
   */
  readonly changedOrigins?: Readonly<Record<string, KeyOrigin>>;
  /**
   * The missing and changed keys a {@link translate} run would leave alone under the config's
   * `humanEdits` and `pinnedKeys`, sorted: stale keys whose value a person wrote, imported, or
   * changed outside verbatra, and pinned keys. They still count as pending, since they stay stale
   * until a person resolves them. When the provenance file is corrupt or was written by a newer
   * verbatra, no origin can be read and only the pinned keys are listed.
   */
  readonly protected?: readonly string[];
  /**
   * Translated keys that sit in a target file other than the one their source key belongs to,
   * with both files. Present only for a config with several `files.pattern` entries and only when
   * there are any. A {@link translate} run moves them without a provider call.
   */
  readonly misplaced?: readonly MisplacedKeyReport[];
  /**
   * Keys the owning target file and another target file both hold. The owning file's value is the
   * one in use. Present only for a config with several `files.pattern` entries and only when there
   * are any.
   */
  readonly strayCopies?: readonly StrayCopyReport[];
  /**
   * The target files holding each key listed in `orphaned`, sorted by key. Present only for a
   * config with several `files.pattern` entries and only when `orphaned` is not empty.
   */
  readonly orphanedIn?: readonly OrphanFilesReport[];
}

/** The result of {@link diff}: per-locale key lists plus one project-wide verdict. */
export interface DiffSummary {
  /** True when any locale has missing or changed keys. */
  readonly hasPendingChanges: boolean;
  /** Per-locale key lists, in configured target order. */
  readonly locales: readonly LocaleDiff[];
  /**
   * Source-catalog keys nothing in the scanned application source references. Present only when
   * {@link DiffInput.unused} was set. It is a separate axis from each locale's `orphaned` list and
   * never flips {@link DiffSummary.hasPendingChanges}.
   */
  readonly unused?: UnusedKeysReport;
}

/** Input for {@link diff}. */
export interface DiffInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /**
   * Directory the `files.pattern` is resolved against. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}.
   */
  readonly cwd?: string;
  /** Restrict the report to these target locales. Defaults to every configured target locale. */
  readonly locales?: readonly string[];
  /**
   * Also scan the application source configured in the `extract` block and report the
   * source-catalog keys nothing references, as {@link DiffSummary.unused}. Off by default.
   */
  readonly unused?: boolean;
  /**
   * Called once after each application source file the `unused` scan reads, with the running count and the
   * total, for progress reporting.
   */
  readonly onProgress?: ScanProgressListener;
}

/** Injectable dependencies for {@link diff}. Every field has a working default. */
export interface DiffDeps {
  /**
   * Format-adapter registry to resolve the configured format. Defaults to the built-in registry.
   */
  readonly adapterRegistry?: AdapterRegistry;
  /**
   * File-system port. Defaults to the real file system. The unused-key scan needs its
   * `readDirectory` member and reports its absence as `EXTRACT_FS_UNSUPPORTED`.
   */
  readonly fs?: SdkFs;
  /**
   * Extractor factory for the unused-key scan. Defaults to the built-in table keyed by the
   * configured framework.
   */
  readonly createExtractor?: (framework: SourceFramework) => SourceExtractor;
}

function toLocaleDiff(locale: string, diff: DiffResult, anyMisplaced: boolean): LocaleDiff {
  return {
    locale,
    missing: diff.missing,
    changed: diff.changed,
    orphaned: diff.orphaned,
    emptySource: diff.emptySource,
    hasPendingChanges: diff.missing.length > 0 || diff.changed.length > 0 || anyMisplaced,
  };
}

/**
 * Reports the per-locale drift between the source and each target locale as key names, without
 * writing anything and without calling the provider. It answers "what exactly would a run change",
 * where {@link check} answers "is anything pending at all".
 *
 * The comparison runs against the lock-file baseline, so `changed` means the source text moved
 * since the key was last translated rather than merely that the two strings differ. Orphaned keys
 * are reported but never removed here; pruning happens only in {@link translate}.
 *
 * State the lock-file and provenance file still record under an underscore spelling of a configured
 * locale (`pt_BR` for `pt-BR`) is read as that locale's, the same way {@link translate} carries it
 * over, so a respelled locale reports the keys a run would retranslate. Nothing is moved or written.
 *
 * With `unused` set, it also scans the application source named by the config's `extract` block
 * and reports, in {@link DiffSummary.unused}, the source-catalog keys no static reference names.
 * The scan models the i18next runtime: `t` calls and their aliases, `keyPrefix` and `getFixedT`
 * prefixes, `Trans` keys, namespace-qualified keys, and the plural and context variants of a
 * referenced key. It is read-only like the rest of `diff`: it never removes, rewrites, or reorders
 * a catalog, and it constructs no provider and reads no API key. Keys matched by
 * `extract.unused.ignore` are listed as `ignored`, and keys a template-literal key with a static
 * head could reach as `possiblyDynamic`, never as `unused`. The report is `complete` only when the
 * scan can bound every key the source reaches; otherwise it is `unreliable` and names each reason
 * with its sites, or `not-run` with a reason code and no key list at all when there is nothing
 * trustworthy to judge by (no `extract` block, a file system with no `readDirectory`, a format
 * whose runtime is not modeled, no source file, or no reference anywhere in the scanned files).
 *
 * Note that a malformed target locale file surfaces the adapter's own error and code rather than a
 * wrapped {@link SdkError}, because only source reads are wrapped. Its message names the offending
 * locale and the resolved path. A caller that maps SDK codes should be ready for an unrecognized
 * error from a target file.
 *
 * @param input - The config, the optional locale filter, and whether to report unused keys.
 * @param deps - Optional adapter registry, file-system, and extractor-factory overrides.
 * @returns Per-locale missing, changed, orphaned, empty-source and protected key lists, the origins
 *   of the changed keys, and a pending verdict per locale and for the project, plus the
 *   unused-key report when asked for.
 *
 * @throws {@link SdkError} `UNKNOWN_FORMAT`: no adapter is registered for the configured format.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or a configured locale has no valid path spelling under that style.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same
 * path.
 * @throws {@link SdkError} `SOURCE_UNREADABLE`: the source locale file does not exist.
 * @throws {@link SdkError} `SOURCE_INVALID`: the source locale file could not be parsed.
 * @throws {@link SdkError} `LOCK_FILE_INVALID`: the lock-file is corrupt, oversized, or at an
 * unsupported version.
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: a requested locale is not a configured target locale.
 * @throws `AdapterError`: the adapter refused a target locale file because it is malformed. Its
 * own code is preserved rather than remapped onto an {@link SdkErrorCode}.
 */
export async function diff(input: DiffInput, deps: DiffDeps = {}): Promise<DiffSummary> {
  const { source, results } = await diffLocalesWithSource(input, deps);
  const locales = results.map((entry) => {
    const { locale, diff: result, target, provenance, layout } = entry;
    const misplaced = layout?.misplaced ?? [];
    const strayCopies = layout?.strayCopies ?? [];
    const listed = new Set(result.orphaned);
    const orphanedIn = (layout?.orphanFiles ?? []).filter((entry) => listed.has(entry.key));
    return {
      ...toLocaleDiff(locale, result, misplaced.length > 0),
      ...(misplaced.length > 0 ? { misplaced } : {}),
      ...(strayCopies.length > 0 ? { strayCopies } : {}),
      ...(orphanedIn.length > 0 ? { orphanedIn } : {}),
      ...(provenance !== undefined
        ? { changedOrigins: originsOf(provenance, target, result.changed) }
        : {}),
      protected: reportedProtectedKeys(input.config, entry),
    };
  });
  const summary = { hasPendingChanges: locales.some((entry) => entry.hasPendingChanges), locales };
  if (input.unused !== true) {
    return summary;
  }
  const unused = await findUnusedKeys(
    {
      config: input.config,
      cwd: projectCwd(input),
      sourceCatalog: source,
      ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    },
    deps,
  );
  return { ...summary, unused };
}
