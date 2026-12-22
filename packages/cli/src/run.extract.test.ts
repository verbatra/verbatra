import type { LockWaitEvent } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import { JSON_ENVELOPE_VERSION } from "./json-envelope.js";
import { run } from "./run.js";
import { captureStreams, makeExtractResult, parseEnvelope, recordingDeps } from "./test-support.js";

describe("run extract", () => {
  it("calls the SDK extract with the resolved config and working directory", async () => {
    const { deps, calls } = recordingDeps();
    const { streams } = captureStreams();

    const code = await run(["extract", "--cwd", "/proj"], deps, streams);

    expect(code).toBe(0);
    expect(calls.extract).toHaveLength(1);
    expect(calls.extract[0]?.cwd).toBe("/proj");
    expect(calls.extract[0]?.dryRun).toBeUndefined();
  });

  it("passes the dry-run flag through", async () => {
    const { deps, calls } = recordingDeps();
    const { streams } = captureStreams();

    await run(["extract", "--dry-run"], deps, streams);

    expect(calls.extract[0]?.dryRun).toBe(true);
  });

  it("passes an explicit config path to the loader", async () => {
    const { deps, calls } = recordingDeps();
    const { streams } = captureStreams();

    await run(["extract", "--config", "/proj/verbatra.config.ts"], deps, streams);

    expect(calls.loadConfigWithMeta[0]?.configPath).toBe("/proj/verbatra.config.ts");
  });

  it("renders a human summary naming the file and the counts", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          sourcePath: "locales/en.json",
          scannedFiles: 3,
          added: [{ key: "nav.home", value: "Home", file: "src/nav.ts", line: 1 }],
          written: true,
        }),
    });
    const { streams, out } = captureStreams();

    await run(["extract"], deps, streams);

    expect(out()).toContain("verbatra extract");
    expect(out()).toContain("locales/en.json");
    expect(out()).toContain("nav.home");
    expect(out()).toContain("3 files scanned");
  });

  it("says plainly when a run added nothing", async () => {
    const { deps } = recordingDeps();
    const { streams, out } = captureStreams();

    await run(["extract"], deps, streams);

    expect(out()).toContain("no new keys");
  });

  it("reports a dry run as a preview and never as a write", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          added: [{ key: "nav.home", value: "Home", file: "src/nav.ts", line: 1 }],
          dryRun: true,
        }),
    });
    const { streams, out } = captureStreams();

    await run(["extract", "--dry-run"], deps, streams);

    expect(out()).toContain("would add 1 key");
    expect(out()).toContain("dry run, nothing written");
  });

  it("words a list-config dry run as missing keys and hints the once-per-location workaround", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          sourcePaths: ["a/en.json", "b/en.json"],
          added: [{ key: "nav.home", value: "Home", file: "src/nav.ts", line: 1 }],
          dryRun: true,
        }),
    });
    const { streams, out, err } = captureStreams();

    await run(["extract", "--dry-run"], deps, streams);

    expect(out()).toContain("1 key missing from the merged source (a/en.json, b/en.json)");
    expect(out()).not.toContain("would add");
    expect(`${out()}${err()}`).toContain("verbatra extract --cwd <location>");
    expect(`${out()}${err()}`).not.toContain("without --dry-run");
  });

  it("names the added keys that landed with no default of their own", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          added: [
            { key: "nav.home", value: "Home", file: "src/nav.ts", line: 1 },
            { key: "nav.away", value: "", file: "src/nav.ts", line: 2 },
          ],
          withoutDefault: ["nav.away"],
          written: true,
        }),
    });
    const { streams, out } = captureStreams();

    await run(["extract"], deps, streams);

    expect(out()).toContain("written with an empty value (1):");
    expect(out()).toContain("nav.away");
  });

  it("lists dynamic call sites and conflicts rather than hiding them", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          dynamic: [{ file: "src/nav.ts", line: 7 }],
          conflicts: [
            {
              key: "nav.home",
              values: ["Home", "Start"],
              locations: [
                { file: "src/a.ts", line: 1 },
                { file: "src/b.ts", line: 2 },
              ],
            },
          ],
          diagnostics: [{ file: "src/huge.ts", reason: "too-large" }],
        }),
    });
    const { streams, out } = captureStreams();

    const code = await run(["extract"], deps, streams);

    expect(code).toBe(0);
    expect(out()).toContain("src/nav.ts:7");
    expect(out()).toContain("nav.home");
    expect(out()).toContain("src/huge.ts");
  });

  it("emits the shared success envelope with --json", async () => {
    const { deps } = recordingDeps();
    const { streams, out } = captureStreams();

    await run(["extract", "--json"], deps, streams);

    const envelope = parseEnvelope(out());
    expect(envelope).toMatchObject({
      ok: true,
      version: JSON_ENVELOPE_VERSION,
      command: "extract",
    });
    expect(envelope.result).toMatchObject({ sourcePath: "locales/en.json" });
  });

  it("reports a failure as exit 2 with the error envelope", async () => {
    const { deps } = recordingDeps({
      extract: async () => {
        throw new Error("boom");
      },
    });
    const { streams, out, err } = captureStreams();

    const code = await run(["extract", "--json"], deps, streams);

    expect(code).toBe(2);
    expect(err()).toContain("boom");
    expect(parseEnvelope(out())).toMatchObject({ ok: false, command: "extract" });
  });
});

describe("run extract rendering limits", () => {
  it("truncates a long list rather than printing every entry", async () => {
    const { deps } = recordingDeps({
      extract: async () =>
        makeExtractResult({
          added: Array.from({ length: 14 }, (_, index) => ({
            key: `nav.key${index}`,
            value: "",
            file: "src/nav.ts",
            line: index + 1,
          })),
        }),
    });
    const { streams, out } = captureStreams();

    await run(["extract"], deps, streams);

    expect(out()).toContain("new keys (14):");
    expect(out()).toContain("and 4 more");
  });
});

describe("run extract: lock-wait progress and --lock-timeout", () => {
  const waitEvent: LockWaitEvent = {
    lockPath: "/proj/.verbatra-local/locks/en.lock",
    elapsedMs: 2_000,
    holder: { pid: 4321, acquiredAt: "2026-07-18T00:00:00.000Z" },
  };

  it("renders the human waiting line to stderr, naming the path and holder pid", async () => {
    const { deps } = recordingDeps({
      extract: async (input) => {
        input.onLockWait?.(waitEvent);
        return makeExtractResult();
      },
    });
    const cap = captureStreams();

    await run(["extract"], deps, cap.streams);

    expect(cap.err()).toContain("/proj/.verbatra-local/locks/en.lock");
    expect(cap.err()).toContain("4321");
  });

  it("--lock-timeout passes the timeout to the SDK as milliseconds", async () => {
    const { deps, calls } = recordingDeps();

    const code = await run(["extract", "--lock-timeout", "45"], deps, captureStreams().streams);

    expect(code).toBe(0);
    expect(calls.extract[0]?.lockAcquireTimeoutMs).toBe(45_000);
  });

  it("omits the timeout when the flag is absent, so the SDK default applies", async () => {
    const { deps, calls } = recordingDeps();

    await run(["extract"], deps, captureStreams().streams);

    expect(calls.extract[0]).not.toHaveProperty("lockAcquireTimeoutMs");
  });

  it.each([["abc"], ["0"], ["-5"], ["1.5"], ["3601"]])(
    "rejects --lock-timeout %s as a usage error: exit 2, clean stdout, no SDK call",
    async (value) => {
      const { deps, calls } = recordingDeps();
      const cap = captureStreams();

      const code = await run(["extract", `--lock-timeout=${value}`], deps, cap.streams);

      expect(code).toBe(2);
      expect(cap.out()).toBe("");
      expect(cap.err()).toContain("INVALID_LOCK_TIMEOUT");
      expect(calls.extract).toHaveLength(0);
    },
  );
});
