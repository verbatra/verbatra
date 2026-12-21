import { relative } from "node:path";
import { type LoadedConfig, previewIcuMessage, redact } from "@verbatra/sdk";
import type { GlossaryIndicator } from "../shared/rpc/glossary.js";
import type { ProjectSnapshotResult, StudioCapabilities } from "../shared/rpc/snapshot.js";

function projectConfigSource(source: LoadedConfig["source"], projectRoot: string): string {
  if (source.kind === "override") {
    return "override";
  }
  return redact(relative(projectRoot, source.filepath));
}

export function projectGlossaryIndicator(
  glossary: LoadedConfig["glossary"],
  projectRoot: string,
): GlossaryIndicator {
  if (glossary.source === "file") {
    return { source: "file", path: redact(relative(projectRoot, glossary.path)) };
  }
  return { source: glossary.source };
}

function projectTone(
  tone: LoadedConfig["config"]["tone"],
): Pick<ProjectSnapshotResult, "tone" | "toneByLocale"> {
  if (tone === undefined) {
    return {};
  }
  if (typeof tone === "string") {
    return { tone };
  }
  const { default: fallback, ...byLocale } = tone;
  const entries = Object.entries(byLocale).map(([locale, value]) => [redact(locale), value]);
  return {
    ...(fallback !== undefined ? { tone: fallback } : {}),
    ...(entries.length > 0 ? { toneByLocale: Object.fromEntries(entries) } : {}),
  };
}

function projectFiles(pattern: string | readonly string[]): ProjectSnapshotResult["files"] {
  const patterns = (typeof pattern === "string" ? [pattern] : pattern).map((entry) =>
    redact(entry),
  );
  const [first = ""] = patterns;
  return patterns.length > 1 ? { pattern: first, patterns } : { pattern: first };
}

export function buildProjectSnapshot(
  loaded: LoadedConfig,
  projectRoot: string,
  capabilities: StudioCapabilities,
  exposeAgentTools: boolean,
): ProjectSnapshotResult {
  const { config } = loaded;
  return {
    sourceLocale: redact(config.sourceLocale),
    targetLocales: config.targetLocales.map((locale) => redact(locale)),
    format: config.format,
    files: projectFiles(config.files.pattern),
    provider: { id: config.provider.id },
    configSource: projectConfigSource(loaded.source, projectRoot),
    glossary: projectGlossaryIndicator(loaded.glossary, projectRoot),
    capabilities,
    exposeAgentTools,
    icuPreview: previewIcuMessage({ config, locale: config.sourceLocale, value: "" }).supported,
    ...(config.prune !== undefined ? { prune: config.prune } : {}),
    ...(config.generatePlurals !== undefined ? { generatePlurals: config.generatePlurals } : {}),
    ...(config.maxBatchSize !== undefined ? { maxBatchSize: config.maxBatchSize } : {}),
    ...projectTone(config.tone),
  };
}
