import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { expect } from "vitest";
import type { VerbatraConfig } from "./config/schema.js";
import { exportWorkbook } from "./flow/workbook/export-workbook.js";
import { type ProvenanceFile, serializeProvenanceFile } from "./lock/provenance-file.js";
import { baseConfig } from "./test-support.js";

export interface MailUnit {
  readonly id: string;
  readonly directory: string;
  readonly source: Readonly<Record<string, unknown>>;
  readonly seeded: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly lock?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly provenance?: ProvenanceFile["locales"];
}

export const MAIL_SOURCE_LOCALE = "de";
export const MAIL_TARGET_LOCALES: readonly string[] = ["en", "fr"];

const STALE_HASH = "0000000000000001";

export const MAIL_UNITS: readonly MailUnit[] = [
  {
    id: "credentials",
    directory: "src/identity/credentials/infrastructure/templates/translations",
    source: {
      verifyEmail: {
        subject: "Bestaetige deine E-Mail-Adresse",
        body: "Hallo {{name}} bitte bestaetige dein Konto.",
      },
      resetPassword: { subject: "Passwort zuruecksetzen" },
    },
    seeded: { en: { resetPassword: { subject: "Reset password" } } },
    lock: { en: { "resetPassword.subject": STALE_HASH } },
    provenance: {
      en: {
        "resetPassword.subject": {
          origin: "human",
          valueHash: "0000000000000002",
          reviewState: "unreviewed",
        },
      },
    },
  },
  {
    id: "shared",
    directory: "src/shared/infrastructure/templates/translations",
    source: {
      footer: "Gesendet mit Verbatra",
      unsubscribe: "Abmelden",
      digest_one: "{{count}} neue Nachricht",
      digest_other: "{{count}} neue Nachrichten",
    },
    seeded: { en: { unsubscribe: "Unsubscribe", footer: "Sent with Verbatra" } },
    lock: { en: { footer: STALE_HASH } },
  },
  {
    id: "alerting",
    directory: "src/alerting/infrastructure/templates/translations",
    source: {
      incident: {
        subject: "Vorfall {{id}} eroeffnet",
        body: "Der Dienst {{service}} ist gestoert.",
      },
    },
    seeded: { en: { legacy: "Old notice" } },
  },
];

export function unitPattern(unit: MailUnit): string {
  return `${unit.directory}/{locale}/mail.json`;
}

export function mailConfig(units: readonly MailUnit[]): VerbatraConfig {
  const patterns = units.map(unitPattern);
  const [only] = patterns;
  return baseConfig({
    sourceLocale: MAIL_SOURCE_LOCALE,
    targetLocales: [...MAIL_TARGET_LOCALES],
    files: { pattern: patterns.length === 1 && only !== undefined ? only : patterns },
    generatePlurals: true,
  });
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function put(root: string, file: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), content, "utf8");
}

export async function seedMailProject(root: string, units: readonly MailUnit[]): Promise<void> {
  for (const unit of units) {
    await put(root, `${unit.directory}/${MAIL_SOURCE_LOCALE}/mail.json`, json(unit.source));
    for (const [locale, entries] of Object.entries(unit.seeded)) {
      await put(root, `${unit.directory}/${locale}/mail.json`, json(entries));
    }
  }
  const lock = units.map((unit) => unit.lock ?? {}).reduce(deepUnion, {});
  const provenance = units.map((unit) => unit.provenance ?? {}).reduce(deepUnion, {});
  if (Object.keys(lock).length > 0) {
    await put(
      root,
      "verbatra.lock.json",
      serializeLock({ version: 1, locales: lock as Record<string, Record<string, string>> }),
    );
  }
  if (Object.keys(provenance).length > 0) {
    await put(
      root,
      "verbatra.provenance.json",
      serializeProvenanceFile({ version: 1, locales: provenance as ProvenanceFile["locales"] }),
    );
  }
  await put(root, ".verbatrarc.json", json(mailConfig(units)));
}

export interface HarnessContext {
  readonly label: string;
  readonly cwd: string;
  readonly config: VerbatraConfig;
  readonly handoff?: string;
}

export type HarnessFlow = (context: HarnessContext) => Promise<unknown>;

export interface HarnessArtifacts {
  readonly result: unknown;
  readonly files: Readonly<Record<string, string>>;
  readonly lock: unknown;
  readonly lockText: string | null;
  readonly provenance: unknown;
  readonly provenanceText: string | null;
  readonly cache: unknown;
}

export interface HarnessOptions {
  readonly handoff?: boolean;
  readonly units?: readonly MailUnit[];
}

export interface HarnessOutcome {
  readonly array: HarnessArtifacts;
  readonly singles: readonly HarnessArtifacts[];
  readonly union: HarnessArtifacts;
}

const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const DURATION = /"durationMs":\s*\d+/g;
const LOCK_FILE = "verbatra.lock.json";
const PROVENANCE_FILE = "verbatra.provenance.json";
const CACHE_FILE = "verbatra.cache.json";
const TRANSIENT_STATE = /^\.verbatra-local\/run-/;
const NOT_ARTIFACTS = new Set([".verbatrarc.json", "handoff"]);

async function listFiles(root: string): Promise<readonly string[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter((file) => !NOT_ARTIFACTS.has(file.split("/")[0] ?? file))
    .filter((file) => !TRANSIENT_STATE.test(file))
    .sort();
}

function normalizeText(text: string, roots: readonly string[]): string {
  let out = text;
  for (const root of roots) {
    out = out.split(root).join("<ROOT>");
  }
  return out.replace(TIMESTAMP, "<TIMESTAMP>").replace(DURATION, '"durationMs":0');
}

function sortedDelimited(text: string): string {
  const [header, ...rows] = text.split("\n").filter((line) => line !== "");
  return `${[header, ...rows.sort()].join("\n")}\n`;
}

function parseOrAbsent(text: string | null): unknown {
  return text === null ? null : JSON.parse(text);
}

export async function collectArtifacts(root: string, result: unknown): Promise<HarnessArtifacts> {
  const roots = [root];
  const files: Record<string, string> = {};
  let lockText: string | null = null;
  let provenanceText: string | null = null;
  let cacheText: string | null = null;
  for (const file of await listFiles(root)) {
    const text = normalizeText(await readFile(join(root, file), "utf8"), roots);
    if (file === LOCK_FILE) {
      lockText = text;
    } else if (file === PROVENANCE_FILE) {
      provenanceText = text;
    } else if (file === CACHE_FILE) {
      cacheText = text;
    } else {
      files[file] = text;
    }
  }
  return {
    result: JSON.parse(normalizeText(JSON.stringify(result ?? null), roots)),
    files,
    lock: parseOrAbsent(lockText),
    lockText,
    provenance: parseOrAbsent(provenanceText),
    provenanceText,
    cache: parseOrAbsent(cacheText),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasLocale(value: unknown): value is Record<string, unknown> & { locale: string } {
  return isRecord(value) && typeof value.locale === "string";
}

const LOCALE_ID_LISTS = new Set(["succeeded", "partial", "failed"]);
const STATUS_ORDER = ["succeeded", "partial", "failed"];
const IDENTICAL_FIELDS = new Set(["dryRun", "mode", "locale", "path", "format", "version"]);

function byJson(a: unknown, b: unknown): number {
  return JSON.stringify(a).localeCompare(JSON.stringify(b));
}

function fail(field: string, why: string): never {
  throw new Error(`I2 harness: no merge rule for field "${field}" (${why}); add one`);
}

function allOf<T>(
  values: readonly unknown[],
  guard: (value: unknown) => value is T,
): values is T[] {
  return values.length > 0 && values.every(guard);
}

const isNumber = (value: unknown): value is number => typeof value === "number";
const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isArray = (value: unknown): value is unknown[] => Array.isArray(value);

function uniqueInOrder(values: readonly unknown[]): unknown[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const id = JSON.stringify(value);
    return seen.has(id) ? false : (seen.add(id), true);
  });
}

function noticeId(notice: unknown): string {
  const record = isRecord(notice) ? notice : {};
  return JSON.stringify([record.code, record.locale, record.message]);
}

function mergeNotices(lists: readonly unknown[][]): unknown[] {
  const seen = new Set<string>();
  return lists.flat().filter((notice) => {
    const id = noticeId(notice);
    return seen.has(id) ? false : (seen.add(id), true);
  });
}

function mergeStatus(values: readonly string[]): string {
  const ranks = values.map((value) => STATUS_ORDER.indexOf(value));
  if (ranks.includes(-1)) {
    fail("status", `unknown status in ${JSON.stringify(values)}`);
  }
  return STATUS_ORDER[Math.max(...ranks)] ?? fail("status", "empty");
}

function mergeLocaleEntries(
  items: readonly (Record<string, unknown> & { locale: string })[],
): unknown[] {
  const byLocale = new Map<string, Record<string, unknown>[]>();
  for (const item of items) {
    byLocale.set(item.locale, [...(byLocale.get(item.locale) ?? []), item]);
  }
  return [...byLocale.values()].map((group) => mergeRecords(group));
}

function mergeArrayField(field: string, lists: readonly unknown[][]): unknown {
  if (LOCALE_ID_LISTS.has(field)) {
    return uniqueInOrder(lists.flat());
  }
  if (field === "notices") {
    return mergeNotices(lists);
  }
  const all = lists.flat();
  if (all.every(hasLocale)) {
    return mergeLocaleEntries(all);
  }
  if (all.every(isString)) {
    return [...all].sort();
  }
  if (all.every(isRecord)) {
    return [...all].sort(byJson);
  }
  return fail(field, "array of mixed or unsupported items");
}

export function mergeField(field: string, values: readonly unknown[]): unknown {
  if (field === "inSync" && allOf(values, isBoolean)) {
    return values.every(Boolean);
  }
  if (field === "hasPendingChanges" && allOf(values, isBoolean)) {
    return values.some(Boolean);
  }
  if (field === "status" && allOf(values, isString)) {
    return mergeStatus(values);
  }
  if (IDENTICAL_FIELDS.has(field)) {
    return requireIdentical(field, values);
  }
  if (allOf(values, isArray)) {
    return mergeArrayField(field, values);
  }
  if (allOf(values, isNumber)) {
    return values.reduce((sum, value) => sum + value, 0);
  }
  if (allOf(values, isRecord)) {
    return mergeRecords(values);
  }
  return requireIdentical(field, values);
}

function requireIdentical(field: string, values: readonly unknown[]): unknown {
  const distinct = uniqueInOrder(values);
  return distinct.length === 1
    ? distinct[0]
    : fail(field, `values differ: ${JSON.stringify(distinct)}`);
}

function mergeRecords(values: readonly Record<string, unknown>[]): Record<string, unknown> {
  const keys = [...new Set(values.flatMap((value) => Object.keys(value)))];
  return Object.fromEntries(
    keys.map((key) => [
      key,
      mergeField(
        key,
        values.flatMap((value) => (key in value ? [value[key]] : [])),
      ),
    ]),
  );
}

export function mergeSingleResults(results: readonly unknown[]): unknown {
  if (allOf(results, isRecord)) {
    return mergeRecords(results);
  }
  return fail("<result>", "results are not records");
}

export function canonicalResult(value: unknown, field = ""): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalResult(item));
    if (LOCALE_ID_LISTS.has(field) || field === "locales") {
      return items;
    }
    return items.every(isString) ? [...items].sort() : [...items].sort(byJson);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, canonicalResult(child, key)]),
    );
  }
  return value;
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function serializeLock(lock: {
  readonly version: number;
  readonly locales: Record<string, Record<string, string>>;
}): string {
  const locales: Record<string, unknown> = {};
  for (const [locale, entries] of Object.entries(sortRecord(lock.locales))) {
    locales[locale] = sortRecord(entries);
  }
  return `${JSON.stringify({ version: lock.version, locales }, null, 2)}\n`;
}

export function deepUnion(left: unknown, right: unknown): Record<string, unknown> {
  if (!isRecord(left) || !isRecord(right)) {
    throw new Error("I2 harness: deepUnion needs two records");
  }
  const out: Record<string, unknown> = { ...left };
  for (const [key, value] of Object.entries(right)) {
    if (!(key in left)) {
      out[key] = value;
    } else if (isRecord(left[key]) && isRecord(value)) {
      out[key] = deepUnion(left[key], value);
    } else if (JSON.stringify(left[key]) !== JSON.stringify(value)) {
      throw new Error(
        `I2 harness: conflicting values ${JSON.stringify(left[key])} and ${JSON.stringify(value)} at "${key}"`,
      );
    }
  }
  return out;
}

function unionState(values: readonly unknown[]): unknown {
  const present = values.filter(isRecord);
  return present.length === 0 ? null : present.reduce(deepUnion);
}

function unionFiles(parts: readonly HarnessArtifacts[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const part of parts) {
    for (const [file, text] of Object.entries(part.files)) {
      const held = files[file];
      if (held === undefined || held === text) {
        files[file] = text;
      } else if (file.endsWith(".csv")) {
        files[file] = sortedDelimited(`${held}${text.split("\n").slice(1).join("\n")}`);
      } else {
        files[file] = `${held}\n<COLLISION>\n${text}`;
      }
    }
  }
  return files;
}

export function unionArtifacts(parts: readonly HarnessArtifacts[]): HarnessArtifacts {
  const lock = unionState(parts.map((part) => part.lock)) as Record<string, unknown> | null;
  const provenance = unionState(parts.map((part) => part.provenance)) as Record<
    string,
    unknown
  > | null;
  return {
    result: canonicalResult(mergeSingleResults(parts.map((part) => part.result))),
    files: unionFiles(parts),
    lock,
    lockText: lock === null ? null : serializeLock(lock as Parameters<typeof serializeLock>[0]),
    provenance,
    provenanceText:
      provenance === null ? null : serializeProvenanceFile(provenance as unknown as ProvenanceFile),
    cache: unionState(parts.map((part) => part.cache)),
  };
}

function fillTranslation(row: string, locale: string): string {
  const cells = row.split(",");
  cells[4] = `${locale.toUpperCase()}: ${cells[1] ?? ""}`;
  return cells.join(",");
}

async function buildHandoffs(
  units: readonly MailUnit[],
  singleRoots: readonly string[],
  arrayRoot: string,
): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "verbatra-i2-handoff-"));
  try {
    const merged = new Map<string, { header: string; rows: string[] }>();
    for (const [index, unit] of units.entries()) {
      const singleRoot = singleRoots[index];
      if (singleRoot === undefined) {
        throw new Error(`I2 harness: no single-pattern root for unit "${unit.id}"`);
      }
      const root = join(scratch, unit.id);
      await seedMailProject(root, [unit]);
      const out = join(root, "export");
      await exportWorkbook({ config: mailConfig([unit]), cwd: root, format: "csv", out });
      const target = join(singleRoot, "handoff");
      await mkdir(target, { recursive: true });
      for (const file of (await readdir(out)).filter((name) => name.endsWith(".csv")).sort()) {
        const [header = "", ...rows] = (await readFile(join(out, file), "utf8"))
          .split("\n")
          .filter((line) => line !== "");
        const filled = rows.map((row) => fillTranslation(row, file.replace(/\.csv$/, "")));
        await writeFile(join(target, file), `${[header, ...filled].join("\n")}\n`, "utf8");
        const held = merged.get(file) ?? { header, rows: [] };
        merged.set(file, { header, rows: [...held.rows, ...filled] });
      }
    }
    const arrayTarget = join(arrayRoot, "handoff");
    await mkdir(arrayTarget, { recursive: true });
    for (const [file, { header, rows }] of merged) {
      await writeFile(join(arrayTarget, file), `${[header, ...rows].join("\n")}\n`, "utf8");
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

interface Project {
  readonly units: readonly MailUnit[];
  readonly arrayRoot: string;
  readonly singleRoots: readonly string[];
  readonly withHandoff: boolean;
}

function expectI2Conditions(units: readonly MailUnit[]): void {
  for (const config of [mailConfig(units), ...units.map((unit) => mailConfig([unit]))]) {
    expect(config.maxTokens).toBeUndefined();
    expect(config.budgetBehavior).toBeUndefined();
    expect(config.fuzzyCache).toBeUndefined();
  }
}

async function expectNoCacheFile(roots: readonly string[]): Promise<void> {
  for (const root of roots) {
    expect(await listFiles(root)).not.toContain(CACHE_FILE);
  }
}

async function withProject<T>(
  options: HarnessOptions,
  body: (project: Project) => Promise<T>,
): Promise<T> {
  const units = options.units ?? MAIL_UNITS;
  expectI2Conditions(units);
  const base = await mkdtemp(join(tmpdir(), "verbatra-i2-"));
  try {
    const arrayRoot = join(base, "array");
    await seedMailProject(arrayRoot, units);
    const singleRoots = units.map((unit) => join(base, "single", unit.id));
    for (const [index, unit] of units.entries()) {
      await seedMailProject(singleRoots[index] ?? "", [unit]);
    }
    const withHandoff = options.handoff === true;
    if (withHandoff) {
      await buildHandoffs(units, singleRoots, arrayRoot);
    }
    await expectNoCacheFile([arrayRoot, ...singleRoots]);
    return await body({ units, arrayRoot, singleRoots, withHandoff });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

function contextOf(
  project: Project,
  label: string,
  cwd: string,
  units: readonly MailUnit[],
): HarnessContext {
  return {
    label,
    cwd,
    config: mailConfig(units),
    ...(project.withHandoff ? { handoff: join(cwd, "handoff") } : {}),
  };
}

async function runSinglesIn(project: Project, flow: HarnessFlow): Promise<HarnessArtifacts[]> {
  const singles: HarnessArtifacts[] = [];
  for (const [index, unit] of project.units.entries()) {
    const cwd = project.singleRoots[index] ?? "";
    singles.push(await collectArtifacts(cwd, await flow(contextOf(project, unit.id, cwd, [unit]))));
  }
  return singles;
}

export async function runSingles(
  flow: HarnessFlow,
  options: HarnessOptions = {},
): Promise<readonly HarnessArtifacts[]> {
  return withProject(options, (project) => runSinglesIn(project, flow));
}

export async function runI2(
  flow: HarnessFlow,
  options: HarnessOptions = {},
): Promise<HarnessOutcome> {
  return withProject(options, async (project) => {
    const singles = await runSinglesIn(project, flow);
    const arrayResult = await flow(contextOf(project, "array", project.arrayRoot, project.units));
    const array = await collectArtifacts(project.arrayRoot, arrayResult);
    return {
      array: { ...array, result: canonicalResult(array.result) },
      singles,
      union: unionArtifacts(singles),
    };
  });
}

function collectCouplingFields(value: unknown, into: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectCouplingFields(item, into);
    }
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key === "cacheHits" || key === "fuzzyHits") {
        into.push(child);
      }
      collectCouplingFields(child, into);
    }
  }
}

function expectLocaleEntriesUnique(result: unknown): void {
  const locales = isRecord(result) && Array.isArray(result.locales) ? result.locales : [];
  const ids = locales.filter(hasLocale).map((entry) => entry.locale);
  expect(new Set(ids).size).toBe(ids.length);
}

export function expectArrayEqualsSingles(outcome: HarnessOutcome): void {
  const coupling: unknown[] = [];
  collectCouplingFields(outcome.array.result, coupling);
  collectCouplingFields(outcome.union.result, coupling);
  for (const field of coupling) {
    expect(field).toEqual([]);
  }
  expectLocaleEntriesUnique(outcome.array.result);
  expect(outcome.array.files).toEqual(outcome.union.files);
  expect(outcome.array.lock).toEqual(outcome.union.lock);
  expect(outcome.array.lockText).toBe(outcome.union.lockText);
  expect(outcome.array.provenance).toEqual(outcome.union.provenance);
  expect(outcome.array.provenanceText).toBe(outcome.union.provenanceText);
  expect(outcome.array.cache).toEqual(outcome.union.cache);
  expect(outcome.array.result).toEqual(outcome.union.result);
}
