export function toPatternList(pattern: string | readonly string[]): readonly string[] {
  return typeof pattern === "string" ? [pattern] : [...pattern];
}
