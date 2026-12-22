---
"@verbatra/sdk": minor
"@verbatra/cli": minor
"@verbatra/studio": minor
"@verbatra/mcp": minor
---

Several file patterns per locale in one config

- **Config:** `files.pattern` takes a list for the `i18next-json` format, so one locale can live in several files. A single string works as before. An empty list, two entries naming one path (also by letter case or a leading `./`) and a list for another format are refused with `CONFIG_INVALID`. A key in two source files fails with `SOURCE_KEY_CONFLICT`, and an unreadable source file is named in `SOURCE_UNREADABLE`.
- **Read-only commands:** `check`, `diff`, `doctor` and the reports read every file as one merged view. A translated key that sits only in a file other than the one its source key belongs to is listed as `misplaced`, makes the locale out of sync and fails `check` with exit 1. `check` and the MCP tool `status.check` report only `misplaced`; `diff` and `status.diff` also report `strayCopies` (keys the owning file and another file both hold, which do not fail `check`) and `orphanedIn`. `doctor` checks every source file.
- **Translate:** `translate` works file by file and names the failing file; earlier files stay written. A key moved to another pattern's source is carried into its new file without a provider call and listed under `relocated`.
- **Edits and handoffs:** edits, retranslation, value replace, review decisions, workbook and TMX handoffs and key length limits work on the merged keys and write only the file that owns the key. A failed replace lists each file and whether it was written in `files`.
- **Generators:** `pseudo` writes one pseudolocale file per pattern, `types` declares one union over all source files, and `extract` refuses a write run with `EXTRACT_MULTI_PATTERN_UNSUPPORTED` while dry runs read every file.
- **Watch, Studio and MCP:** `watch` follows every pattern and reports the changed path. Studio lists every pattern, shows each file in the Changes panel and follows a list config. `project.snapshot` adds `files.patterns` when several are set. The `studio` and `mcp` commands refuse a list config with `PACKAGE_OUTDATED` when the installed package predates lists.
- **SDK:** the path resolver gains `pathsFor` and `ownerOf`, and `pathFor` throws for several patterns. `formatPatterns` and `projectFilePatterns` render and report them, and `Watcher.onChange` listeners receive the changed path.
- **Upgrade:** the published type `VerbatraConfig["files"]["pattern"]` widens from `string` to `string | string[]`. Code that reads it as a string must narrow it first, or render it with `formatPatterns`.
