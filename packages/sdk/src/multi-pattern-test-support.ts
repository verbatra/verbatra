import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { expect } from "vitest";
import type { VerbatraConfig } from "./config/schema.js";
import { exportWorkbook } from "./flow/workbook/export-workbook.js";

export interface MailUnit {
  readonly id: string;
  readonly directory: string;
  readonly source: Readonly<Record<string, unknown>>;
  readonly seeded: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export const MAIL_SOURCE_LOCALE = "de";
export const MAIL_TARGET_LOCALES: readonly string[] = ["en", "fr"];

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
  },
  {
    id: "shared",
    directory: "src/shared/infrastructure/templates/translations",
    source: { footer: "Gesendet mit Verbatra", unsubscribe: "Abmelden" },
    seeded: { en: { unsubscribe: "Unsubscribe" } },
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
    seeded: {},
  },
];

export function unitPattern(unit: MailUnit): string {
  return `${unit.directory}/{locale}/mail.json`;
}

export function mailConfig(units: readonly MailUnit[]): VerbatraConfig {
  const patterns = units.map(unitPattern);
  const [only] = patterns;
  return {
    sourceLocale: MAIL_SOURCE_LOCALE,
    targetLocales: [...MAIL_TARGET_LOCALES],
    format: "i18next-json",
    files: { pattern: patterns.length === 1 && only !== undefined ? only : patterns },
    provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
  } as VerbatraConfig;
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
  readonly provenance: unknown;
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
  return out.replace(TIMESTAMP, "<TIMESTAMP>").replace(/"durationMs":\s*\d+/g, '"durationMs":0');
}

function normalizeDelimited(text: string): string {
  const [header, ...rows] = text.split("\n").filter((line) => line !== "");
  return [header, ...rows.sort()].join("\n");
}

function parseOrAbsent(text: string | undefined, roots: readonly string[]): unknown {
  return text === undefined ? null : JSON.parse(normalizeText(text, roots));
}

async function collect(root: string, result: unknown): Promise<HarnessArtifacts> {
  const roots = [root];
  const files: Record<string, string> = {};
  let lock: string | undefined;
  let provenance: string | undefined;
  let cache: string | undefined;
  for (const file of await listFiles(root)) {
    const text = await readFile(join(root, file), "utf8");
    if (file === LOCK_FILE) {
      lock = text;
    } else if (file === PROVENANCE_FILE) {
      provenance = text;
    } else if (file === CACHE_FILE) {
      cache = text;
    } else {
      files[file] = file.endsWith(".csv")
        ? normalizeDelimited(normalizeText(text, roots))
        : normalizeText(text, roots);
    }
  }
  return {
    result: JSON.parse(normalizeText(JSON.stringify(result ?? null), roots)),
    files,
    lock: parseOrAbsent(lock, roots),
    provenance: parseOrAbsent(provenance, roots),
    cache: parseOrAbsent(cache, roots),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasLocale(value: unknown): value is Record<string, unknown> & { locale: string } {
  return isRecord(value) && typeof value.locale === "string";
}

function sortedByJson(values: readonly unknown[]): unknown[] {
  return [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function mergeArrays(values: readonly (readonly unknown[])[]): unknown {
  const all = values.flat();
  if (all.length > 0 && all.every(hasLocale)) {
    const byLocale = new Map<string, unknown[]>();
    for (const item of all) {
      byLocale.set(item.locale, [...(byLocale.get(item.locale) ?? []), item]);
    }
    return [...byLocale.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, group]) => mergeSummaries(group));
  }
  return sortedByJson(all);
}

function mergeRecords(values: readonly Record<string, unknown>[]): unknown {
  const keys = [...new Set(values.flatMap((value) => Object.keys(value)))].sort();
  return Object.fromEntries(
    keys.map((key) => [
      key,
      mergeSummaries(values.flatMap((value) => (key in value ? [value[key]] : []))),
    ]),
  );
}

export function mergeSummaries(values: readonly unknown[]): unknown {
  const [first] = values;
  if (values.every((value) => typeof value === "number")) {
    return (values as readonly number[]).reduce((sum, value) => sum + value, 0);
  }
  if (values.every(Array.isArray)) {
    return mergeArrays(values as readonly (readonly unknown[])[]);
  }
  if (values.every(isRecord)) {
    return mergeRecords(values);
  }
  const distinct = [...new Set(values.map((value) => JSON.stringify(value)))];
  return distinct.length === 1 ? first : { mixed: distinct };
}

function deepUnion(left: unknown, right: unknown): unknown {
  if (isRecord(left) && isRecord(right)) {
    const out: Record<string, unknown> = { ...left };
    for (const [key, value] of Object.entries(right)) {
      out[key] = key in left ? deepUnion(left[key], value) : value;
    }
    return out;
  }
  if (JSON.stringify(left) !== JSON.stringify(right)) {
    throw new Error(
      `I2 harness: conflicting values ${JSON.stringify(left)} and ${JSON.stringify(right)}`,
    );
  }
  return left;
}

export function unionArtifacts(parts: readonly HarnessArtifacts[]): HarnessArtifacts {
  const files: Record<string, string> = {};
  for (const part of parts) {
    for (const [file, text] of Object.entries(part.files)) {
      const held = files[file];
      files[file] =
        held === undefined || held === text
          ? text
          : file.endsWith(".csv")
            ? normalizeDelimited(`${held}\n${text.split("\n").slice(1).join("\n")}`)
            : `${held}\n<COLLISION>\n${text}`;
    }
  }
  const present = (pick: (part: HarnessArtifacts) => unknown): unknown[] =>
    parts.map(pick).filter((value) => value !== null);
  const merged = (pick: (part: HarnessArtifacts) => unknown): unknown => {
    const values = present(pick);
    return values.length === 0 ? null : values.reduce(deepUnion);
  };
  return {
    result: mergeSummaries(parts.map((part) => part.result)),
    files,
    lock: merged((part) => part.lock),
    provenance: merged((part) => part.provenance),
    cache: merged((part) => part.cache),
  };
}

async function buildHandoffs(
  units: readonly MailUnit[],
  singleRoots: readonly string[],
  arrayRoot: string,
): Promise<readonly string[]> {
  const scratch = await mkdtemp(join(tmpdir(), "verbatra-i2-handoff-"));
  const perUnit: string[] = [];
  const merged = new Map<string, string[]>();
  for (const [index, unit] of units.entries()) {
    const root = join(scratch, unit.id);
    await seedMailProject(root, [unit]);
    const out = join(root, "export");
    await exportWorkbook({ config: mailConfig([unit]), cwd: root, format: "csv", out });
    for (const file of (await readdir(out)).sort()) {
      const lines = (await readFile(join(out, file), "utf8")).split("\n").filter((l) => l !== "");
      const [header, ...rows] = lines;
      const filled = rows.map((row) => fillTranslation(row, file.replace(/\.csv$/, "")));
      const target = join(singleRoots[index] ?? root, "handoff");
      await mkdir(target, { recursive: true });
      await writeFile(join(target, file), `${[header, ...filled].join("\n")}\n`, "utf8");
      merged.set(file, [
        ...(merged.get(file) ?? []),
        ...(header === undefined ? [] : [header]),
        ...filled,
      ]);
    }
    perUnit.push(join(singleRoots[index] ?? root, "handoff"));
  }
  const arrayTarget = join(arrayRoot, "handoff");
  await mkdir(arrayTarget, { recursive: true });
  for (const [file, lines] of merged) {
    const [header] = lines;
    const rows = lines.filter((line) => line !== header);
    await writeFile(join(arrayTarget, file), `${[header, ...rows].join("\n")}\n`, "utf8");
  }
  await rm(scratch, { recursive: true, force: true });
  return perUnit;
}

function fillTranslation(row: string, locale: string): string {
  const cells = row.split(",");
  cells[4] = `${locale.toUpperCase()}: ${cells[1] ?? ""}`;
  return cells.join(",");
}

interface Project {
  readonly units: readonly MailUnit[];
  readonly arrayRoot: string;
  readonly singleRoots: readonly string[];
  readonly withHandoff: boolean;
}

async function withProject<T>(
  options: HarnessOptions,
  body: (project: Project) => Promise<T>,
): Promise<T> {
  const units = options.units ?? MAIL_UNITS;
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
    singles.push(await collect(cwd, await flow(contextOf(project, unit.id, cwd, [unit]))));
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
    return {
      array: await collect(project.arrayRoot, arrayResult),
      singles,
      union: unionArtifacts(singles),
    };
  });
}

export function expectArrayEqualsSingles(outcome: HarnessOutcome): void {
  expect(outcome.array.files).toEqual(outcome.union.files);
  expect(outcome.array.lock).toEqual(outcome.union.lock);
  expect(outcome.array.provenance).toEqual(outcome.union.provenance);
  expect(outcome.array.cache).toEqual(outcome.union.cache);
  expect(mergeSummaries([outcome.array.result])).toEqual(outcome.union.result);
}
