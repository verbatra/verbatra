import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LoadedConfig } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import { makeFixtureProject } from "../test-support.js";
import { snapshotHandler } from "./snapshot.js";

const GOLDEN = join(
  dirname(fileURLToPath(import.meta.url)),
  "i1-goldens",
  "i18next-json",
  "project-snapshot.json.golden",
);
const FORBIDDEN_KEYS = ["paths", "patterns", "sourcePaths", "misplaced", "relocated"];

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, into);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      collectKeys(child, into);
    }
  }
}

describe("I1 single-pattern Studio ProjectSnapshotResult golden", () => {
  it("pins the project.snapshot result of a single-string files.pattern", async () => {
    const project = await makeFixtureProject({ targetLocales: ["de", "fr"], prune: true });
    try {
      const config: LoadedConfig = {
        config: project.config,
        source: { kind: "override" },
        glossary: { source: "none" },
      };

      const result = await snapshotHandler({}, { config, projectRoot: project.root });

      const keys = new Set<string>();
      collectKeys(result, keys);
      for (const forbidden of FORBIDDEN_KEYS) {
        expect(keys.has(forbidden)).toBe(false);
      }
      expect(`${JSON.stringify(result, null, 2)}\n`).toBe(await readFile(GOLDEN, "utf8"));
    } finally {
      await project.cleanup();
    }
  });
});
