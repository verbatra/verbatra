---
"@verbatra/sdk": minor
"@verbatra/cli": minor
"@verbatra/studio": minor
"@verbatra/mcp": minor
---

Several file patterns per locale in one config

- **Config:** `files.pattern` accepts a list of patterns for the `i18next-json` format, so a project that splits one locale across several files can describe all of them. A single string works exactly as before.
- **Validation:** an empty list, a list for another format, and two entries that name the same path are refused with a clear error.
- **SDK:** the locale path resolver gains `pathsFor(locale)` and `ownerOf(path)`, and refuses two patterns that resolve to the same file. `pathFor` throws for a resolver with several patterns. `formatPatterns` renders one or several patterns for messages.
- **Studio and MCP:** the settings panel lists every pattern, and `project.snapshot` (MCP tool and Studio) keeps `files.pattern` as the first pattern and adds `files.patterns` with all of them only when the config lists several.
- **Version guard:** `verbatra studio` and `verbatra mcp` refuse a config with several patterns when the installed `@verbatra/studio` or `@verbatra/mcp` predates the list, with the new `PACKAGE_OUTDATED` error naming the version to install. Single-pattern configs still start with older packages.
- **Upgrade:** the published type `VerbatraConfig["files"]["pattern"]` widens from `string` to `string | string[]`. Code that reads it as a string must narrow it first, or render it with `formatPatterns`.
