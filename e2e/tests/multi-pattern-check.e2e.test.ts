import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Consumer,
  parseEnvelope,
  readJsonIn,
  readSharedConsumer,
  runVerbatra,
  writeJsonIn,
} from "../src/harness.js";

interface CheckJson {
  inSync: boolean;
  locales: {
    locale: string;
    missing: number;
    stale: number;
    upToDate: number;
    inSync: boolean;
    misplaced?: { key: string; expectedIn: string; foundIn: string[] }[];
  }[];
  qa: { errors: number; warnings: number };
}

interface LockJson {
  version: number;
  locales: Record<string, Record<string, string>>;
}

interface Unit {
  id: string;
  directory: string;
  source: Record<string, unknown>;
  target: Record<string, unknown>;
}

const UNITS: Unit[] = [
  {
    id: "credentials",
    directory: "src/identity/credentials/infrastructure/templates/translations",
    source: {
      verifyEmail: { subject: "Bestaetige deine E-Mail", body: "Hallo {{name}}" },
      resetPassword: { subject: "Passwort zuruecksetzen" },
    },
    target: {
      verifyEmail: { subject: "Confirm your email", body: "Hello {{name}}" },
      resetPassword: { subject: "Reset password" },
    },
  },
  {
    id: "shared",
    directory: "src/shared/infrastructure/templates/translations",
    source: { footer: "Gesendet mit Verbatra", unsubscribe: "Abmelden" },
    target: { footer: "Sent with Verbatra", unsubscribe: "Unsubscribe" },
  },
  {
    id: "alerting",
    directory: "src/alerting/infrastructure/templates/translations",
    source: { incident: { subject: "Vorfall {{id}}", body: "Dienst {{service}} gestoert" } },
    target: { incident: { subject: "Incident {{id}}", body: "Service {{service}} is down" } },
  },
];

const NO_KEYS: Record<string, string> = {
  ANTHROPIC_API_KEY: "",
  OPENAI_API_KEY: "",
  GEMINI_API_KEY: "",
  DEEPL_API_KEY: "",
  GOOGLE_TRANSLATE_API_KEY: "",
  OPENAI_COMPATIBLE_API_KEY: "",
};

const patternOf = (unit: Unit): string => `${unit.directory}/{locale}/mail.json`;

function configFor(units: Unit[]): Record<string, unknown> {
  const patterns = units.map(patternOf);
  return {
    sourceLocale: "de",
    targetLocales: ["en"],
    format: "i18next-json",
    files: { pattern: patterns.length === 1 ? patterns[0] : patterns },
    provider: { id: "none" },
  };
}

async function seed(dir: string, units: Unit[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeJsonIn(dir, ".verbatrarc.json", configFor(units));
  for (const unit of units) {
    await writeJsonIn(dir, `${unit.directory}/de/mail.json`, unit.source);
    await writeJsonIn(dir, `${unit.directory}/en/mail.json`, unit.target);
  }
}

let consumer: Consumer;

beforeAll(async () => {
  consumer = await readSharedConsumer();
}, 180_000);

function runIn(dir: string, args: string[]) {
  return runVerbatra(consumer, [...args, "--cwd", dir], { env: NO_KEYS });
}

async function baselineLock(root: string): Promise<LockJson> {
  const union: LockJson = { version: 1, locales: {} };
  for (const unit of UNITS) {
    const dir = join(root, `baseline-${unit.id}`);
    await seed(dir, [unit]);
    const exported = await runIn(dir, [
      "export",
      "--include-unchanged",
      "--format",
      "xliff2",
      "--out",
      "ho",
    ]);
    expect(exported.exitCode).toBe(0);
    const imported = await runIn(dir, ["import", "ho"]);
    expect(imported.exitCode).toBe(0);
    const lock = await readJsonIn<LockJson>(dir, "verbatra.lock.json");
    union.version = lock.version;
    for (const [locale, entries] of Object.entries(lock.locales)) {
      union.locales[locale] = { ...union.locales[locale], ...entries };
    }
  }
  return union;
}

describe("one array config over a reporter-shaped project, provider none, no key", () => {
  it("check --qa is green on a lock that is the union of per-module baselines, and red once a source value changes", async () => {
    const root = join(consumer.dir, "multi-pattern-check");
    const dir = join(root, "project");
    await seed(dir, UNITS);
    await writeJsonIn(dir, "verbatra.lock.json", await baselineLock(root));

    const green = await runIn(dir, ["check", "--qa", "--json"]);
    expect(green.exitCode).toBe(0);
    const greenEnvelope = parseEnvelope<CheckJson>(green.stdout);
    if (!greenEnvelope.ok) {
      throw new Error(`Expected a check success envelope, got [${greenEnvelope.code}]`);
    }
    expect(greenEnvelope.result.inSync).toBe(true);
    expect(greenEnvelope.result.locales[0]).toMatchObject({ missing: 0, stale: 0, upToDate: 7 });

    const alerting = UNITS[2] as Unit;
    await writeJsonIn(dir, `${alerting.directory}/de/mail.json`, {
      incident: { subject: "Vorfall {{id}} eroeffnet", body: "Dienst {{service}} gestoert" },
    });

    const red = await runIn(dir, ["check", "--qa", "--json"]);
    expect(red.exitCode).toBe(1);
    const redEnvelope = parseEnvelope<CheckJson>(red.stdout);
    if (!redEnvelope.ok) {
      throw new Error(`Expected a check success envelope, got [${redEnvelope.code}]`);
    }
    expect(redEnvelope.result.inSync).toBe(false);
    expect(redEnvelope.result.locales[0]).toMatchObject({ missing: 0, stale: 1 });
  });

  it("a translated key in the wrong file exits 1 and the human output names the key and both files", async () => {
    const dir = join(consumer.dir, "multi-pattern-misplaced");
    await seed(dir, UNITS);
    const [credentials, shared] = UNITS as [Unit, Unit, Unit];
    await writeJsonIn(dir, `${shared.directory}/en/mail.json`, {
      ...shared.target,
      resetPassword: { subject: "Reset password" },
    });
    await writeJsonIn(dir, `${credentials.directory}/en/mail.json`, {
      verifyEmail: credentials.target.verifyEmail,
    });

    const human = await runIn(dir, ["check"]);
    expect(human.exitCode).toBe(1);
    expect(human.stdout).toContain(
      `resetPassword.subject is in ${shared.directory}/en/mail.json, belongs in ${credentials.directory}/en/mail.json`,
    );

    const json = await runIn(dir, ["check", "--json"]);
    expect(json.exitCode).toBe(1);
    const envelope = parseEnvelope<CheckJson>(json.stdout);
    if (!envelope.ok) {
      throw new Error(`Expected a check success envelope, got [${envelope.code}]`);
    }
    expect(envelope.result.locales[0]).toMatchObject({ missing: 0, stale: 0 });
    expect(envelope.result.locales[0]?.misplaced).toEqual([
      {
        key: "resetPassword.subject",
        expectedIn: `${credentials.directory}/en/mail.json`,
        foundIn: [`${shared.directory}/en/mail.json`],
      },
    ]);
    const untouched = await readFile(join(dir, `${shared.directory}/de/mail.json`), "utf8");
    expect(untouched).toContain("Gesendet mit Verbatra");
  });
});
