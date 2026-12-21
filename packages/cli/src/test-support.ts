import { join } from "node:path";
import {
  type McpServerHandle,
  mcpReadyLine,
  mcpStoppedLine,
  mcpTerminalHint,
  mcpUnconfiguredHint,
  projectLabel,
} from "@verbatra/mcp";
import type {
  CheckFileInput,
  CheckFileSummary,
  CheckInput,
  CheckSummary,
  ConfigSource,
  DiffInput,
  DiffSummary,
  DoctorInput,
  DoctorResult,
  ExportTmxInput,
  ExportTmxResult,
  ExportWorkbookInput,
  ExportWorkbookResult,
  ExtractInput,
  ExtractResult,
  GenerateTypesInput,
  GenerateTypesResult,
  ImportTmxInput,
  ImportTmxResult,
  ImportWorkbookInput,
  LoadConfigOptions,
  LoadedConfig,
  LocaleSummary,
  ProvenanceReport,
  ProvenanceReportInput,
  ProvenanceReportResult,
  PseudolocalizeInput,
  PseudolocalizeResult,
  RunSummary,
  TranslateInput,
  VerbatraConfig,
  WatchController,
  WatchInput,
} from "@verbatra/sdk";
import { DEFAULT_STUDIO_PORT, isRequestLogLine } from "@verbatra/studio";
import type { SpinnerClock, TimerHandle } from "./spinner.js";
import { NON_INTERACTIVE_FACTS, resolveTerminalMode } from "./terminal-mode.js";
import type { CliDeps, McpModule, Streams, StudioModule } from "./types.js";
import { createUi, type Ui } from "./ui.js";

export function makeConfig(overrides: Partial<VerbatraConfig> = {}): VerbatraConfig {
  return {
    sourceLocale: "en",
    targetLocales: ["de"],
    format: "i18next-json",
    files: { pattern: "locales/{locale}.json" },
    provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
    ...overrides,
  };
}

export function makeLocale(overrides: Partial<LocaleSummary> = {}): LocaleSummary {
  return {
    locale: "de",
    status: "succeeded",
    translated: [],
    unchanged: [],
    orphaned: [],
    pruned: [],
    invalidIcuSource: [],
    cacheHits: [],
    fuzzyHits: [],
    integrityMismatches: [],
    providerFailures: [],
    budgetWithheld: [],
    sensitiveWithheld: [],
    generated: [],
    notices: [],
    needsReview: [],
    unfilled: [],
    protected: [],
    malformedRows: [],
    duplicateKeys: [],
    ...overrides,
  };
}

export function makeSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return { dryRun: false, locales: [], succeeded: [], partial: [], failed: [], ...overrides };
}

export function makeExportResult(
  overrides: Partial<ExportWorkbookResult> = {},
): ExportWorkbookResult {
  return { path: "/proj/verbatra-translations.xlsx", locales: [], ...overrides };
}

export function makeCheckSummary(overrides: Partial<CheckSummary> = {}): CheckSummary {
  return { inSync: true, locales: [], ...overrides };
}

export function makeCheckFileSummary(overrides: Partial<CheckFileSummary> = {}): CheckFileSummary {
  return {
    file: "locales/de.json",
    role: "target",
    locales: [
      {
        locale: "de",
        incompletePlurals: [],
        qa: { checked: 1, errors: 0, warnings: 0, findings: [] },
      },
    ],
    qa: { errors: 0, warnings: 0, invalidSourceKeys: [] },
    ...overrides,
  };
}

export function makeDiffSummary(overrides: Partial<DiffSummary> = {}): DiffSummary {
  return { hasPendingChanges: false, locales: [], ...overrides };
}

export function makeDoctorResult(overrides: Partial<DoctorResult> = {}): DoctorResult {
  return {
    ok: true,
    checks: [
      {
        id: "config",
        title: "Configuration",
        status: "pass",
        detail: "Loaded /proj/verbatra.config.ts.",
      },
    ],
    ...overrides,
  };
}

export function makePseudoResult(
  overrides: Partial<PseudolocalizeResult> = {},
): PseudolocalizeResult {
  return {
    locale: "en-XA",
    mode: "accented",
    path: "/proj/.verbatra-local/pseudo/locales/en-XA.json",
    entries: 1,
    transformed: 1,
    copied: [],
    written: true,
    ...overrides,
  };
}

export function makeExtractResult(overrides: Partial<ExtractResult> = {}): ExtractResult {
  return {
    sourcePath: "locales/en.json",
    scannedFiles: 0,
    added: [],
    existingKeys: 0,
    withoutDefault: [],
    dynamic: [],
    conflicts: [],
    diagnostics: [],
    written: false,
    dryRun: false,
    ...overrides,
  };
}

export function makeTypesResult(overrides: Partial<GenerateTypesResult> = {}): GenerateTypesResult {
  return {
    path: "/proj/verbatra-types.d.ts",
    sourcePath: "locales/en.json",
    keys: 1,
    withArguments: 0,
    unresolved: [],
    excluded: [],
    plural: [],
    written: true,
    stale: true,
    missing: false,
    check: false,
    ...overrides,
  };
}

export function makeImportTmxResult(overrides: Partial<ImportTmxResult> = {}): ImportTmxResult {
  return {
    dryRun: false,
    file: "/proj/memory.tmx",
    sourceLanguage: "en",
    units: 0,
    locales: [],
    sourceLanguageMismatch: undefined,
    skippedUnits: 0,
    unreachableUnits: 0,
    unmatchedSourceUnits: 0,
    conflictingSourceUnits: 0,
    markupStrippedUnits: 0,
    subflowDroppedUnits: 0,
    unmatchedLanguages: [],
    ambiguousLanguages: [],
    notImported: [],
    memoryWritable: true,
    ...overrides,
  };
}

export function makeExportTmxResult(overrides: Partial<ExportTmxResult> = {}): ExportTmxResult {
  return {
    path: "/proj/verbatra-memory.tmx",
    units: 0,
    locales: [],
    withoutSource: 0,
    illegalCharactersRemoved: 0,
    provenanceMarkers: "written",
    ...overrides,
  };
}

export function makeProvenanceReport(
  overrides: Partial<ProvenanceReport> = {},
): ProvenanceReportResult {
  return {
    available: true,
    generatedAt: "2026-09-29T08:00:00.000Z",
    toolVersion: "1.2.3",
    sourceLocale: "en",
    locales: [
      {
        locale: "de",
        total: 3,
        counts: {
          "machine-unreviewed": 1,
          "machine-reviewed": 1,
          human: 1,
          import: 0,
          external: 0,
          unrecorded: 0,
          unknown: 0,
        },
        entries: [
          {
            key: "a",
            bucket: "machine-unreviewed",
            origin: "machine",
            provider: "deepl",
            reviewState: "unreviewed",
          },
          {
            key: "b",
            bucket: "machine-reviewed",
            origin: "machine",
            reviewState: "approved",
            reviewer: "Ana",
          },
          { key: "c", bucket: "human", origin: "human", reviewState: "unreviewed" },
        ],
      },
    ],
    ...overrides,
  };
}

export function makeLoadedConfig(overrides: Partial<LoadedConfig> = {}): LoadedConfig {
  return {
    config: makeConfig(),
    source: { kind: "search", filepath: "/proj/verbatra.config.ts" } satisfies ConfigSource,
    glossary: { source: "none" },
    ...overrides,
  };
}

export function makeStudioModule(overrides: Partial<StudioModule> = {}): StudioModule {
  return {
    startStudioServer: async (options) => ({
      url: `http://127.0.0.1:${options.port ?? DEFAULT_STUDIO_PORT}/`,
      port: options.port ?? DEFAULT_STUDIO_PORT,
      close: async () => {},
    }),
    isRequestLogLine,
    SUPPORTS_MULTI_PATTERN: true,
    ...overrides,
  };
}

export function makeMcpHandle(overrides: Partial<McpServerHandle> = {}): McpServerHandle {
  return {
    close: async () => {},
    closed: new Promise<void>(() => {}),
    spend: "off",
    valuesRedacted: false,
    configured: true,
    projectRoot: process.cwd(),
    ...overrides,
  };
}

export function makeMcpModule(overrides: Partial<McpModule> = {}): McpModule {
  return {
    MCP_CAPABILITIES: { valuesRedaction: true, multiPattern: true },
    startMcpServer: async (options) => makeMcpHandle({ projectRoot: options.cwd ?? process.cwd() }),
    projectLabel,
    mcpReadyLine,
    mcpTerminalHint,
    mcpUnconfiguredHint,
    mcpStoppedLine,
    ...overrides,
  };
}

export function captureStreams(): { streams: Streams; out: () => string; err: () => string } {
  let outBuf = "";
  let errBuf = "";
  return {
    streams: {
      out: (text) => {
        outBuf += text;
      },
      err: (text) => {
        errBuf += text;
      },
    },
    out: () => outBuf,
    err: () => errBuf,
  };
}

export interface ParsedEnvelope {
  readonly ok: boolean;
  readonly version: number;
  readonly command: string | null;
  readonly result?: unknown;
  readonly code?: string;
  readonly message?: string;
}

export function parseEnvelope(line: string): ParsedEnvelope {
  return JSON.parse(line.trim()) as ParsedEnvelope;
}

export interface DepCalls {
  translate: TranslateInput[];
  watch: WatchInput[];
  exportWorkbook: ExportWorkbookInput[];
  importWorkbook: ImportWorkbookInput[];
  check: CheckInput[];
  checkFile: CheckFileInput[];
  diff: DiffInput[];
  doctor: DoctorInput[];
  loadConfigWithMeta: LoadConfigOptions[];
  pseudolocalize: PseudolocalizeInput[];
  importStudio: undefined[];
  importMcp: undefined[];
  extract: ExtractInput[];
  generateTypes: GenerateTypesInput[];
  importTmx: ImportTmxInput[];
  exportTmx: ExportTmxInput[];
  provenanceReport: ProvenanceReportInput[];
}

export type RecordingImpl = Partial<CliDeps> & {
  readonly loadConfig?: (options: LoadConfigOptions) => Promise<VerbatraConfig>;
};

function loadedAt(options: LoadConfigOptions, config: VerbatraConfig): LoadedConfig {
  return makeLoadedConfig({
    config,
    source: { kind: "search", filepath: join(options.cwd ?? process.cwd(), "verbatra.config.ts") },
  });
}

export function recordingDeps(impl: RecordingImpl = {}): { deps: CliDeps; calls: DepCalls } {
  const calls: DepCalls = {
    translate: [],
    watch: [],
    exportWorkbook: [],
    importWorkbook: [],
    check: [],
    checkFile: [],
    diff: [],
    doctor: [],
    loadConfigWithMeta: [],
    pseudolocalize: [],
    importStudio: [],
    importMcp: [],
    extract: [],
    generateTypes: [],
    importTmx: [],
    exportTmx: [],
    provenanceReport: [],
  };
  const deps: CliDeps = {
    isDirectory: impl.isDirectory ?? (() => true),
    translate: async (input) => {
      calls.translate.push(input);
      return impl.translate ? impl.translate(input) : makeSummary();
    },
    watch: async (input) => {
      calls.watch.push(input);
      if (impl.watch) {
        return impl.watch(input);
      }
      input.onReady?.();
      return { stop: async () => {} } satisfies WatchController;
    },
    exportWorkbook: async (input) => {
      calls.exportWorkbook.push(input);
      return impl.exportWorkbook ? impl.exportWorkbook(input) : makeExportResult();
    },
    importWorkbook: async (input) => {
      calls.importWorkbook.push(input);
      return impl.importWorkbook ? impl.importWorkbook(input) : makeSummary();
    },
    check: async (input) => {
      calls.check.push(input);
      return impl.check ? impl.check(input) : makeCheckSummary();
    },
    checkFile: async (input) => {
      calls.checkFile.push(input);
      return impl.checkFile ? impl.checkFile(input) : makeCheckFileSummary();
    },
    diff: async (input) => {
      calls.diff.push(input);
      return impl.diff ? impl.diff(input) : makeDiffSummary();
    },
    doctor: async (input) => {
      calls.doctor.push(input);
      return impl.doctor ? impl.doctor(input) : makeDoctorResult();
    },
    loadConfigWithMeta: async (options) => {
      calls.loadConfigWithMeta.push(options);
      if (impl.loadConfigWithMeta) {
        return impl.loadConfigWithMeta(options);
      }
      return loadedAt(options, impl.loadConfig ? await impl.loadConfig(options) : makeConfig());
    },
    pseudolocalize: async (input) => {
      calls.pseudolocalize.push(input);
      return impl.pseudolocalize ? impl.pseudolocalize(input) : makePseudoResult();
    },
    importStudio: async () => {
      calls.importStudio.push(undefined);
      return impl.importStudio ? impl.importStudio() : makeStudioModule();
    },
    importMcp: async () => {
      calls.importMcp.push(undefined);
      return impl.importMcp ? impl.importMcp() : makeMcpModule();
    },
    extract: async (input) => {
      calls.extract.push(input);
      return impl.extract ? impl.extract(input) : makeExtractResult();
    },
    generateTypes: async (input) => {
      calls.generateTypes.push(input);
      return impl.generateTypes ? impl.generateTypes(input) : makeTypesResult();
    },
    importTmx: async (input) => {
      calls.importTmx.push(input);
      return impl.importTmx ? impl.importTmx(input) : makeImportTmxResult();
    },
    exportTmx: async (input) => {
      calls.exportTmx.push(input);
      return impl.exportTmx ? impl.exportTmx(input) : makeExportTmxResult();
    },
    provenanceReport: async (input) => {
      calls.provenanceReport.push(input);
      return impl.provenanceReport ? impl.provenanceReport(input) : makeProvenanceReport();
    },
  };
  return { deps, calls };
}

export async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

export function plainUi(streams: Streams, json = false): Ui {
  return createUi(
    streams,
    resolveTerminalMode(NON_INTERACTIVE_FACTS, { json, quiet: false, color: true }),
  );
}

interface FakeTimer extends TimerHandle {
  readonly callback: () => void;
  readonly ms: number;
  readonly repeat: boolean;
  cleared: boolean;
  unrefCalls: number;
}

export function fakeClock(): SpinnerClock & {
  readonly timers: FakeTimer[];
  fireDelay(): void;
  tick(times?: number): void;
} {
  const timers: FakeTimer[] = [];
  const add = (callback: () => void, ms: number, repeat: boolean): FakeTimer => {
    const timer: FakeTimer = {
      callback,
      ms,
      repeat,
      cleared: false,
      unrefCalls: 0,
      unref() {
        timer.unrefCalls += 1;
      },
    };
    timers.push(timer);
    return timer;
  };
  const live = (repeat: boolean): FakeTimer[] =>
    timers.filter((timer) => timer.repeat === repeat && !timer.cleared);
  return {
    timers,
    setTimeout: (callback, ms) => add(callback, ms, false),
    clearTimeout: (handle) => {
      (handle as FakeTimer).cleared = true;
    },
    setInterval: (callback, ms) => add(callback, ms, true),
    clearInterval: (handle) => {
      (handle as FakeTimer).cleared = true;
    },
    fireDelay: () => {
      for (const timer of live(false)) {
        timer.cleared = true;
        timer.callback();
      }
    },
    tick: (times = 1) => {
      for (let index = 0; index < times; index += 1) {
        for (const timer of live(true)) {
          timer.callback();
        }
      }
    },
  };
}
