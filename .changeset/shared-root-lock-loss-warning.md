---
"@verbatra/sdk": patch
"@verbatra/cli": patch
---

Warn when a run removes lock entries for keys it never read.

- **Notice:** `translate`, `watch` and `import` raise `LOCK_ENTRIES_DROPPED` when `verbatra.lock.json` held entries for keys that are in no source or locale file. They were deleted from both files or belong to another config in the same directory.
- **Doctor:** the `locale-state` check warns about those entries before a run removes them. When `verbatra.lock.json` holds entries for a locale whose file cannot be read, the check names that file instead of skipping the locale.
- **Fix:** give each config its own project root and pass it with `--cwd`.
