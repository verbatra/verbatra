---
"@verbatra/sdk": minor
"@verbatra/cli": minor
"@verbatra/studio": minor
"@verbatra/mcp": minor
---

Several file patterns per locale in one config

- **Config:** `files.pattern` accepts a list of patterns for the `i18next-json` format, so a project that splits one locale across several files can describe all of them. A single string works exactly as before. An empty list, a list for another format, and two entries that name the same path are refused with a clear error.
- **SDK:** the locale path resolver gains `pathsFor(locale)` and `ownerOf(path)`, and refuses two patterns that resolve to the same file. `pathFor` throws for a resolver with several patterns. `formatPatterns` renders one or several patterns for messages, and `projectFilePatterns` reports them as the first pattern plus a `patterns` list only when several are configured. The note `init` shows when several file patterns fit equally well now says `layout.pattern` holds one of them and that `files.pattern` accepts a list for `i18next-json`.
- **Source keys:** the same key, or one plural family, in two source files of a list config is refused with `SOURCE_KEY_CONFLICT`, which names the key and both files. A missing source file of any pattern is `SOURCE_UNREADABLE` naming that file.
- **Studio and MCP:** the settings panel lists every pattern, and `project.snapshot` (MCP tool and Studio) keeps `files.pattern` as the first pattern and adds `files.patterns` with all of them only when the config lists several.
- **Version guard:** `verbatra studio` and `verbatra mcp` refuse a config whose `files.pattern` is a list when the installed `@verbatra/studio` or `@verbatra/mcp` predates lists, with the new `PACKAGE_OUTDATED` error. A single pattern string still starts with older packages.
- **Check and diff:** over a list config, `check`, `diff` and the read-only reports read every file as one merged view. A translated key in a file other than the one its source key belongs to is listed as `misplaced` with both files, makes the locale out of sync and fails `check` and `check --file` with exit 1, and `translate` moves it. `diff` also lists `strayCopies` and the files of each orphaned key (`orphanedIn`), and the MCP tools `status.check` and `status.diff` return the same fields. A single `files.pattern` string produces the same output as before.
- **Translate:** `translate` runs a list config one pattern at a time under the locale's write lock, with one provider, budget and translation memory for the whole run, and commits each file (file, provenance, lock) before the next, so a failure in a later file leaves the earlier ones written and is reported on the locale with the file's name. A key moved to another pattern's source is written into its new file without a provider call and listed under `relocated`; the old copy goes only with `--prune`, and only once the new file holds the key. Dropping a pattern from the list removes the lock entries of its keys, as the dropped-entries notice reports. The `writing` progress event gains an optional `path` for list configs.
- **Upgrade:** the published type `VerbatraConfig["files"]["pattern"]` widens from `string` to `string | string[]`. Code that reads it as a string must narrow it first, or render it with `formatPatterns`.
