import type { VerbatraConfig } from "@verbatra/sdk";
import { CliUsageError } from "./cli-usage-error.js";

export type MultiPatternPackage = "@verbatra/studio" | "@verbatra/mcp";

export function hasPatternList(config: Pick<VerbatraConfig, "files">): boolean {
  const configured = config.files.pattern;
  return typeof configured !== "string";
}

export function multiPatternUnsupported(name: MultiPatternPackage): CliUsageError {
  return new CliUsageError(
    "PACKAGE_OUTDATED",
    `The config uses a list in files.pattern, which the installed ${name} does not support. Install the ${name} version that ships with this CLI.`,
  );
}
