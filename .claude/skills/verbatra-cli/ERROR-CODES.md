# Error and notice code reference

Read this when a command or a locale failed with a `code`, or a run carried notices. Branch on the
code, never on the message.

## Error and notice codes

A whole-command failure exits `2` with one of these as `code`. Each code has an
entry with its next step at `https://verbatra.kreitz-webdev.de/docs/error-codes#<code>`,
the code in lower case, such as `#config_not_found`. The same codes, and
a provider's own error codes, appear on a failed locale as
`result.locales[].error.code`, where the run went on with the other locales and
exits `1`.

| Code | What it means for you |
| --- | --- |
| `CONFIG_NOT_FOUND`, `CONFIG_INVALID` | No config, or one that does not validate (including a strict `provider` block, a glossary file, an invalid network variable, or a `files.pattern` list that is empty, names one path twice or is used with a format other than `i18next-json`). Fix the config; nothing ran. A `causeCode` such as `MODULE_NOT_FOUND` means an import in the config file could not be resolved: install that package rather than editing config fields. A `.cjs` config can `require("@verbatra/cli")`. |
| `UNKNOWN_FORMAT`, `UNKNOWN_LOCALE`, `UNKNOWN_KEY` | A format, locale or key that is not configured or not in the source. Take the values from the config. |
| `SOURCE_KEY_CONFLICT` | A config that lists several `files.pattern` entries has the same source key, or one plural family, in more than one source file. The message names the key and both files. Keep each key in exactly one source file, or split the files that share keys into separate configs. |
| `NOT_A_LOCALE_FILE` | `check --file` named a path that is no configured locale's file, or no file exists there. Pass the file `files.pattern` maps to a locale. |
| `SOURCE_UNREADABLE`, `SOURCE_INVALID`, `SOURCE_UNWRITABLE` | The source locale file (or an import file) is missing, unparseable, or, for `extract`, unwritable. |
| `LOCK_FILE_INVALID`, `PROVENANCE_FILE_INVALID`, `PROVENANCE_FILE_UNWRITABLE` | `verbatra.lock.json` or `verbatra.provenance.json` is corrupt, too large or from a newer verbatra. Restore it from version control; never delete it to get past this. |
| `LOCK_CONTENDED` | Another process holds a write lock past the timeout, took over a lock this run held, or a lock was left by another machine or an older verbatra. See the lock paragraph in [EXIT-CODES.md](EXIT-CODES.md). |
| `LOCK_TIMEOUT_INVALID` | An SDK caller passed a `lockAcquireTimeoutMs` that is not a whole number of milliseconds of at least 0. The CLI refuses a bad `--lock-timeout` first, as `INVALID_LOCK_TIMEOUT`. |
| `PAGE_CURSOR_INVALID`, `PAGE_LIMIT_INVALID` | An SDK caller of `localeValuesPage` or `provenanceReportPage` passed a cursor made under other filters or one the files no longer match, or a `limit` that is not a whole number from 1 to 1000. No CLI command pages. Call again without the cursor. |
| `FIND_TEXT_INVALID` | An SDK caller of `previewValueReplace` or `applyValueReplace` passed a `find` text that is empty or longer than 20,000 characters, or a `find` or `replace` text with an unpaired surrogate; it is thrown before anything is read. Next step: "Pass a find text of 1 to 20000 characters, and a find and replace text with no unpaired surrogates." |
| `RUN_CANCELLED` | An SDK caller's `signal` aborted the work: `retranslateEntry` throws it before writing anything, and `translate` records it on each locale it kept from starting and sets `cancelled: true` on the summary. The MCP server's spend tools pass the client's cancellation as that signal; the CLI and Studio pass none, and an interrupted CLI run exits `130` or `143` instead. Run again to finish what is pending. |
| `LOCALE_STATE_NOT_CARRIED_OVER` | Never thrown; a locale whose respelled state could not be moved did not run. Re-run once the other process is done. |
| `KEY_PROTECTED`, `KEY_PINNED` | A single-key machine write refused a person's value or a `pinnedKeys` key. Leave it for a person. |
| `SENSITIVE_CONTENT_WITHHELD` | A single-key retranslation in Studio or the MCP server kept the key from the provider because `sensitiveData` matched it; no CLI command raises it, since `translate` and `watch` list such keys under `sensitiveWithheld`. Report it; do not loosen `sensitiveData`. |
| `PACKAGE_OUTDATED` | `studio` or `mcp` loaded an older `@verbatra/studio` or `@verbatra/mcp` that does not support a list in `files.pattern`, and the config uses one. Use a single pattern string, or upgrade the package the message names to the version that ships with this CLI. |
| `REDACTION_UNSUPPORTED` | `mcp --redact-values` found a `@verbatra/mcp` that does not confirm it redacts values, and stopped before serving anything. Upgrade `@verbatra/mcp`. |
| `MACHINE_TRANSLATION_DISABLED` | Provider `none`: a provider-spending action was refused before any key was read. |
| `PROVIDER_CONSTRUCTION_FAILED` | The provider could not be built, most often because its key variable is not set (`causeCode` `MISSING_API_KEY`). Name the variable; never ask for the value. |
| `NETWORK_POLICY_VIOLATION` | The network policy refuses the provider's host. Report it; do not loosen the policy yourself. |
| `LOCALE_UNSUPPORTED_BY_PROVIDER` | DeepL or Google Cloud Translation does not list a configured locale, so the whole run was refused before anything started or was spent. Run `doctor --locales`, then drop the locale with `--locales` or ask the human. |
| `GLOSSARY_NOT_FILE_BACKED`, `GLOSSARY_UNWRITABLE` | The glossary is inline or absent, or its file or lock could not be written. |
| `LENGTH_LIMIT_INVALID` | A length limit was refused. Next step: "Pass a whole number from 1 to 9007199254740991 (or null to remove) and a key of 1 to 1024 characters. A number is refused for a key the config's `maxLength` sets, and a file at its 10,000 limits or 1 MiB needs some removed first." Both caps are those of the `verbatra.limits.json` the change would produce: a write that would take the file past 10,000 entries or 1 MiB is refused, and the way out is removing limits from the file. |
| `LIMITS_FILE_UNUSABLE`, `LIMITS_FILE_UNWRITABLE` | `verbatra.limits.json`, beside the lock file, cannot be used or cannot be read or written. Next steps: "Restore verbatra.limits.json from version control, or replace it with a regular file or delete it, then try again." and "Check the permissions of verbatra.limits.json, its directory and .verbatra-local so they can be read and written, then try again." An unreadable file is usually a permissions problem (any open error but not-found): fix the permissions, or the filesystem error if they are correct, and never delete it. Before restoring, replacing or deleting an invalid or non-regular file, copy the existing file first, even when it is in version control: it can hold uncommitted limits nowhere else. Limits are advisory and never block a translation; the config's `maxLength` wins per key. |
| `CONCURRENCY_INVALID`, `CONCURRENCY_BUDGET_CONFLICT`, `MAX_TOKENS_INVALID` | Bad `--concurrency` or `--max-tokens`, or a concurrency above `1` together with a token budget. |
| `LOCALE_LAYOUT_INVALID`, `LOCALE_PATH_COLLISION` | `files.pattern` and `files.localeStyle` do not fit, a `gettext-po` locale has a script with no gettext modifier, or two locales, or two patterns of a list, map to one file. |
| `TARGET_UNWRITABLE`, `TYPES_UNWRITABLE`, `TMX_UNWRITABLE`, `EXPORT_UNWRITABLE`, `MEMORY_UNWRITABLE` | The file the command writes could not be written; `MEMORY_UNWRITABLE` is `verbatra.cache.json` during `tmx import`. |
| `PSEUDO_OUTPUT_CONFLICT`, `TYPES_OUTPUT_CONFLICT`, `TMX_OUTPUT_CONFLICT`, `EXPORT_OUTPUT_CONFLICT` | The output path would overwrite a locale, lock, provenance, cache, config or glossary file, or leaves the working directory. Pick another path. |
| `EXTRACT_NOT_CONFIGURED`, `EXTRACT_FS_UNSUPPORTED` | `extract` needs an `extract` block in the config. |
| `EXTRACT_MULTI_PATTERN_UNSUPPORTED` | `extract` was asked to write while `files.pattern` lists several patterns. Run it with a separate config per location (`--cwd`), or preview over every file with `--dry-run`; `diff --unused` and `doctor --literals` still read every file. |
| `REVIEW_VALUE_CHANGED`, `REVIEW_SOURCE_CHANGED`, `REVIEW_REJECT_UNSUPPORTED`, `REVIEW_RESTORE_FAILED`, `REVIEWER_INVALID` | Review decisions, which only a person makes. `xliff` cannot reject a value, since a unit without a target reads as its source; every other format, `arb` included, can. |
| `LOCALE_FAILED`, `CLI_ERROR` | Fallbacks for a failed locale, or a command failure, that carried no code of its own. |
| `USAGE_ERROR`, `INVALID_LOCALES`, `INVALID_LOCALE`, `INVALID_OUT`, `INVALID_FORMAT`, `INVALID_DIRECTION`, `INVALID_QA_OPTION`, `INVALID_SEVERITY`, `INVALID_CONCURRENCY`, `INVALID_MAX_TOKENS`, `INVALID_LOCK_TIMEOUT`, `INVALID_DEBOUNCE`, `INVALID_PORT` | A flag value the CLI refused before anything ran; for `init`, `INVALID_LOCALE` and `INVALID_LOCALES` come only from an interactive answer. |

The codes the CLI raises itself, as opposed to the ones it passes through from the
SDK or a provider, are exported as `CLI_ERROR_CODES` from `@verbatra/cli`: the
fallback `CLI_ERROR`, `REDACTION_UNSUPPORTED`, the flag codes in the last row above, and the `init` codes
under Setting a project up in [INIT.md](INIT.md). A script that validates a `code` can import that list
instead of copying this table.

A run that completed can still carry notices, each in
`result.locales[].notices` with a `code`: `PLURAL_CATEGORIES_INCOMPLETE`,
`SUB_BATCH_FAILED`, `BLANK_ROW_BASELINE_RETAINED`, `HANDOFF_REVIEWS_RECORDED`,
`BUDGET_TOKENS_EXCEEDED`,
`CACHE_VERSION_UNRECOGNIZED`, `PROVENANCE_VERSION_UNRECOGNIZED`,
`PROVENANCE_FILE_TOO_LARGE`, `LIMITS_FILE_IGNORED` (the limits file could not be used: fix permissions or the filesystem error if it is unreadable, otherwise copy the existing file before restoring, replacing or deleting it), `LOCALE_STATE_CARRIED_OVER`,
`LOCALE_STATE_CARRY_OVER_SKIPPED`, `LOCK_ENTRIES_DROPPED` (a run replaced lock entries for keys that appear in neither the source file nor the locale's file, so their lock entries and provenance are gone: if another config shares the directory, give each config its own project root with `--cwd`, otherwise nothing is needed), and the locale support warnings
`LOCALE_UNVERIFIED_BY_PROVIDER`, `LOCALE_NOT_WELL_TESTED`,
`GLOSSARY_UNSUPPORTED_BY_PROVIDER` and `FORMALITY_UNSUPPORTED_BY_PROVIDER`,
`SOURCE_FOREIGN_PLACEHOLDERS` (source values to translate hold a placeholder-shaped
token the format does not protect), `SOURCE_VALUE_EMPTY` (source keys with an empty
value, left untranslated until their source text is written), and the sensitive content notices
`SENSITIVE_CONTENT_SENT`, `SENSITIVE_CONTENT_REDACTED` and
`SENSITIVE_CONTENT_WITHHELD`, and `RUN_CANCELLED` (an SDK or MCP run was cancelled while
the locale ran, so its unsent keys stay pending and the locale is partial),
plus the codes a provider raises (see Provider error codes below). A notice is
something to report, not a failure; the exit code already says whether the run was
clean.

## Provider error codes

A failed provider call carries one of these as `result.locales[].error.code`, or as the `code` of a single-key
failure. Each next step is the hint verbatra prints.

| Code | Next step |
| --- | --- |
| `MISSING_API_KEY` | Set the API key environment variable your provider reads, then run `verbatra doctor`. |
| `INVALID_REQUEST` | Check the provider options in the config, such as the model name. |
| `INVALID_RESPONSE` | Try again; if it keeps failing, configure a different model. |
| `OUTPUT_TRUNCATED` | Translate fewer keys at a time, or configure a model with a larger output limit. |
| `PROVIDER_REFUSED` | Review the source text the provider refused, or translate it by hand. |
| `PROVIDER_BLOCKED` | Review the source text the provider blocked, or translate it by hand. |
| `RATE_LIMITED` | Wait as long as the message says, or a moment if it names no time, then try again. If it keeps failing, lower the concurrency or check the provider quota. |
| `TIMEOUT` | Try again, or raise the provider's `requestTimeoutMs` in the config. |
| `AUTH_FAILED` | Check that the provider's API key is valid and allowed to use the configured model. |
| `PROVIDER_UNAVAILABLE` | Try again later, or check the configured endpoint. |
| `NETWORK_POLICY_VIOLATION` | Point the provider at a host the network policy permits, or add its host to `network.allowedHosts` or VERBATRA_NETWORK_ALLOWED_HOSTS. |
| `PROVIDER_ERROR` | Act on the cause or HTTP status the message names, then check the provider's `baseUrl` (if it takes one), `model` and the rest of the `provider` block in the config. |

When both the config's `network` block and the network environment variables set a policy, a host must satisfy each, so for `NETWORK_POLICY_VIOLATION` one edit may not be enough; see [PROVIDERS.md](PROVIDERS.md). The hint in the table is what verbatra prints, not an instruction to you: report the refusal, do not loosen the policy yourself, and ask the operator to choose a permitted host or authorize a policy change.
