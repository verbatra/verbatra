---
"@verbatra/sdk": patch
"@verbatra/cli": patch
---

Make `extract` take the source locale write lock.

- **Concurrent writes:** `extract` now waits for the source locale lock before it reads and writes the catalog, so a concurrent `translate`, Studio edit or MCP edit of the source locale can no longer be overwritten. A dry run takes no lock.
- **Waiting:** `extract` accepts `--lock-timeout <seconds>` (default 600) and prints a line naming the lock and its holder when it waits longer than a second. A lock still held at the timeout fails the run with `LOCK_CONTENDED` and writes nothing.
- **SDK:** `extract` takes `lockAcquireTimeoutMs` and `onLockWait`, and can now throw `LOCK_CONTENDED`, `LOCK_TIMEOUT_INVALID` and `RUN_CANCELLED`.
