---
"@verbatra/sdk": minor
"@verbatra/cli": minor
"@verbatra/studio": minor
"@verbatra/mcp": minor
---

Several file patterns per locale in one config

- **Config:** `files.pattern` accepts a list of patterns for the `i18next-json` format, so a project that splits one locale across several files can describe all of them. A single string works exactly as before.
- **Validation:** an empty list, a list for another format, and two entries that name the same path are refused with a clear error.
- **SDK:** the locale path resolver gains `pathsFor(locale)` and `ownerOf(path)`, and refuses two patterns that resolve to the same file. `pathFor` throws for a resolver with several patterns. `formatPatterns` renders one or several patterns for messages, and `projectFilePatterns` reports them as the first pattern plus a `patterns` list only when several are configured.
- **Init:** the note shown when several file patterns fit equally well now says `layout.pattern` holds one of them and that `files.pattern` accepts a list for `i18next-json`.
- **Source keys:** the same key, or one plural family, in two source files of a list config is refused with `SOURCE_KEY_CONFLICT`, which names the key and both files. A missing source file of any pattern is `SOURCE_UNREADABLE` naming that file.
- **Studio and MCP:** the settings panel lists every pattern, and `project.snapshot` (MCP tool and Studio) keeps `files.pattern` as the first pattern and adds `files.patterns` with all of them only when the config lists several.
- **Git and Studio changes:** over a list config, the git status lists every pattern's file (tagged with its `pattern`), `localeGitDiff` merges a locale's files and lists each with its state in `files` (and takes an optional `path` to compare one file), `keyHistory` follows the file that owns the key now, and `localeHistory` covers every pattern's file. The Studio Changes panel gives each file its own key-changes toggle. With a single pattern the results gain nothing.
- **Version guard:** `verbatra studio` and `verbatra mcp` refuse a config whose `files.pattern` is a list when the installed `@verbatra/studio` or `@verbatra/mcp` predates lists, with the new `PACKAGE_OUTDATED` error. A single pattern string still starts with older packages.
- **Check and diff:** over a list config, `check` and `diff` read the merged view of every file. A translated key that sits in a file other than the one its source key belongs to is reported as `misplaced` with both files, makes the locale out of sync, and fails `check` with exit 1; `check --file` reports it for the file it checks. `diff` also lists stray copies of a key held by two target files. Output of a single `files.pattern` string is unchanged.
- **Upgrade:** the published type `VerbatraConfig["files"]["pattern"]` widens from `string` to `string | string[]`. Code that reads it as a string must narrow it first, or render it with `formatPatterns`.
