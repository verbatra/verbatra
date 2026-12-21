import type { AdapterRegistry } from "@verbatra/format-adapters";
import { projectCwd } from "../config/project-root.js";
import type { VerbatraConfig } from "../config/schema.js";
import { SdkError } from "../errors.js";
import { defaultFs, type SdkFs } from "../fs.js";
import {
  assertLockAcquireTimeout,
  type LockWaitListener,
  withLocaleWriteLock,
  writeLockKeyFor,
  writeLockOptions,
} from "../lock/locale-write-lock.js";
import { assertProvenanceReadable } from "../lock/provenance-notice.js";
import { selectAdapter } from "../selection/select-adapter.js";
import { applyEntryEdit } from "./apply-entry-edits.js";
import type { IntegrityGateReason } from "./integrity-gate.js";
import { readSourceMerged } from "./layout-source.js";
import { carryOverBeforeWrite } from "./locale-carry-over.js";
import { assertNotPinned, protectionPolicy } from "./protection.js";
import { selectLocales } from "./select-locales.js";

/** Input for {@link editEntry}. */
export interface EditEntryInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /** Directory the `files.pattern` is resolved against. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}. */
  readonly cwd?: string;
  /** The target locale to write to. Must be a configured target locale. */
  readonly locale: string;
  /** The key to edit. Must exist in the source resource. */
  readonly key: string;
  /** The new translation. It is accepted only if it passes the integrity gate. */
  readonly value: string;
  /**
   * Who wrote the value, recorded as its origin in the provenance file: `human` for a person,
   * `agent` for an AI agent acting through a tool. Defaults to `human`. The calling surface asserts
   * it; nothing verifies it.
   */
  readonly actor?: EditEntryActor;
  /**
   * Called while waiting on another process's write lock for the locale, so a caller can explain a
   * stall instead of appearing to hang. Never called for a lock this process holds itself.
   */
  readonly onLockWait?: LockWaitListener;
  /**
   * How long, in milliseconds, to wait for the locale's write lock before failing with
   * `LOCK_CONTENDED`. Defaults to ten minutes. It does not bound the lock-file guard taken to
   * record the written value, which always allows the ten-minute default.
   */
  readonly lockAcquireTimeoutMs?: number;
}

/** Who wrote a value passed to {@link editEntry}. */
export type EditEntryActor = "human" | "agent";

export function assertEditActor(actor: unknown): void {
  if (actor !== "human" && actor !== "agent") {
    throw new TypeError('The actor must be "human" or "agent".');
  }
}

/** Injectable dependencies for {@link editEntry}. Every field has a working default. */
export interface EditEntryDeps {
  /** Format-adapter registry to resolve the configured format. Defaults to the built-in registry. */
  readonly adapterRegistry?: AdapterRegistry;
  /** File-system port. Defaults to the real file system. */
  readonly fs?: SdkFs;
}

/**
 * The outcome of {@link editEntry}. A rejection is data rather than an exception, because a value
 * that fails the integrity gate is an expected editing outcome that a UI needs to explain, not a
 * failure of the call.
 */
export type EditEntryResult =
  | {
      /** The value passed the integrity gate and was written. */
      readonly accepted: true;
      /** The value now stored for the key. */
      readonly value: string;
    }
  | {
      /** The value was refused; nothing was written and the previous translation is intact. */
      readonly accepted: false;
      /** Which integrity rule the value broke. */
      readonly reason: IntegrityGateReason;
      /**
       * What is behind a `placeholder`, `markup`, or `icu` refusal. For `placeholder`, each
       * placeholder the source had and the candidate dropped, prefixed with `-`, then each one the
       * candidate invented, prefixed with `+`. For `markup`, the specific tags in the same notation;
       * a candidate carrying more than twice its source's inline tags and constructs is named as
       * `+more than N inline tags` instead, where N is at least 256, and the field is absent when no
       * single tag is at fault, such as markup that came back mis-nested. For `icu`, each branch arm
       * that does not fit the target language, absent when the message itself is invalid. Absent
       * for every other reason.
       */
      readonly details?: readonly string[];
      /** The rejected value, echoed back so a UI can show what was refused. */
      readonly value: string;
    };

/**
 * Saves a manually edited translation for a single key. This is the write path behind a review UI:
 * a human corrects one string and it is persisted without re-running the whole project.
 *
 * The edit is held to the same integrity gate as a provider translation, so a value that drops a
 * placeholder, breaks the source's inline markup, breaks ICU syntax, runs away into a hugely
 * oversized or repetition-dominated value, or blanks a non-empty string is refused. A refusal comes back as `accepted: false` rather than as
 * a thrown error, and nothing is written.
 *
 * The locale's write lock is taken for the whole read-modify-write, so an edit cannot interleave
 * with a concurrent {@link translate} run on the same locale. The gate runs inside that lock, so a
 * refused edit takes and releases the lock as well and can therefore fail with `LOCK_CONTENDED`
 * even though it would have written nothing. An accepted edit then updates the lock-file baseline
 * and feeds the translation memory, which means a later run treats the key as up to date and
 * reuses the edited text rather than paying the provider to translate it again. No review reason
 * is computed for a hand-edited value, so a configured `maxLength` budget is not checked here.
 * The provenance file records the value with the origin named by `actor`, `human` unless told
 * otherwise, and any earlier review decision on the key is cleared.
 *
 * Note that the target locale file surfaces the adapter's own error and code rather than a wrapped
 * {@link SdkError}, on the write as well as on the read, because only the source read is wrapped.
 * A malformed target file fails the read with a message naming the offending locale and the
 * resolved path. The write raises the adapter's error too, when the entries cannot be represented
 * in the configured format or the existing destination file cannot be read back to be updated in
 * place, and that error is re-thrown unchanged so its own code survives for a caller that maps
 * adapter codes to its own copy. A caller that maps SDK codes should be ready for an unrecognized
 * error from a target file on either path.
 *
 * @param input - The config, locale, key, and new value.
 * @param deps - Optional adapter registry and file-system overrides.
 * @returns Whether the value was accepted, and on rejection the reason.
 *
 * @throws {@link SdkError} `UNKNOWN_FORMAT`: no adapter is registered for the configured format.
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: the requested locale is not a configured target locale.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or the locale has no valid path spelling under that style.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 * @throws {@link SdkError} `SOURCE_UNREADABLE`: the source locale file does not exist.
 * @throws {@link SdkError} `SOURCE_INVALID`: the source locale file could not be parsed.
 * @throws {@link SdkError} `UNKNOWN_KEY`: the key is not present in the source resource.
 * @throws {@link SdkError} `KEY_PINNED`: `actor` is `agent` and the key matches the config's
 * `pinnedKeys`. A person's edit of a pinned key is accepted.
 * @throws {@link SdkError} `LOCK_CONTENDED`: the locale's write lock or the lock-file guard could
 * not be acquired before the timeout elapsed. Before the first write nothing was written;
 * before a later one the locale file is already saved and its baseline or record is not.
 * A lock that could not be reclaimed from an abandoned holder is refused the same way, and a
 * lock taken over by another process before it was released leaves every write on disk.
 * @throws {@link SdkError} `RUN_CANCELLED`: {@link releaseHeldLocks} was running when the call
 * went to take a write lock, so that lock was refused.
 * @throws {@link SdkError} `TARGET_UNWRITABLE`: the target locale file could not be written because
 * of a file-system failure. The message names the target file and the file-system code, never the
 * internal temporary file.
 * @throws {@link SdkError} `LOCALE_STATE_NOT_CARRIED_OVER`: state recorded under a respelled code
 * of the locale, such as `pt_BR` for `pt-BR`, could not be moved to it first, so nothing was
 * written.
 * @throws {@link SdkError} `LOCK_TIMEOUT_INVALID`: `lockAcquireTimeoutMs` is not a whole number of
 * milliseconds of at least 0. Thrown before anything is read or locked.
 * @throws {@link SdkError} `LOCK_FILE_INVALID`: the lock-file is corrupt, oversized, or at an
 * unsupported version. Checked when the call starts and again inside the write lock just before the
 * locale file is written, so nothing is written and the previous translation is intact. A
 * lock-file that becomes invalid in the milliseconds after that second check is thrown once the
 * baseline is recorded, when the new value is already saved without one.
 * @throws {@link SdkError} `PROVENANCE_FILE_INVALID`: the provenance file is corrupt, oversized, or
 * structurally wrong. Checked before the value is gated or anything is written. A file from a newer
 * verbatra is left untouched and the value is written without a record, and so is a value whose
 * record would grow the file past the size verbatra reads back.
 * @throws `AdapterError`: the adapter itself refused the target locale file, on the read because it
 * is malformed or on the write because the entries cannot be represented in the configured format.
 * Its own code is preserved rather than remapped onto an {@link SdkErrorCode}.
 * @throws {TypeError} `actor` is given and is neither `human` nor `agent`. Checked before anything is read.
 */
export async function editEntry(
  input: EditEntryInput,
  deps: EditEntryDeps = {},
): Promise<EditEntryResult> {
  const config = input.config;
  if (input.actor !== undefined) {
    assertEditActor(input.actor);
  }
  assertLockAcquireTimeout(input.lockAcquireTimeoutMs);
  const cwd = projectCwd(input);
  const fs = deps.fs ?? defaultFs;
  const adapter = selectAdapter(config.format, deps.adapterRegistry, deps.fs);

  const [locale] = selectLocales(config, [input.locale]);
  /* v8 ignore next 3 -- selectLocales with a one-element requested array either throws UNKNOWN_LOCALE or returns that exact element; `locale` is never undefined here. */
  if (locale === undefined) {
    throw new SdkError("UNKNOWN_LOCALE", `Locale "${input.locale}" could not be resolved.`);
  }

  const source = await readSourceMerged(config, cwd, fs, adapter);
  const sourceEntry = source.resource.entries.get(input.key);
  if (sourceEntry === undefined) {
    throw new SdkError(
      "UNKNOWN_KEY",
      `The key "${input.key}" was not found in the source resource.`,
    );
  }

  if (input.actor === "agent") {
    assertNotPinned(protectionPolicy(config), input.key);
  }
  await assertProvenanceReadable(cwd, fs);
  await carryOverBeforeWrite(cwd, fs, locale, writeLockOptions(input));

  return withLocaleWriteLock(
    cwd,
    writeLockKeyFor(config.format, locale),
    fs,
    () =>
      applyEntryEdit(
        { cwd, config, adapter, fs, locale },
        {
          key: input.key,
          sourceEntry,
          value: input.value,
          origin: input.actor ?? "human",
          stale: false,
        },
      ),
    writeLockOptions(input),
  );
}
