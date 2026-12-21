import type { LocaleResource } from "@verbatra/core";
import type { LocaleSummary, SdkNotice } from "../flow/summary.js";
import { LOCK_FILE_NAME } from "./lock-file.js";

export function heldKeysOf(source: LocaleResource, target: LocaleResource): ReadonlySet<string> {
  return new Set([...source.entries.keys(), ...target.entries.keys()]);
}

export function foreignLockKeys(
  baseline: ReadonlyMap<string, string>,
  heldKeys: ReadonlySet<string>,
  rewritten: Readonly<Record<string, string>> = {},
): readonly string[] {
  return [...baseline.keys()]
    .filter((key) => !heldKeys.has(key) && !Object.hasOwn(rewritten, key))
    .sort();
}

function lockEntriesDroppedNotice(locale: string, count: number): SdkNotice {
  return {
    code: "LOCK_ENTRIES_DROPPED",
    message:
      `${count} ${count === 1 ? "key" : "keys"} recorded for "${locale}" in ${LOCK_FILE_NAME} ` +
      `appear in neither the source file nor the "${locale}" file, so this run removed ` +
      `${count === 1 ? "its" : "their"} lock ${count === 1 ? "entry" : "entries"}. They were either ` +
      "deleted from both files or belong to another config in this directory. If another " +
      "config shares this directory, give each config its own project root with --cwd so they " +
      `stop sharing ${LOCK_FILE_NAME}.`,
  };
}

export function withLockEntriesDroppedNotice(
  summary: LocaleSummary,
  foreign: readonly string[],
): LocaleSummary {
  return foreign.length === 0
    ? summary
    : {
        ...summary,
        notices: [...summary.notices, lockEntriesDroppedNotice(summary.locale, foreign.length)],
      };
}
