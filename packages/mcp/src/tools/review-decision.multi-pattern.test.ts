import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { editEntry } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import {
  baseLoadedConfig,
  baseVerbatraConfig,
  defaultAdapterRegistry,
  makeContext,
  makeTempDir,
  nodeFs,
  writeJsonFile,
} from "../test-support.js";
import { reviewRejectTool } from "./review-decision.js";

async function put(dir: string, file: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeJsonFile(join(dir, file), value);
}

describe("review.reject over several file patterns", () => {
  it("removes the value from the owning file only and leaves the other file byte-identical", async () => {
    const dir = await makeTempDir();
    await put(dir, "a/en/m.json", { alpha: "Alpha" });
    await put(dir, "b/en/m.json", { gamma: "Gamma" });
    await put(dir, "a/de/m.json", { alpha: "Alpha de" });
    const config = baseVerbatraConfig({
      files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] },
    });
    await editEntry({
      config,
      cwd: dir,
      locale: "de",
      key: "gamma",
      value: "Gamma de",
      actor: "agent",
    });
    const before = await readFile(join(dir, "a/de/m.json"), "utf8");

    const outcome = await reviewRejectTool.execute(
      { locale: "de", key: "gamma", expectedValue: "Gamma de", reviewer: "Mario" },
      makeContext({
        cwd: dir,
        config: baseLoadedConfig({ config }),
        fs: nodeFs,
        adapterRegistry: defaultAdapterRegistry,
      }),
    );

    expect(outcome.kind).toBe("ok");
    expect(JSON.parse(await readFile(join(dir, "b/de/m.json"), "utf8"))).toEqual({});
    expect(await readFile(join(dir, "a/de/m.json"), "utf8")).toBe(before);
  });

  it("refuses while a stray copy in the other file differs, naming it and writing nothing", async () => {
    const dir = await makeTempDir();
    await put(dir, "a/en/m.json", { alpha: "Alpha" });
    await put(dir, "b/en/m.json", { gamma: "Gamma" });
    await put(dir, "a/de/m.json", { alpha: "Alpha de" });
    await put(dir, "b/de/m.json", { alpha: "anderer Wert" });
    const config = baseVerbatraConfig({
      files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] },
    });
    const before = await Promise.all(
      ["a/de/m.json", "b/de/m.json"].map((file) => readFile(join(dir, file), "utf8")),
    );

    const outcome = await reviewRejectTool.execute(
      { locale: "de", key: "alpha", expectedValue: "Alpha de", reviewer: "Mario" },
      makeContext({
        cwd: dir,
        config: baseLoadedConfig({ config }),
        fs: nodeFs,
        adapterRegistry: defaultAdapterRegistry,
      }),
    );

    expect(outcome.kind).not.toBe("ok");
    expect(JSON.stringify(outcome)).toContain("b/de/m.json");
    const after = await Promise.all(
      ["a/de/m.json", "b/de/m.json"].map((file) => readFile(join(dir, file), "utf8")),
    );
    expect(after).toEqual(before);
  });
});
