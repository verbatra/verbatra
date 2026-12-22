import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerbatraConfig } from "../config/schema.js";
import type { ProgressEvent } from "../progress/types.js";
import { makeStubProvider } from "../test-support.js";
import { type WatchController, type WatchRunResult, watch } from "./watch.js";

const CONFIG = {
  sourceLocale: "de",
  targetLocales: ["en"],
  format: "i18next-json",
  files: { pattern: ["a/{locale}/m.json", "b/{locale}/m.json"] },
  provider: { id: "anthropic", options: { model: "test-model", maxTokens: 256 } },
} as VerbatraConfig;

let root: string;
let controller: WatchController | undefined;

beforeEach(async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "watch-multi-key");
  root = await mkdtemp(join(tmpdir(), "verbatra-watch-multi-"));
});

afterEach(async () => {
  await controller?.stop();
  controller = undefined;
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, content: Record<string, string>): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

async function read(file: string): Promise<Record<string, string>> {
  return JSON.parse(await readFile(join(root, file), "utf8"));
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("condition not met in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function rewriteUntil(
  file: string,
  content: Record<string, string>,
  condition: () => boolean,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("the watcher did not react to the rewritten file in time");
    }
    await put(file, content);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function quiet(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function start() {
  const stub = makeStubProvider();
  const runs: WatchRunResult[] = [];
  const events: ProgressEvent[] = [];
  controller = await watch(
    {
      config: CONFIG,
      cwd: root,
      debounceMs: 50,
      onRun: (result) => runs.push(result),
      onProgress: (event) => events.push(event),
    },
    { createProvider: () => stub.provider },
  );
  await until(() => runs.length === 1);
  return { stub, runs, events };
}

describe("watch over several patterns", () => {
  it("runs the real translate for a change in pattern 2's source, writing only what needs it", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const { stub, runs, events } = await start();
    expect(await read("b/en/m.json")).toEqual({ y: "[en] Why" });
    const callsBefore = stub.calls.length;

    await rewriteUntil("b/de/m.json", { y: "Why", z: "Zed" }, () => runs.length >= 2);

    expect(runs[1]?.status).toBe("succeeded");
    expect(
      stub.calls.slice(callsBefore).flatMap((c) => c.request.entries.map((e) => e.key)),
    ).toEqual(["z"]);
    expect(await read("b/en/m.json")).toEqual({ y: "[en] Why", z: "[en] Zed" });
    expect(await read("a/en/m.json")).toEqual({ x: "[en] Ex" });
    expect(events).toContainEqual({
      type: "change-detected",
      paths: [expect.stringMatching(/b[\\/]de[\\/]m\.json$/)],
    });
  });

  it("notices a pattern 2 source deleted and created again while running", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const { runs, events } = await start();

    await rm(join(root, "b/de/m.json"));
    await rewriteUntil("b/de/m.json", { y: "Why", w: "Dub" }, () => runs.length >= 2);

    expect(runs[1]?.status).toBe("succeeded");
    expect(await read("b/en/m.json")).toMatchObject({ w: "[en] Dub" });
    expect(events).toContainEqual({
      type: "change-detected",
      paths: [expect.stringMatching(/b[\\/]de[\\/]m\.json$/)],
    });
  });

  it("reports a key shared by two source files as a failed first run and keeps watching", async () => {
    await put("a/de/m.json", { k: "Kay" });
    await put("b/de/m.json", { k: "Kay" });
    const { runs } = await start();

    expect(runs[0]).toMatchObject({ status: "failed", error: { code: "SOURCE_KEY_CONFLICT" } });

    await rewriteUntil("b/de/m.json", { y: "Why" }, () => runs.length >= 2);

    expect(runs[1]?.status).toBe("succeeded");
    expect(await read("b/en/m.json")).toEqual({ y: "[en] Why" });
  });

  it("does not retrigger itself when a run writes the target files", async () => {
    await put("a/de/m.json", { x: "Ex" });
    await put("b/de/m.json", { y: "Why" });
    const { runs, events } = await start();

    await quiet(600);

    expect(runs).toHaveLength(1);
    expect(events.filter((event) => event.type === "change-detected")).toEqual([]);
  });
});
