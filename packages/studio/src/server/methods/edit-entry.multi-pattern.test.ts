import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LoadedConfig } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import type { RpcHandlerDeps } from "../rpc.js";
import { makeFixtureProject } from "../test-support.js";
import { editEntryHandler } from "./edit-entry.js";

async function put(root: string, file: string, value: unknown): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

describe("editEntryHandler over several file patterns", () => {
  it("writes the owning file and leaves the other target file byte-identical", async () => {
    const project = await makeFixtureProject({
      targetLocales: ["de"],
      files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] },
    });
    try {
      await put(project.root, "a/en/m.json", { alpha: "Alpha" });
      await put(project.root, "b/en/m.json", { gamma: "Gamma" });
      await put(project.root, "a/de/m.json", { alpha: "Alpha de" });
      const before = await readFile(join(project.root, "a/de/m.json"), "utf8");
      const loaded: LoadedConfig = {
        config: project.config,
        source: { kind: "override" },
        glossary: { source: "none" },
      };
      const deps: RpcHandlerDeps = { config: loaded, projectRoot: project.root };

      const result = await editEntryHandler(
        { locale: "de", key: "gamma", value: "Gamma de" },
        deps,
      );

      expect(result).toEqual({ accepted: true, value: "Gamma de" });
      expect(JSON.parse(await readFile(join(project.root, "b/de/m.json"), "utf8"))).toEqual({
        gamma: "Gamma de",
      });
      expect(await readFile(join(project.root, "a/de/m.json"), "utf8")).toBe(before);
    } finally {
      await project.cleanup();
    }
  });
});
