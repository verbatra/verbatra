import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SdkError } from "../errors.js";
import { createLocalePathResolver, type LocalePathResolverConfig } from "./resolver.js";

const CWD = resolve("/projects/app");

function config(
  pattern: string | readonly string[],
  overrides: Partial<LocalePathResolverConfig> = {},
): LocalePathResolverConfig {
  return {
    sourceLocale: "en",
    targetLocales: ["de", "fr"],
    format: "i18next-json",
    files: { pattern },
    ...overrides,
  };
}

function failure(run: () => unknown): SdkError {
  try {
    run();
  } catch (error) {
    if (error instanceof SdkError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected an SdkError");
}

describe("a resolver with several patterns", () => {
  const patterns = ["locales/{locale}/common.json", "locales/{locale}/admin.json"];
  const resolver = createLocalePathResolver(CWD, config(patterns));

  it("returns one path per pattern in config order from pathsFor", () => {
    expect(resolver.pathsFor("de")).toEqual([
      resolve(CWD, "locales/de/common.json"),
      resolve(CWD, "locales/de/admin.json"),
    ]);
  });

  it("makes pathFor throw LOCALE_LAYOUT_INVALID pointing at pathsFor", () => {
    const error = failure(() => resolver.pathFor("de"));
    expect(error.code).toBe("LOCALE_LAYOUT_INVALID");
    expect(error.message).toBe(
      "This layout has 2 files per locale (locales/{locale}/common.json, locales/{locale}/admin.json), so a locale has no single path; use pathsFor.",
    );
  });

  it("names the locale and the pattern that own a path", () => {
    expect(resolver.ownerOf(resolve(CWD, "locales/fr/admin.json"))).toEqual({
      locale: "fr",
      pattern: "locales/{locale}/admin.json",
    });
    expect(resolver.localeFor("locales/fr/admin.json")).toBe("fr");
  });

  it("reports no owner for a path no pattern maps", () => {
    expect(resolver.ownerOf(resolve(CWD, "locales/fr/other.json"))).toBeUndefined();
    expect(resolver.localeFor(resolve(CWD, "locales/fr/other.json"))).toBeUndefined();
  });

  it("validates every pattern", () => {
    const error = failure(() =>
      createLocalePathResolver(CWD, config(["a/{locale}.json", "b/en.json"])),
    );
    expect(error.code).toBe("LOCALE_LAYOUT_INVALID");
    expect(error.message).toBe('The files pattern "b/en.json" must contain the {locale} token.');
  });

  it("applies the segment style rule to every pattern", () => {
    const error = failure(() =>
      createLocalePathResolver(
        CWD,
        config(["a/{locale}/x.json", "b/app_{locale}.json"], {
          files: { pattern: ["a/{locale}/x.json", "b/app_{locale}.json"], localeStyle: "android" },
        }),
      ),
    );
    expect(error.code).toBe("LOCALE_LAYOUT_INVALID");
  });

  it("refuses an empty list", () => {
    const error = failure(() => createLocalePathResolver(CWD, config([])));
    expect(error.code).toBe("LOCALE_LAYOUT_INVALID");
    expect(error.message).toBe("The files pattern list must not be empty.");
  });

  it("refuses a list for a shared-catalogue format", () => {
    const error = failure(() =>
      createLocalePathResolver(
        CWD,
        config(["a/{locale}.x", "b/{locale}.x"], {
          format: "apple-xcstrings",
        }),
      ),
    );
    expect(error.code).toBe("LOCALE_LAYOUT_INVALID");
    expect(error.message).toBe(
      "The apple-xcstrings format holds every locale in one file, so it takes a single files pattern, not a list.",
    );
  });
});

describe("collisions across patterns", () => {
  it("throws LOCALE_PATH_COLLISION naming both patterns when two pairs share a path", () => {
    const error = failure(() =>
      createLocalePathResolver(CWD, config(["a/{locale}.json", "a/../a/{locale}.json"])),
    );
    expect(error.code).toBe("LOCALE_PATH_COLLISION");
    expect(error.message).toBe(
      `The pattern "a/{locale}.json" (index 0) for the locale "en" and the pattern "a/../a/{locale}.json" (index 1) for the locale "en" both resolve to ${resolve(CWD, "a/en.json")}.`,
    );
  });

  it("catches a pattern repeated verbatim, naming both indexes", () => {
    const error = failure(() =>
      createLocalePathResolver(CWD, config(["x/{locale}.json", "x/{locale}.json"])),
    );
    expect(error.code).toBe("LOCALE_PATH_COLLISION");
    expect(error.message).toBe(
      `The pattern "x/{locale}.json" is listed at indexes 0 and 1, so both resolve to ${resolve(CWD, "x/en.json")}.`,
    );
  });

  it("catches pattern B source equal to pattern A target, naming both pairs", () => {
    const error = failure(() =>
      createLocalePathResolver(CWD, config(["a/{locale}.json", "a/{locale}/../de.json"])),
    );
    expect(error.code).toBe("LOCALE_PATH_COLLISION");
    expect(error.message).toBe(
      `The pattern "a/{locale}.json" (index 0) for the locale "de" and the pattern "a/{locale}/../de.json" (index 1) for the locale "en" both resolve to ${resolve(CWD, "a/de.json")}.`,
    );
  });

  it("catches two differently spelled patterns that reach the same file", () => {
    const error = failure(() =>
      createLocalePathResolver(
        CWD,
        config(["a/{locale}.json", "b/{locale}/../../a/{locale}.json"], {
          targetLocales: ["de"],
        }),
      ),
    );
    expect(error.code).toBe("LOCALE_PATH_COLLISION");
    expect(error.message).toBe(
      `The pattern "a/{locale}.json" (index 0) for the locale "en" and the pattern "b/{locale}/../../a/{locale}.json" (index 1) for the locale "en" both resolve to ${resolve(CWD, "a/en.json")}.`,
    );
  });

  it("resolver collision for a backslash twin is win32 only, because POSIX reads the backslash as a file name character (the schema refuses the pair on every OS)", () => {
    const build = (): unknown =>
      createLocalePathResolver(CWD, config(["locales/{locale}.json", "locales\\{locale}.json"]));
    if (process.platform === "win32") {
      expect(failure(build).code).toBe("LOCALE_PATH_COLLISION");
    } else {
      expect(build).not.toThrow();
    }
  });
});

describe("a single pattern", () => {
  it("answers pathsFor with the one path pathFor returns", () => {
    const resolver = createLocalePathResolver(CWD, config("locales/{locale}.json"));
    expect(resolver.pathsFor("de")).toEqual([resolver.pathFor("de")]);
    expect(resolver.ownerOf(resolver.pathFor("de"))).toEqual({
      locale: "de",
      pattern: "locales/{locale}.json",
    });
  });

  it("treats a one-item list like a single pattern", () => {
    const resolver = createLocalePathResolver(CWD, config(["locales/{locale}.json"]));
    expect(resolver.pathFor("de")).toBe(resolve(CWD, "locales/de.json"));
  });

  it("answers a shared-catalogue format with one path and no owner", () => {
    const resolver = createLocalePathResolver(
      CWD,
      config("{locale}Localizable.xcstrings", { format: "apple-xcstrings" }),
    );
    expect(resolver.pathsFor("de")).toEqual([resolve(CWD, "Localizable.xcstrings")]);
    expect(resolver.ownerOf(resolve(CWD, "Localizable.xcstrings"))).toBeUndefined();
  });
});
