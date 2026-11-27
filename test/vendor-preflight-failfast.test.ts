/**
 * @file Pin the fail-fast contract of `pnpm test:vendor`: a refusal, never a silent skip.
 *
 * The preflight is the whole difference between the opt-in command and the loud skip it
 * replaced (S2). Without it, `pnpm test:vendor` on a machine missing a credential would
 * start vitest, skip every live test and exit 0 — a green reporting coverage that never
 * ran. An exit code alone would not catch a regression that let vitest START before
 * refusing, so the runner's own banner is asserted absent too.
 *
 * Both required variables are DELETED from a COPY of the environment. A host that happens
 * to have a real key or the engine switch set must not change this test's outcome, and
 * neither value is ever read: only the child's exit status and stderr are inspected.
 *
 * It spawns a child process, so `scripts/test-partition.ts` classifies it as integration.
 */

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";

const PREFLIGHT = "scripts/vendor-preflight.ts";
const REQUIRED_VARS = ["TYPESAFE_API_KEY", "LLMWIKI_CONTRADICTION_ENGINE"];
const RUNNER_BANNER = /RUN |vite v|Test Files/;

/** Runs the preflight in a child whose environment cannot satisfy it. */
function preflightWithoutCredentials() {
  const env = { ...process.env };
  for (const name of REQUIRED_VARS) delete env[name];
  return spawnSync(process.execPath, [PREFLIGHT], { cwd: path.resolve("."), env, encoding: "utf8" });
}

describe("vendor-preflight without credentials", () => {
  // One spawn for the whole file: the preflight is the billed suite's gate, and running
  // it once per assertion would only prove the same refusal three times.
  const result = preflightWithoutCredentials();

  it("refuses with exit 2", () => {
    expect(result.status, `stderr: ${result.stderr}`).toBe(2);
  });

  it("names both required variables in stderr", () => {
    for (const name of REQUIRED_VARS) expect(result.stderr).toContain(name);
    // The refusal must also say it is refusing, not that a test failed: exit 2 is a
    // config answer and an operator reading "1 failed" would chase the wrong thing.
    expect(result.stderr).toContain("REFUSING");
  });

  it("never reaches the vitest runner", () => {
    expect(result.stderr).not.toMatch(RUNNER_BANNER);
    expect(result.stdout).not.toMatch(RUNNER_BANNER);
  });
});
