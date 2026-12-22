import { toPatternList } from "./pattern-list.js";
/**
 * The shape an output surface reports for `files.pattern`: the first pattern as `pattern`, and
 * every pattern as `patterns` only when the config lists several.
 */
export interface ProjectedFilePatterns {
  /** The first configured pattern. */
  readonly pattern: string;
  /** Every configured pattern in config order. Absent unless the config lists several. */
  readonly patterns?: string[];
}

/**
 * Projects the configured `files.pattern` into the additive output shape: `pattern` always holds
 * the first pattern, `patterns` is present only for a list of two or more. A single string or a
 * one-item list yields the same object, with no `patterns` field.
 *
 * @param pattern - The configured pattern or list of patterns.
 * @param transform - Applied to every pattern before it is reported, for example a redaction.
 * @returns The first pattern, plus every pattern when several are configured.
 */
export function projectFilePatterns(
  pattern: string | readonly string[],
  transform: (entry: string) => string = (entry) => entry,
): ProjectedFilePatterns {
  const patterns = toPatternList(pattern).map(transform);
  const [first = ""] = patterns;
  return patterns.length > 1 ? { pattern: first, patterns } : { pattern: first };
}
