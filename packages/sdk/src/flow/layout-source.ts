import type { FormatAdapter, ReadResult } from "@verbatra/format-adapters";
import type { VerbatraConfig } from "../config/schema.js";
import type { SdkFs } from "../fs.js";
import { readMergedSource } from "../locale-path/merged-view.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";

export async function readSourceMerged(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<ReadResult> {
  const resolver = createLocalePathResolver(cwd, config);
  return readMergedSource({ config, cwd, resolver, fs, adapter });
}
