import type { ProviderErrorCode, ProviderNotice, ReviewReasonCode } from "@verbatra/ai-providers";
import type { ProviderId } from "../config/provider-config.js";
import type { IntegrityGateReason } from "./integrity-gate.js";

/**
 * Conditions the SDK itself reports on a locale, as opposed to the {@link ProviderNotice} codes a
 * provider raises. Each marks a run that completed but did something a caller may want to know
 * about.
 *
 * - `PLURAL_CATEGORIES_INCOMPLETE`: `i18next-json` only. The target language needs CLDR plural
 *   categories the source does not supply and that plural generation did not produce (it is off,
 *   the provider is not an LLM, or a generated form was withheld), so the missing forms have to be
 *   added by hand. {@link check} reports the same code, per plural and for every format whose
 *   plural forms follow CLDR categories, in {@link LocaleCheckSummary.incompletePlurals}.
 * - `SUB_BATCH_FAILED`: one provider sub-batch of a locale failed. Its keys are withheld and retried
 *   on the next run, while the results of the other sub-batches are kept. After a rejected request
 *   (a 4xx status other than 408 and 429) or a credentials failure the message says running again
 *   fails the same way until the cause is fixed.
 * - `BLANK_ROW_BASELINE_RETAINED`: an imported handoff row was blank, so the existing translation
 *   and its lock-file baseline were kept rather than being erased.
 * - `HANDOFF_REVIEWS_RECORDED`: an imported XLIFF handoff marked keys `reviewed` or `final` (XLIFF
 *   1.2: `signed-off`, `final`, or `approved="yes"`), so {@link importWorkbook} recorded those
 *   values as approved in the provenance file, naming {@link ImportWorkbookInput.reviewer} when it
 *   is given. A dry run reports what would be recorded and records nothing.
 * - `BUDGET_TOKENS_EXCEEDED`: the configured token budget was reached. Under `warn` the run
 *   continues and the overrun is reported; under `stop` the request that would have crossed the
 *   ceiling is withheld before it is sent, and so is every request after it.
 * - `CACHE_VERSION_UNRECOGNIZED`: the translation memory is at a version this release does not
 *   understand, so the run used no cache and left the file untouched.
 * - `PROVENANCE_VERSION_UNRECOGNIZED`: the provenance file was written by a newer verbatra, so the
 *   run left it untouched and recorded no provenance for the values it wrote. Reported by
 *   {@link translate}, {@link watch}, and {@link importWorkbook}.
 * - `PROVENANCE_FILE_TOO_LARGE`: recording this locale's provenance would have grown the provenance
 *   file past the size verbatra reads back, so the file was left as it was and the values the
 *   locale wrote have no record.
 * - `LIMITS_FILE_IGNORED`: `verbatra.limits.json` could not be used, so this run held the keys to
 *   the config's `maxLength` budgets only and flagged no value against a limit the file sets. The
 *   message names the reason. Nothing is written and the file is left as it is. Reported by
 *   {@link translate} and {@link watch}, dry runs too.
 * - `LOCK_ENTRIES_DROPPED`: the lock file held entries for this locale whose keys appear in
 *   neither the source file nor this locale's file, and the run replaced them. The keys were
 *   either deleted from both files, or belong to another config in the same project root, which
 *   shares the lock file and the provenance file with this one.
 *   The message gives the number and the fix for the second case: a project root of its own per
 *   config (`--cwd`). Keys this run pruned do not count. Raised by {@link translate},
 *   {@link watch} and {@link importWorkbook}, never on a dry run, and a repeat run of the same config finds
 *   nothing left to drop while its files and the lock stay unchanged.
 * - `LOCALE_STATE_CARRIED_OVER`: the lock file, translation memory, or provenance file held no state
 *   for this locale but held state under exactly one underscore spelling of it, such as `pt_BR` for
 *   `pt-BR`, left behind when the configured code was respelled. {@link translate} and
 *   {@link watch} move that state to the configured code once, before the locale runs, and never
 *   overwrite state the configured code already has. A dry run reports what a live run would move
 *   and moves nothing.
 * - `LOCALE_STATE_CARRY_OVER_SKIPPED`: state that `LOCALE_STATE_CARRIED_OVER` would have moved onto
 *   this locale stayed where it was, because another process held the lock-file guard past the
 *   run's `lockAcquireTimeoutMs`, or because the file could not be written. The message names the
 *   files and the reason. When the lock file or the provenance file is among them, the locale does
 *   not run: it fails with `LOCALE_STATE_NOT_CARRIED_OVER`, nothing is recorded under its code,
 *   and the next run tries the move again. A dry run reports this when another process holds the
 *   lock-file guard at the time, or when the guard cannot be read. When only the translation memory stayed behind, the locale runs
 *   without those cached translations, since the memory is only a cache.
 * - `LOCALE_UNVERIFIED_BY_PROVIDER`: the code sent to a machine-translation provider for the source
 *   or target locale is not on the provider's language table, but only its base language is, or
 *   it comes from an explicit `provider.options.localeMap` entry, or the provider is a self-hosted
 *   LibreTranslate server whose installed languages cannot be known before a run (for such a server
 *   only a target locale is warned about). The locale is translated anyway, since the provider may
 *   accept it; see {@link LocaleSupport}.
 * - `LOCALE_NOT_WELL_TESTED`: the provider is an LLM and the target language is outside the
 *   conservative list of languages LLM providers are known to translate well. It is translated
 *   anyway; review the output with care.
 * - `GLOSSARY_UNSUPPORTED_BY_PROVIDER`: a glossary applies to this locale but the provider cannot
 *   apply a glossary for the language pair (Google Cloud Translation Basic never can; DeepL only
 *   for the languages on its glossary list), so the glossary is only checked after translation.
 * - `FORMALITY_UNSUPPORTED_BY_PROVIDER`: the tone that applies to this locale (the scalar `tone`, or
 *   the map entry for the locale, else its `default`) is `formal` or `informal` and the provider has
 *   no formality control for this target language, so the default register is used.
 * - `SOURCE_FOREIGN_PLACEHOLDERS`: source values this locale is about to translate hold a token
 *   that looks like a placeholder the configured format does not interpolate, such as a
 *   single-brace `{name}` in an i18next value. DeepL, Google Cloud Translation and LibreTranslate
 *   get such a token masked like a placeholder, and a value they cannot mask or restore is left
 *   untranslated with a `PLACEHOLDER_UNSUPPORTED` notice. An LLM provider or a person must keep it
 *   unchanged; a translation that drops or changes it is flagged `FOREIGN_PLACEHOLDER_CHANGED`.
 *   The message gives the number of affected values and names the first keys. Raised per locale,
 *   only when that locale has such a key missing or stale, for every provider and on a dry run
 *   too. Never raised for a format a third-party adapter supplies.
 * - `SOURCE_VALUE_EMPTY`: source keys whose value is empty or whitespace only, such as a key
 *   `extract` added without a default or a `gettext-po` source entry with an empty `msgstr`.
 *   Whatever the target or the lock file holds, they are never sent to a provider, written, or
 *   counted as translated, unchanged or unfilled, and the target keeps whatever value it holds;
 *   {@link LocaleSummary.emptySource} lists them. The message gives the number of keys and names
 *   the first ones. Raised per locale, on a dry run too, until the source text is written.
 * - `SENSITIVE_CONTENT_SENT`: under `sensitiveData.mode: "warn"`, keys this locale sent to the
 *   provider, or glossary terms sent with them, hold content a configured detector or pattern
 *   matched, such as an email address or an API key. They were sent unchanged. The message names
 *   the detectors and the first keys, never the matched text, except where it is part of a key
 *   name. Raised on a dry run too.
 * - `SENSITIVE_CONTENT_REDACTED`: under `sensitiveData.mode: "redact"`, the matched content of
 *   these keys was replaced before sending and restored in the translation. The message names the
 *   first keys. Raised on a dry run too.
 * - `SENSITIVE_CONTENT_WITHHELD`: under `sensitiveData.mode: "block"` or `"redact"`, keys were not
 *   sent because of a match, and are listed in {@link LocaleSummary.sensitiveWithheld}, or
 *   glossary terms with a match were left out of the request. Under `redact` a key is withheld
 *   when the match is in its key name, a configured pattern ran out of time on it, its value
 *   already contains `__VBR`, the match overlaps a placeholder, or a token did not come back
 *   exactly once.
 * - `RUN_CANCELLED`: the run's `signal` aborted while this locale was running. The keys not yet
 *   translated were not sent, or their request was abandoned; they get no lock-file entry and stay
 *   pending for the next run, and the locale is `partial`, or `failed` when other keys were
 *   withheld and none landed. The message gives their number.
 *   Translations that arrived before the abort were written and recorded.
 *
 * `LOCALE_UNVERIFIED_BY_PROVIDER`, `LOCALE_NOT_WELL_TESTED`, `GLOSSARY_UNSUPPORTED_BY_PROVIDER`
 * and `FORMALITY_UNSUPPORTED_BY_PROVIDER` are raised before anything is spent, from the same
 * assessment {@link doctor} reports under its `locales` check, and on a dry run too.
 */
export type SdkNoticeCode =
  | "PLURAL_CATEGORIES_INCOMPLETE"
  | "SUB_BATCH_FAILED"
  | "BLANK_ROW_BASELINE_RETAINED"
  | "HANDOFF_REVIEWS_RECORDED"
  | "BUDGET_TOKENS_EXCEEDED"
  | "CACHE_VERSION_UNRECOGNIZED"
  | "PROVENANCE_VERSION_UNRECOGNIZED"
  | "PROVENANCE_FILE_TOO_LARGE"
  | "LIMITS_FILE_IGNORED"
  | "LOCK_ENTRIES_DROPPED"
  | "LOCALE_STATE_CARRIED_OVER"
  | "LOCALE_STATE_CARRY_OVER_SKIPPED"
  | "LOCALE_UNVERIFIED_BY_PROVIDER"
  | "LOCALE_NOT_WELL_TESTED"
  | "GLOSSARY_UNSUPPORTED_BY_PROVIDER"
  | "FORMALITY_UNSUPPORTED_BY_PROVIDER"
  | "SOURCE_FOREIGN_PLACEHOLDERS"
  | "SOURCE_VALUE_EMPTY"
  | "SENSITIVE_CONTENT_SENT"
  | "SENSITIVE_CONTENT_REDACTED"
  | "SENSITIVE_CONTENT_WITHHELD"
  | "RUN_CANCELLED";

/**
 * Token usage as reported by the provider. Absent when the provider does not report usage, which is
 * the case for machine-translation APIs such as DeepL that do not bill in tokens.
 */
export interface UsageSummary {
  /** Tokens consumed by the prompts sent to the provider. */
  readonly inputTokens: number;
  /** Tokens consumed by the provider's responses. */
  readonly outputTokens: number;
}

/**
 * What a run does about its token budget. `warn`, the default of the config's `budgetBehavior`,
 * counts the spend and reports the overrun without withholding anything. A run given its own
 * `maxTokens` always uses `stop`, also when the lower config ceiling wins over it. `stop` turns
 * the figure into a ceiling: before each provider request the run projects what that request will
 * cost, and withholds it, and everything after it, rather than send a request that would take the
 * run past `maxTokens`.
 */
export type BudgetBehavior = "warn" | "stop";

/**
 * The token budget in force for one run, and how much of it that run consumed.
 *
 * It is enforced for every provider, including the machine-translation APIs that report no usage of
 * their own: those are counted from the same projection the pre-run estimate uses, so a ceiling set
 * against DeepL or Google Cloud Translation withholds work rather than sitting inert.
 * {@link RunBudget.supported} says which of the two the figure came from.
 *
 * It bounds one run, not a session. {@link watch} starts a fresh budget for every run it triggers,
 * so a watch session can spend up to `maxTokens` again on each source edit. It also covers
 * {@link translate} and nothing else: `retranslateEntry` constructs its own provider on a separate
 * path, reached from the Studio dashboard and the agent tools, and no budget here caps that spend.
 *
 * Under `stop` the ceiling is checked before every request the run sends, each half of a re-split
 * request included, and a refused request is never sent. What a reservation cannot bound is what
 * happens inside a request it already admitted. The provider layer sends one repair call of its own
 * when keys come back missing, so one admitted batch can cost up to about twice its projection; and
 * the count is only as good as what the provider reports, so a provider under-reporting its usage
 * would leave the ceiling further away than it looks. Both land at reconciliation, and nothing
 * further is admitted once they do. A request that fails or comes back truncated keeps its whole
 * projection charged rather than being refunded, because such a call has usually already billed for
 * its prompt.
 */
export interface RunBudget {
  /** The configured ceiling, in tokens. */
  readonly maxTokens: number;
  /** Whether passing the ceiling only warns, or withholds work to stay under it. */
  readonly behavior: BudgetBehavior;
  /**
   * Whether {@link RunBudget.tokensUsed} is entirely the provider's own reported usage. False as
   * soon as one counted request came back without a usable figure, so the total is partly
   * verbatra's own projection: a machine-translation API reports none at all, and a failed or
   * truncated request reports none either. True when the run sent no request at all, a dry run
   * included: nothing was counted, so nothing was projected. The budget is enforced either way.
   */
  readonly supported: boolean;
  /**
   * Tokens counted across the run: reported usage for every request that gave one, and the
   * projection for every request that did not.
   */
  readonly tokensUsed: number;
  /**
   * True once the run reached its ceiling: either `tokensUsed` reached or passed `maxTokens`, or,
   * under `stop`, a request was withheld because sending it would have passed it.
   */
  readonly exceeded: boolean;
}

/**
 * Why a {@link RunEstimate} does or does not carry a currency figure.
 *
 * - `priced`: a rate for this provider and model was found on the configured rate card and applied.
 * - `no-rate-on-file`: no rate was configured for {@link RunEstimate.rateKey}. The quantity is still
 *   reported; the money is not, because verbatra ships no prices of its own and will not guess one.
 * - `rate-unit-mismatch`: a rate exists but is written in the wrong unit for this provider, for
 *   instance a per-character price against a token-billed model. It is refused rather than applied.
 * - `not-billed`: the provider is a self-hosted endpoint, or `none`, so no API bills for the run at
 *   all.
 */
export type EstimatePricing = "priced" | "no-rate-on-file" | "rate-unit-mismatch" | "not-billed";

/**
 * What a pre-run estimate deliberately leaves out. Each code names a way the real run can land
 * below the figure, above it, or away from it, so an estimate is never mistaken for an invoice.
 * The first three apply to every estimate; the last three only to a token-billed provider.
 *
 * - `CACHE_NOT_CONSULTED`: the estimate does not read the translation memory, so keys a live run
 *   would serve from cache are still counted.
 * - `SOURCE_DUPLICATES_NOT_DEDUPLICATED`: a live run sends one representative per identical source
 *   string; the estimate counts every key.
 * - `TRANSPORT_RETRIES_NOT_COUNTED`: the estimate counts one billable call per planned request. The
 *   provider SDKs retry a failed call underneath that, so one planned request can become several
 *   attempts on the wire, and a retried attempt that reached the model is still billed.
 * - `TRANSLATION_LENGTH_IS_ESTIMATED`: the translation does not exist yet, so the response is sized
 *   from the source value plus a fixed expansion allowance. A target language that runs longer than
 *   the allowance reports more completion tokens than this figure predicts.
 * - `TOKEN_COUNT_IS_HEURISTIC`: tokens are derived from character counts, not from the provider's
 *   own tokenizer.
 * - `REPAIR_REQUESTS_NOT_COUNTED`: the extra requests an incomplete response can trigger are not
 *   counted: one bounded repair round when keys came back missing, and a retry in halves, which
 *   recurses, when the output was cut off. A repair round re-sends the system rules, the glossary
 *   and the tone in full, so repairing one key in a large-glossary batch costs close to a whole
 *   extra request.
 */
export type EstimateCaveatCode =
  | "CACHE_NOT_CONSULTED"
  | "SOURCE_DUPLICATES_NOT_DEDUPLICATED"
  | "TRANSPORT_RETRIES_NOT_COUNTED"
  | "TRANSLATION_LENGTH_IS_ESTIMATED"
  | "TOKEN_COUNT_IS_HEURISTIC"
  | "REPAIR_REQUESTS_NOT_COUNTED";

/**
 * The estimated billing quantity for one target locale, without the money. `inputTokens` and
 * `outputTokens` are present only for a token-billed provider, and `sourceCharacters` only for a
 * character-billed one, so a machine-translation API is never handed a token figure it does not
 * bill by.
 */
export interface LocaleEstimateQuantity {
  /** The target locale this estimate covers. */
  readonly locale: string;
  /** How many keys would be sent for this locale, translation and plural generation together. */
  readonly keys: number;
  /** How many provider requests those keys would be split into. */
  readonly requests: number;
  /** Estimated prompt tokens. Present only when the provider bills by tokens. */
  readonly inputTokens?: number;
  /** Estimated completion tokens. Present only when the provider bills by tokens. */
  readonly outputTokens?: number;
  /** Estimated source characters. Present only when the provider bills by characters. */
  readonly sourceCharacters?: number;
}

/** One locale of a {@link PricedRunEstimate}: the quantity plus the money it comes to. */
export interface PricedLocaleEstimate extends LocaleEstimateQuantity {
  /** The estimated cost for this locale, in {@link PricedRunEstimate.currency}. */
  readonly cost: number;
}

/** One locale of an {@link UnpricedRunEstimate}: the quantity, and deliberately no money. */
export interface UnpricedLocaleEstimate extends LocaleEstimateQuantity {
  /** Never present: the run carries no rate, so no locale of it carries a figure. */
  readonly cost?: undefined;
}

/**
 * One target locale of a {@link RunEstimate}. It carries a `cost` exactly when the run it belongs
 * to was priced, so there is no such thing as a priced estimate with a costless locale.
 */
export type LocaleEstimate = PricedLocaleEstimate | UnpricedLocaleEstimate;

/**
 * Everything a {@link RunEstimate} reports regardless of whether it could be priced: which provider
 * the figure was computed for, how much would be sent, and what the figure leaves out.
 */
export interface EstimateIdentity {
  /** The provider the estimate was computed for. */
  readonly provider: ProviderId;
  /**
   * The configured model, absent for a provider that takes none (`deepl`, `google-translate`,
   * `libretranslate`, `none`).
   */
  readonly model?: string;
  /**
   * The key a rate is filed under in the config's `rates.table`: `provider/model` for a provider
   * configured with a model, and the bare provider id otherwise.
   */
  readonly rateKey: string;
  /**
   * Keys that would be sent across every locale, counting both the keys that would be translated
   * and the plural forms that would be generated.
   */
  readonly keys: number;
  /** Provider requests across every locale, generation batches included. */
  readonly requests: number;
  /** What this figure leaves out. Always present, never empty. See {@link EstimateCaveatCode}. */
  readonly caveats: readonly EstimateCaveatCode[];
}

/** The quantity a token-billed provider charges for: the prompt and the completion, separately. */
export interface TokenRunQuantity extends EstimateIdentity {
  /** Always `tokens` for a prompt-driven LLM. */
  readonly unit: "tokens";
  /** Estimated prompt tokens across every locale. */
  readonly inputTokens: number;
  /** Estimated completion tokens across every locale. */
  readonly outputTokens: number;
  /** Never present: a token-billed provider does not bill source characters. */
  readonly sourceCharacters?: undefined;
}

/** The quantity a character-billed provider charges for: the source text handed to it. */
export interface CharacterRunQuantity extends EstimateIdentity {
  /** Always `characters` for a machine-translation API. */
  readonly unit: "characters";
  /** Estimated source characters across every locale. */
  readonly sourceCharacters: number;
  /** Never present: a machine-translation API reports no token usage at all. */
  readonly inputTokens?: undefined;
  /** Never present: a machine-translation API reports no token usage at all. */
  readonly outputTokens?: undefined;
}

/**
 * What a run would send, discriminated on `unit` so the billed dimension is always present
 * and the other one is never readable as a zero.
 */
export type RunEstimateQuantity = TokenRunQuantity | CharacterRunQuantity;

/** The money half of a {@link PricedRunEstimate}: the figure, its currency, and its date. */
interface PricedEstimateMoney {
  /** Always `priced`: a rate was found and applied. */
  readonly pricing: "priced";
  /** The rate card's currency code. */
  readonly currency: string;
  /**
   * The date the rates were read, as the config declared it. Print it beside any figure: a rate
   * card is exactly as current as this date.
   */
  readonly asOf: string;
  /** The per-locale breakdown, in the same order as {@link RunSummary.locales}. */
  readonly locales: readonly PricedLocaleEstimate[];
  /** The estimated total, in `currency`. */
  readonly cost: number;
}

/** The money half of an {@link UnpricedRunEstimate}: why there is no figure, and no figure. */
interface UnpricedEstimateMoney {
  /** Why no currency figure is present. See {@link EstimatePricing}. */
  readonly pricing: Exclude<EstimatePricing, "priced">;
  /** The per-locale breakdown, in the same order as {@link RunSummary.locales}. */
  readonly locales: readonly UnpricedLocaleEstimate[];
  /** Never present: there is no rate to express a figure in. */
  readonly currency?: undefined;
  /** Never present: there is no rate, so there is no date it was read on. */
  readonly asOf?: undefined;
  /** Never present: an absent rate is reported as absent, never as a cost of zero. */
  readonly cost?: undefined;
}

/** A priced estimate for a token-billed provider: prompt and completion tokens, and their cost. */
interface TokenPricedRunEstimate extends TokenRunQuantity, PricedEstimateMoney {}
/** A priced estimate for a character-billed provider: source characters, and their cost. */
interface CharacterPricedRunEstimate extends CharacterRunQuantity, PricedEstimateMoney {}
/** An unpriced estimate for a token-billed provider: prompt and completion tokens, no cost. */
interface TokenUnpricedRunEstimate extends TokenRunQuantity, UnpricedEstimateMoney {}
/** An unpriced estimate for a character-billed provider: source characters, no cost. */
interface CharacterUnpricedRunEstimate extends CharacterRunQuantity, UnpricedEstimateMoney {}

/**
 * An estimate a rate could be applied to: the config supplied a rate for `rateKey` in the right
 * unit, so the run carries a currency figure and the date that rate was read.
 */
export type PricedRunEstimate = TokenPricedRunEstimate | CharacterPricedRunEstimate;

/**
 * An estimate carrying quantity and no money, with `pricing` saying why. verbatra ships no prices
 * of its own and will not guess one, so the absence is reported rather than rendered as a cost of
 * zero.
 */
export type UnpricedRunEstimate = TokenUnpricedRunEstimate | CharacterUnpricedRunEstimate;

/**
 * A pre-run estimate: what a run would send, and what that would cost at the rates the project
 * supplied. It is computed without constructing a provider, reading an API key, or making a network
 * call.
 *
 * It bounds the plan, not the invoice. Every provider call a live run schedules is counted,
 * including the plural-generation batches; the prompt is measured from the request payload that
 * would actually be sent rather than modelled; and the response is sized from the source value plus
 * an expansion allowance. Against that plan a live run usually spends less, because it consults the
 * translation memory and collapses identical source strings.
 *
 * It can also spend more, and {@link EstimateCaveatCode} names every way: the provider SDKs retry a
 * failed call underneath each planned request, an incomplete response triggers a repair round or a
 * recursive split, a target language can expand past the allowance, and the token figure is a
 * character heuristic rather than the provider's own tokenizer. Treat it as a planning figure, not
 * as a ceiling that cannot be crossed.
 *
 * It covers {@link translate} and nothing else. `retranslateEntry` constructs a provider and calls
 * it on its own path, reached from the Studio dashboard and the agent tools, and no estimate here
 * sees that spend.
 *
 * Branch on `pricing`: a {@link PricedRunEstimate} carries `cost`, `currency` and `asOf`, and
 * an {@link UnpricedRunEstimate} carries none of them and says why.
 */
export type RunEstimate = PricedRunEstimate | UnpricedRunEstimate;

/** A condition the SDK reported on a locale. See {@link SdkNoticeCode}. */
export interface SdkNotice {
  /** The stable notice code. Branch on this, not on the message. */
  readonly code: SdkNoticeCode;
  /** A human-readable description of the condition. */
  readonly message: string;
  /**
   * On a `SUB_BATCH_FAILED` notice, the {@link ProviderErrorCode} the failed request raised, so
   * {@link errorHint} can name the next step for it. Absent on every other notice, and when the
   * failure was not a structured provider error.
   */
  readonly causeCode?: ProviderErrorCode;
}

/**
 * Any notice attached to a locale: either one the provider raised, such as a downgraded formality
 * or an ignored glossary, or one the SDK raised. Discriminate on `code`.
 */
export type LocaleNotice = ProviderNotice | SdkNotice;

/**
 * A key written in this run that was flagged as worth a human look, whether by the provider layer's
 * quality heuristics, a configured `maxLength` budget, or a fuzzy translation-memory reuse. The
 * value was still written; these are advisory quality signals, not rejections.
 */
export interface NeedsReviewEntry {
  /** The key that was flagged. */
  readonly key: string;
  /** Why it was flagged. A key can carry more than one reason. */
  readonly reasons: readonly ReviewReasonCode[];
}

/**
 * Why a run left a key alone instead of translating it.
 *
 * - `human`: the value was written by a person, through the Studio edit dialog or an SDK edit.
 * - `import`: the value came from an imported translator handoff.
 * - `external`: the value was changed outside verbatra since it was recorded, for instance by a
 *   translator editing the locale file directly, or the provenance file was written by a newer
 *   verbatra so the value's origin cannot be read.
 * - `pinned`: the key matches the config's `pinnedKeys`, so no machine write touches it.
 */
export type ProtectionReason = "human" | "import" | "external" | "pinned";

/**
 * A key a run did not translate because its value is protected: a person's work on a key whose
 * source changed, or a pinned key. Its value and its lock-file baseline were left as they were, so
 * the key stays stale until a person edits, imports, or deliberately retranslates it.
 */
export interface ProtectedKey {
  /** The protected key. */
  readonly key: string;
  /** Why it was protected. */
  readonly reason: ProtectionReason;
  /**
   * A translation of the current source text, present only under `humanEdits: "suggest"` when
   * {@link ProtectedKey.suggestionStatus} is `suggested`: the provider's answer, or an exact
   * translation-memory entry for the same source text. A fuzzy memory match is never offered as a
   * suggestion. It was not written to the locale file.
   */
  readonly suggestion?: string;
  /**
   * What became of the suggestion for this key, present only for a key that was, or on a dry run
   * would be, sent for one. See {@link SuggestionStatus}. Absent too for a key whose request a
   * cancelled run never sent or abandoned.
   */
  readonly suggestionStatus?: SuggestionStatus;
}

/**
 * The outcome of asking for a suggestion for a {@link ProtectedKey} under `humanEdits: "suggest"`.
 *
 * - `planned`: a dry run; a live run would send the key to the provider.
 * - `suggested`: a suggestion is in {@link ProtectedKey.suggestion}.
 * - `integrity-mismatch`: the provider's answer failed the integrity gate and was dropped.
 * - `provider-failure`: the provider returned nothing usable for the key.
 * - `budget-withheld`: the key was never sent, because the token budget stopped the run.
 * - `sensitive-withheld`: the key was never sent, or its answer was dropped, because
 *   `sensitiveData` found content in it (see {@link LocaleSummary.sensitiveWithheld}).
 *
 * A failed suggestion never changes the locale's status: the key keeps its value either way.
 */
export type SuggestionStatus =
  | "planned"
  | "suggested"
  | "integrity-mismatch"
  | "provider-failure"
  | "budget-withheld"
  | "sensitive-withheld";

/**
 * A key whose translation was reused from the translation memory even though its source string had
 * changed, because the earlier source it was translated from is close enough to the current one.
 *
 * It is reported apart from {@link LocaleSummary.cacheHits} on purpose: an exact cache hit is the
 * same string it always was, while this is a translation of text that is no longer the source text.
 * {@link FuzzyCacheHit.similarity} and {@link FuzzyCacheHit.previousSource} are the evidence for
 * the reuse, so a reader can judge it rather than take it on trust.
 *
 * A reuse is written to the locale file but deliberately not locked: the key keeps the lock-file
 * baseline it already had, so it stays changed, is offered and flagged again on every later run at
 * no provider cost, and settles only once a real translation lands. Every key listed here also
 * carries `FUZZY_CACHE_REUSE` in {@link LocaleSummary.needsReview}.
 */
export interface FuzzyCacheHit {
  /** The key whose translation was reused. */
  readonly key: string;
  /** The key's source text at the time this translation was produced. */
  readonly previousSource: string;
  /**
   * How alike {@link FuzzyCacheHit.previousSource} and the current source are, from `0` to `1`: one
   * minus the character edit distance divided by the longer string's length, after Unicode
   * normalization. Always at or above the configured `fuzzyCache.threshold`.
   */
  readonly similarity: number;
}

/**
 * Why the integrity gate refused one key's candidate translation during a {@link translate} or
 * {@link watch} run. The previous translation, if any, was left untouched.
 */
export interface IntegrityRefusal {
  /** The refused key, also listed in {@link LocaleSummary.integrityMismatches}. */
  readonly key: string;
  /** The gate check the candidate failed, one of {@link INTEGRITY_GATE_REASONS}. */
  readonly reason: IntegrityGateReason;
  /**
   * What is wrong, when the check can name it: for `placeholder`, each placeholder the candidate
   * dropped prefixed with `-` and each one it added prefixed with `+`; for `markup`, the offending
   * tags in the same notation; for `icu`, each wrong plural, ordinal, or select arm. Absent when no
   * single part is at fault.
   */
  readonly details?: readonly string[];
}

/** A row of an imported handoff that could not be read. Reported rather than aborting the import. */
export interface MalformedRowReport {
  /** The row's 1-based index within its sheet or file. */
  readonly row: number;
  /**
   * The 1-based physical line in the source file, for delimited formats where a quoted value can
   * span several lines. Absent for `.xlsx`, which has rows but no lines.
   */
  readonly line?: number;
  /** The column whose value was missing or unusable. */
  readonly column: string;
}

/**
 * A key that appeared more than once in an imported handoff. The first occurrence wins and the rest
 * are reported here, so a translator who duplicated a row learns which value was actually used.
 */
export interface DuplicateKeyReport {
  /** The key that appeared more than once. */
  readonly key: string;
  /** The 1-based row index of the ignored occurrence. */
  readonly row: number;
  /** The 1-based physical line of the ignored occurrence, for delimited formats. Absent for `.xlsx`. */
  readonly line?: number;
}

/**
 * Everything that happened for one locale during a run. The key lists are disjoint accounts of what
 * became of each key, so a caller can reconstruct the whole run without re-reading any file.
 *
 * A locale that failed outright still appears here with `status: "failed"` and an `error`, rather
 * than the whole run throwing. That is the central contract of {@link translate}: one unreachable
 * provider or one unwritable file does not discard the locales that succeeded.
 */
export interface LocaleSummary {
  /** The target locale this summary describes. */
  readonly locale: string;
  /**
   * `succeeded` when no key was withheld by the integrity gate, a provider failure, the token
   * budget, or `sensitiveData`; `partial` when some keys were withheld and others landed; `failed`
   * when keys were withheld and none landed, or when the locale threw. Keys skipped for invalid ICU
   * source and handoff rows left blank do not change the status. Either way, `partial` means the
   * locale is incomplete: that includes a locale a cancelled run stopped while it was running, even
   * before it sent anything, which carries a `RUN_CANCELLED` notice. Such a locale is `failed`
   * instead when other keys were withheld and none landed. Locales a cancelled run kept from
   * starting are `failed` with the `RUN_CANCELLED` error code.
   */
  readonly status: "succeeded" | "partial" | "failed";
  /**
   * Keys that received a new value in this run: from the provider for {@link translate}, keys
   * sharing a translated key's source text included, or from the handoff for
   * {@link importWorkbook}. On a dry run, the keys a live run would send; cache hits are not
   * separated out, because a dry run does not read the translation memory.
   */
  readonly translated: readonly string[];
  /** Keys already up to date against the lock-file baseline, so no provider call was made. */
  readonly unchanged: readonly string[];
  /** Keys present in this locale but no longer in the source. Reported, and removed only when pruning. */
  readonly orphaned: readonly string[];
  /** Orphaned keys that were actually removed, which happens only when the run was asked to prune. */
  readonly pruned: readonly string[];
  /**
   * Keys whose source text is not valid ICU. They are skipped rather than sent to the provider,
   * because a broken source message cannot yield a sound translation.
   */
  readonly invalidIcuSource: readonly string[];
  /**
   * Source keys whose value is empty or whitespace only, such as a key `extract` added without a
   * default (for `gettext-po`, a `msgid` whose `msgstr` in the source catalog is empty). Nothing is
   * sent, written or counted for them, and the target keeps whatever value it holds; the same keys
   * are named by the locale's `SOURCE_VALUE_EMPTY` notice. Always set by {@link translate} and
   * {@link watch}; it is optional only so a summary built by hand, such as a test double, can leave
   * it out.
   */
  readonly emptySource?: readonly string[];
  /**
   * Keys served from the translation memory instead of the provider, and so not paid for. Only
   * exact matches: a reuse for a source string that has since changed is reported in
   * {@link LocaleSummary.fuzzyHits} instead, never here.
   */
  readonly cacheHits: readonly string[];
  /**
   * Keys whose translation was reused for a source string that had changed, with the score and the
   * earlier source behind each reuse. Always empty unless `fuzzyCache.enabled` was set. These keys
   * are written but not locked, so they reappear here on every run until they are really
   * translated. See {@link FuzzyCacheHit}.
   */
  readonly fuzzyHits: readonly FuzzyCacheHit[];
  /**
   * Keys whose translation was refused by the integrity gate, for instance because it dropped a
   * placeholder. The previous translation, if any, is left untouched.
   */
  readonly integrityMismatches: readonly string[];
  /**
   * The reason behind each key in {@link LocaleSummary.integrityMismatches}, sorted by key. Present
   * on every {@link translate} and {@link watch} run, empty on a dry run. Present on
   * {@link importWorkbook} too, where it lists only the rows the integrity gate refused: its
   * {@link LocaleSummary.integrityMismatches} also counts rows withheld for source drift, which
   * have no entry here. Absent for a locale that failed by throwing.
   */
  readonly integrityRefusals?: readonly IntegrityRefusal[];
  /** Keys the provider failed to translate, for instance because their sub-batch errored. */
  readonly providerFailures: readonly string[];
  /**
   * Keys whose plural categories were generated for the target language rather than translated one
   * by one. On a dry run, the forms a live run would generate: generation is a provider call of
   * its own, so a dry run reports it rather than reporting nothing.
   */
  readonly generated: readonly string[];
  /** Keys not translated because the token budget was exhausted under `stop` behavior. */
  readonly budgetWithheld: readonly string[];
  /**
   * Keys not translated because `sensitiveData` found content in what would have been sent, under
   * `block`, or under `redact` when the match could not be replaced or did not come back intact.
   * They are retried on the next run. Always empty unless `sensitiveData.mode` is `block` or
   * `redact`, and for {@link importWorkbook}.
   */
  readonly sensitiveWithheld: readonly string[];
  /** Token usage for this locale. Absent when the provider does not report usage. */
  readonly usage?: UsageSummary;
  /** Provider and SDK notices raised while running this locale. Always present, possibly empty. */
  readonly notices: readonly LocaleNotice[];
  /** Translated keys flagged as worth a human look. The translations were still written. */
  readonly needsReview: readonly NeedsReviewEntry[];
  /**
   * Keys still missing or out of date that nothing filled, so a human has to translate them. For
   * {@link importWorkbook}, the keys the handoff left blank. For a {@link translate} or
   * {@link watch} run, empty unless the config's provider is `none`: then it lists the keys the
   * translation memory had no exact entry for, fuzzy reuse never being applied in that mode. They
   * were left untouched rather than sent anywhere. A human-only dry run reads the memory too, so it
   * lists the same keys a live run would.
   */
  readonly unfilled: readonly string[];
  /**
   * Keys left alone because their value is protected (see {@link ProtectedKey}), sorted by key.
   * They are not in {@link LocaleSummary.translated}, do not change the locale's status, and stay
   * stale for {@link check}. Always empty for {@link importWorkbook}, and for a {@link translate}
   * run under `humanEdits: "overwrite"` with no `pinnedKeys`.
   */
  readonly protected: readonly ProtectedKey[];
  /**
   * Keys moved into the file that owns them without a provider call, because another target file
   * of a multi-pattern config held their translation. Only present when at least one key moved, so a
   * single-pattern config never carries it. A moved key whose source also changed is translated
   * instead and appears in {@link LocaleSummary.translated}.
   */
  readonly relocated?: readonly string[];
  /** Unreadable rows from an imported handoff. Always empty for a {@link translate} run. */
  readonly malformedRows: readonly MalformedRowReport[];
  /** Repeated keys from an imported handoff. Always empty for a {@link translate} run. */
  readonly duplicateKeys: readonly DuplicateKeyReport[];
  /**
   * Why this locale failed, when the failure came from a thrown error. The `code` is the failure's
   * own code where it has one, and `LOCALE_FAILED` otherwise. Never carries a secret.
   *
   * Absent unless `status` is `failed`, but a `failed` locale does not always carry it: a locale
   * whose every key was withheld by the integrity gate, a provider failure, the token budget, or
   * `sensitiveData` is `failed` with nothing thrown, so this stays undefined and the withheld keys
   * are the account of what went wrong. Treat it as an optional detail on a failure, never as the
   * failure test.
   */
  readonly error?: {
    /** The failure's own code where it had one, and `LOCALE_FAILED` otherwise. */
    readonly code: string;
    /** A human-readable description of the failure. Never contains a secret. */
    readonly message: string;
  };
}

/**
 * The result of a whole run, returned by {@link translate}, {@link watch}, and
 * {@link importWorkbook}.
 *
 * Per-locale outcomes are data, not exceptions: inspect `failed` and `partial` to decide an exit
 * code rather than relying on the call to throw. Only whole-run failures, such as an invalid config
 * or an unreadable source file, throw an {@link SdkError}.
 */
export interface RunSummary {
  /** True when the run computed everything but wrote nothing and called no provider. */
  readonly dryRun: boolean;
  /**
   * The full per-locale account. A {@link translate} or {@link watch} run reports them in
   * configured target order, whatever order a `locales` subset was given in and whatever order
   * concurrent locales finished in. An {@link importWorkbook} run does not: it reports them in the
   * order the handoff yielded them, then appends the configured locales the handoff had nothing
   * for. Match an entry on its `locale` rather than on its position.
   */
  readonly locales: readonly LocaleSummary[];
  /** Names of the locales whose status is `succeeded`. */
  readonly succeeded: readonly string[];
  /**
   * Names of the locales whose status is `partial`: written to disk, but with keys still missing.
   * Check this alongside `failed` before treating a run as clean. The CLI exits `1` on a partial
   * locale for that reason.
   */
  readonly partial: readonly string[];
  /** Names of the locales whose status is `failed`. Check this before treating a run as clean. */
  readonly failed: readonly string[];
  /** Token usage summed across every locale. Absent when the provider does not report usage. */
  readonly usage?: UsageSummary;
  /** The token budget in force, present when the config set one or the run passed its own `maxTokens`. */
  readonly budget?: RunBudget;
  /**
   * What the run would have cost, present only when it was asked for a pre-run estimate. Always a
   * dry run: an estimate constructs no provider and spends nothing.
   */
  readonly estimate?: RunEstimate;
  /**
   * Present, and true, only when the run's `signal` aborted and cut something short: a locale
   * it kept from starting or whose write-lock wait it stopped, which is `failed` with the
   * `RUN_CANCELLED` error code, or keys it left unsent in locales that were running, which carry
   * a `RUN_CANCELLED` notice and are `partial` (or `failed` when no key landed and others were
   * withheld). An abort that arrives after every locale finished leaves it absent.
   */
  readonly cancelled?: true;
}
