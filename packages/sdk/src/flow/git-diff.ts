import { basename, dirname, join, relative, resolve as resolvePath } from "node:path";
import { isCustomFormatId } from "@verbatra/core";
import type { AdapterRegistry } from "@verbatra/format-adapters";
import { projectCwd } from "../config/project-root.js";
import type { VerbatraConfig } from "../config/schema.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { emittingHolder, readSourceLayout } from "../locale-path/layout-index.js";
import { createLocalePathResolver } from "../locale-path/resolver.js";
import { selectAdapter } from "../selection/select-adapter.js";
import { defaultGitExecFile, type GitExecFile } from "./git-exec.js";
import { LOCALE_GIT_BLOB_MAX_BYTES, parseRevisionContent, readBlobAtHead } from "./git-revision.js";
import {
  type FileState,
  type FileStatesResult,
  type LocaleGitFileState,
  localeLeavesProject,
  queryFileStates,
  toPosix,
  type WatchedFile,
  watchedFiles,
} from "./git-status.js";
import {
  type GitWorkTree,
  type LocaleGitUnavailableReason,
  openGitWorkTree,
} from "./git-worktree.js";
import { assertTargetLocale } from "./select-locales.js";

/** How git sees the file: a {@link LocaleGitFileState}, or `unchanged` when it matches `HEAD`. */
export type LocaleGitDiffState = LocaleGitFileState | "unchanged";

/** A key present on only one side of a {@link localeGitDiff}, with its text. */
export interface LocaleGitDiffEntry {
  /** The key, cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS} characters. */
  readonly key: string;
  /** The key's text, cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS} characters. */
  readonly value: string;
}

/** A key present on both sides of a {@link localeGitDiff} whose text differs. */
export interface LocaleGitDiffChange {
  /** The key, cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS} characters. */
  readonly key: string;
  /** The text at `HEAD`, cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS} characters. */
  readonly before: string;
  /** The text in the working tree, cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS} characters. */
  readonly after: string;
}

/** One locale file of a {@link localeGitDiff} over several `files.pattern` entries. */
export interface LocaleGitDiffFile {
  /** The file's path relative to the project directory, with `/` separators. */
  readonly path: string;
  /** How git sees the file. */
  readonly state: LocaleGitDiffState;
}

/**
 * The result of {@link localeGitDiff}: `available: false` with a reason when the comparison could
 * not be made, otherwise the key-level difference between `HEAD` and the working tree.
 */
export type LocaleGitDiffResult =
  | {
      /** `false`: the comparison could not be made. */
      readonly available: false;
      /** Why the comparison could not be made. */
      readonly reason: LocaleGitUnavailableReason;
    }
  | {
      /** `true`: the comparison was made. */
      readonly available: true;
      /** The locale's file path relative to the project directory, with `/` separators. With several patterns, the first pattern's file (or the file named by the input `path`). */
      readonly path: string;
      /** How git sees the file. A `conflicted` file carries no difference, and neither does an `unchanged` one. With several patterns it is the locale-wide state; each file's own state is in `files`. */
      readonly state: LocaleGitDiffState;
      /** Keys in the working tree and not at `HEAD`, in working-tree order. */
      readonly added: readonly LocaleGitDiffEntry[];
      /** Keys at `HEAD` and not in the working tree, in `HEAD` order. */
      readonly removed: readonly LocaleGitDiffEntry[];
      /** Keys on both sides with different text, in working-tree order. */
      readonly changed: readonly LocaleGitDiffChange[];
      /** `true` when more than {@link LOCALE_GIT_DIFF_MAX_ENTRIES} keys differ or a text was cut, so the lists are incomplete. */
      readonly truncated: boolean;
      /**
       * Every pattern's file with its own state, in config order. Present only when the config
       * lists several `files.pattern` entries and no `path` was passed.
       */
      readonly files?: readonly LocaleGitDiffFile[];
    };

/** Input for {@link localeGitDiff}. */
export interface LocaleGitDiffInput {
  /** The resolved project config, normally from {@link loadConfig}. */
  readonly config: VerbatraConfig;
  /** The source locale or a configured target locale to compare. */
  readonly locale: string;
  /** Directory the `files.pattern` is resolved against and git runs in. Defaults to the project root of the config object {@link loadConfig} returned, else the process working directory; pass `cwd` from {@link resolveProjectRoot} for a copied config. */
  readonly cwd?: string;
  /** Restricts the comparison to one of the locale's files, as listed in the result's `files` or {@link localeGitStatus}. */
  readonly path?: string;
}

/**
 * Injectable dependencies for {@link localeGitDiff}. Passing an `adapterRegistry` makes the call
 * return `custom-adapter`: the committed file is parsed by the built-in adapters over a private
 * in-memory file system, which a registry of your own cannot be given.
 */
export interface LocaleGitDiffDeps {
  /** Runs `git`. Defaults to a real `child_process.execFile`. */
  readonly execFile?: GitExecFile;
  /** Present only to be refused: any value makes the result `custom-adapter`. */
  readonly adapterRegistry?: AdapterRegistry;
}

/** The most differing keys {@link localeGitDiff} lists in total; the rest set `truncated`. */
export const LOCALE_GIT_DIFF_MAX_ENTRIES = 500;
/** The longest text {@link localeGitDiff} returns for one value, in characters; a longer one is cut and sets `truncated`. */
export const LOCALE_GIT_DIFF_MAX_VALUE_CHARS = 2000;

interface DiffBody {
  readonly added: LocaleGitDiffEntry[];
  readonly removed: LocaleGitDiffEntry[];
  readonly changed: LocaleGitDiffChange[];
  readonly truncated: boolean;
}

const EMPTY_BODY: DiffBody = { added: [], removed: [], changed: [], truncated: false };

function clip(value: string): { readonly text: string; readonly cut: boolean } {
  if (value.length <= LOCALE_GIT_DIFF_MAX_VALUE_CHARS) {
    return { text: value, cut: false };
  }
  const end = LOCALE_GIT_DIFF_MAX_VALUE_CHARS;
  const lastUnit = value.charCodeAt(end - 1);
  const splitsPair = lastUnit >= 0xd800 && lastUnit <= 0xdbff;
  return { text: value.slice(0, splitsPair ? end - 1 : end), cut: true };
}

class DiffCollector {
  readonly added: LocaleGitDiffEntry[] = [];
  readonly removed: LocaleGitDiffEntry[] = [];
  readonly changed: LocaleGitDiffChange[] = [];
  truncated = false;
  private count = 0;

  take(): boolean {
    if (this.count >= LOCALE_GIT_DIFF_MAX_ENTRIES) {
      this.truncated = true;
      return false;
    }
    this.count += 1;
    return true;
  }

  text(value: string): string {
    const clipped = clip(value);
    this.truncated = this.truncated || clipped.cut;
    return clipped.text;
  }
}

export function compareResources(
  before: ReadonlyMap<string, { readonly value: string }>,
  after: ReadonlyMap<string, { readonly value: string }>,
): DiffBody {
  const collector = new DiffCollector();
  for (const [key, entry] of after) {
    const previous = before.get(key);
    if (previous === undefined) {
      if (collector.take()) {
        collector.added.push({ key: collector.text(key), value: collector.text(entry.value) });
      }
    } else if (previous.value !== entry.value && collector.take()) {
      collector.changed.push({
        key: collector.text(key),
        before: collector.text(previous.value),
        after: collector.text(entry.value),
      });
    }
  }
  for (const [key, entry] of before) {
    if (!after.has(key) && collector.take()) {
      collector.removed.push({ key: collector.text(key), value: collector.text(entry.value) });
    }
  }
  return {
    added: collector.added,
    removed: collector.removed,
    changed: collector.changed,
    truncated: collector.truncated,
  };
}

export type Side =
  | { readonly ok: true; readonly entries: ReadonlyMap<string, { readonly value: string }> }
  | { readonly ok: false; readonly reason: LocaleGitUnavailableReason };

const NOTHING: Side = { ok: true, entries: new Map() };

export interface SideInput {
  readonly maxBytes?: number;
  readonly sharedBytes?: boolean;
  readonly config: VerbatraConfig;
  readonly locale: string;
  readonly root: string;
  readonly absolutePath: string;
  readonly siblingPaths: readonly string[];
}

interface HeadFile {
  readonly absolutePath: string;
  readonly repoPath: string;
}

async function readHeadSide(
  tree: GitWorkTree,
  input: SideInput,
  files: readonly HeadFile[],
): Promise<Side> {
  const blobs = await Promise.all(files.map((file) => readBlobAtHead(tree, file.repoPath)));
  const failed = blobs.find((blob) => blob.kind === "failed");
  if (failed?.kind === "failed") {
    return { ok: false, reason: failed.reason };
  }
  if (blobs.some((blob) => blob.kind === "unreadable")) {
    return { ok: false, reason: "revision-unreadable" };
  }
  const contents = new Map<string, string>();
  files.forEach((file, index) => {
    const blob = blobs[index];
    if (blob?.kind === "ok") {
      contents.set(file.absolutePath, blob.content);
    }
  });
  if (contents.size === 0) {
    return NOTHING;
  }
  const siblings = new Map(contents);
  siblings.delete(input.absolutePath);
  const parsed = await parseRevisionContent({
    format: input.config.format,
    locale: input.locale,
    absolutePath: input.absolutePath,
    content: contents.get(input.absolutePath) ?? "",
    siblings,
  });
  return parsed === undefined
    ? { ok: false, reason: "revision-unreadable" }
    : { ok: true, entries: parsed.entries };
}

type FileKind = "file" | "missing" | "other";

interface LocatedFile {
  readonly kind: FileKind;
  readonly path: string;
}

function isMissingError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export async function locateFile(path: string): Promise<LocatedFile> {
  try {
    const name = basename(path).normalize("NFC");
    const siblings = (await defaultFs.readDirectory?.(dirname(path))) ?? [];
    const found = siblings.find((entry) => entry.name.normalize("NFC") === name);
    if (found === undefined) {
      return { kind: "missing", path };
    }
    return {
      kind: found.kind === "file" ? "file" : "other",
      path: join(dirname(path), found.name),
    };
  } catch (error) {
    return { kind: isMissingError(error) ? "missing" : "other", path };
  }
}

export async function fileKind(path: string): Promise<FileKind> {
  return (await locateFile(path)).kind;
}

function realPath(path: string): Promise<string> {
  return (defaultFs.realpath as (path: string) => Promise<string>)(path);
}

export async function workingFileKind(root: string, path: string): Promise<LocatedFile> {
  try {
    const realRoot = await realPath(root);
    const realDirectory = await realPath(dirname(path));
    const expected = resolvePath(realRoot, relative(root, dirname(path)));
    if (realDirectory.normalize("NFC") !== expected.normalize("NFC")) {
      return { kind: "other", path };
    }
  } catch (error) {
    return { kind: isMissingError(error) ? "missing" : "other", path };
  }
  return locateFile(path);
}

export async function readWorkingContent(
  path: string,
  maxBytes: number = LOCALE_GIT_BLOB_MAX_BYTES,
): Promise<string | undefined> {
  try {
    const read = await defaultFs.readFileBounded(path, maxBytes);
    return read.kind === "ok" ? read.content : undefined;
  } catch {
    return undefined;
  }
}

export async function readWorkingSide(input: SideInput): Promise<Side> {
  const paths = [input.absolutePath, ...input.siblingPaths];
  const located = await Promise.all(paths.map((path) => workingFileKind(input.root, path)));
  if (located.some((file) => file.kind === "other")) {
    return { ok: false, reason: "working-file-unreadable" };
  }
  const contents = new Map<string, string>();
  let remaining = input.maxBytes ?? LOCALE_GIT_BLOB_MAX_BYTES;
  for (const [index, file] of located.entries()) {
    if (file.kind === "file") {
      const content = await readWorkingContent(file.path, remaining);
      if (content === undefined) {
        return { ok: false, reason: "working-file-unreadable" };
      }
      if (input.sharedBytes === true) {
        remaining -= Buffer.byteLength(content, "utf8");
      }
      contents.set(paths[index] as string, content);
    }
  }
  if (contents.size === 0) {
    return NOTHING;
  }
  const siblings = new Map(contents);
  siblings.delete(input.absolutePath);
  const parsed = await parseRevisionContent({
    format: input.config.format,
    locale: input.locale,
    absolutePath: input.absolutePath,
    content: contents.get(input.absolutePath) ?? "",
    siblings,
  });
  return parsed === undefined
    ? { ok: false, reason: "working-file-unreadable" }
    : { ok: true, entries: parsed.entries };
}

interface DiffUnit {
  readonly main: WatchedFile;
  readonly siblings: readonly WatchedFile[];
}

function unitFiles(unit: DiffUnit): WatchedFile[] {
  return [unit.main, ...unit.siblings];
}

function unitsOf(
  cwd: string,
  config: VerbatraConfig,
  locale: string,
  watched: readonly WatchedFile[],
): DiffUnit[] | undefined {
  const paths = createLocalePathResolver(cwd, config)
    .pathsFor(locale)
    .map((path) => toPosix(relative(cwd, path)));
  const units: DiffUnit[] = [];
  for (const path of paths) {
    const main = watched.find(
      (candidate) =>
        candidate.siblingOf === undefined &&
        candidate.path === path &&
        candidate.locales.includes(locale),
    );
    if (main === undefined) {
      return undefined;
    }
    units.push({
      main,
      siblings: watched.filter((candidate) => candidate.siblingOf === main.path),
    });
  }
  return units;
}

function unitState(states: readonly FileState[]): LocaleGitDiffState {
  if (states.some((entry) => entry.state === "conflicted")) {
    return "conflicted";
  }
  return states[0]?.state ?? "unchanged";
}

export function boundedSourceFs(totalBytes: number, perPath = false): SdkFs {
  const remaining = new Map<string, number>();
  return {
    ...defaultFs,
    async readFileBounded(path, maxBytes) {
      const key = perPath ? path : "";
      const left = remaining.get(key) ?? totalBytes;
      const outcome = await defaultFs.readFileBounded(path, Math.min(maxBytes, left));
      if (outcome.kind === "ok") {
        remaining.set(key, left - Buffer.byteLength(outcome.content, "utf8"));
      }
      return outcome;
    },
  };
}

async function ownerOfKeyIn(
  cwd: string,
  config: VerbatraConfig,
  locale: string,
): Promise<(key: string) => number | undefined> {
  if (locale === config.sourceLocale) {
    return () => undefined;
  }
  try {
    const fs = boundedSourceFs(LOCALE_GIT_BLOB_MAX_BYTES, true);
    const adapter = selectAdapter(config.format, undefined, fs);
    const resolver = createLocalePathResolver(cwd, config);
    const source = await readSourceLayout({ config, cwd, resolver, fs, adapter });
    return (key) => source.ownerOfKey(key);
  } catch {
    return () => undefined;
  }
}

export function mergeUnitEntries(
  sides: readonly ReadonlyMap<string, { readonly value: string }>[],
  ownerOfKey: (key: string) => number | undefined,
): ReadonlyMap<string, { readonly value: string }> {
  const [only] = sides;
  if (sides.length === 1 && only !== undefined) {
    return only;
  }
  const holders = new Map<string, number[]>();
  sides.forEach((entries, index) => {
    for (const key of entries.keys()) {
      holders.set(key, [...(holders.get(key) ?? []), index]);
    }
  });
  const merged = new Map<string, { readonly value: string }>();
  sides.forEach((entries, index) => {
    for (const [key, entry] of entries) {
      if (emittingHolder(holders.get(key) ?? [], ownerOfKey(key)) === index) {
        merged.set(key, entry);
      }
    }
  });
  return merged;
}

function noDifference(
  path: string,
  state: LocaleGitDiffState,
  files: readonly LocaleGitDiffFile[] | undefined,
): LocaleGitDiffResult {
  return { available: true, path, state, ...EMPTY_BODY, ...(files === undefined ? {} : { files }) };
}

type UnitPlan =
  | { readonly listed: readonly DiffUnit[]; readonly reportFiles: boolean }
  | { readonly result: LocaleGitDiffResult };

function planUnits(input: LocaleGitDiffInput, deps: LocaleGitDiffDeps, cwd: string): UnitPlan {
  const watched = watchedFiles(cwd, input.config);
  const resolved = unitsOf(cwd, input.config, input.locale, watched);
  if (deps.adapterRegistry !== undefined || isCustomFormatId(input.config.format)) {
    return { result: { available: false, reason: "custom-adapter" } };
  }
  if (localeLeavesProject(cwd, input.config, [input.locale])) {
    return { result: { available: false, reason: "outside-project" } };
  }
  const listed = resolved === undefined ? [] : selectUnits(resolved, input.path);
  if (resolved === undefined || listed.length === 0) {
    return { result: { available: false, reason: "working-file-unreadable" } };
  }
  return { listed, reportFiles: resolved.length > 1 && input.path === undefined };
}

/**
 * Compares one locale's file at `HEAD` with the file on disk, key by key: the keys added, the keys
 * removed, and the keys whose text changed, each with its text. It writes nothing, calls no
 * provider and takes no path from the caller: the file comes from the config and the locale.
 *
 * The committed file is read with `git cat-file blob`, checked to be a regular file no larger than
 * {@link LOCALE_GIT_BLOB_MAX_BYTES} first, and parsed by the built-in adapter for the configured
 * format over an in-memory file system. Both sides are compared as parsed keys, never as text, and
 * git never runs a diff, a text conversion driver or an external diff. The command safeguards of
 * {@link localeGitStatus} apply, including the minimal environment and the refusal to fetch lazily:
 * a committed file missing from a partial clone reads as `revision-unreadable`. What is compared
 * follows what is there: a file absent at `HEAD` compares against nothing, and a file absent on disk
 * compares to nothing, whatever git's status code says. A `conflicted` or `unchanged` file is not
 * compared and lists no difference. The file on disk is read only when it is a regular file and the
 * real path of its directory is the project directory's real path plus the path written in the
 * config, so no parent directory is a symbolic link; the comparison is exact apart from Unicode
 * normalization and never ignores case, and a directory that cannot be inspected is refused rather
 * than read as empty. For `apple-strings` the
 * `.stringsdict` file is read with the `.strings` file on both sides, and the state reported is the
 * `.strings` file's, else the `.stringsdict` file's. At most {@link LOCALE_GIT_DIFF_MAX_ENTRIES}
 * keys are listed, and each key and text is cut to {@link LOCALE_GIT_DIFF_MAX_VALUE_CHARS}
 * characters, either of which sets `truncated`, so the result stays bounded. The keys and texts are
 * the file's own and untrusted: show them as text.
 *
 * When `files.pattern` lists several patterns, a locale has one file per pattern. Each is read at
 * `HEAD` and on disk, and the sides are merged as the layout index merges them: a key held by
 * several files is taken from the file whose source file owns it, else from the first file that
 * holds it. A pattern whose file is absent at `HEAD` reads as all added, and a deleted file as all
 * removed. The result's `path` is the first pattern's file, `state` is the first changed file's
 * state, and `files` lists every pattern's file with its own state. With `path` set to one of
 * those files, only that file (with its siblings) is compared and `files` is omitted; a path that
 * is not one of the locale's files returns `working-file-unreadable`.
 *
 * A locale whose file is shared with others, as in `apple-xcstrings`, is compared for that locale
 * alone. A `custom:` format, or a call that passes an `adapterRegistry`, returns `custom-adapter`
 * because a custom adapter cannot be run against a private in-memory file system.
 *
 * @param input - The config, the locale and the project directory.
 * @param deps - Optional process runner override, and an adapter registry that is refused.
 * @returns The difference, or `available: false` with a {@link LocaleGitUnavailableReason}.
 *
 * @throws {@link SdkError} `UNKNOWN_LOCALE`: the locale is neither the source nor a configured
 * target locale.
 * @throws {@link SdkError} `LOCALE_LAYOUT_INVALID`: the `files.pattern` and `files.localeStyle`
 * cannot be combined, or a configured locale has no valid path spelling under that style.
 * @throws {@link SdkError} `LOCALE_PATH_COLLISION`: two configured locales resolve to the same path.
 *
 * @example
 * ```ts
 * import { loadConfig, localeGitDiff } from "@verbatra/sdk";
 *
 * const config = await loadConfig();
 * const diff = await localeGitDiff({ config, locale: "de" });
 * if (diff.available) {
 *   for (const change of diff.changed) {
 *     console.log(change.key, change.before, "->", change.after);
 *   }
 * }
 * ```
 */
export async function localeGitDiff(
  input: LocaleGitDiffInput,
  deps: LocaleGitDiffDeps = {},
): Promise<LocaleGitDiffResult> {
  if (input.locale !== input.config.sourceLocale) {
    assertTargetLocale(input.config, input.locale);
  }
  const cwd = resolvePath(projectCwd(input));
  const plan = planUnits(input, deps, cwd);
  if ("result" in plan) {
    return plan.result;
  }
  const { listed, reportFiles } = plan;
  const opened = await openGitWorkTree(deps.execFile ?? defaultGitExecFile, cwd);
  if (!opened.ok) {
    return { available: false, reason: opened.reason };
  }
  const queried = await queryFileStates(opened.tree, listed.flatMap(unitFiles));
  if (!queried.ok) {
    return { available: false, reason: queried.reason };
  }
  const statesOf = (unit: DiffUnit): FileState[] =>
    unitFiles(unit).flatMap((file) => queried.states.get(file.path) ?? []);
  const files = reportFiles
    ? listed.map((unit) => ({ path: unit.main.path, state: unitState(statesOf(unit)) }))
    : undefined;
  const firstPath = listed[0]?.main.path ?? "";
  const states = listed.flatMap(statesOf);
  const state = states[0]?.state;
  if (state === undefined) {
    return noDifference(firstPath, "unchanged", files);
  }
  if (states.some((entry) => entry.state === "conflicted")) {
    return noDifference(firstPath, "conflicted", files);
  }
  const sides = await readUnitSides(opened.tree, { input, cwd, queried, units: listed });
  if (!sides.ok) {
    return { available: false, reason: sides.reason };
  }
  const owner =
    listed.length > 1 ? await ownerOfKeyIn(cwd, input.config, input.locale) : () => undefined;
  return {
    available: true,
    path: firstPath,
    state,
    ...compareResources(
      mergeUnitEntries(sides.heads, owner),
      mergeUnitEntries(sides.workings, owner),
    ),
    ...(files === undefined ? {} : { files }),
  };
}

type UnitEntries = ReadonlyMap<string, { readonly value: string }>;

type UnitSides =
  | { readonly ok: true; readonly heads: UnitEntries[]; readonly workings: UnitEntries[] }
  | { readonly ok: false; readonly reason: LocaleGitUnavailableReason };

interface UnitSideContext {
  readonly input: LocaleGitDiffInput;
  readonly cwd: string;
  readonly queried: Extract<FileStatesResult, { readonly ok: true }>;
  readonly units: readonly DiffUnit[];
}

async function readUnitSides(tree: GitWorkTree, context: UnitSideContext): Promise<UnitSides> {
  const { input, cwd, queried, units } = context;
  const heads: Side[] = [];
  const workings: Side[] = [];
  for (const unit of units) {
    const sideInput: SideInput = {
      config: input.config,
      locale: input.locale,
      root: cwd,
      absolutePath: resolvePath(cwd, unit.main.path),
      siblingPaths: unit.siblings.map((sibling) => resolvePath(cwd, sibling.path)),
    };
    const headFiles: HeadFile[] = unitFiles(unit).map((file) => ({
      absolutePath: resolvePath(cwd, file.path),
      repoPath: queried.states.get(file.path)?.repoPath ?? tree.prefix + file.path,
    }));
    heads.push(await readHeadSide(tree, sideInput, headFiles));
    workings.push(await readWorkingSide(sideInput));
  }
  const failed = [...heads, ...workings].find((side) => !side.ok);
  if (failed !== undefined && !failed.ok) {
    return { ok: false, reason: failed.reason };
  }
  return { ok: true, heads: entriesOf(heads), workings: entriesOf(workings) };
}

function entriesOf(sides: readonly Side[]): ReadonlyMap<string, { readonly value: string }>[] {
  return sides.flatMap((side) => (side.ok ? [side.entries] : []));
}

function selectUnits(units: readonly DiffUnit[], path: string | undefined): DiffUnit[] {
  return path === undefined ? [...units] : units.filter((unit) => unit.main.path === path);
}
