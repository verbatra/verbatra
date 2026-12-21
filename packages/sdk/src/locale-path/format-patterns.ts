/**
 * Renders the configured `files.pattern` for a message: the pattern itself when one string is
 * configured, or the patterns joined with a comma and a space, in config order, when several are.
 * Use it instead of interpolating `files.pattern` directly, which prints an array without a space.
 *
 * @param pattern - The configured pattern or list of patterns.
 * @returns One readable string naming every pattern.
 */
export function formatPatterns(pattern: string | readonly string[]): string {
  return typeof pattern === "string" ? pattern : pattern.join(", ");
}
