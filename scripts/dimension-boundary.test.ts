/**
 * @file Prove the wiki boundary rule still forbids the two reaches the cross-package
 * preview test cannot do without, in every file but that one.
 *
 * `test/services/preview-readonly.test.ts` imports `@repo/kg/db` and the live api host
 * because its assertion needs both sides — a row count in every `wiki` table and a real
 * commit behind a real `host.origin` — so `eslint.config.mjs` declares a path-scoped
 * exception for that one file. A declared exception is only honest while it can be shown
 * to leave the rule working, and this suite is that proof: the SAME shipped config, run
 * through the real ESLint Node API, must report those exact two specifiers ZERO times in
 * the exempt file and TWICE in every other file it is asked about.
 *
 * The boundary regexes are not re-encoded here. A copy would only test the copy, and a
 * copy is free to drift from the config the gate actually runs; the config is loaded by
 * absolute path and linted as it ships. `lintText` never reads the probe files from
 * disk, so the probe paths only have to be real, vitest-collected ones whose zone the
 * rule covers — which is what makes the negative cases about the rule, not about a
 * directory that happens to be empty.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import config from "../eslint.config.mjs";

/** Repository root, resolved from this file so the run is cwd-independent. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The one file the shipped config exempts, relative to the repository root. */
const EXEMPT = "test/services/preview-readonly.test.ts";

/** Existing, vitest-collected files in zones the rule covers, which it must keep reporting. */
const STILL_FORBIDDEN = ["test/dimensions/activation.test.ts", "test/services/ingest-job-registry.test.ts"];

/** The two specifiers the exempt file cannot do without, written as it writes them. */
const CODE = [
  "import { createClient, createDatabase } from '@repo/kg/db';",
  "import { startHost } from '../../packages/api/src/host/server.js';",
].join("\n");

/** The two rule ids the one boundary is enforced by. */
const BOUNDARY_RULES = ["no-restricted-imports", "local/dimension-boundary"];

/** One entry of the flat config, reduced to the two fields the scope assertion reads. */
interface ConfigEntry {
  files?: readonly string[];
  rules?: Readonly<Record<string, unknown>>;
}

/** The real flat config, applied by absolute path so the run measures what ships. */
const eslint = new ESLint({
  overrideConfigFile: path.join(REPO_ROOT, "eslint.config.mjs"),
  cwd: REPO_ROOT,
  ignore: false,
});

/** Boundary diagnostics for one probe path, as `<rule>: <message>` lines. */
async function boundaryMessages(filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(CODE, { filePath: path.join(REPO_ROOT, filePath) });
  return result.messages
    .filter((message) => BOUNDARY_RULES.includes(String(message.ruleId)))
    .map((message) => `${String(message.ruleId)}: ${message.message}`);
}

describe("the wiki boundary in the shipped config", () => {
  it("leaves the scope assertion with exactly one exempt path", () => {
    const entries = (config as unknown as ConfigEntry[]).filter(
      (entry) => entry.rules?.["no-restricted-imports"] === "off" && entry.files?.includes(EXEMPT) === true,
    );
    expect(entries.map((entry) => entry.files)).toEqual([[EXEMPT]]);
    expect(entries[0].rules?.["local/dimension-boundary"]).toBe("off");
  });

  it("reports both reaches in a sibling service test", async () => {
    await expectStillForbidden(STILL_FORBIDDEN[1]);
  });

  it("reports both reaches in a test outside the exempt directory", async () => {
    await expectStillForbidden(STILL_FORBIDDEN[0]);
  });

  it("reports neither reach in the one cross-package file it names", async () => {
    expect(await boundaryMessages(EXEMPT)).toEqual([]);
  });
});

/** Assert one probe path still draws both boundary messages, specifier by specifier. */
async function expectStillForbidden(filePath: string): Promise<void> {
  const report = (await boundaryMessages(filePath)).join("\n");
  expect(report.split("\n"), filePath).toHaveLength(2);
  expect(report, filePath).toContain("@repo/kg/db");
  expect(report, filePath).toContain("../../packages/api/src/host/server.js");
  expect(report, filePath).toContain("wiki must not import kg");
  expect(report, filePath).toContain("wiki must not import api");
}
