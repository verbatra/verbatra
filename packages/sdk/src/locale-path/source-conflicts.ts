import {
  decodeKeyToSegments,
  decodePathKey,
  pluralBaseKey,
  type ReadResult,
} from "@verbatra/format-adapters";
import { SdkError } from "../errors.js";

export interface SourceFileView {
  readonly label: string;
  readonly read: ReadResult;
}

interface Claim {
  readonly file: number;
  readonly key: string;
}

interface ClaimIndex {
  readonly leaves: Map<string, Claim>;
  readonly branches: Map<string, Claim>;
}

const CONFLICT_TAIL = "Each source key must live in exactly one source file.";

function keysOf(read: ReadResult): string[] {
  return [...read.resource.entries.keys(), ...read.excludedLeafPaths];
}

function conflict(message: string): SdkError {
  return new SdkError("SOURCE_KEY_CONFLICT", `${message} ${CONFLICT_TAIL}`);
}

function sameKeyMessage(claim: Claim, file: number, files: readonly SourceFileView[]): string {
  const first = files[claim.file]?.label ?? "";
  const second = files[file]?.label ?? "";
  return `The source key "${decodePathKey(claim.key)}" is defined in both ${first} and ${second}.`;
}

function nestedKeyMessage(leaf: Claim, branch: Claim, files: readonly SourceFileView[]): string {
  const leafLabel = files[leaf.file]?.label ?? "";
  const branchLabel = files[branch.file]?.label ?? "";
  return `The source key "${decodePathKey(leaf.key)}" in ${leafLabel} is a value, but the key "${decodePathKey(branch.key)}" in ${branchLabel} is nested under it.`;
}

function clash(
  index: ClaimIndex,
  path: string,
  prefixes: readonly string[],
  claim: Claim,
  files: readonly SourceFileView[],
): string | undefined {
  const same = index.leaves.get(path);
  if (same !== undefined && same.file !== claim.file) {
    return sameKeyMessage(same, claim.file, files);
  }
  const below = index.branches.get(path);
  if (below !== undefined && below.file !== claim.file) {
    return nestedKeyMessage(claim, below, files);
  }
  for (const prefix of prefixes) {
    const above = index.leaves.get(prefix);
    if (above !== undefined && above.file !== claim.file) {
      return nestedKeyMessage(above, claim, files);
    }
  }
  return undefined;
}

function properPrefixes(segments: readonly string[]): string[] {
  const prefixes: string[] = [];
  for (let end = 1; end < segments.length; end += 1) {
    prefixes.push(segments.slice(0, end).join("."));
  }
  return prefixes;
}

function register(
  index: ClaimIndex,
  path: string,
  prefixes: readonly string[],
  claim: Claim,
): void {
  if (!index.leaves.has(path)) {
    index.leaves.set(path, claim);
  }
  for (const prefix of prefixes) {
    if (!index.branches.has(prefix)) {
      index.branches.set(prefix, claim);
    }
  }
}

function assertKeysDisjoint(files: readonly SourceFileView[]): void {
  const index: ClaimIndex = { leaves: new Map(), branches: new Map() };
  files.forEach((file, fileIndex) => {
    for (const key of keysOf(file.read)) {
      const segments = decodeKeyToSegments(key);
      const path = segments.join(".");
      const prefixes = properPrefixes(segments);
      const claim = { file: fileIndex, key };
      const message = clash(index, path, prefixes, claim, files);
      if (message !== undefined) {
        throw conflict(message);
      }
      register(index, path, prefixes, claim);
    }
  });
}

function assertPluralFamiliesWhole(files: readonly SourceFileView[]): void {
  const families = new Map<string, number>();
  files.forEach((file, fileIndex) => {
    const seen = new Set<string>();
    for (const key of file.read.resource.entries.keys()) {
      const rawBase = pluralBaseKey(key);
      if (rawBase === undefined) {
        continue;
      }
      const base = decodeKeyToSegments(rawBase).join(".");
      if (seen.has(base)) {
        continue;
      }
      seen.add(base);
      const holder = families.get(base);
      if (holder !== undefined) {
        const first = files[holder]?.label ?? "";
        throw new SdkError(
          "SOURCE_KEY_CONFLICT",
          `The plural family "${base}" has forms in both ${first} and ${file.label}. A plural family must live in one source file.`,
        );
      }
      families.set(base, fileIndex);
    }
  });
}

export function assertSourceFilesDisjoint(files: readonly SourceFileView[]): void {
  assertKeysDisjoint(files);
  assertPluralFamiliesWhole(files);
}
