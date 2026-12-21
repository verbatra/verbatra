import type { LocaleResource } from "@verbatra/core";
import type { ReadResult } from "@verbatra/format-adapters";
import { readTargetResource } from "../flow/read-target.js";
import {
  type LayoutContext,
  readSourceLayout,
  readTargetLayout,
  type SourceLayout,
  type TargetLayout,
} from "./layout-index.js";

export async function readMergedSource(context: LayoutContext): Promise<ReadResult> {
  return (await readSourceLayout(context)).merged;
}

export interface LocaleView {
  readonly target: LocaleResource;
  readonly layout?: TargetLayout;
}

export async function readLocaleView(
  context: LayoutContext,
  source: SourceLayout,
  locale: string,
): Promise<LocaleView> {
  if (context.resolver.pathsFor(locale).length === 1) {
    const { config, resolver, fs, adapter } = context;
    const target = await readTargetResource({
      resolver,
      format: config.format,
      locale,
      adapter,
      fs,
    });
    return { target };
  }
  const layout = await readTargetLayout({ ...context, source, locale });
  return { target: layout.merged, layout };
}

export async function readMergedTarget(
  context: LayoutContext,
  source: SourceLayout,
  locale: string,
): Promise<LocaleResource> {
  return (await readLocaleView(context, source, locale)).target;
}
