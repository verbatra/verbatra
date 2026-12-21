/**
 * The stable, structured failure codes the SDK throws. Branch on {@link SdkError.code} rather than
 * on a message; the messages are written for humans and are not part of the contract.
 *
 * A code never carries a secret. API keys are read from the environment by the providers alone, so
 * the SDK never holds one, and provider, adapter, and core errors are secret-free before the SDK
 * wraps them.
 *
 * - `CONFIG_NOT_FOUND`: no config file was found by search, or an explicit `configPath` does not
 *   exist. Thrown by {@link loadConfig}, {@link loadConfigWithMeta} and {@link dataFlow}. {@link doctor} narrows it
 *   to the explicit-path case: a config that is only absent from the search is reported as a failed
 *   check instead, since reporting that is the command's job.
 * - `CONFIG_INVALID`: a config was found but is unparseable or fails validation, or its glossary
 *   file could not be resolved or parsed, including one that declares an unsupported version.
 *   Thrown by {@link loadConfig}, {@link loadConfigWithMeta} and {@link dataFlow}, by
 *   {@link readGlossaryFile} and {@link readCurrentGlossary}, and by {@link updateGlossaryTerm}, which additionally throws it for an edit with a blank field, an
 *   edit that sets no field or combines fields that cannot go together, an edit that would leave
 *   an invalid glossary, and an edit whose result would exceed the glossary file size limit.
 *   {@link importTmx} and {@link exportTmx} throw it when the source locale and a target locale are
 *   the same language tag once case and separators are normalized, since a TMX segment could not be
 *   attributed to either. {@link importWorkbook} does not throw it: when a handoff sheet or file
 *   names a locale that is not a configured target locale, it records this code on that locale's
 *   {@link LocaleSummary} instead. A non-dry-run {@link translate}, {@link retranslateEntry}, and
 *   {@link watch} at startup also throw it, before any provider is constructed, when `VERBATRA_NETWORK_POLICY` or
 *   `VERBATRA_NETWORK_ALLOWED_HOSTS` holds a value that is not valid, so a mistyped pin fails
 *   closed instead of allowing every host.
 * - `UNKNOWN_FORMAT`: no adapter is registered for the configured format. Thrown by every entry
 *   point that selects an adapter, before any file is read. {@link doctor} is the exception: it
 *   reports an unresolvable format as a failed `format-adapter` check instead, since reporting that
 *   is the command's job.
 * - `UNKNOWN_LOCALE`: a requested locale is not among the configured target locales. Thrown through
 *   the shared locale selection by {@link translate}, {@link watch}, {@link check}, {@link diff},
 *   {@link keyIntegrity}, {@link lockState}, {@link localeValues}, {@link exportWorkbook},
 *   {@link exportTmx}, {@link importTmx}, {@link keyValue}, {@link editEntry},
 *   {@link retranslateEntry}, {@link approveEntry}, {@link rejectEntry}, {@link approveLocale},
 *   {@link reviewQueue}, {@link keyContext}, {@link localeIntegrity}, {@link localeValuesPage},
 *   {@link provenanceReport}, {@link provenanceReportPage}, {@link editConfiguredGlossaryTerm}, and
 *   {@link assertTargetLocale}. {@link translate} throws it before anything is read or spent, and {@link watch} once at startup, before any watching begins.
 * - `UNKNOWN_KEY`: the requested key is not present in the source resource. Thrown by
 *   {@link keyValue}, {@link keyContext}, {@link keyIntegrity}, {@link editEntry},
 *   {@link retranslateEntry}, {@link approveEntry}, and {@link rejectEntry}.
 * - `KEY_PROTECTED`: {@link retranslateEntry} refused to replace a value a person wrote, imported,
 *   or changed outside verbatra, because neither its `includeHuman` input nor the config's
 *   `humanEdits: "overwrite"` allowed it.
 * - `KEY_PINNED`: the key matches the config's `pinnedKeys`, so a machine write was refused. Thrown
 *   by {@link retranslateEntry}, and by {@link editEntry} for an `agent` actor.
 * - `PROVIDER_CONSTRUCTION_FAILED`: the provider factory threw. Wraps the provider's own error,
 *   including a missing `*_API_KEY` environment variable, as the `cause`, with its message redacted
 *   into this one. The `cause` itself is the original error, not redacted: the built-in factories
 *   throw errors that carry no secret, and an error thrown by a caller-supplied `createProvider` is
 *   returned exactly as it was thrown. Thrown by a non-dry-run {@link translate}, by
 *   {@link retranslateEntry}, and by {@link watch} at startup.
 * - `MACHINE_TRANSLATION_DISABLED`: the config sets `provider: { id: "none" }`, so machine
 *   translation is disabled by policy and a provider-spending action was refused before any
 *   provider was constructed or any API key read. Thrown by {@link retranslateEntry} and by
 *   {@link assertMachineTranslationEnabled}. {@link translate} and {@link watch} do not throw it:
 *   in human-only mode they fill from the translation memory alone and report every other key as
 *   `unfilled` on its {@link LocaleSummary}.
 * - `NETWORK_POLICY_VIOLATION`: the effective network policy, from the config's `network` block and
 *   the `VERBATRA_NETWORK_POLICY` environment variable, does not permit the provider's endpoint or
 *   the proxy it would use. Thrown by a non-dry-run {@link translate}, by {@link watch} at startup,
 *   and by {@link retranslateEntry}, before the provider is constructed, any API key is read, or
 *   any request is sent. A request that is refused later, for instance because a host name
 *   resolved to a public address or a response redirected to a refused host, is a provider failure
 *   with the same code, recorded on the {@link LocaleSummary} rather than thrown.
 * - `SOURCE_UNREADABLE`: the source locale file is absent. Thrown by every entry point that reads
 *   the source, including {@link importWorkbook}, and by {@link watch} at startup.
 *   {@link importWorkbook} and {@link importTmx} additionally throw it when the handoff or TMX file
 *   itself is missing.
 * - `SOURCE_INVALID`: the source locale file, or an interchange file, could not be parsed. Wraps
 *   the adapter or reader error as the `cause`. A file refused for exceeding its size limit carries
 *   no `cause`, and neither does the case where {@link pseudolocalize}, for a format whose writer
 *   only patches an existing document, could not copy the source file to seed the output.
 * - `LOCK_FILE_INVALID`: the lock-file exists but is corrupt, oversized, or at an unsupported
 *   version. Thrown wherever the lock-file is read or updated: {@link translate}, {@link check},
 *   {@link diff}, {@link keyIntegrity}, {@link lockState}, {@link loadLockFile},
 *   {@link exportWorkbook}, {@link importWorkbook}, {@link editEntry}, {@link retranslateEntry},
 *   {@link approveEntry}, {@link rejectEntry}, {@link approveLocale}, {@link reviewQueue},
 *   {@link provenanceReport}, and {@link provenanceReportPage}.
 * - `PROVENANCE_FILE_INVALID`: the provenance file (`verbatra.provenance.json`) exists but is
 *   corrupt, oversized, or structurally wrong. A file from a newer verbatra is not this error: it is
 *   left untouched, {@link translate}, {@link watch}, and {@link importWorkbook} report it as the
 *   notice `PROVENANCE_VERSION_UNRECOGNIZED`, and a single-key edit records nothing. Thrown
 *   wherever the provenance file is written, checked before anything else is: {@link translate},
 *   {@link importWorkbook}, {@link editEntry}, {@link retranslateEntry}, {@link approveEntry},
 *   {@link rejectEntry}, and {@link approveLocale}, and by {@link loadProvenance}. A {@link watch}
 *   run reports it as a failed run rather than throwing it. The reports ({@link check}, {@link diff}, {@link lockState},
 *   {@link keyValue}, {@link localeValues}) never throw it; they leave their provenance fields out.
 * - `PROVENANCE_FILE_UNWRITABLE`: a review decision could not be recorded, because the provenance
 *   file was written by a newer verbatra or recording the decision would grow it past the size
 *   verbatra reads back. Thrown by {@link approveEntry}, {@link rejectEntry}, and
 *   {@link approveLocale} before anything is
 *   written, since a decision that is not saved must not be reported as made.
 * - `REVIEW_VALUE_CHANGED`: the target value is no longer the one the reviewer saw, because the
 *   key has no translation in the target locale or its translation differs from the expected
 *   value. Thrown by {@link approveEntry} and {@link rejectEntry}; reload the value and review it
 *   again.
 * - `REVIEW_SOURCE_CHANGED`: the source text changed since the key's translation was written, or
 *   the lock-file has no entry for the key in that locale, so there is no recorded source text to
 *   compare and the value cannot be approved as it stands. Thrown by {@link approveEntry}; edit or
 *   retranslate the key first.
 * - `REVIEW_REJECT_UNSUPPORTED`: the configured format keeps a key's translation in the file when
 *   verbatra writes the file without it, so {@link rejectEntry} cannot remove the value. XLIFF,
 *   where a unit without a target reads as its source text, is such a format. It is also thrown
 *   when the locale file is too large to keep a copy to restore. The locale file is left as it
 *   was, and nothing else is written.
 * - `REVIEW_RESTORE_FAILED`: {@link rejectEntry} failed after it changed the locale file or the
 *   provenance file, and putting a changed file back failed as well. Only a file that differs from
 *   its copy taken before the rejection is restored or named. The message names the original
 *   failure, which is also the error's `cause`, and the files that may no longer match the
 *   lock-file; restore them from version control. A failure that changed no file is thrown as is.
 * - `REVIEWER_INVALID`: the reviewer name is empty, longer than 64 characters, or contains a
 *   control character. Thrown by {@link approveEntry}, {@link rejectEntry}, {@link approveLocale},
 *   and {@link importWorkbook} before anything is read.
 * - `LOCK_CONTENDED`: a write lock could not be acquired before its timeout elapsed, because
 *   another process holds it, or a lock file was left behind by a process on another machine or
 *   by an older version (a same-machine holder that is gone is reclaimed automatically), or
 *   because such an abandoned lock could not be deleted, with the file-system error as its
 *   `cause`. A lock file too large to be a lock cannot be read, so it fails at once rather than
 *   after the timeout. It is also thrown when a lock the operation holds was taken over by another
 *   process: each lock records a random ownership token, and the holder checks it before every
 *   write the lock protects, so the operation stops without writing once the token is gone. A
 *   lock file found replaced or missing on release, after an operation that succeeded, is reported
 *   the same way, since another process may have changed the same files since; when the operation
 *   itself failed, its own error is thrown instead. The check and the write are two steps, so a
 *   holder paused between them for longer than the heartbeat staleness threshold (30 seconds by
 *   default) can still write once after another process took the lock over. The message names the
 *   lock file's path. Thrown by
 *   {@link editEntry}, {@link retranslateEntry}, {@link approveEntry}, {@link rejectEntry}, and
 *   {@link approveLocale}, which act on one locale, and by {@link updateGlossaryTerm}, which takes the project's glossary
 *   lock, and {@link setKeyLengthLimit}, which takes the project's limits lock. {@link translate} and {@link importWorkbook} do not throw it: they record it on the
 *   contended locale's {@link LocaleSummary} and carry on with the other locales. For
 *   {@link translate}, {@link watch}, and {@link importWorkbook}, `lockAcquireTimeoutMs` bounds
 *   only the locale write lock taken before any provider call or file write, so a locale that fails
 *   with it after that timeout has called no provider and written no file. The lock-file guard
 *   taken to record a written file is not bounded by it and always allows the ten-minute default.
 * - `GLOSSARY_NOT_FILE_BACKED`: the loaded config's glossary is written inline or absent, so there
 *   is no glossary file to read or rewrite. Thrown by {@link readGlossaryFile} and
 *   {@link updateGlossaryTerm}, which work on a file-backed glossary alone and never rewrite the
 *   config module itself.
 * - `GLOSSARY_UNWRITABLE`: the glossary file could not be written, because it or its directory is
 *   read-only, has been removed, or the disk is out of space, or the project's glossary write lock
 *   could not be created, for instance in a read-only project. The file-system error is the
 *   `cause`. Thrown by {@link updateGlossaryTerm}.
 * - `LENGTH_LIMIT_INVALID`: {@link setKeyLengthLimit} refused its input: the `maxLength` is not a
 *   whole number from 1 to `Number.MAX_SAFE_INTEGER` (or `null`), the key is empty or longer than
 *   1024 characters, the limit is a number and the config's own `maxLength` already sets the key,
 *   so the limits file cannot override it, or the write would take the file past 10,000 entries or
 *   1 MiB. Nothing is written.
 * - `LIMITS_FILE_UNUSABLE`: `verbatra.limits.json` cannot be used: it is not a
 *   regular file, is over 1 MiB, is not UTF-8 or JSON, has another shape or a newer version, or holds more than 10,000
 *   entries. A file that cannot be used is never overwritten. Thrown by
 *   {@link setKeyLengthLimit}. A run that meets such a file does not throw: it returns a
 *   `LIMITS_FILE_IGNORED` notice.
 * - `LIMITS_FILE_UNWRITABLE`: the limits file exists but the process may not read it, or it or the
 *   project's limits write lock could not be written, for instance in a read-only project, or the
 *   lock could not be released after the limit was saved, which the message says. A write failure
 *   carries the file-system error as its `cause`; a refused read does not. Thrown by
 *   {@link setKeyLengthLimit}.
 * - `LOCALE_LAYOUT_INVALID`: the configured `files.pattern` and `files.localeStyle` cannot be
 *   combined, or the style has no valid path spelling for a configured locale. Thrown by
 *   {@link createLocalePathResolver}, and so by every entry point that maps a locale to a path,
 *   before any file is read and before any provider call. {@link doctor} is the exception: it
 *   reports the resolver's failure as a failed `source-file` check instead.
 * - `LOCALE_PATH_COLLISION`: two configured locales resolve to the same absolute path, which would
 *   make the path-to-locale direction ambiguous and let two locale workers race on one file. Thrown
 *   at the same point as `LOCALE_LAYOUT_INVALID`.
 * - `SOURCE_KEY_CONFLICT`: the same source key, or the forms of one plural family, appear in more
 *   than one source file of a config that lists several `files.pattern` entries. The message names
 *   the key and both files. Raised before any file is written and before any provider call.
 * - `CONCURRENCY_INVALID`: the `concurrency` input is not an integer of at least 1. Thrown by
 *   {@link translate} before any locale runs, and by {@link watch} once at startup, before any
 *   watching begins, since the value is fixed for the session rather than re-read per run.
 * - `CONCURRENCY_BUDGET_CONFLICT`: a live run requested a `concurrency` above 1 while a token
 *   budget applies, whether configured or passed as the run's own `maxTokens`. The ceiling itself
 *   would still hold, but which locale loses its remaining work would depend on the order the
 *   locales interleave, so the same project would not produce the same run twice. A dry run is
 *   exempt, since it never consults the budget.
 * - `MAX_TOKENS_INVALID`: the per-run `maxTokens` input is not a whole number of at least 1. Thrown
 *   by {@link translate} before anything is read, written, or spent.
 * - `LOCK_TIMEOUT_INVALID`: the `lockAcquireTimeoutMs` input is not a whole number of
 *   milliseconds of at least 0. Thrown by {@link translate}, {@link importWorkbook},
 *   {@link retranslateEntry}, {@link retranslateEntries}, {@link editEntry}, {@link approveEntry},
 *   {@link rejectEntry}, {@link approveEntries}, {@link rejectEntries}, {@link approveLocale},
 *   {@link applyValueReplace}, {@link updateGlossaryTerm}, {@link editConfiguredGlossaryTerm}, and
 *   {@link setKeyLengthLimit} before anything is read or locked, and by {@link watch} once at
 *   startup, before any watching begins.
 * - `PAGE_CURSOR_INVALID`: the `cursor` passed to {@link localeValuesPage} or
 *   {@link provenanceReportPage} is malformed, longer than {@link PAGE_CURSOR_MAX_LENGTH}, was made
 *   under other filters, or points at a key that is no longer where it was, because the files
 *   changed between pages. Call again without a cursor.
 * - `PAGE_LIMIT_INVALID`: the `limit` passed to {@link localeValuesPage} or
 *   {@link provenanceReportPage} is not a whole number from 1 to {@link PAGE_LIMIT_CAP}.
 * - `FIND_TEXT_INVALID`: the `find` text passed to {@link previewValueReplace} or
 *   {@link applyValueReplace} is empty or longer than 20,000 characters, or that `find` or the
 *   `replace` text holds an unpaired surrogate. Thrown before anything is read.
 * - `TARGET_UNWRITABLE`: a target locale file could not be written, because its directory is not
 *   writable, does not exist, is read-only, or is out of space. The message names the target file
 *   relative to `cwd` and the underlying file-system code, never the internal temporary file the
 *   atomic write uses. Thrown by {@link editEntry}, {@link retranslateEntry}, and
 *   {@link rejectEntry}, which act on one locale, and by {@link pseudolocalize} for the pseudolocale file. {@link translate} and {@link importWorkbook} do not throw it: they record it on that
 *   locale's {@link LocaleSummary} and carry on with the other locales.
 * - `PSEUDO_OUTPUT_CONFLICT`: {@link pseudolocalize} was asked to generate a pseudolocale that
 *   names a configured locale, or to write one onto a configured locale file or outside the
 *   project root, checked again after symbolic links are resolved through a file-system port
 *   that implements `realpath`. Refused before anything is read or written, so a generated
 *   pseudolocale can never overwrite a real translation, stand in for one, or leave the project.
 * - `SOURCE_UNWRITABLE`: the source locale file could not be written. Thrown by {@link extract}
 *   alone, since it is the only entry point that writes the source locale. The `xliff` and
 *   `apple-xcstrings` formats reach it when no catalog exists yet, because neither is created from
 *   nothing.
 * - `EXTRACT_NOT_CONFIGURED`: {@link extract} was called with a config that carries no `extract`
 *   block, so there is no framework to look for and no source root to walk.
 * - `EXTRACT_FS_UNSUPPORTED`: {@link extract} was given a `deps.fs` that implements no
 *   `readDirectory`, so no source file can be discovered. The member is optional on {@link SdkFs}
 *   precisely so an implementation written before extraction existed keeps compiling; this is the
 *   error it gets if it is then handed to {@link extract}.
 * - `EXTRACT_MULTI_PATTERN_UNSUPPORTED`: {@link extract} was asked to write the source catalog of a
 *   config that lists several `files.pattern` entries, where a new key found in code has no owning
 *   file. Thrown before any source root is read. A dry run is accepted and reads every file.
 * - `TYPES_OUTPUT_CONFLICT`: {@link generateTypes} refused its output path. Before anything is
 *   read or written, it refuses a path that names no file, is absolute, climbs out of the working
 *   directory, or does not end in `.ts`, `.mts` or `.cts`, and one naming a configured locale
 *   file, the lock file, the provenance file, the translation-memory cache, a file verbatra
 *   searches for its configuration, the configuration file the run loaded, or the glossary file the config names,
 *   compared case-insensitively and, through a file-system port that implements `realpath`, again
 *   after symbolic links are resolved. A generating run, never a `check` run, also refuses to
 *   replace an existing file there that does not begin with the header line verbatra writes, and
 *   leaves that file untouched.
 * - `TYPES_UNWRITABLE`: the declaration file {@link generateTypes} produces could not be written,
 *   because its directory is not writable, does not exist, or the disk is out of space. The
 *   message names the file relative to `cwd` and the underlying file-system code.
 * - `TMX_OUTPUT_CONFLICT`: {@link exportTmx} refused its output path. Before the memory is read
 *   or anything is written, it refuses a path that names no file or resolves outside the project
 *   root or to the project root itself, and one naming a configured locale file, the
 *   lock file, the provenance file, the translation-memory cache, a file verbatra searches for its
 *   configuration, the configuration file the run loaded, or the glossary file the config names,
 *   compared case-insensitively and, through a file-system port that implements `realpath`, again
 *   after symbolic links are resolved.
 * - `TMX_UNWRITABLE`: the TMX file {@link exportTmx} produces could not be written, because its
 *   directory is not writable, a directory already sits at that path, or the disk is out of space.
 *   The message names the file relative to `cwd` and the underlying file-system code.
 * - `MEMORY_UNWRITABLE`: the translation-memory cache file ({@link CACHE_FILE_NAME}) could not be
 *   written, because its directory is not writable, a directory already sits at that path, or the
 *   disk is out of space. Thrown by {@link importTmx} on a live run, after the TMX file has been
 *   read and checked. The message names the file relative to `cwd` and the underlying file-system
 *   code.
 * - `EXPORT_OUTPUT_CONFLICT`: {@link exportWorkbook} refused its output path. Before anything is
 *   read or written, it refuses a path that resolves outside the project root, and one that,
 *   or a file the export would write into it, names a configured locale file, the lock file, the
 *   provenance file, the translation-memory cache, a file verbatra searches for its configuration,
 *   the configuration file the run loaded, or the glossary file the config names, compared
 *   case-insensitively and, through a file-system port that implements `realpath`, again after
 *   symbolic links are resolved. An `xlsx` path is also refused when it names no file or names the
 *   project root itself.
 * - `EXPORT_UNWRITABLE`: the handoff {@link exportWorkbook} produces could not be written, because
 *   its directory is not writable, a directory or file already sits in the way, or the disk is out
 *   of space. The message names the file relative to `cwd` and the underlying file-system code, and
 *   the file-system error is the `cause`.
 * - `LOCALE_STATE_NOT_CARRIED_OVER`: thrown by {@link editEntry}, {@link retranslateEntry},
 *   {@link approveEntry}, {@link rejectEntry} and {@link approveLocale}, which then write nothing, and otherwise recorded
 *   on the failed {@link LocaleSummary} of a locale {@link translate}, {@link watch} or
 *   {@link importWorkbook} did not run because the
 *   state recorded under a respelled code of it, such as `pt_BR` for `pt-BR`, could not be moved
 *   to it in the lock file or the provenance file: another process held the lock-file guard past
 *   `lockAcquireTimeoutMs`, the guard could not be read or created, or a file could not be
 *   written. Running the locale anyway would record
 *   its results under the new code and leave the protection and rejection records under the old
 *   one unapplied, so the next run tries the move again. A dry run records it when another process
 *   holds the lock-file guard at the time.
 * - `LOCALE_UNSUPPORTED_BY_PROVIDER`: the configured machine-translation provider does not support
 *   the source locale or a selected target locale, according to the language table verbatra ships
 *   for it (see {@link LocaleSupport}). Thrown by {@link translate}, on a dry run and an estimate
 *   too, by {@link watch} at startup, and by {@link retranslateEntry}, before any provider is
 *   constructed, any API key is read, or anything is spent, so no locale of the run is started. The
 *   message names every unsupported locale and the code it would be sent as. An LLM provider never
 *   raises it, and a locale mapped explicitly in `provider.options.localeMap` is trusted instead.
 * - `NOT_A_LOCALE_FILE`: {@link checkFile} was given a path that is not the file of any configured
 *   locale under the config's `files.pattern` and `files.localeStyle`, or no file exists at it.
 *   Thrown before any locale file is read.
 * - `SENSITIVE_CONTENT_WITHHELD`: {@link retranslateEntry} did not send the key, or dropped its
 *   answer, because `sensitiveData.mode` is `block` or `redact` and the key holds content a
 *   detector or pattern matched that could not be sent or did not come back intact. The message
 *   names the key and locale, never the matched text, except where it is part of the key name.
 *   {@link translate} and {@link watch} do not
 *   throw it: they list such keys in {@link LocaleSummary.sensitiveWithheld}.
 * - `RUN_CANCELLED`: the `signal` passed to the call aborted. {@link retranslateEntry} throws it
 *   when the abort arrives before the provider has answered, so nothing is written. {@link translate}
 *   does not throw it: it records it on each locale the cancellation kept from starting, a locale
 *   whose write-lock wait it stopped included, and sets {@link RunSummary.cancelled}. An entry
 *   point that takes a write lock also throws it when {@link releaseHeldLocks} is running as it goes
 *   to take the lock.
 * - `LOCALE_FAILED`: never thrown. It is the fallback code recorded on a failed
 *   {@link LocaleSummary} when a per-locale failure carries no code of its own.
 */
export type SdkErrorCode =
  | "CONFIG_NOT_FOUND"
  | "CONFIG_INVALID"
  | "UNKNOWN_FORMAT"
  | "UNKNOWN_LOCALE"
  | "UNKNOWN_KEY"
  | "KEY_PROTECTED"
  | "KEY_PINNED"
  | "PROVIDER_CONSTRUCTION_FAILED"
  | "MACHINE_TRANSLATION_DISABLED"
  | "NETWORK_POLICY_VIOLATION"
  | "SOURCE_UNREADABLE"
  | "SOURCE_INVALID"
  | "LOCK_FILE_INVALID"
  | "PROVENANCE_FILE_INVALID"
  | "PROVENANCE_FILE_UNWRITABLE"
  | "REVIEW_VALUE_CHANGED"
  | "REVIEW_SOURCE_CHANGED"
  | "REVIEW_REJECT_UNSUPPORTED"
  | "REVIEW_RESTORE_FAILED"
  | "REVIEWER_INVALID"
  | "LOCK_CONTENDED"
  | "GLOSSARY_NOT_FILE_BACKED"
  | "GLOSSARY_UNWRITABLE"
  | "LENGTH_LIMIT_INVALID"
  | "LIMITS_FILE_UNUSABLE"
  | "LIMITS_FILE_UNWRITABLE"
  | "LOCALE_LAYOUT_INVALID"
  | "LOCALE_PATH_COLLISION"
  | "SOURCE_KEY_CONFLICT"
  | "CONCURRENCY_INVALID"
  | "CONCURRENCY_BUDGET_CONFLICT"
  | "MAX_TOKENS_INVALID"
  | "LOCK_TIMEOUT_INVALID"
  | "PAGE_CURSOR_INVALID"
  | "PAGE_LIMIT_INVALID"
  | "FIND_TEXT_INVALID"
  | "TARGET_UNWRITABLE"
  | "PSEUDO_OUTPUT_CONFLICT"
  | "SOURCE_UNWRITABLE"
  | "EXTRACT_NOT_CONFIGURED"
  | "EXTRACT_FS_UNSUPPORTED"
  | "EXTRACT_MULTI_PATTERN_UNSUPPORTED"
  | "TYPES_OUTPUT_CONFLICT"
  | "TYPES_UNWRITABLE"
  | "TMX_OUTPUT_CONFLICT"
  | "TMX_UNWRITABLE"
  | "MEMORY_UNWRITABLE"
  | "EXPORT_OUTPUT_CONFLICT"
  | "EXPORT_UNWRITABLE"
  | "LOCALE_STATE_NOT_CARRIED_OVER"
  | "LOCALE_UNSUPPORTED_BY_PROVIDER"
  | "NOT_A_LOCALE_FILE"
  | "SENSITIVE_CONTENT_WITHHELD"
  | "RUN_CANCELLED"
  | "LOCALE_FAILED";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stringCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

export function causeCodeOf(error: unknown): string | undefined {
  return error instanceof Error ? stringCode(error.cause) : undefined;
}

export function describeError(
  error: unknown,
  fallbackCode: string,
): { code: string; message: string } {
  return { code: stringCode(error) ?? fallbackCode, message: errorMessage(error) };
}

/**
 * The single structured error the SDK throws. Every whole-run failure surfaces as an `SdkError`
 * carrying a stable {@link SdkErrorCode}, except the few a flow's `@throws` names otherwise (a
 * provider's `ProviderError`, a `BatchInterruptedError`, a malformed target file's `AdapterError`,
 * or a watcher factory's own error); per-locale failures, provider notices, and integrity
 * findings are reported as data on the {@link RunSummary} instead of being thrown.
 *
 * An `SdkError` never carries a secret in its message.
 */
export class SdkError extends Error {
  /** The stable {@link SdkErrorCode} for this failure. Branch on this, not on the message. */
  readonly code: SdkErrorCode;

  /**
   * @param code - The stable failure code.
   * @param message - A human-readable description of the failure. Never contains a secret.
   * @param options - `cause` carries the error this one wraps, such as the interchange reader's
   * error for a `SOURCE_INVALID` TMX file. Read that file's line, column and unit with
   * `tmxErrorLocation` rather than from the cause directly. Only `SOURCE_INVALID`,
   * `PROVIDER_CONSTRUCTION_FAILED`, `EXPORT_UNWRITABLE`, `GLOSSARY_UNWRITABLE`,
   * `LIMITS_FILE_UNWRITABLE`, `REVIEW_RESTORE_FAILED`, `SOURCE_UNWRITABLE` and `LOCK_CONTENDED` carry one, and `CONFIG_INVALID` only when the
   * config file failed to load with a coded error, such as an import that does not resolve. A
   * config parse or schema error and `CONFIG_NOT_FOUND` carry none, because a config parser's error
   * can quote the file's content.
   */
  constructor(code: SdkErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "SdkError";
    this.code = code;
  }
}

export class GlossaryNotConfiguredError extends SdkError {
  constructor() {
    super(
      "GLOSSARY_NOT_FILE_BACKED",
      "The glossary is not configured, so there is no glossary file to work with. Point the config's glossary at a JSON file first.",
    );
  }
}

export type InputFileKind = "handoff" | "tmx";

export type InputFileErrorCode = Extract<SdkErrorCode, "SOURCE_UNREADABLE" | "SOURCE_INVALID">;

export class InputFileError extends SdkError {
  declare readonly code: InputFileErrorCode;
  readonly input: InputFileKind;

  constructor(
    input: InputFileKind,
    code: InputFileErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(code, message, options);
    this.input = input;
  }
}
