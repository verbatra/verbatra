import { relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectArrayEqualsSingles,
  type HarnessContext,
  type HarnessFlow,
  runI2,
  runSingles,
  unionArtifacts,
} from "../multi-pattern-test-support.js";
import { makeStubProvider } from "../test-support.js";
import { check } from "./check.js";
import { diff } from "./diff.js";
import { provenanceReport } from "./provenance-report.js";
import { pseudolocalize } from "./pseudo.js";
import { reviewQueue } from "./review-queue.js";
import { translate } from "./translate-project.js";
import { exportWorkbook } from "./workbook/export-workbook.js";
import { importWorkbook } from "./workbook/import-workbook.js";

interface FlowCase {
  readonly name: string;
  readonly flow: HarnessFlow;
  readonly handoff?: boolean;
  readonly supported?: boolean;
}

function handoffOf(context: HarnessContext): string {
  if (context.handoff === undefined) {
    throw new Error("the import case needs the handoff option");
  }
  return context.handoff;
}

const CASES: readonly FlowCase[] = [
  { name: "check", supported: true, flow: ({ config, cwd }) => check({ config, cwd }) },
  { name: "diff", supported: true, flow: ({ config, cwd }) => diff({ config, cwd }) },
  {
    name: "provenance-report",
    supported: true,
    flow: ({ config, cwd }) => provenanceReport({ config, cwd }),
  },
  {
    name: "review-queue",
    supported: true,
    flow: ({ config, cwd }) => reviewQueue({ config, cwd }),
  },
  {
    name: "translate",
    supported: true,
    flow: ({ config, cwd }) =>
      translate({ config, cwd }, { createProvider: () => makeStubProvider().provider }),
  },
  {
    name: "import",
    supported: true,
    handoff: true,
    flow: (context) =>
      importWorkbook({
        config: context.config,
        cwd: context.cwd,
        workbook: handoffOf(context),
      }),
  },
  {
    name: "export",
    supported: true,
    flow: ({ config, cwd }) =>
      exportWorkbook({ config, cwd, format: "csv", includeUnchanged: true, out: "export" }),
  },
  {
    name: "pseudo",
    supported: true,
    flow: async ({ config, cwd }) => {
      const { path, paths, writtenPaths, ...rest } = await pseudolocalize({ config, cwd });
      expect(path).toBe(paths?.[0] ?? path);
      const files = paths ?? [path];
      const written = writtenPaths ?? (rest.written ? files : []);
      return {
        ...rest,
        paths: files.map((file) => relative(cwd, file)),
        writtenPaths: written.map((file) => relative(cwd, file)),
      };
    },
  },
];

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "i2-harness-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(CASES)("I2 array equals single runs: $name", ({ name, flow, handoff, supported }) => {
  const options = handoff === true ? { handoff } : {};

  it(`runs ${name} green once per single-pattern config and captures artifacts`, async () => {
    const singles = await runSingles(flow, options);

    expect(singles).toHaveLength(3);
    expect(() => unionArtifacts(singles)).not.toThrow();
    for (const single of singles) {
      expect(single.result).not.toBeNull();
    }
  });

  if (supported === true) {
    it(`one array config runs ${name} to the same result as the single runs`, async () => {
      expectArrayEqualsSingles(await runI2(flow, options));
    });
    return;
  }

  it(`rejects one array config for ${name} with LOCALE_LAYOUT_INVALID until the flow is migrated`, async () => {
    await expect(runI2(flow, options)).rejects.toMatchObject({
      code: "LOCALE_LAYOUT_INVALID",
      message: expect.stringMatching(/use pathsFor/),
    });
  });
});
