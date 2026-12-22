import { createValueMarker } from "@verbatra/sdk";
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
import { statusCheckTool } from "./status-check.js";

describe("status.check", () => {
  it("says byReviewState counts every value by its effective review state, not only the machine values in the review queue", () => {
    expect(statusCheckTool.description).toContain(
      "byReviewState counts every value by its effective review state, whatever its origin",
    );
    expect(statusCheckTool.description).toContain("review queue holds only machine-class values");
  });

  it("reports missing keys per target locale", async () => {
    const dir = await makeProject({ greeting: "Hello" }, { de: {} });

    const outcome = await statusCheckTool.execute(
      {},
      makeContext({ cwd: dir, fs: nodeFs, adapterRegistry: defaultAdapterRegistry }),
    );

    expect(outcome).toMatchObject({
      kind: "ok",
      result: { locales: [{ locale: "de", missing: 1, stale: 0, upToDate: 0, inSync: false }] },
    });
  });

  it("counts a key with an empty source value apart and keeps the locale in sync", async () => {
    const dir = await makeProject({ greeting: "Hello", empty: " " }, { de: { greeting: "Hallo" } });

    const outcome = await statusCheckTool.execute({}, makeContext({ cwd: dir }));

    expect(outcome).toMatchObject({
      kind: "ok",
      result: {
        inSync: true,
        locales: [{ locale: "de", missing: 0, emptySource: 1, inSync: true }],
      },
    });
  });

  it("reports a locale in sync once every key is translated", async () => {
    const dir = await makeProject({ greeting: "Hello" }, { de: { greeting: "Hallo" } });

    const outcome = await statusCheckTool.execute({}, makeContext({ cwd: dir }));

    expect(outcome).toMatchObject({
      kind: "ok",
      result: { locales: [{ locale: "de", missing: 0, stale: 0, upToDate: 1, inSync: true }] },
    });
  });

  it("keeps each incomplete plural, with its key and missing categories, when values are redacted", async () => {
    const dir = await makeProject(
      { items_one: "One item", items_other: "{{count}} items" },
      { de: { items_other: "{{count}} Dinge" } },
    );

    const outcome = await statusCheckTool.execute(
      {},
      makeContext({ cwd: dir, valueMarker: createValueMarker() }),
    );

    expect(outcome).toMatchObject({
      kind: "ok",
      result: {
        locales: [
          {
            locale: "de",
            incompletePlurals: [
              {
                code: "PLURAL_CATEGORIES_INCOMPLETE",
                key: "items",
                ruleType: "cardinal",
                missing: ["one"],
              },
            ],
          },
        ],
      },
    });
  });

  it("returns isError with the offending field for an out-of-range locales list", async () => {
    const dir = await makeProject({ greeting: "Hello" });

    const outcome = await statusCheckTool.execute({ locales: [] }, makeContext({ cwd: dir }));

    expect(outcome.kind).toBe("invalid");
    expect(outcome).toMatchObject({ message: expect.stringContaining("locales") });
  });

  it("maps a whole-run SdkError to an error outcome", async () => {
    const dir = await makeProject({ greeting: "Hello" });

    const outcome = await statusCheckTool.execute({ locales: ["fr"] }, makeContext({ cwd: dir }));

    expect(outcome).toMatchObject({
      kind: "error",
      message: expect.stringContaining("UNKNOWN_LOCALE"),
    });
  });
});

describe("status.check over several file patterns", () => {
  it("lists a misplaced key with both files and reports the locale out of sync", async () => {
    const dir = await makeTempDir();
    await writeJsonFileIn(dir, "locales/en/common.json", { alpha: "Alpha" });
    await writeJsonFileIn(dir, "locales/en/admin.json", { gamma: "Gamma" });
    await writeJsonFileIn(dir, "locales/de/common.json", { alpha: "A", gamma: "G" });
    await writeJsonFileIn(dir, "locales/de/admin.json", {});
    const loaded = baseLoadedConfig({
      config: baseVerbatraConfig({
        files: { pattern: ["locales/{locale}/common.json", "locales/{locale}/admin.json"] },
      }),
    });

    const outcome = await statusCheckTool.execute(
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
        inSync: false,
        locales: [
          {
            locale: "de",
            missing: 0,
            stale: 0,
            upToDate: 1,
            inSync: false,
            misplaced: [
              {
                key: "gamma",
                expectedIn: "locales/de/admin.json",
                foundIn: ["locales/de/common.json"],
              },
            ],
          },
        ],
      },
    });
  });
});
