import type { AdapterRegistry } from "@verbatra/format-adapters";
import { assertProviderNetworkPermitted } from "../config/network-policy.js";
import { projectCwd } from "../config/project-root.js";
import { isMachineProvider } from "../config/provider-config.js";
import type { VerbatraConfig } from "../config/schema.js";
import { errorHint } from "../error-hints.js";
import { causeCodeOf, describeError, SdkError } from "../errors.js";
import { siblingPaths } from "../flow/git-siblings.js";
import { assertConfiguredLocalesSupported } from "../flow/locale-capabilities.js";
import { selectLocales } from "../flow/select-locales.js";
import type { RunSummary } from "../flow/summary.js";
import { resolveRunConcurrency, type TranslateInput } from "../flow/translate-project.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { assertLockAcquireTimeout, type LockWaitListener } from "../lock/locale-write-lock.js";
import type { ProgressListener } from "../progress/types.js";
import { projectRelativeMessage } from "../project-relative.js";
import { type CreateProvider, selectProvider } from "../selection/select-provider.js";
import { defaultCreateWatcher, defaultRunTranslate } from "./wiring.js";

const DEFAULT_DEBOUNCE_MS = 300;

function assertProviderConstructs(
  config: VerbatraConfig,
  createProvider: CreateProvider | undefined,
): void {
  if (isMachineProvider(config.provider)) {
    selectProvider(config.provider, createProvider, { network: config.network });
  }
}

/**
 * The minimal file-watching surface {@link watch} needs. Supplying your own through
 * `deps.createWatcher` lets an embedding application reuse a watcher it already runs, or drive the
 * flow deterministically in a test.
 */
export interface Watcher {
  /**
   * Registers a listener called on each change to the watched paths. A watcher that knows which
   * file changed passes its absolute path; one that does not may call the listener with no argument.
   */
  onChange(listener: (changedPath?: string) => void): void;
  /** Stops watching and releases the underlying resources. */
  close(): Promise<void>;
}

/** Builds a {@link Watcher} over the given absolute paths. Defaults to a chokidar-backed watcher. */
export type CreateWatcher = (paths: readonly string[]) => Watcher;

/** Runs one translation pass. Defaults to {@link translate}, and is the seam a test substitutes. */
export type RunTranslate = (input: TranslateInput) => Promise<RunSummary>;

/**
 * The outcome of a single watch-triggered run, handed to `onRun`. A failed run is reported here
 * rather than thrown, because a long-lived watcher must survive a bad run and keep watching.
 */
export type WatchRunResult =
  | {
      /** The run completed. Inspect the summary for per-locale outcomes, which may still include failures. */
      readonly status: "succeeded";
      /** The run's per-locale account. */
      readonly summary: RunSummary;
    }
  | {
      /** The run threw before producing a summary, for instance because the source became unreadable. */
      readonly status: "failed";
      /** The failure's code and message. Never carries a secret. */
      readonly error: {
        /** The failure's own code where it had one, and `WATCH_RUN_FAILED` otherwise. */
        readonly code: string;
        /** A human-readable description of the failure. Never contains a secret. */
        readonly message: string;
        /**
         * The code of the error this failure wraps, such as `MISSING_API_KEY` under a
         * `PROVIDER_CONSTRUCTION_FAILED`. Absent when the failure wraps no coded error.
         */
        readonly causeCode?: string;
        /**
         * The next step that resolves the failure, as {@link errorHint} words it. Absent when the
         * failure has no hint, such as a `WATCH_RUN_FAILED` one.
         */
        readonly hint?: string;
      };
    };

/** Input for {@link watch}. */
export interface WatchInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /**
   * Directory the `files.pattern` is resolved against, and where each run's lock-file, translation
   * memory, and run-status file live. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; a copied or rebuilt config loses that root, so pass `cwd` from {@link resolveProjectRoot}.
   */
  readonly cwd?: string;
  /**
   * Restrict every run of the session to a subset of the configured target locales. Validated once
   * when watching starts, so an unconfigured locale throws `UNKNOWN_LOCALE` before any watching
   * begins rather than failing on each run. An explicit empty array selects no locale at all.
   */
  readonly locales?: readonly string[];
  /** How long to coalesce rapid source changes before running. Defaults to 300 milliseconds. */
  readonly debounceMs?: number;
  /**
   * Called after every run with its outcome. This is the only way to observe a watch session, since
   * {@link watch} itself resolves as soon as watching starts.
   */
  readonly onRun: (result: WatchRunResult) => void;
  /**
   * Called once when the session's startup checks have passed and the watcher is attached, right
   * before the initial run starts, so a caller can announce the session ahead of that run's output.
   */
  readonly onReady?: () => void;
  /** Called while waiting on another process's write lock, never for one this process holds. */
  readonly onLockWait?: LockWaitListener;
  /**
   * Called as each run plans, sends and writes its locales, and as the watcher detects a change or
   * goes idle, for progress reporting.
   */
  readonly onProgress?: ProgressListener;
  /**
   * How long, in milliseconds, to wait for a locale's write lock, before any provider call, before
   * that locale fails with `LOCK_CONTENDED` on the run's summary. Defaults to ten minutes. The
   * lock-file guard a locale takes to record its result after writing its target file always
   * allows the ten-minute default instead.
   */
  readonly lockAcquireTimeoutMs?: number;
  /**
   * How many locales to run at once. Defaults to 1. Validated once when watching starts, and
   * applied to every run.
   */
  readonly concurrency?: number;
  /** Consult and update the translation memory, fuzzy reuse included. Defaults to true. */
  readonly cache?: boolean;
}

/** Injectable dependencies for {@link watch}. Every field has a working default. */
export interface WatchDeps {
  /** Format-adapter registry to resolve the configured format. Defaults to the built-in registry. */
  readonly adapterRegistry?: AdapterRegistry;
  /**
   * Provider factory. Defaults to constructing the provider named in the config. Called once at
   * startup to check that the provider can be built, then again by every run. Never called under
   * the provider `none`.
   */
  readonly createProvider?: CreateProvider;
  /** File-system port. Defaults to the real file system. */
  readonly fs?: SdkFs;
  /** Watcher factory. Defaults to a chokidar-backed watcher over the source file of every configured pattern and its sibling files. */
  readonly createWatcher?: CreateWatcher;
  /** Translation runner. Defaults to {@link translate} wired with the other dependencies. */
  readonly runTranslate?: RunTranslate;
}

/** The handle returned by {@link watch}, used to end the session. */
export interface WatchController {
  /** Stops watching and waits for any in-flight run to settle. Safe to call more than once. */
  stop(): Promise<void>;
}

/**
 * Watches the source locale file of every configured pattern, and the files next to each that hold
 * part of its data, and re-runs {@link translate} on each debounced change. It is the
 * development-loop counterpart to a one-shot run: edit a string, and the target locales catch up
 * without a manual command.
 *
 * One run starts immediately once watching is established, without waiting for a change, so the
 * target locales are brought up to date the moment the session opens. Its outcome arrives through
 * `onRun` like any other, and it may still be in flight when the returned promise resolves.
 *
 * The returned promise resolves as soon as watching is established, not when translation finishes,
 * so every run outcome arrives through `onRun`. A run that throws is delivered as a failed
 * {@link WatchRunResult} rather than escaping the session, because a watcher that died on the first
 * bad save would be useless. Only startup problems throw: the inputs validated before any watching
 * begins, a provider that cannot be constructed, and a failure to construct the watcher itself.
 *
 * Rapid saves are coalesced by `debounceMs`, and runs never overlap, so an editor writing a file
 * several times in a moment produces one run rather than a queue of them.
 *
 * Call {@link WatchController.stop} to end the session.
 *
 * @param input - The config, the debounce window, and the run callback.
 * @param deps - Optional adapter registry, provider factory, file-system, watcher, and runner overrides.
 * @returns A controller that stops the session.
 *
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: `locales` names a locale that is not a configured
 * target. Thrown once at startup, before any watching begins.
 * @throws {@link SdkError} `LOCALE_UNSUPPORTED_BY_PROVIDER`: the configured machine-translation
 * provider does not support the source locale or a watched target locale, according to its
 * language table. Thrown once at startup, before any watching begins or any API key is read.
 * @throws {@link SdkError} `CONCURRENCY_INVALID`: `concurrency` is not an integer of at least 1.
 * @throws {@link SdkError} `LOCK_TIMEOUT_INVALID`: `lockAcquireTimeoutMs` is not a whole number of
 * milliseconds of at least 0.
 * @throws {@link SdkError} `CONCURRENCY_BUDGET_CONFLICT`: `concurrency` above 1 was combined with a
 * configured token budget.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or a configured locale has no valid path spelling under that style.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 * @throws {@link SdkError} `SOURCE_UNREADABLE`: the source locale file of a configured pattern does
 * not exist when watching starts. The error names the missing file.
 * @throws {@link SdkError} `NETWORK_POLICY_VIOLATION`: the effective network policy does not permit
 * the configured provider's endpoint or its proxy. Thrown once at startup, before any watching
 * begins or any API key is read.
 * @throws {@link SdkError} `PROVIDER_CONSTRUCTION_FAILED`: the configured machine-translation
 * provider could not be constructed, most often because its API key environment variable is unset.
 * Thrown once at startup, before any watching begins, since no later run could construct it either.
 * Never thrown under the provider `none`.
 * @throws {@link SdkError} `CONFIG_INVALID`: `VERBATRA_NETWORK_POLICY` or
 * `VERBATRA_NETWORK_ALLOWED_HOSTS` holds a value that is not valid. Not checked under the provider
 * `none`.
 * @throws Whatever the watcher factory raised, unwrapped, when it could not build a watcher over
 * the source file of every configured pattern and its sibling files. It is not wrapped as an {@link SdkError}. No run has started at that point, so
 * nothing is watched and `onRun` is never called.
 * @throws Whatever `onReady` threw, unwrapped, after the watcher has been closed. No run has started
 * at that point, so nothing is watched and `onRun` is never called.
 *
 * @example
 * ```ts
 * import { loadConfig, watch } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * const controller = await watch({
 *   config,
 *   onRun: (result) => {
 *     if (result.status === "failed") {
 *       console.error(`run failed: ${result.error.message}`);
 *       return;
 *     }
 *     console.log(`translated ${result.summary.succeeded.length} locales`);
 *   },
 * });
 *
 * process.on("SIGINT", () => void controller.stop());
 * ```
 */
export async function watch(input: WatchInput, deps: WatchDeps = {}): Promise<WatchController> {
  const cwd = projectCwd(input);
  const debounceMs = input.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const fs = deps.fs ?? defaultFs;

  assertConfiguredLocalesSupported(input.config, selectLocales(input.config, input.locales));
  resolveRunConcurrency(input.concurrency, false, input.config.maxTokens, false);
  assertLockAcquireTimeout(input.lockAcquireTimeoutMs);
  assertProviderNetworkPermitted(input.config);
  assertProviderConstructs(input.config, deps.createProvider);

  const resolver = createLocalePathResolver(cwd, input.config);
  const sourcePaths = resolver.pathsFor(input.config.sourceLocale);
  for (const path of sourcePaths) {
    if (!(await fs.fileExists(path))) {
      throw new SdkError("SOURCE_UNREADABLE", `The source locale file was not found at ${path}.`);
    }
  }

  const runTranslate = deps.runTranslate ?? defaultRunTranslate(deps);
  const runInput: TranslateInput = {
    config: input.config,
    cwd,
    ...(input.locales !== undefined ? { locales: input.locales } : {}),
    ...(input.onLockWait !== undefined ? { onLockWait: input.onLockWait } : {}),
    ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    ...(input.lockAcquireTimeoutMs !== undefined
      ? { lockAcquireTimeoutMs: input.lockAcquireTimeoutMs }
      : {}),
    ...(input.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
    ...(input.cache !== undefined ? { cache: input.cache } : {}),
  };

  let state: "idle" | "running" = "idle";
  let pending = false;
  let stopped = false;
  let inFlight: Promise<void> | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const changedPaths = new Set<string>();

  async function runOnce(): Promise<void> {
    try {
      input.onRun({ status: "succeeded", summary: await runTranslate(runInput) });
    } catch (error) {
      const described = describeError(error, "WATCH_RUN_FAILED");
      const causeCode = causeCodeOf(error);
      const hint = errorHint(error);
      input.onRun({
        status: "failed",
        error: {
          code: described.code,
          message: projectRelativeMessage(described.message, cwd),
          ...(causeCode === undefined ? {} : { causeCode }),
          ...(hint === undefined ? {} : { hint }),
        },
      });
    }
  }

  function startRun(): void {
    state = "running";
    inFlight = runOnce().then(onRunComplete);
  }

  function onRunComplete(): void {
    if (stopped) {
      state = "idle";
      pending = false;
      inFlight = undefined;
      return;
    }
    if (pending) {
      pending = false;
      startRun();
      return;
    }
    state = "idle";
    inFlight = undefined;
    input.onProgress?.({ type: "idle" });
  }

  function onSettledChange(): void {
    debounceTimer = undefined;
    const paths = changedPaths.size > 0 ? [...changedPaths] : sourcePaths.slice(0, 1);
    changedPaths.clear();
    input.onProgress?.({ type: "change-detected", paths });
    if (state === "idle") {
      startRun();
    } else {
      pending = true;
    }
  }

  function onRawEvent(changedPath?: string): void {
    if (stopped) {
      return;
    }
    if (changedPath !== undefined) {
      changedPaths.add(changedPath);
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(onSettledChange, debounceMs);
  }

  const watcher = (deps.createWatcher ?? defaultCreateWatcher)(
    sourcePaths.flatMap((path) => [path, ...siblingPaths(input.config.format, path)]),
  );
  watcher.onChange(onRawEvent);

  try {
    input.onReady?.();
  } catch (error) {
    await watcher.close();
    throw error;
  }
  startRun();

  async function stop(): Promise<void> {
    stopped = true;
    pending = false;
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    await watcher.close();
    if (inFlight !== undefined) {
      await inFlight;
    }
  }

  return { stop };
}
