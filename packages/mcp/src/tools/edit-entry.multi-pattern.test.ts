import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
import { editEntryTool } from "./edit-entry.js";

async function put(dir: string, file: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeJsonFile(join(dir, file), value);
}

describe("translation.editEntry over several file patterns", () => {
  it("writes the owning file and leaves the other target file byte-identical", async () => {
    const dir = await makeTempDir();
    await put(dir, "a/en/m.json", { alpha: "Alpha" });
    await put(dir, "b/en/m.json", { gamma: "Gamma" });
    await put(dir, "a/de/m.json", { alpha: "Alpha de" });
    const before = await readFile(join(dir, "a/de/m.json"), "utf8");
    const config = baseVerbatraConfig({
      files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] },
    });

    const outcome = await editEntryTool.execute(
      { locale: "de", key: "gamma", value: "Gamma de" },
      makeContext({
        cwd: dir,
        config: baseLoadedConfig({ config }),
        fs: nodeFs,
        adapterRegistry: defaultAdapterRegistry,
      }),
    );

    expect(outcome).toEqual({ kind: "ok", result: { accepted: true, value: "Gamma de" } });
    expect(JSON.parse(await readFile(join(dir, "b/de/m.json"), "utf8"))).toEqual({
      gamma: "Gamma de",
    });
    expect(await readFile(join(dir, "a/de/m.json"), "utf8")).toBe(before);
  });
});
