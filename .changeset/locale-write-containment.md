---
"@verbatra/sdk": patch
---

Harden locale file write handling

- **Writes:** locale files are now only written inside the project directory. A `files.pattern` that resolves outside it, by a relative path, an absolute path or a symbolic link, makes the run fail with `TARGET_UNWRITABLE` (or `SOURCE_UNWRITABLE` for `extract`) instead of writing there.
- **Upgrade:** a project whose `files.pattern` pointed outside its directory (for example `../shared/{locale}.json`) used to write there. It now fails with the error above. Move the locale files inside the project, or run verbatra from the directory that contains them with `--cwd`.
