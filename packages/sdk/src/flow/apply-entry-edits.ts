import { contentHash, type LocaleResource, type TranslationEntry } from "@verbatra/core";
import type { FormatAdapter } from "@verbatra/format-adapters";
import { fingerprintsFor } from "../cache/fingerprint.js";
import { feedTranslationMemory } from "../cache/translation-memory.js";
import type { VerbatraConfig } from "../config/schema.js";
import type { SdkFs } from "../fs.js";
import { assertLockFileReadable, updateLockFileLocale } from "../lock/lock-file.js";
import { settleProvenance } from "../lock/provenance-file.js";
import { readTarget } from "./diff-locales.js";
import type { EditEntryActor } from "./edit-entry.js";
import {
  gateCandidateValue,
  type IntegrityGateReason,
  type IntegrityGateRejection,
} from "./integrity-gate.js";
import { planKeyedWrites, writeKeyedFile } from "./keyed-write.js";

export interface EntryEdit {
  readonly key: string;
  readonly sourceEntry: TranslationEntry;
  readonly value: string;
  readonly origin: EditEntryActor;
  readonly stale: boolean;
}

export interface EntryEditsContext {
  readonly cwd: string;
  readonly config: VerbatraConfig;
  readonly adapter: FormatAdapter;
  readonly fs: SdkFs;
  readonly locale: string;
  readonly target?: LocaleResource;
}

export interface EntryEditsOptions<E extends EntryEdit> {
  readonly freshProvenance?: boolean;
  readonly extraGate?: (edit: E) => IntegrityGateRejection | undefined;
}

export type EntryEditOutcome =
  | { readonly accepted: true; readonly value: string }
  | {
      readonly accepted: false;
      readonly reason: IntegrityGateReason;
      readonly details?: readonly string[];
      readonly value: string;
    };

function refusalOutcome(
  gate: { readonly reason: IntegrityGateReason; readonly details?: readonly string[] },
  value: string,
): EntryEditOutcome {
  return {
    accepted: false,
    reason: gate.reason,
    ...(gate.details !== undefined ? { details: gate.details } : {}),
    value,
  };
}

function memoryAdditions(
  accepted: readonly EntryEdit[],
): Record<string, TranslationMemoryAddition> {
  const additions: Record<string, TranslationMemoryAddition> = {};
  for (const edit of accepted) {
    const hash = contentHash(edit.sourceEntry);
    additions[hash] = { contentHash: hash, value: edit.value, source: edit.sourceEntry.value };
  }
  return additions;
}

interface TranslationMemoryAddition {
  readonly contentHash: string;
  readonly value: string;
  readonly source: string;
}

export interface JudgedEdit<E extends EntryEdit> {
  readonly edit: E;
  readonly outcome: EntryEditOutcome;
}

export interface EntryEditFile {
  readonly file: string;
  readonly written: boolean;
}

export class EntryEditsFailure<E extends EntryEdit> extends Error {
  readonly judged: readonly JudgedEdit<E>[];
  readonly writtenKeys: ReadonlySet<string>;
  readonly files: readonly EntryEditFile[];

  constructor(
    judged: readonly JudgedEdit<E>[],
    written: { readonly keys: ReadonlySet<string>; readonly files: readonly EntryEditFile[] },
    cause: unknown,
  ) {
    super("The entry edits could not be completed.", { cause });
    this.name = "EntryEditsFailure";
    this.judged = judged;
    this.writtenKeys = written.keys;
    this.files = written.files;
  }

  get fileWritten(): boolean {
    return this.writtenKeys.size > 0;
  }
}

function judgeEdit<E extends EntryEdit>(
  context: EntryEditsContext,
  edit: E,
  options: EntryEditsOptions<E>,
): EntryEditOutcome {
  const gate = gateCandidateValue(edit.sourceEntry, edit.value, context.adapter, context.locale);
  const refusal = gate.accepted ? options.extraGate?.(edit) : gate;
  return refusal === undefined
    ? { accepted: true, value: edit.value }
    : refusalOutcome(refusal, edit.value);
}

async function readTargetOf(context: EntryEditsContext): Promise<LocaleResource> {
  const { cwd, config, adapter, fs, locale } = context;
  return context.target ?? (await readTarget(cwd, config, adapter, fs, locale));
}

export async function applyEntryEdit(
  context: EntryEditsContext,
  edit: EntryEdit,
): Promise<EntryEditOutcome> {
  const target = await readTargetOf(context);
  const outcome = judgeEdit(context, edit, {});
  if (outcome.accepted) {
    await assertLockFileReadable(context.cwd, context.fs);
    await commitAcceptedEdits(context, target, [edit], false, newProgress());
  }
  return outcome;
}

interface WriteProgress {
  readonly keys: Set<string>;
  files: EntryEditFile[];
}

function newProgress(): WriteProgress {
  return { keys: new Set(), files: [] };
}

export async function applyEntryEdits<E extends EntryEdit>(
  context: EntryEditsContext,
  edits: readonly E[],
  options: EntryEditsOptions<E> = {},
): Promise<readonly JudgedEdit<E>[]> {
  const target = await readTargetOf(context);
  const judged = edits.map((edit) => ({ edit, outcome: judgeEdit(context, edit, options) }));
  const accepted = judged.filter(({ outcome }) => outcome.accepted).map(({ edit }) => edit);
  if (accepted.length === 0) {
    return judged;
  }
  const progress = newProgress();
  try {
    await commitAcceptedEdits(
      context,
      target,
      accepted,
      options.freshProvenance === true,
      progress,
    );
  } catch (error) {
    throw new EntryEditsFailure(judged, { keys: progress.keys, files: progress.files }, error);
  }
  return judged;
}

async function commitAcceptedEdits(
  context: EntryEditsContext,
  target: LocaleResource,
  accepted: readonly EntryEdit[],
  freshProvenance: boolean,
  progress: WriteProgress,
): Promise<void> {
  const writes = accepted.map((edit) => ({
    key: edit.key,
    entry: { ...edit.sourceEntry, value: edit.value },
  }));
  const { files, multi } = await planKeyedWrites(context, target, writes);
  progress.files = multi ? files.map((file) => ({ file: file.label, written: false })) : [];
  for (const [position, file] of files.entries()) {
    await writeKeyedFile(context, file);
    for (const { key } of file.writes) {
      progress.keys.add(key);
    }
    progress.files = progress.files.map((entry, at) =>
      at === position ? { ...entry, written: true } : entry,
    );
    const keys = new Set(file.writes.map((write) => write.key));
    await recordAcceptedEdits(
      context,
      accepted.filter((edit) => keys.has(edit.key)),
      freshProvenance,
    );
  }
}

async function recordAcceptedEdits(
  context: EntryEditsContext,
  accepted: readonly EntryEdit[],
  freshProvenance: boolean,
): Promise<void> {
  const { cwd, config, adapter, fs, locale } = context;
  const current = accepted.filter((edit) => !edit.stale);
  const lockEntries = Object.fromEntries(
    current.map((edit) => [edit.key, contentHash(edit.sourceEntry)]),
  );
  const provenance = settleProvenance(
    new Map(accepted.map((edit) => [edit.key, { origin: edit.origin, value: edit.value }])),
    await readTarget(cwd, config, adapter, fs, locale),
  );
  await updateLockFileLocale(
    cwd,
    fs,
    locale,
    { mode: "merge", entries: lockEntries },
    freshProvenance
      ? { ...provenance, replace: new Set(accepted.map((edit) => edit.key)) }
      : provenance,
  );

  await feedTranslationMemory(
    cwd,
    fs,
    fingerprintsFor(config),
    new Map(current.length === 0 ? [] : [[locale, memoryAdditions(current)]]),
  );
}
