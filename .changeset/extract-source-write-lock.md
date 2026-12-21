---
"@verbatra/sdk": patch
"@verbatra/cli": patch
---

Make `extract` take the source locale write lock.

- **Concurrent writes:** `extract` now waits for the source locale lock before it reads and writes the catalog, so a concurrent `translate`, Studio edit or MCP edit of the source locale can no longer be overwritten. A dry run takes no lock.
