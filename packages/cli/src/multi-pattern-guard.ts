import type { VerbatraConfig } from "@verbatra/sdk";
import { CliUsageError } from "./cli-usage-error.js";

export const MULTI_PATTERN_MIN_VERSIONS = {
  "@verbatra/studio": "0.8.0",
  "@verbatra/mcp": "0.5.0",
} as const;

export type MultiPatternPackage = keyof typeof MULTI_PATTERN_MIN_VERSIONS;

export function hasSeveralPatterns(config: Pick<VerbatraConfig, "files">): boolean {
  const configured = config.files.pattern;
  return typeof configured !== "string" && configured.length > 1;
}

export function multiPatternUnsupported(name: MultiPatternPackage): CliUsageError {
  return new CliUsageError(
    "PACKAGE_OUTDATED",
    `The config lists several files.pattern entries, which the installed ${name} does not support. Install ${name} ${MULTI_PATTERN_MIN_VERSIONS[name]} or newer.`,
  );
}
