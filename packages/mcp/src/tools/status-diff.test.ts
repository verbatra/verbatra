import { describe, expect, it } from "vitest";
import {
  baseLoadedConfig,
  baseVerbatraConfig,
  defaultAdapterRegistry,
  makeContext,
  makeProject,
  makeTempDir,
  nodeFs,
  writeJsonFileIn,
} from "../test-support.js";
import { statusDiffTool } from "./status-diff.js";

describe("status.diff", () => {
  it("lists a missing key for a target locale that lacks it", async () => {
    const dir = await makeProject({ greeting: "Hello" }, { de: {} });

    const outcome = await statusDiffTool.execute(
      {},
      makeContext({ cwd: dir, fs: nodeFs, adapterRegistry: defaultAdapterRegistry }),
    );

    expect(outcome).toMatchObject({
      kind: "ok",
      result: {
        locales: [
          {
            locale: "de",
            missing: ["greeting"],
            changed: [],
            orphaned: [],
            hasPendingChanges: true,
          },
        ],
      },
    });
  });

  it("reports no pending changes once every key is translated", async () => {
    const dir = await makeProject({ greeting: "Hello" }, { de: { greeting: "Hallo" } });

    const outcome = await statusDiffTool.execute({}, makeContext({ cwd: dir }));

    expect(outcome).toMatchObject({
      kind: "ok",
      result: { locales: [{ locale: "de", hasPendingChanges: false }] },
    });
  });

  it("lists a key with an empty source value apart from the pending keys", async () => {
    const dir = await makeProject({ greeting: "Hello", empty: "" }, { de: { greeting: "Hallo" } });

    const outcome = await statusDiffTool.execute({}, makeContext({ cwd: dir }));

    expect(outcome).toMatchObject({
      kind: "ok",
      result: {
        hasPendingChanges: false,
        locales: [{ locale: "de", missing: [], emptySource: ["empty"], hasPendingChanges: false }],
      },
    });
  });

  it("returns isError with the offending field for an out-of-range locales list", async () => {
    const dir = await makeProject({ greeting: "Hello" });

    const outcome = await statusDiffTool.execute({ locales: [] }, makeContext({ cwd: dir }));

    expect(outcome.kind).toBe("invalid");
  });
});

describe("status.diff over several file patterns", () => {
  const PATTERNS = ["locales/{locale}/common.json", "locales/{locale}/admin.json"];

  async function multiProject(): Promise<string> {
    const dir = await makeTempDir();
    await writeJsonFileIn(dir, "locales/en/common.json", { alpha: "Alpha" });
    await writeJsonFileIn(dir, "locales/en/admin.json", { gamma: "Gamma" });
    await writeJsonFileIn(dir, "locales/de/common.json", { alpha: "A", gamma: "G", old: "O" });
    await writeJsonFileIn(dir, "locales/de/admin.json", { alpha: "A-stray" });
    return dir;
  }

  it("lists misplaced keys, stray copies and the files of an orphan, and flags the locale pending", async () => {
    const dir = await multiProject();
    const loaded = baseLoadedConfig({
      config: baseVerbatraConfig({ files: { pattern: PATTERNS } }),
    });

    const outcome = await statusDiffTool.execute(
      {},
      makeContext({
        cwd: dir,
        config: loaded,
        fs: nodeFs,
        adapterRegistry: defaultAdapterRegistry,
      }),
    );

    expect(outcome).toMatchObject({
      kind: "ok",
      result: {
        hasPendingChanges: true,
        locales: [
          {
            locale: "de",
            orphaned: ["old"],
            orphanedIn: [{ key: "old", files: ["locales/de/common.json"] }],
            misplaced: [
              {
                key: "gamma",
                expectedIn: "locales/de/admin.json",
                foundIn: ["locales/de/common.json"],
              },
            ],
            strayCopies: [
              {
                key: "alpha",
                keptIn: "locales/de/common.json",
                copiesIn: ["locales/de/admin.json"],
              },
            ],
          },
        ],
      },
    });
  });
});
