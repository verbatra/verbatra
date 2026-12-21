import type { FormatId, LocaleResource } from "@verbatra/core";
import { AdapterError, type FormatAdapter } from "@verbatra/format-adapters";
import type { SdkFs } from "../fs.js";
import type { LocalePathResolver } from "../locale-path/resolver.js";

export interface ReadTargetResourceInput {
  readonly resolver: LocalePathResolver;
  readonly format: FormatId;
  readonly locale: string;
  readonly adapter: FormatAdapter;
  readonly fs: SdkFs;
}

function attributeTargetRead(error: unknown, locale: string, path: string): unknown {
  if (!(error instanceof AdapterError)) {
    return error;
  }
  return new AdapterError(
    error.code,
    `The ${locale} locale file at ${path} could not be read: ${error.message}`,
    error.position === undefined ? undefined : { position: error.position },
  );
}

export interface ReadTargetFileInput {
  readonly path: string;
  readonly label: string;
  readonly format: FormatId;
  readonly locale: string;
  readonly adapter: FormatAdapter;
  readonly fs: SdkFs;
}

export interface TargetFileRead {
  readonly resource: LocaleResource;
  readonly existed: boolean;
}

export async function readTargetFile(input: ReadTargetFileInput): Promise<TargetFileRead> {
  if (!(await input.fs.fileExists(input.path))) {
    const resource = {
      locale: input.locale,
      namespace: "",
      format: input.format,
      entries: new Map(),
    };
    return { resource, existed: false };
  }
  try {
    const { resource } = await input.adapter.read(input.path, input.locale);
    return { resource, existed: true };
  } catch (error) {
    throw attributeTargetRead(error, input.locale, input.label);
  }
}

export async function readTargetResource(input: ReadTargetResourceInput): Promise<LocaleResource> {
  const path = input.resolver.pathFor(input.locale);
  return (await readTargetFile({ ...input, path, label: path })).resource;
}
