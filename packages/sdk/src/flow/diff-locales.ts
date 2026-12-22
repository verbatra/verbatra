import { type DiffResult, diffResources, type LocaleResource } from "@verbatra/core";
import type { AdapterRegistry, FormatAdapter } from "@verbatra/format-adapters";
import { projectCwd } from "../config/project-root.js";
import type { VerbatraConfig } from "../config/schema.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { readSourceLayout } from "../locale-path/layout-index.js";
import { readLocaleView, readMergedTarget } from "../locale-path/merged-view.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { baselineFor } from "../lock/lock-file.js";
import type { ProvenanceRecord } from "../lock/provenance-file.js";
import { selectAdapter } from "../selection/select-adapter.js";
import { type LocaleLayoutReport, layoutReportOf } from "./layout-report.js";
import { readCarriedOverState } from "./locale-carry-over.js";
import { readTargetResource } from "./read-target.js";
import { selectLocales } from "./select-locales.js";

export interface LocaleDiffResult {
  readonly locale: string;
  readonly diff: DiffResult;
  readonly source: LocaleResource;
  readonly target: LocaleResource;
  readonly baseline: ReadonlyMap<string, string>;
  readonly provenance: ReadonlyMap<string, ProvenanceRecord> | undefined;
  readonly layout?: LocaleLayoutReport;
}

export interface DiffLocalesInput {
  readonly config: VerbatraConfig;
  readonly cwd?: string;
  readonly locales?: readonly string[];
}

export interface DiffLocalesDeps {
  readonly adapterRegistry?: AdapterRegistry;
  readonly fs?: SdkFs;
}

export async function readTarget(
  cwd: string,
  config: VerbatraConfig,
  adapter: FormatAdapter,
  fs: SdkFs,
  locale: string,
): Promise<LocaleResource> {
  const resolver = createLocalePathResolver(cwd, config);
  if (resolver.pathsFor(locale).length === 1) {
    return readTargetResource({ resolver, format: config.format, locale, adapter, fs });
  }
  const context = { config, cwd, resolver, fs, adapter };
  return readMergedTarget(context, await readSourceLayout(context), locale);
}

export interface LocaleDiffsWithSource {
  readonly source: LocaleResource;
  readonly sourceInvalidIcuKeys: readonly string[];
  readonly adapter: FormatAdapter;
  readonly results: readonly LocaleDiffResult[];
}

export async function diffLocalesWithSource(
  input: DiffLocalesInput,
  deps: DiffLocalesDeps = {},
): Promise<LocaleDiffsWithSource> {
  const config = input.config;
  const cwd = projectCwd(input);
  const fs = deps.fs ?? defaultFs;
  const adapter = selectAdapter(config.format, deps.adapterRegistry, deps.fs);
  const resolver = createLocalePathResolver(cwd, config);

  const context = { config, cwd, resolver, fs, adapter };
  const sourceLayout = await readSourceLayout(context);
  const source = sourceLayout.merged;
  const locales = selectLocales(config, input.locales);
  const { lock, provenanceFor } = await readCarriedOverState(cwd, fs, locales);

  const results = await Promise.all(
    locales.map(async (locale) => {
      const { target, layout: targetLayout } = await readLocaleView(context, sourceLayout, locale);
      const baseline = baselineFor(lock, locale);
      const plain = diffResources(source.resource, target, { baseline });
      const layout =
        targetLayout === undefined ? undefined : layoutReportOf(targetLayout, cwd, plain.orphaned);
      const diff = layout === undefined ? plain : withoutMisplaced(plain, layout);
      return {
        locale,
        diff,
        source: source.resource,
        target,
        baseline,
        provenance: provenanceFor?.(locale),
        ...(layout !== undefined ? { layout } : {}),
      };
    }),
  );
  return {
    source: source.resource,
    sourceInvalidIcuKeys: source.invalidIcuKeys,
    adapter,
    results,
  };
}

function withoutMisplaced(diff: DiffResult, layout: LocaleLayoutReport): DiffResult {
  const misplaced = new Set(layout.misplaced.map((entry) => entry.key));
  const settled = (keys: readonly string[]): readonly string[] =>
    keys.filter((key) => !misplaced.has(key));
  return {
    ...diff,
    changed: settled(diff.changed),
    unchanged: settled(diff.unchanged),
    orphaned: settled(diff.orphaned),
  };
}
