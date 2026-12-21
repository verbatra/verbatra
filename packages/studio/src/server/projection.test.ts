import { type LoadedConfig, previewIcuMessage, scaffoldingMetadata } from "@verbatra/sdk";
import { describe, expect, it } from "vitest";
import type { StudioCapabilities } from "../shared/rpc/snapshot.js";
import { buildProjectSnapshot } from "./projection.js";
import { baseStudioConfig } from "./test-support.js";

const SK_PROJ = ["sk", "proj", ""].join("-");

const PROJECT_ROOT = "/home/user/project";
const NO_CAPABILITIES: StudioCapabilities = { spend: false, writeToDisk: false };

describe("buildProjectSnapshot", () => {
  it("projects only the allowlisted fields, never the raw config", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot).toEqual({
      sourceLocale: "en",
      targetLocales: ["de"],
      format: "i18next-json",
      files: { pattern: "locales/{locale}.json" },
      provider: { id: "anthropic" },
      configSource: "override",
      glossary: { source: "none" },
      capabilities: NO_CAPABILITIES,
      exposeAgentTools: false,
      icuPreview: false,
    });
    expect(snapshot).not.toHaveProperty("prune");
    expect(snapshot).not.toHaveProperty("maxBatchSize");
    expect(JSON.stringify(snapshot)).not.toContain("options");
    expect(JSON.stringify(snapshot)).not.toContain("maxTokens");
  });

  it("projects the first pattern and every pattern when the config lists several", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({
        files: { pattern: ["locales/{locale}/a.json", "locales/{locale}/b.json"] },
      }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.files).toEqual({
      pattern: "locales/{locale}/a.json",
      patterns: ["locales/{locale}/a.json", "locales/{locale}/b.json"],
    });
  });

  it("redacts a secret-shaped value in every pattern, the second included", () => {
    const secret = "sk-proj-Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
    const loaded: LoadedConfig = {
      config: baseStudioConfig({
        files: { pattern: ["a/{locale}.json", `b/${secret}/{locale}.json`] },
      }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.files.patterns).toEqual(["a/{locale}.json", "b/[REDACTED]/{locale}.json"]);
    expect(JSON.stringify(snapshot)).not.toContain(secret);
  });

  it("emits no patterns field for a one-item list", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({ files: { pattern: ["locales/{locale}.json"] } }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.files).toStrictEqual({ pattern: "locales/{locale}.json" });
  });

  it("relativizes a search-sourced config path against the project root", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "search", filepath: `${PROJECT_ROOT}/verbatra.config.ts` },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.configSource).toBe("verbatra.config.ts");
  });

  it("relativizes an explicit config path the same way as a search result", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "explicit", filepath: `${PROJECT_ROOT}/config/custom.config.ts` },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.configSource).toBe("config/custom.config.ts");
  });

  it("projects an inline glossary as source: inline, with no path", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({ glossary: { hello: "hola" } }),
      source: { kind: "override" },
      glossary: { source: "inline" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.glossary).toEqual({ source: "inline" });
  });

  it("projects a file glossary with its path relativized against the project root", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "override" },
      glossary: { source: "file", path: `${PROJECT_ROOT}/glossary.json` },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.glossary).toEqual({ source: "file", path: "glossary.json" });
  });

  it("includes only the optional fields the config actually sets, never a synthesized default", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({ tone: "formal", prune: true }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.tone).toBe("formal");
    expect(snapshot.prune).toBe(true);
    expect(snapshot).not.toHaveProperty("generatePlurals");
    expect(snapshot).not.toHaveProperty("maxBatchSize");
  });

  it("projects a tone map as its default plus the per-locale entries", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({
        targetLocales: ["de", "ja"],
        tone: { default: "informal", ja: "neutral" },
      }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.tone).toBe("informal");
    expect(snapshot.toneByLocale).toEqual({ ja: "neutral" });
  });

  it("leaves tone unset for a map without a default and keeps no toneByLocale for a scalar", () => {
    const withoutDefault = buildProjectSnapshot(
      {
        config: baseStudioConfig({ targetLocales: ["de", "ja"], tone: { ja: "neutral" } }),
        source: { kind: "override" },
        glossary: { source: "none" },
      },
      PROJECT_ROOT,
      NO_CAPABILITIES,
      false,
    );
    const scalar = buildProjectSnapshot(
      {
        config: baseStudioConfig({ tone: "formal" }),
        source: { kind: "override" },
        glossary: { source: "none" },
      },
      PROJECT_ROOT,
      NO_CAPABILITIES,
      false,
    );

    expect(withoutDefault).not.toHaveProperty("tone");
    expect(withoutDefault.toneByLocale).toEqual({ ja: "neutral" });
    expect(scalar).not.toHaveProperty("toneByLocale");
  });

  it("omits toneByLocale for a map that only sets a default", () => {
    const snapshot = buildProjectSnapshot(
      {
        config: baseStudioConfig({ tone: { default: "formal" } }),
        source: { kind: "override" },
        glossary: { source: "none" },
      },
      PROJECT_ROOT,
      NO_CAPABILITIES,
      false,
    );

    expect(snapshot.tone).toBe("formal");
    expect(snapshot).not.toHaveProperty("toneByLocale");
  });

  it("includes an explicitly configured maxBatchSize and generatePlurals", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({ maxBatchSize: 25, generatePlurals: true }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.maxBatchSize).toBe(25);
    expect(snapshot.generatePlurals).toBe(true);
  });

  it("redacts a secret-shaped substring in a free-form config string", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig({ sourceLocale: `${SK_PROJ}Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z` }),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

    expect(snapshot.sourceLocale).toBe("[REDACTED]");
  });

  it("offers the ICU preview exactly where the sdk previews, for every supported format and a custom one", () => {
    for (const format of [...scaffoldingMetadata.supportedFormats, "custom:mine" as const]) {
      const config = baseStudioConfig({ format });
      const loaded: LoadedConfig = {
        config,
        source: { kind: "override" },
        glossary: { source: "none" },
      };

      const snapshot = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);

      expect(snapshot.icuPreview, format).toBe(
        previewIcuMessage({ config, locale: "en", value: "" }).supported,
      );
    }
    expect(
      scaffoldingMetadata.supportedFormats.filter(
        (format) => format === "arb" || format === "next-intl-json",
      ),
    ).toHaveLength(2);
  });

  it("projects the given capabilities verbatim, as a read-only reflection, not a computed value", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const bothOn = buildProjectSnapshot(
      loaded,
      PROJECT_ROOT,
      { spend: true, writeToDisk: true },
      false,
    );
    expect(bothOn.capabilities).toEqual({ spend: true, writeToDisk: true });

    const spendOnly = buildProjectSnapshot(
      loaded,
      PROJECT_ROOT,
      { spend: true, writeToDisk: false },
      false,
    );
    expect(spendOnly.capabilities).toEqual({ spend: true, writeToDisk: false });
  });

  it("projects the exposeAgentTools opt-in verbatim, independent of the capabilities", () => {
    const loaded: LoadedConfig = {
      config: baseStudioConfig(),
      source: { kind: "override" },
      glossary: { source: "none" },
    };

    const off = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, false);
    expect(off.exposeAgentTools).toBe(false);

    const on = buildProjectSnapshot(loaded, PROJECT_ROOT, NO_CAPABILITIES, true);
    expect(on.exposeAgentTools).toBe(true);
  });
});
