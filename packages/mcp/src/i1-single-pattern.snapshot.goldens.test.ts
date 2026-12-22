import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { openProjectSession } from "./project-session.js";
import { createMcpServer } from "./server.js";
import { baseVerbatraConfig, makeProject, writeJsonFile } from "./test-support.js";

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

describe("I1 single-pattern MCP project.snapshot golden", () => {
  it("pins the project.snapshot output of a single-string files.pattern", async () => {
    const root = await makeProject(
      { greeting: "Hello {{name}}", farewell: "Goodbye" },
      { de: { farewell: "Tschuess" } },
    );
    await mkdir(join(root, ".git"), { recursive: true });
    await writeJsonFile(
      join(root, ".verbatrarc.json"),
      baseVerbatraConfig({ targetLocales: ["de", "fr"], prune: true }),
    );
    const project = await openProjectSession({ cwd: root });
    const server = createMcpServer({ project, cwd: root, allowSpend: false });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "project.snapshot", arguments: {} });

    expect(result.isError).not.toBe(true);
    const keys = new Set<string>();
    collectKeys(result.structuredContent, keys);
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(keys.has(forbidden)).toBe(false);
    }
    expect(`${JSON.stringify(result.structuredContent, null, 2)}\n`).toBe(
      await readFile(GOLDEN, "utf8"),
    );
  });
});
