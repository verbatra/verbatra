import type { TargetLayout } from "../locale-path/layout-index.js";
import { displayPath } from "./write-target.js";

/**
 * A translated key that sits in a target file other than the one its source key belongs to, so a
 * locale with several file patterns is out of sync until {@link translate} moves it. Reported by
 * {@link check} and {@link diff} only for a config with several `files.pattern` entries.
 */
export interface MisplacedKeyReport {
  /** The key, as every other key list names it. */
  readonly key: string;
  /** The target file the key belongs in, relative to the project root, because its source key lives in the matching source file. */
  readonly expectedIn: string;
  /** The target files that hold the key instead, relative to the project root, in config order. */
  readonly foundIn: readonly string[];
}

/**
 * A key present in two target files of one locale where the owning file also holds it. The owning
 * file's value wins in every view; the other copy is an orphan of its own file.
 */
export interface StrayCopyReport {
  /** The key. */
  readonly key: string;
  /** The owning target file, relative to the project root, whose value is the one in use. */
  readonly keptIn: string;
  /** The other target files holding a copy, relative to the project root. */
  readonly copiesIn: readonly string[];
}

/** The target files, relative to the project root, that hold an orphaned key. */
export interface OrphanFilesReport {
  /** The orphaned key, one of the locale's `orphaned` keys. */
  readonly key: string;
  /** The target files that hold it, relative to the project root, in config order. */
  readonly files: readonly string[];
}

export interface LocaleLayoutReport {
  readonly misplaced: readonly MisplacedKeyReport[];
  readonly strayCopies: readonly StrayCopyReport[];
  readonly orphanFiles: readonly OrphanFilesReport[];
}

export function layoutReportOf(
  target: TargetLayout,
  cwd: string,
  orphaned: readonly string[],
): LocaleLayoutReport {
  const files = target.patterns.map((pattern) => displayPath(pattern.path, cwd));
  const fileOf = (index: number): string => files[index] ?? "";
  const { findings } = target;
  return {
    misplaced: findings.misplaced.map((entry) => ({
      key: entry.key,
      expectedIn: fileOf(entry.ownerIndex),
      foundIn: entry.heldBy.map(fileOf),
    })),
    strayCopies: findings.strayCopies.map((entry) => ({
      key: entry.key,
      keptIn: fileOf(entry.ownerIndex),
      copiesIn: entry.copies.map(fileOf),
    })),
    orphanFiles: orphaned
      .flatMap((key) => {
        const heldBy = target.holders.get(key);
        return heldBy === undefined ? [] : [{ key, files: heldBy.map(fileOf) }];
      })
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  };
}
