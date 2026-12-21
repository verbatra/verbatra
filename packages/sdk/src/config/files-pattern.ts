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
    const key = normalizePattern(pattern).toLowerCase();
    const first = firstSeen.get(key);
    if (first === undefined) {
      firstSeen.set(key, index);
      return;
    }
    issues.push({
      path: [index],
      message: `files.pattern entry ${index} ("${pattern}") names the same path as entry ${first} ("${patterns[first]}"), ignoring case and separator spelling`,
    });
  });
  return issues;
}
