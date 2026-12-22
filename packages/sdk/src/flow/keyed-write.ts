import type { LocaleResource, TranslationEntry } from "@verbatra/core";
import type { FormatAdapter } from "@verbatra/format-adapters";
import type { VerbatraConfig } from "../config/schema.js";
import { SdkError } from "../errors.js";
import type { SdkFs } from "../fs.js";
import { readSourceLayout, readTargetLayout } from "../locale-path/layout-index.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { displayPath, writeTargetResource } from "./write-target.js";

export interface KeyedWrite {
  readonly key: string;
  readonly entry: TranslationEntry;
}

export interface KeyedWriteContext {
  readonly cwd: string;
  readonly config: VerbatraConfig;
  readonly adapter: FormatAdapter;
  readonly fs: SdkFs;
  readonly locale: string;
}

export interface KeyedFile {
  readonly label: string;
  readonly path: string;
  readonly sourcePath: string;
  readonly resource: LocaleResource;
  readonly writes: readonly KeyedWrite[];
}

function groupByOwner(
  writes: readonly KeyedWrite[],
  ownerOfKey: (key: string) => number | undefined,
): Map<number, KeyedWrite[]> {
  const groups = new Map<number, KeyedWrite[]>();
  for (const write of writes) {
    const owner = ownerOfKey(write.key);
    if (owner === undefined) {
      throw new SdkError(
        "UNKNOWN_KEY",
        `The key "${write.key}" was not found in the source resource.`,
      );
    }
    const group = groups.get(owner);
    if (group === undefined) {
      groups.set(owner, [write]);
    } else {
      group.push(write);
    }
  }
  return groups;
}

export interface KeyedPlan {
  readonly files: readonly KeyedFile[];
  readonly multi: boolean;
}

export async function planKeyedWrites(
  context: KeyedWriteContext,
  target: LocaleResource,
  writes: readonly KeyedWrite[],
): Promise<KeyedPlan> {
  const { cwd, config, adapter, fs, locale } = context;
  const resolver = createLocalePathResolver(cwd, config);
  if (resolver.pathsFor(locale).length === 1) {
    const path = resolver.pathFor(locale);
    const sourcePath = resolver.pathFor(config.sourceLocale);
    const file = { label: displayPath(path, cwd), path, sourcePath, resource: target, writes };
    return { files: [file], multi: false };
  }
  const layoutContext = { config, cwd, resolver, fs, adapter };
  const source = await readSourceLayout(layoutContext);
  const layout = await readTargetLayout({ ...layoutContext, source, locale });
  const groups = groupByOwner(writes, source.ownerOfKey);
  const files = [...groups]
    .sort(([left], [right]) => left - right)
    .flatMap(([index, owned]) => {
      const file = layout.patterns[index];
      const sourceFile = source.patterns[index];
      /* v8 ignore next 3 -- the layout holds one file per configured pattern. */
      if (file === undefined || sourceFile === undefined) {
        return [];
      }
      return [
        {
          label: file.label,
          path: file.path,
          sourcePath: sourceFile.path,
          resource: file.resource,
          writes: owned,
        },
      ];
    });
  return { files, multi: true };
}

export async function writeKeyedFile(context: KeyedWriteContext, file: KeyedFile): Promise<void> {
  const { cwd, config, adapter, locale } = context;
  const merged = new Map(file.resource.entries);
  for (const { key, entry } of file.writes) {
    merged.set(key, { ...entry, namespace: file.resource.namespace });
  }
  await writeTargetResource(
    adapter,
    { locale, namespace: file.resource.namespace, format: config.format, entries: merged },
    file.path,
    cwd,
    { sourcePath: file.sourcePath },
  );
}
