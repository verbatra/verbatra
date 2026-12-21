import type { FormatId } from "@verbatra/core";
import { normalizePattern } from "../locale-path/pattern.js";
import { acceptsPatternArray } from "../locale-path/shared-catalogue-format.js";

export interface FilesPatternIssue {
  readonly path: readonly number[];
  readonly message: string;
}

interface FilesPatternScope {
  readonly format: FormatId;
  readonly files: { readonly pattern: string | readonly string[] };
}

export function findFilesPatternIssues(scope: FilesPatternScope): readonly FilesPatternIssue[] {
  const { format, files } = scope;
  const patterns = files.pattern;
  if (typeof patterns === "string") {
    return [];
  }
  if (!acceptsPatternArray(format)) {
    return [
      {
        path: [],
        message: `files.pattern as a list is not supported for the "${format}" format; configure one pattern string`,
      },
    ];
  }
  const firstSeen = new Map<string, number>();
  const issues: FilesPatternIssue[] = [];
  patterns.forEach((pattern, index) => {
    const normalized = normalizePattern(pattern);
    const first = firstSeen.get(normalized);
    if (first === undefined) {
      firstSeen.set(normalized, index);
      return;
    }
    issues.push({
      path: [index],
      message: `files.pattern repeats the pattern at index ${first}: "${pattern}"`,
    });
  });
  return issues;
}
