---
"@verbatra/sdk": patch
"@verbatra/cli": patch
---

Read the `import` baseline under the locale write lock.

- **Concurrent writes:** `import` now reads `verbatra.lock.json` after it holds the locale lock, so a lock entry another process recorded while the import waited is no longer overwritten with an older value.
