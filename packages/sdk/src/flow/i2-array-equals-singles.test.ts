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
import { pseudolocalize } from "./pseudo.js";
import { translate } from "./translate-project.js";
import { exportWorkbook } from "./workbook/export-workbook.js";
import { importWorkbook } from "./workbook/import-workbook.js";

interface FlowCase {
  readonly name: string;
  readonly flow: HarnessFlow;
  readonly handoff?: boolean;
  readonly migrated?: boolean;
}

function handoffOf(context: HarnessContext): string {
  if (context.handoff === undefined) {
    throw new Error("the import case needs the handoff option");
  }
  return context.handoff;
}

const CASES: readonly FlowCase[] = [
  { name: "check", flow: ({ config, cwd }) => check({ config, cwd }) },
  { name: "diff", flow: ({ config, cwd }) => diff({ config, cwd }) },
  {
    name: "translate",
    migrated: true,
    flow: ({ config, cwd }) =>
      translate({ config, cwd }, { createProvider: () => makeStubProvider().provider }),
  },
  {
    name: "import",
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
    flow: ({ config, cwd }) =>
      exportWorkbook({ config, cwd, format: "csv", includeUnchanged: true, out: "export" }),
  },
  {
    name: "pseudo",
    flow: async ({ config, cwd }) => {
      const { path: _path, ...rest } = await pseudolocalize({ config, cwd });
      return rest;
    },
  },
];

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "i2-harness-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(CASES)("I2 array equals single runs: $name", ({ name, flow, handoff, migrated }) => {
  const options = handoff === true ? { handoff } : {};

  it(`runs ${name} green once per single-pattern config and captures artifacts`, async () => {
    const singles = await runSingles(flow, options);

    expect(singles).toHaveLength(3);
    expect(() => unionArtifacts(singles)).not.toThrow();
    for (const single of singles) {
      expect(single.result).not.toBeNull();
    }
  });

  it.runIf(migrated === true)(
    `one array config runs ${name} to the same artifacts as the single runs`,
    async () => {
      expectArrayEqualsSingles(await runI2(flow, options));
    },
  );

  it.skipIf(migrated === true)(
    `rejects one array config for ${name} with LOCALE_LAYOUT_INVALID until the flow is migrated`,
    async () => {
      await expect(runI2(flow, options)).rejects.toMatchObject({
        code: "LOCALE_LAYOUT_INVALID",
        message: expect.stringMatching(/use pathsFor/),
      });
    },
  );
});
