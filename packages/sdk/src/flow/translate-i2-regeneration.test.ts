import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectArrayEqualsSingles,
  type HarnessFlow,
  MAIL_UNITS,
  runI2,
} from "../multi-pattern-test-support.js";
import { makeStubProvider } from "../test-support.js";
import { translate } from "./translate-project.js";

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "i2-regeneration-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const flow: HarnessFlow = async ({ config, cwd }) => {
  const deps = { createProvider: () => makeStubProvider().provider };
  await translate({ config, cwd, cache: false }, deps);
  const patterns = [config.files.pattern].flat();
  for (const pattern of patterns.filter((entry) => entry.includes("/shared/"))) {
    await rm(join(cwd, pattern.replace("{locale}", "fr")), { force: true });
  }
  const summary = await translate({ config, cwd, cache: false }, deps);
  const json = JSON.stringify(summary);
  if (!Array.isArray(config.files.pattern)) {
    return JSON.parse(json);
  }
  expect(json).toContain("source files nor the");
  expect(json).toContain('\\"fr\\" files');
  expect(json).toContain("removed from all of them");
  return JSON.parse(
    json
      .replaceAll("source files nor the", "source file nor the")
      .replaceAll('\\"fr\\" files', '\\"fr\\" file')
      .replaceAll("removed from all of them", "deleted from both files"),
  );
};

const [credentials, shared, alerting] = MAIL_UNITS;

describe("I2 after a target file holding generated plural forms was deleted", () => {
  it.each([
    ["shared first", [shared, credentials, alerting]],
    ["shared in the middle", [credentials, shared, alerting]],
    ["shared last", [credentials, alerting, shared]],
  ])("array equals singles: %s", async (_name, units) => {
    expectArrayEqualsSingles(
      await runI2(flow, { units: units.flatMap((unit) => (unit === undefined ? [] : [unit])) }),
    );
  });
});
