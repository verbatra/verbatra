<p align="center">
  <a href="https://verbatra.kreitz-webdev.de"><img src="https://raw.githubusercontent.com/verbatra/verbatra/main/.github/assets/verbatra-mark.png" alt="verbatra logo, a glowing V mark on a dark square" width="96" height="96" /></a>
</p>

<h1 align="center">@verbatra/mcp</h1>

<p align="center">
  Stdio MCP server exposing verbatra's translation status, glossary, and editing capabilities as tools for any MCP client, without a browser.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@verbatra/mcp"><img src="https://img.shields.io/npm/v/%40verbatra%2Fmcp?label=%40verbatra%2Fmcp&amp;color=7b1fa2&amp;labelColor=0b0b12" alt="@verbatra/mcp npm version" /></a>
  <a href="https://www.npmjs.com/package/@verbatra/mcp"><img src="https://img.shields.io/npm/dm/%40verbatra%2Fmcp?color=7b1fa2&amp;labelColor=0b0b12" alt="@verbatra/mcp npm downloads per month" /></a>
  <a href="https://github.com/verbatra/verbatra/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/verbatra/verbatra/ci.yml?branch=main&amp;label=CI&amp;labelColor=0b0b12" alt="CI status on main" /></a>
  <a href="https://www.npmjs.com/package/@verbatra/mcp#provenance"><img src="https://img.shields.io/badge/npm%20provenance-SLSA%20v1-7b1fa2?labelColor=0b0b12" alt="npm provenance: SLSA v1 build attestation" /></a>
  <a href="https://github.com/verbatra/verbatra/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?color=7b1fa2&amp;labelColor=0b0b12" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://verbatra.kreitz-webdev.de/docs/cli/mcp">Documentation</a> |
  <a href="https://verbatra.kreitz-webdev.de/docs/connect-an-mcp-client">Connect a client</a> |
  <a href="https://github.com/verbatra/verbatra/blob/main/packages/mcp/CHANGELOG.md">Changelog</a> |
  <a href="https://github.com/verbatra/verbatra/issues">Issues</a>
</p>

## Description

`@verbatra/mcp` starts a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio, the standard local-process transport an MCP client uses to launch and talk to a tool server. It gives a terminal-hosted or headless agent the same translation-status, glossary, and editing capabilities Verbatra Studio exposes in the browser, without a browser, a port, or a served single-page app. It is a thin, SDK-backed surface over [`@verbatra/sdk`](https://www.npmjs.com/package/@verbatra/sdk), the same way [`@verbatra/cli`](https://www.npmjs.com/package/@verbatra/cli) is.

## Installation

Most MCP clients spawn the server for you and need no local install at all: point the client at `npx -y @verbatra/mcp` and npx fetches it on demand. To pin it in your project instead:

```bash
npm install --save-dev @verbatra/mcp
```

Needs Node.js `^22.22.0 || >=24`. The server is also reachable through `verbatra mcp` once both `@verbatra/cli` and `@verbatra/mcp` are installed.

## Configuring an MCP client

Point your client at the `verbatra-mcp` binary, which the `@verbatra/mcp` package provides (the example runs it through `npx`). The shape below is the one most clients use; for an editor or desktop client, put it in that client's MCP server configuration file.

```json
{
  "mcpServers": {
    "verbatra": {
      "command": "npx",
      "args": ["-y", "@verbatra/mcp", "--cwd", "/path/to/your/project"],
      "env": {}
    }
  }
}
```

In Claude Code, `npx @verbatra/cli init --agent` (or `claude mcp add --transport stdio --scope project verbatra -- npx -y @verbatra/mcp`) writes an equivalent entry to a committed `.mcp.json`. The [verbatra plugin](https://verbatra.kreitz-webdev.de/docs/connect-an-mcp-client#the-verbatra-plugin) bundles the agent skills with its own copy of this server, so use it instead of the `.mcp.json` entry, never both: together they register the server twice. VS Code (GitHub Copilot's agent mode) reads `.vscode/mcp.json`, whose top-level key is `servers` rather than `mcpServers`. The exact file, key, and working-directory handling for every client is in [Connect an MCP client](https://verbatra.kreitz-webdev.de/docs/connect-an-mcp-client).

That configuration is read-only plus local editing: no provider is called and no API key is needed. Add `--allow-spend` to `args`, and the environment variable your configured provider reads its key from, once you also want the two provider-calling tools. `--config <path>` loads a specific config file instead of searching for one, and `VERBATRA_MCP_ALLOW_SPEND` is the environment equivalent of the flag, which the flag always wins over.

## Tools

Every tool, listed in the order the server advertises them.

| Tool | What it does |
| --- | --- |
| `project.snapshot` | Read the resolved project configuration: whether a usable config is loaded (`configured`), locales, format, path pattern (`files.patterns` when the config lists several), provider id, where the config came from, whether a glossary is configured |
| `project.doctor` | Check the project setup (config, format, provider, API key variable by name, network policy, source file) and get a `fix` for every failed check, with or without a usable config |
| `status.check` | Per target locale, how many keys are missing, stale, or up to date, and whether the locale is in sync; with several file patterns, also the misplaced keys |
| `status.diff` | Per target locale, the exact keys the next translate run would add, re-translate, or orphan; with several file patterns, also misplaced keys, stray copies and orphan files |
| `glossary.get` | Every glossary term with its translation for all locales, per-locale translations, forbidden renderings, case sensitivity, note and part of speech, the terms kept untranslated, the glossary version and where it comes from; with `locale`, also the terms that locale is held to |
| `glossary.write` | Change one glossary term (a translation for all locales or one `locale`, `forbidden` renderings, `note`, `partOfSpeech`, `caseSensitive`, or `doNotTranslate`) and return the glossary afterward |
| `lock.state` | The lock file's version and its per-locale key counts, or `exists: false` before the first run |
| `history.list` | Recent git commits that touched a locale file, with hash, author name (never the email), date, subject and touched paths |
| `history.keyRevisions` | The commits in which one key changed in one target locale, with the value, a word diff, where the value came from, whether the source changed since, and the uncommitted value |
| `key.integrity` | One key's placeholder, inline markup, and ICU drift against the lock-file baseline, per locale |
| `locale.integrity` | Every translation that fails the placeholder, markup or ICU checks right now, per target locale |
| `key.value` | One key's current source text, its source file description, and, if translated, its current text in one target locale with who wrote it |
| `key.context` | What `key.value` returns plus the glossary terms that apply, the key's `maxLength`, and a check of an optional `draft` |
| `locale.values` | Source and target text of many keys, filtered by `keys` or a `query`, in pages of up to 1,000 entries |
| `translation.editEntry` | Write a manual translation for one key in one locale, accepted only if it passes the integrity gate |
| `translation.estimate` | Estimate what `translation.translatePending` would send and cost, optionally for a subset of locales, without calling a provider |
| `translation.retranslateEntry` | Ask the configured provider for a fresh translation of one key in one locale |
| `translation.translatePending` | Translate every missing or stale key across the configured target locales, or a named subset, in one run, within an optional `maxTokens` ceiling |
| `review.queue` | Every machine-written translation nobody has approved yet, read from the committed files, with the last run's flags |
| `report.provenance` | Per locale, how many values fall into each provenance bucket; with `includeEntries`, the keys, paged |
| `review.approve` | Record, on the user's instruction, that a named person approves one key's current translation |
| `review.reject` | Record, on the user's instruction, that a named person rejects one key's current translation, removing it so it gets replaced |
| `usage.summary` | Token usage and budget status left behind by the last run, with `incomplete` when locales failed or stopped partway |
| `usage.history` | The recent runs, newest first, with token usage, the cost frozen at the rates of that day and per-locale counts and coverage; counts only, never keys or texts |

## Security and spend

- **Spend is opt-in.** `translation.retranslateEntry` and `translation.translatePending` are the two tools that call a provider. They are advertised only when the server is started with `--allow-spend` or `VERBATRA_MCP_ALLOW_SPEND`; without either, a client never sees them and calling one by name fails as an unknown tool. A config with `provider: { id: "none" }` never lists them, even with `--allow-spend`.
- **Values can stay home.** `--redact-values` (or `VERBATRA_MCP_REDACT_VALUES`) replaces every source text, translation, description, and glossary term in a result with a marker such as `[redacted length=12 hash=3f9a0c1d2e4b5a6c]`, and leaves out reviewer and author names. Key names, counts, statuses, and integrity verdicts stay. `review.approve` and `review.reject` then take only the marker's hash as `expectedHash`, `locale.values` refuses `query`, and `key.context` refuses `draft`. This keeps values out of results; it does not stop an agent that probes on purpose, and what a provider receives does not change.
- **Secrets are scrubbed.** Every result and log line passes through a redaction pass first, so a value shaped like a provider API key, or the exact value of a configured provider variable, becomes `[REDACTED]` before it reaches the client or stderr.
- **Stdout is protocol only.** Nothing but MCP messages is written to stdout; every log and diagnostic line goes to stderr.
- **Config changes need no restart.** The server starts without a usable config (`project.snapshot` reports `configured: false`, `project.doctor` says what to fix) and reloads the config and its glossary file before each call. `--allow-spend` is fixed at startup, and a config change never widens it.

Every tool's input, and every closed-shape tool output, is a JSON Schema derived from the same zod schema the server validates the call against. See the [`verbatra mcp` docs](https://verbatra.kreitz-webdev.de/docs/cli/mcp) for the full tool reference, the exit-code contract, and worked examples.

## Documentation

- [`verbatra mcp` reference](https://verbatra.kreitz-webdev.de/docs/cli/mcp)
- [Connect an MCP client](https://verbatra.kreitz-webdev.de/docs/connect-an-mcp-client)
- [Agent recipes](https://verbatra.kreitz-webdev.de/docs/agent-recipes)

## Related packages

- [`@verbatra/sdk`](https://www.npmjs.com/package/@verbatra/sdk): the engine this server is a thin surface over.
- [`@verbatra/cli`](https://www.npmjs.com/package/@verbatra/cli): the `verbatra` command, including `verbatra mcp`.
- [`@verbatra/studio`](https://www.npmjs.com/package/@verbatra/studio): the same capabilities in a browser dashboard.

## Contributing

See [CONTRIBUTING.md](https://github.com/verbatra/verbatra/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/verbatra/verbatra/blob/main/LICENSE) (c) Mario Kreitz
