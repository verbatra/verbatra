---
"@verbatra/sdk": patch
"@verbatra/cli": patch
---

Watch the `.stringsdict` file of an Apple strings source.

- **Watch:** `watch` now also reacts to changes in the `.stringsdict` file next to the source `.strings` file, so editing a plural form triggers a run. Before, only the `.strings` file was watched.
- **Progress:** the `change detected` line and the `change-detected` event name the file that changed instead of always the source `.strings` file.
