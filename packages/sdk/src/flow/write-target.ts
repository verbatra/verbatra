import { isAbsolute, relative, sep } from "node:path";
import type { LocaleResource } from "@verbatra/core";
import { AdapterError, type FormatAdapter, type WriteContext } from "@verbatra/format-adapters";
import { SdkError } from "../errors.js";
import { defaultFs, type SdkFs } from "../fs.js";
import { assertLocksHeld } from "../lock/lock-ownership.js";
import { canonicalPath } from "./canonical-path.js";

const REMEDY_BY_CODE: Readonly<Record<string, string>> = {
  EACCES: "Check the write permissions on the containing directory, then run again.",
  EPERM: "Check the write permissions on the containing directory, then run again.",
  EROFS: "That file system is mounted read-only, so nothing can be written there.",
  ENOSPC: "The device it lives on has no space left.",
  ENOENT: "Check that the containing directory exists and is reachable, then run again.",
  EISDIR: "A directory already exists at that path, so no file can take its place.",
};

const DEFAULT_REMEDY =
  "Check that the containing directory exists and is writable, then run again.";

export function escapesProjectRoot(inside: string): boolean {
  return inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
}

export function displayPath(targetPath: string, cwd: string): string {
  const relativePath = relative(cwd, targetPath);
  if (escapesProjectRoot(relativePath)) {
    return targetPath;
  }
  return relativePath.split(sep).join("/");
}

function fsErrorCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

export function unwritableFileMessage(
  what: string,
  targetPath: string,
  cwd: string,
  error: unknown,
): string {
  const code = fsErrorCode(error);
  const remedy = (code === undefined ? undefined : REMEDY_BY_CODE[code]) ?? DEFAULT_REMEDY;
  const detail = code === undefined ? "" : ` (${code})`;
  return `Could not write ${what} ${displayPath(targetPath, cwd)}${detail}. ${remedy}`;
}

export function targetUnwritableMessage(targetPath: string, cwd: string, error: unknown): string {
  return unwritableFileMessage("the locale file", targetPath, cwd, error);
}

export async function writesOutsideProject(
  cwd: string,
  targetPath: string,
  fs: SdkFs = defaultFs,
): Promise<boolean> {
  const realpath = (path: string): Promise<string> =>
    fs.realpath === undefined ? Promise.resolve(path) : fs.realpath(path);
  const root = await canonicalPath(realpath, cwd);
  const target = await canonicalPath(realpath, targetPath);
  return escapesProjectRoot(relative(root, target));
}

export function outsideProjectMessage(targetPath: string, cwd: string): string {
  return `Refusing to write ${displayPath(targetPath, cwd)}: it resolves outside the project root. Keep the files.pattern locations inside the project directory.`;
}

export async function writeTargetResource(
  adapter: FormatAdapter,
  resource: LocaleResource,
  targetPath: string,
  cwd: string,
  context: WriteContext,
  fs: SdkFs = defaultFs,
): Promise<void> {
  await assertLocksHeld();
  if (await writesOutsideProject(cwd, targetPath, fs)) {
    throw new SdkError("TARGET_UNWRITABLE", outsideProjectMessage(targetPath, cwd));
  }
  try {
    await adapter.write(resource, targetPath, context);
  } catch (error) {
    if (error instanceof AdapterError || error instanceof SdkError) {
      throw error;
    }
    throw new SdkError("TARGET_UNWRITABLE", targetUnwritableMessage(targetPath, cwd, error));
  }
}
