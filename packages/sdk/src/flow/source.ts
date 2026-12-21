import type { FormatAdapter, ReadResult } from "@verbatra/format-adapters";
import type { VerbatraConfig } from "../config/schema.js";
import { errorMessage, SdkError } from "../errors.js";
import type { SdkFs } from "../fs.js";
import { createLocalePathResolver, type LocalePathResolver } from "../locale-path/resolver.js";

export interface ReadSourceFileInput {
  readonly path: string;
  readonly label: string;
  readonly locale: string;
  readonly fs: SdkFs;
  readonly adapter: FormatAdapter;
}

export async function readSourceFile(input: ReadSourceFileInput): Promise<ReadResult> {
  const { path: sourcePath, label, locale, fs, adapter } = input;
  if (!(await fs.fileExists(sourcePath))) {
    throw new SdkError("SOURCE_UNREADABLE", `The source locale file was not found at ${label}.`);
  }
  try {
    return await adapter.read(sourcePath, locale);
  } catch (error) {
    const detail = errorMessage(error);
    throw new SdkError(
      "SOURCE_INVALID",
      `The source locale file at ${label} could not be read: ${detail}`,
      { cause: error },
    );
  }
}

export async function readSourceResource(
  config: VerbatraConfig,
  resolver: LocalePathResolver,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<ReadResult> {
  const sourcePath = resolver.pathFor(config.sourceLocale);
  return readSourceFile({
    path: sourcePath,
    label: sourcePath,
    locale: config.sourceLocale,
    fs,
    adapter,
  });
}

export async function readSource(
  config: VerbatraConfig,
  cwd: string,
  fs: SdkFs,
  adapter: FormatAdapter,
): Promise<ReadResult> {
  return readSourceResource(config, createLocalePathResolver(cwd, config), fs, adapter);
}
