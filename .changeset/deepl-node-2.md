---
"@verbatra/sdk": patch
---

Update the DeepL client library to its 2.x line.

- **@verbatra/sdk:** deepl-node 1.29.0 -> 2.1.0, loaded on demand for the `deepl` provider. Tag handling, glossary and formality options, translation results and error codes are unchanged; requests now carry a JSON body instead of a form-encoded one, which matters only to a proxy or allowlist that inspects the body. A DeepL response cut off mid-read is now retried by the client before it surfaces as a provider error.
- **Install size:** the DeepL client no longer pulls `adm-zip`, `form-data` or `@types/node` into your install.
