import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const RAW_INTERPOLATION = /\$\{[^}]*files(?:\?)?\.pattern[^}]*\}/;
const FORMATTED = /\$\{formatPatterns\(/;

function sourcesUnder(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return sourcesUnder(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function packageSources(): readonly string[] {
  return readdirSync(PACKAGES_ROOT).flatMap((name) => {
    const src = join(PACKAGES_ROOT, name, "src");
    return statSync(join(PACKAGES_ROOT, name)).isDirectory() && existsDirectory(src)
      ? sourcesUnder(src)
      : [];
  });
}

function existsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

describe("interpolating files.pattern", () => {
  it("never puts the raw value into a template string in a package source", () => {
    const offenders = packageSources().flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          RAW_INTERPOLATION.test(line) && !FORMATTED.test(line)
            ? [`${relative(PACKAGES_ROOT, file)}:${index + 1}`]
            : [],
        ),
    );
    expect(offenders).toEqual([]);
  });

  it("scans the sources it is meant to guard", () => {
    const scanned = packageSources().map((file) => relative(PACKAGES_ROOT, file));
    expect(scanned).toContain("sdk/src/flow/check-file.ts");
    expect(scanned).toContain("cli/src/watch-session.ts");
  });
});
