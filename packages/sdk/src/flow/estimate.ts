import {
  dataPayloadCharacters,
  type LocaleGlossary,
  resultPayloadCharacters,
  type Tone,
} from "@verbatra/ai-providers";
import type { LocaleResource, TranslationEntry } from "@verbatra/core";
import { type GlossaryInput, glossaryForLocale } from "../config/glossary.js";
import { type BillingUnit, billingFor, modelOf, rateKeyFor } from "../config/provider-billing.js";
import type { ProviderConfig } from "../config/provider-config.js";
import { isTokenRate, lookupRate, type ModelRate, type RateCard } from "../config/rate-card.js";
import type { VerbatraConfig } from "../config/schema.js";
import { type ToneConfig, toneForLocale } from "../config/tone.js";
import {
  clipText,
  RUN_HISTORY_LIMITS,
  type RunCostCaveat,
  type RunHistoryCost,
} from "../run-history/record.js";
import { chunk } from "./batching.js";
import { planPluralGeneration, syntheticEntry } from "./plural-categories.js";
import type {
  CharacterRunQuantity,
  EstimateCaveatCode,
  EstimateIdentity,
  EstimatePricing,
  LocaleEstimateQuantity,
  LocaleSummary,
  PricedLocaleEstimate,
  RunEstimate,
  RunEstimateQuantity,
  TokenRunQuantity,
  UnpricedLocaleEstimate,
  UsageSummary,
} from "./summary.js";

export const ESTIMATED_CHARACTERS_PER_TOKEN = 4;
export const ESTIMATED_SYSTEM_RULES_TOKENS = 700;
export const ESTIMATED_RESPONSE_SCHEMA_TOKENS = 100;
export const ESTIMATED_TRANSLATION_EXPANSION = 1.5;

const PER_MILLION = 1_000_000;

export interface LocaleEstimateInput {
  readonly locale: string;
  readonly entries: readonly TranslationEntry[];
  readonly generatedEntries: readonly TranslationEntry[];
  readonly batchGroups?: readonly BatchGroup[];
}

export interface BatchGroup {
  readonly entries: readonly TranslationEntry[];
  readonly generatedEntries: readonly TranslationEntry[];
}

export interface EstimateRunInput {
  readonly provider: ProviderConfig;
  readonly sourceLocale: string;
  readonly maxBatchSize: number;
  readonly locales: readonly LocaleEstimateInput[];
  readonly glossary?: GlossaryInput;
  readonly tone?: ToneConfig;
  readonly rates?: RateCard;
}

export interface EstimatedQuantity {
  readonly keys: number;
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly sourceCharacters: number;
}

const EMPTY: EstimatedQuantity = {
  keys: 0,
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  sourceCharacters: 0,
};

function toTokens(characters: number): number {
  return Math.ceil(characters / ESTIMATED_CHARACTERS_PER_TOKEN);
}

function addQuantities(total: EstimatedQuantity, next: EstimatedQuantity): EstimatedQuantity {
  return {
    keys: total.keys + next.keys,
    requests: total.requests + next.requests,
    inputTokens: total.inputTokens + next.inputTokens,
    outputTokens: total.outputTokens + next.outputTokens,
    sourceCharacters: total.sourceCharacters + next.sourceCharacters,
  };
}

export interface PayloadContext {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly glossary?: LocaleGlossary;
  readonly tone?: Tone;
}

export interface PayloadContextSource {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly glossary?: LocaleGlossary | undefined;
  readonly tone?: Tone | undefined;
}

export function payloadContextOf(source: PayloadContextSource): PayloadContext {
  return {
    sourceLocale: source.sourceLocale,
    targetLocale: source.targetLocale,
    ...(source.glossary !== undefined ? { glossary: source.glossary } : {}),
    ...(source.tone !== undefined ? { tone: source.tone } : {}),
  };
}

function expansionAllowance(batch: readonly TranslationEntry[]): number {
  let allowance = 0;
  for (const entry of batch) {
    allowance += Math.ceil(entry.value.length * (ESTIMATED_TRANSLATION_EXPANSION - 1));
  }
  return allowance;
}

export function quantifyBatch(
  batch: readonly TranslationEntry[],
  context: PayloadContext,
): EstimatedQuantity {
  const prompt = dataPayloadCharacters({ ...context, entries: batch });
  const response =
    resultPayloadCharacters(batch.map((entry) => ({ key: entry.key, value: entry.value }))) +
    expansionAllowance(batch);
  let sourceCharacters = 0;
  for (const entry of batch) {
    sourceCharacters += entry.value.length;
  }
  return {
    keys: batch.length,
    requests: 1,
    inputTokens:
      ESTIMATED_SYSTEM_RULES_TOKENS + ESTIMATED_RESPONSE_SCHEMA_TOKENS + toTokens(prompt),
    outputTokens: toTokens(response),
    sourceCharacters,
  };
}

export function quantifyLocale(
  entries: readonly TranslationEntry[],
  context: PayloadContext,
  maxBatchSize: number,
): EstimatedQuantity {
  return chunk(entries, maxBatchSize).reduce(
    (total, batch) => addQuantities(total, quantifyBatch(batch, context)),
    EMPTY,
  );
}

type Pricing =
  | {
      readonly status: "priced";
      readonly rate: ModelRate;
      readonly currency: string;
      readonly asOf: string;
    }
  | { readonly status: Exclude<EstimatePricing, "priced"> };

function resolvePricing(
  input: Pick<EstimateRunInput, "provider" | "rates">,
  unit: BillingUnit,
): Pricing {
  if (!billingFor(input.provider.id).billedByApi) {
    return { status: "not-billed" };
  }
  const card = input.rates;
  const rate = lookupRate(card, rateKeyFor(input.provider));
  if (card === undefined || rate === undefined) {
    return { status: "no-rate-on-file" };
  }
  if (isTokenRate(rate) !== (unit === "tokens")) {
    return { status: "rate-unit-mismatch" };
  }
  return { status: "priced", rate, currency: card.currency, asOf: card.asOf };
}

function costOf(quantity: EstimatedQuantity, rate: ModelRate): number {
  if (isTokenRate(rate)) {
    return (
      (quantity.inputTokens * rate.inputPerMillionTokens) / PER_MILLION +
      (quantity.outputTokens * rate.outputPerMillionTokens) / PER_MILLION
    );
  }
  return (quantity.sourceCharacters * rate.perMillionCharacters) / PER_MILLION;
}

function caveatsFor(unit: BillingUnit): readonly EstimateCaveatCode[] {
  const shared: readonly EstimateCaveatCode[] = [
    "CACHE_NOT_CONSULTED",
    "SOURCE_DUPLICATES_NOT_DEDUPLICATED",
    "TRANSPORT_RETRIES_NOT_COUNTED",
  ];
  return unit === "tokens"
    ? [
        ...shared,
        "TRANSLATION_LENGTH_IS_ESTIMATED",
        "TOKEN_COUNT_IS_HEURISTIC",
        "REPAIR_REQUESTS_NOT_COUNTED",
      ]
    : shared;
}

function localeQuantityFields(
  quantity: EstimatedQuantity,
  unit: BillingUnit,
): Pick<LocaleEstimateQuantity, "inputTokens" | "outputTokens" | "sourceCharacters"> {
  return unit === "tokens"
    ? { inputTokens: quantity.inputTokens, outputTokens: quantity.outputTokens }
    : { sourceCharacters: quantity.sourceCharacters };
}

type RunQuantityFields =
  | Pick<TokenRunQuantity, "unit" | "inputTokens" | "outputTokens">
  | Pick<CharacterRunQuantity, "unit" | "sourceCharacters">;

function runQuantityFields(quantity: EstimatedQuantity, unit: BillingUnit): RunQuantityFields {
  return unit === "tokens"
    ? { unit, inputTokens: quantity.inputTokens, outputTokens: quantity.outputTokens }
    : { unit: "characters", sourceCharacters: quantity.sourceCharacters };
}

function localeQuantityOf(
  locale: string,
  quantity: EstimatedQuantity,
  unit: BillingUnit,
): LocaleEstimateQuantity {
  return {
    locale,
    keys: quantity.keys,
    requests: quantity.requests,
    ...localeQuantityFields(quantity, unit),
  };
}

function quantifyEverySend(
  locale: LocaleEstimateInput,
  context: PayloadContext,
  maxBatchSize: number,
): EstimatedQuantity {
  const groups = locale.batchGroups ?? [locale];
  return groups.reduce(
    (total, group) =>
      addQuantities(
        total,
        addQuantities(
          quantifyLocale(group.entries, context, maxBatchSize),
          quantifyLocale(group.generatedEntries, context, maxBatchSize),
        ),
      ),
    EMPTY,
  );
}

interface MeasuredLocale {
  readonly quantity: EstimatedQuantity;
  readonly estimate: LocaleEstimateQuantity;
}

function measureLocales(input: EstimateRunInput, unit: BillingUnit): readonly MeasuredLocale[] {
  return input.locales.map((locale) => {
    const quantity = quantifyEverySend(
      locale,
      payloadContextOf({
        sourceLocale: input.sourceLocale,
        targetLocale: locale.locale,
        glossary: glossaryForLocale(input.glossary, locale.locale),
        tone: toneForLocale(input.tone, locale.locale),
      }),
      input.maxBatchSize,
    );
    return { quantity, estimate: localeQuantityOf(locale.locale, quantity, unit) };
  });
}

export function estimateRun(input: EstimateRunInput): RunEstimate {
  const { unit } = billingFor(input.provider.id);
  const pricing = resolvePricing(input, unit);
  const measured = measureLocales(input, unit);
  const total = measured.reduce((sum, item) => addQuantities(sum, item.quantity), EMPTY);
  const model = modelOf(input.provider);
  const identity: EstimateIdentity = {
    provider: input.provider.id,
    ...(model !== undefined ? { model } : {}),
    rateKey: rateKeyFor(input.provider),
    keys: total.keys,
    requests: total.requests,
    caveats: caveatsFor(unit),
  };
  const shared: RunEstimateQuantity = { ...identity, ...runQuantityFields(total, unit) };

  if (pricing.status !== "priced") {
    return {
      ...shared,
      pricing: pricing.status,
      locales: measured.map((item): UnpricedLocaleEstimate => item.estimate),
    };
  }
  const rate = pricing.rate;
  return {
    ...shared,
    pricing: "priced",
    currency: pricing.currency,
    asOf: pricing.asOf,
    locales: measured.map(
      (item): PricedLocaleEstimate => ({ ...item.estimate, cost: costOf(item.quantity, rate) }),
    ),
    cost: costOf(total, rate),
  };
}

export interface EstimateForRunInput {
  readonly summaries: readonly LocaleSummary[];
  readonly source: LocaleResource;
  readonly config: VerbatraConfig;
  readonly maxBatchSize: number;
  readonly patternCount?: number;
  readonly ownerOfKey?: (key: string) => number | undefined;
}

function sentKeys(summary: LocaleSummary): readonly string[] {
  const suggested = summary.protected
    .filter((entry) => entry.suggestionStatus === "planned")
    .map((entry) => entry.key);
  return [...summary.translated, ...suggested];
}

function entriesFor(source: LocaleResource, keys: readonly string[]): readonly TranslationEntry[] {
  const entries: TranslationEntry[] = [];
  for (const key of keys) {
    const entry = source.entries.get(key);
    /* v8 ignore next 3 -- a summary's translated keys and its planned suggestions both come from the source-driven diff, never from a generated plural form, so every one of them resolves to a source entry; this guard is purely defensive. */
    if (entry === undefined) {
      continue;
    }
    entries.push(entry);
  }
  return entries;
}

function generatedEntriesFor(
  input: EstimateForRunInput,
  summary: LocaleSummary,
): readonly TranslationEntry[] {
  if (summary.generated.length === 0) {
    return [];
  }
  const planned = new Map(
    planPluralGeneration(input.source, summary.locale, input.config.format).items.map((item) => [
      item.targetKey,
      item,
    ]),
  );
  const entries: TranslationEntry[] = [];
  for (const key of summary.generated) {
    const item = planned.get(key);
    /* v8 ignore next 3 -- a summary's generated keys come from the same plan this rebuilds from the same source, so every one of them resolves; this guard is purely defensive. */
    if (item === undefined) {
      continue;
    }
    entries.push(syntheticEntry(item));
  }
  return entries;
}

function groupsByOwner(
  input: EstimateForRunInput,
  entries: readonly TranslationEntry[],
  generated: readonly TranslationEntry[],
): readonly BatchGroup[] | undefined {
  const { ownerOfKey, patternCount } = input;
  if (ownerOfKey === undefined || patternCount === undefined || patternCount < 2) {
    return undefined;
  }
  const owned = (list: readonly TranslationEntry[], index: number): readonly TranslationEntry[] =>
    list.filter((entry) => ownerOfKey(entry.key) === index);
  return Array.from({ length: patternCount }, (_, index) => ({
    entries: owned(entries, index),
    generatedEntries: owned(generated, index),
  }));
}

function localeEstimateInput(
  input: EstimateForRunInput,
  summary: LocaleSummary,
): LocaleEstimateInput {
  const entries = entriesFor(input.source, sentKeys(summary));
  const generatedEntries = generatedEntriesFor(input, summary);
  const batchGroups = groupsByOwner(input, entries, generatedEntries);
  return {
    locale: summary.locale,
    entries,
    generatedEntries,
    ...(batchGroups === undefined ? {} : { batchGroups }),
  };
}

export function estimateForRun(input: EstimateForRunInput): RunEstimate {
  const config = input.config;
  return estimateRun({
    provider: config.provider,
    sourceLocale: config.sourceLocale,
    maxBatchSize: input.maxBatchSize,
    ...(config.glossary !== undefined ? { glossary: config.glossary } : {}),
    ...(config.tone !== undefined ? { tone: config.tone } : {}),
    ...(config.rates !== undefined ? { rates: config.rates } : {}),
    locales: input.summaries.map((summary) => localeEstimateInput(input, summary)),
  });
}

export interface PriceRunInput {
  readonly provider: ProviderConfig;
  readonly rates?: RateCard | undefined;
  readonly usage?: UsageSummary | undefined;
  readonly sourceCharacters: number;
  readonly keysSent: boolean;
  readonly usagePartial?: boolean;
}

const SOURCE_CHARACTER_CAVEATS = [
  "SOURCE_DUPLICATES_NOT_DEDUPLICATED",
  "TRANSPORT_RETRIES_NOT_COUNTED",
] as const;

function usableRate(rate: ModelRate): boolean {
  return Object.values(rate).every((amount) => Number.isFinite(amount) && amount >= 0);
}

function costCaveats(
  unit: BillingUnit,
  lowerBound: boolean,
): { readonly caveats?: RunCostCaveat[] } {
  if (unit === "characters") {
    return { caveats: [...SOURCE_CHARACTER_CAVEATS] };
  }
  return lowerBound ? { caveats: ["USAGE_PARTIAL"] } : {};
}

export function priceRun(input: PriceRunInput): RunHistoryCost {
  const { unit } = billingFor(input.provider.id);
  const basis = unit === "tokens" ? "usage" : "source-characters";
  const rateKey = clipText(rateKeyFor(input.provider), RUN_HISTORY_LIMITS.rateKey);
  const lowerBound = unit === "tokens" && input.usage !== undefined && input.usagePartial === true;
  const caveats = costCaveats(unit, lowerBound);
  const pricing = resolvePricing(
    { provider: input.provider, ...(input.rates === undefined ? {} : { rates: input.rates }) },
    unit,
  );
  if (pricing.status === "not-billed") {
    return { pricing: "not-billed", rateKey, ...(lowerBound ? caveats : {}) };
  }
  if (pricing.status !== "priced" || !usableRate(pricing.rate)) {
    const status = pricing.status === "priced" ? "no-rate-on-file" : pricing.status;
    return { pricing: status, basis, rateKey, ...caveats };
  }
  if (unit === "tokens" && input.usage === undefined && input.keysSent) {
    return { pricing: "no-usage", basis, rateKey };
  }
  const quantity: EstimatedQuantity = {
    keys: 0,
    requests: 0,
    inputTokens: input.usage?.inputTokens ?? 0,
    outputTokens: input.usage?.outputTokens ?? 0,
    sourceCharacters: input.sourceCharacters,
  };
  return {
    pricing: "priced",
    basis,
    rateKey,
    currency: pricing.currency,
    asOf: pricing.asOf,
    amount: costOf(quantity, pricing.rate),
    ...caveats,
  };
}

function keyedEntries(
  source: LocaleResource,
  config: VerbatraConfig,
  locale: string,
  keys: readonly string[],
): readonly TranslationEntry[] {
  const planned = new Map<string, TranslationEntry>();
  const entries: TranslationEntry[] = [];
  for (const key of keys) {
    const entry = source.entries.get(key);
    if (entry !== undefined) {
      entries.push(entry);
      continue;
    }
    if (planned.size === 0) {
      for (const item of planPluralGeneration(source, locale, config.format).items) {
        planned.set(item.targetKey, syntheticEntry(item));
      }
    }
    const synthetic = planned.get(key);
    if (synthetic !== undefined) {
      entries.push(synthetic);
    }
  }
  return entries;
}

export function sourceCharactersOfRun(
  source: LocaleResource,
  config: VerbatraConfig,
  summaries: readonly LocaleSummary[],
): number {
  let characters = 0;
  for (const summary of summaries) {
    const keys = [...summary.translated, ...summary.integrityMismatches, ...summary.generated];
    for (const entry of keyedEntries(source, config, summary.locale, keys)) {
      characters += entry.value.length;
    }
  }
  return characters;
}
