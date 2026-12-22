import { access, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtractionConfig } from "../config/extraction-config.js";
import type { VerbatraConfig } from "../config/schema.js";
import { baseConfig, makeStubProvider, makeTempDir, writeJsonFile } from "../test-support.js";
import { extract } from "./extract.js";
import { translate } from "./translate-project.js";

const EXTRACT: ExtractionConfig = { framework: "i18next", roots: ["src"] };

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function sandbox(): Promise<{
  readonly root: string;
  readonly project: string;
  readonly outside: string;
}> {
  const root = await realpath(await makeTempDir());
  const project = join(root, "project");
  const outside = join(root, "outside");
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(project, "src", "app.js"), 't("hello", "Hello");\n', "utf8");
  return { root, project, outside };
}

const extractConfig = (
  pattern: string,
  format: VerbatraConfig["format"] = "i18next-json",
): VerbatraConfig => baseConfig({ extract: EXTRACT, files: { pattern }, format });

describe("extract: the source file stays inside the project root", () => {
  it("refuses a relative pattern that climbs out of the project", async () => {
    const { project, outside } = await sandbox();
    const config = extractConfig("../outside/{locale}.json");

    await expect(extract({ config, cwd: project })).rejects.toMatchObject({
      code: "SOURCE_UNWRITABLE",
    });
    expect(await exists(join(outside, "en.json"))).toBe(false);
  });

  it("refuses an absolute pattern", async () => {
    const { project, outside } = await sandbox();
    const config = extractConfig(`${outside}/{locale}.json`);

    await expect(extract({ config, cwd: project })).rejects.toMatchObject({
      code: "SOURCE_UNWRITABLE",
    });
    expect(await exists(join(outside, "en.json"))).toBe(false);
  });

  it("refuses a pattern that passes through a symbolic link to another directory", async () => {
    const { project, outside } = await sandbox();
    await symlink(outside, join(project, "linked"), "dir");
    const config = extractConfig("linked/{locale}.json");

    await expect(extract({ config, cwd: project })).rejects.toMatchObject({
      code: "SOURCE_UNWRITABLE",
    });
    expect(await exists(join(outside, "en.json"))).toBe(false);
  });

  it("refuses a shared catalogue path outside the project", async () => {
    const { project, outside } = await sandbox();
    const config = extractConfig(`${outside}/Localizable{locale}.xcstrings`, "apple-xcstrings");

    await expect(extract({ config, cwd: project })).rejects.toBeDefined();
    expect(await exists(join(outside, "Localizable.xcstrings"))).toBe(false);
  });

  it("still writes a source file inside the project", async () => {
    const { project } = await sandbox();

    const result = await extract({ config: extractConfig("locales/{locale}.json"), cwd: project });

    expect(result.written).toBe(true);
  });
});

describe("translate: target files stay inside the project root", () => {
  it("fails the locale and writes nothing outside the project", async () => {
    const { project, outside } = await sandbox();
    await mkdir(join(project, "locales"));
    await writeJsonFile(join(project, "locales", "en.json"), { greeting: "Hello" });
    const escaping = baseConfig({
      targetLocales: ["de"],
      files: { pattern: `${outside}/{locale}.json` },
    });
    await writeJsonFile(join(outside, "en.json"), { greeting: "Hello" });
    const stub = makeStubProvider();

    const summary = await translate(
      { config: escaping, cwd: project },
      { createProvider: () => stub.provider },
    );

    expect(summary.failed).toEqual(["de"]);
    expect(summary.locales[0]?.error?.code).toBe("TARGET_UNWRITABLE");
    expect(await exists(join(outside, "de.json"))).toBe(false);
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses a target written through a symbolic link to another directory", async () => {
    const { project, outside } = await sandbox();
    await mkdir(join(project, "locales"));
    await writeJsonFile(join(project, "locales", "en.json"), { greeting: "Hello" });
    await symlink(outside, join(project, "locales", "de"), "dir");
    const config = baseConfig({
      targetLocales: ["de"],
      files: { pattern: "locales/{locale}/messages.json" },
    });
    await mkdir(join(project, "locales", "en"));
    await writeJsonFile(join(project, "locales", "en", "messages.json"), { greeting: "Hello" });
    const stub = makeStubProvider();

    const summary = await translate(
      { config, cwd: project },
      { createProvider: () => stub.provider },
    );

    expect(summary.locales[0]?.error?.code).toBe("TARGET_UNWRITABLE");
    expect(await exists(join(outside, "messages.json"))).toBe(false);
    expect(stub.calls).toHaveLength(0);
  });
});
