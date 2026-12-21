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
  readonly label: string;
  readonly key: string;
  readonly excluded: boolean;
}

interface ClaimIndex {
  readonly leaves: Map<string, Claim>;
  readonly branches: Map<string, Claim>;
  readonly effective: Map<string, Claim>;
}

const CONFLICT_TAIL = "Each source key must live in exactly one source file.";

function conflict(message: string): SdkError {
  return new SdkError("SOURCE_KEY_CONFLICT", `${message} ${CONFLICT_TAIL}`);
}

function sameKeyMessage(first: Claim, second: Claim): string {
  return `The source key "${decodePathKey(first.key)}" is defined in both ${first.label} and ${second.label}.`;
}

function nestedKeyMessage(leaf: Claim, branch: Claim): string {
  return `The source key "${decodePathKey(leaf.key)}" in ${leaf.label} is a value, but the key "${decodePathKey(branch.key)}" in ${branch.label} is nested under it.`;
}

function elsewhere(found: Claim | undefined, claim: Claim): found is Claim {
  return found !== undefined && found.file !== claim.file;
}

function segmentKey(segments: readonly string[]): string {
  return JSON.stringify(segments);
}

function clash(index: ClaimIndex, segments: readonly string[], claim: Claim): string | undefined {
  const same = index.leaves.get(segmentKey(segments));
  if (elsewhere(same, claim) && !(same.excluded && claim.excluded)) {
    return sameKeyMessage(same, claim);
  }
  const alias = index.effective.get(segments.join("."));
  if (elsewhere(alias, claim) && alias.key !== claim.key) {
    return sameKeyMessage(alias, claim);
  }
  const below = index.branches.get(segmentKey(segments));
  if (elsewhere(below, claim)) {
    return nestedKeyMessage(claim, below);
  }
  for (let end = 1; end < segments.length; end += 1) {
    const above = index.leaves.get(segmentKey(segments.slice(0, end)));
    if (elsewhere(above, claim)) {
      return nestedKeyMessage(above, claim);
    }
  }
  return undefined;
}

function register(index: ClaimIndex, segments: readonly string[], claim: Claim): void {
  const leaf = segmentKey(segments);
  if (!index.leaves.has(leaf)) {
    index.leaves.set(leaf, claim);
  }
  const path = segments.join(".");
  if (!index.effective.has(path)) {
    index.effective.set(path, claim);
  }
  for (let end = 1; end < segments.length; end += 1) {
    const branch = segmentKey(segments.slice(0, end));
    if (!index.branches.has(branch)) {
      index.branches.set(branch, claim);
    }
  }
}

function claimsOf(file: SourceFileView, fileIndex: number): Claim[] {
  const claim = (key: string, excluded: boolean): Claim => ({
    file: fileIndex,
    label: file.label,
    key,
    excluded,
  });
  return [
    ...[...file.read.resource.entries.keys()].map((key) => claim(key, false)),
    ...file.read.excludedLeafPaths.map((key) => claim(key, true)),
  ];
}

function assertKeysDisjoint(files: readonly SourceFileView[]): void {
  const index: ClaimIndex = { leaves: new Map(), branches: new Map(), effective: new Map() };
  files.forEach((file, fileIndex) => {
    for (const claim of claimsOf(file, fileIndex)) {
      const segments = decodeKeyToSegments(claim.key);
      const message = clash(index, segments, claim);
      if (message !== undefined) {
        throw conflict(message);
      }
      register(index, segments, claim);
    }
  });
}

function assertPluralFamiliesWhole(files: readonly SourceFileView[]): void {
  const families = new Map<string, string>();
  for (const file of files) {
    const bases = new Set<string>();
    for (const key of file.read.resource.entries.keys()) {
      const base = pluralBaseKey(key);
      if (base !== undefined) {
        bases.add(decodeKeyToSegments(base).join("."));
      }
    }
    for (const base of bases) {
      const holder = families.get(base);
      if (holder !== undefined) {
        throw new SdkError(
          "SOURCE_KEY_CONFLICT",
          `The plural family "${base}" has forms in both ${holder} and ${file.label}. A plural family must live in one source file.`,
        );
      }
      families.set(base, file.label);
    }
  }
}

export function assertSourceFilesDisjoint(files: readonly SourceFileView[]): void {
  assertKeysDisjoint(files);
  assertPluralFamiliesWhole(files);
}
