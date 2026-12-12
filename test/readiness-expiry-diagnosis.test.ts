/**
 * @file Pin the readiness wait's DIAGNOSIS and its BUDGET GUARD, so neither can regress into silence.
 *
 * ## Why this file exists
 *
 * Commit `cc9e03d4` made a slow child report its own expiry instead of dying as a bare
 * `Test timed out in 30000ms`, and the topology-flip gate then went green with nothing fired. A
 * green like that is worth exactly as much as the mechanism's persistence, and nothing asserted the
 * mechanism: a later edit could delete the payload, or delete the pairing guard, and every suite
 * would stay green — the silence three gate runs were spent learning to hear.
 *
 * TWO RULES ARE PINNED, and both are asserted here in a way that can FAIL:
 *
 * 1. THE EXPIRY PAYLOAD. Both message builders — `readinessBudgetExpired` in
 *    `test/fixtures/launcher-harness.ts` and its CLI-server counterpart in
 *    `test/fixtures/run-cli-server.ts` — must produce text carrying the MEASURED milliseconds, the
 *    BUDGET in ms, `waited for:`, `spawned:`, and the `<<<stdout` / `<<<stderr` delimiters around the
 *    child's own words. The assertion is on the BUILT STRING, with a synthetic measurement, so there
 *    is no spawned process, no timer and no wall clock anywhere in this file.
 * 2. THE GUARD. A readiness budget greater than or equal to the governing test timeout must be
 *    UNREPRESENTABLE, not discouraged. Both fixtures expose the pairing as a function that refuses
 *    such a budget by throwing; each fixture calls it at import with the numbers it actually ships,
 *    so a bad pairing cannot load at all. The refusal is exercised here through that seam.
 *
 * ## Why it lives at the root of `test/`
 *
 * Its subject is TEST INFRASTRUCTURE shared across suites that do not sit in one tree: the launcher
 * harness serves `packages/api/src/main.test.ts` and `packages/api/src/boot-review-surfaces.test.ts`,
 * the CLI-server fixture serves `test/viewer-server.test.ts` and
 * `packages/api/src/host/stacks-declaration.test.ts`. No package owns the diagnostics they print, and
 * placing this file under any one package would hand an assertion about the harness to that
 * package's filter. Its import closure reaches `@repo/wiki` through the fixtures' own
 * `dimensions/activation` import, so it is attributed rather than orphaned.
 */

import { describe, expect, it } from "vitest";
import vitestConfig from "../vitest.config.js";
import {
  GOVERNING_TEST_TIMEOUT_MS as HARNESS_GOVERNING_TIMEOUT_MS,
  READINESS_BUDGET_MS as HARNESS_BUDGET_MS,
  readinessBudgetBelowTestTimeout as admitHarnessBudget,
  readinessBudgetExpired as harnessExpiry,
} from "./fixtures/launcher-harness.js";
import {
  DEFAULT_READINESS_BUDGET_MS as CLI_BUDGET_MS,
  GOVERNING_TEST_TIMEOUT_MS as CLI_GOVERNING_TIMEOUT_MS,
  readinessBudgetBelowTestTimeout as admitCliBudget,
  readinessBudgetExpired as cliExpiry,
} from "./fixtures/run-cli-server.js";

/** Both guards, so each case asserts the SAME rule in both fixtures instead of one of them. */
const GUARDS: readonly ((budgetMs: number, governingMs: number) => number)[] = [
  admitHarnessBudget,
  admitCliBudget,
];

/**
 * The timeout vitest actually applies to ONE case, read from the runner's own config.
 *
 * READ, NOT RESTATED. Both fixtures restate this number because a test module cannot reach the
 * runner's config object at load time, and a restatement that drifts would let a budget equal to the
 * REAL timeout pass a guard comparing against a stale one. Reading it here closes that gap from the
 * other side.
 */
function realTestTimeout(): number {
  const raw = vitestConfig as unknown as { test?: { testTimeout?: number } };
  const value = raw.test?.testTimeout;
  if (typeof value !== "number") {
    throw new Error("vitest.config.ts no longer declares a numeric testTimeout, so no budget can be paired with it");
  }
  return value;
}

/** The governing timeout vitest applies to one case. */
const REAL_TEST_TIMEOUT_MS = realTestTimeout();

/** One synthetic case of a wait that ran out, per fixture, so the assertions are instant and equal. */
const MEASURED_MS = 1_502;
const BUDGET_MS = 1_500;
const HARNESS_PATTERN = /Host ready at .+/m;
const CLI_PATTERN = /^Host ready at .+$/m;
const SPAWNED = ["node", "dist/api.js", "host", "--port", "0"];

/** A child that only ever wrote these two streams — the four fields an expiry reads, nothing more. */
function fakeChild(stdout: string, stderr: string): {
  argv: readonly string[];
  stdout: () => string;
  stderr: () => string;
  exited: Promise<never>;
} {
  return { argv: SPAWNED, stdout: () => stdout, stderr: () => stderr, exited: new Promise<never>(() => {}) };
}

/** The launcher harness's expiry for one synthetic wait that ran out. */
function harnessMessage(measuredMs: number): string {
  return harnessExpiry({
    running: fakeChild("booting\n", "still booting\n"),
    pattern: HARNESS_PATTERN,
    measuredMs,
    budgetMs: BUDGET_MS,
  }).message;
}

/** The CLI-server fixture's expiry for the same synthetic wait. */
function cliMessage(measuredMs: number): string {
  return cliExpiry({
    label: "viewer",
    spawned: SPAWNED,
    pattern: CLI_PATTERN,
    measuredMs,
    budgetMs: BUDGET_MS,
    buffers: { stdout: "booting\n", stderr: "still booting\n" },
  }).message;
}

/** The message a guard produced, or a failure naming the missing refusal. */
function refusal(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the readiness-budget guard to refuse this pairing, but it admitted it");
}

describe("the readiness-expiry payload", () => {
  it("names the measured wait, the budget, the pattern, the command line and both delimited streams", () => {
    const message = harnessMessage(MEASURED_MS);
    expect(message).toContain("measured 1502ms");
    expect(message).toContain("a 1500ms readiness budget");
    expect(message).toContain("waited for: Host ready at .+");
    expect(message).toContain("spawned: node dist/api.js host --port 0");
    expect(message).toContain("<<<stdout\nbooting\n\nstdout>>>");
    expect(message).toContain("<<<stderr\nstill booting\n\nstderr>>>");
  });

  it("carries the same six fields in the CLI-server fixture's voice, labelled with what waited", () => {
    const message = cliMessage(MEASURED_MS);
    expect(message).toContain("viewer never printed its readiness line");
    expect(message).toContain("measured 1502ms");
    expect(message).toContain("a 1500ms readiness budget");
    expect(message).toContain("waited for: ^Host ready at .+$");
    expect(message).toContain("spawned: node dist/api.js host --port 0");
    expect(message).toContain("<<<stdout\nbooting\n\nstdout>>>");
    expect(message).toContain("<<<stderr\nstill booting\n\nstderr>>>");
  });

  it("prints the measurement it was given, so two measurements cannot yield one message", () => {
    for (const build of [harnessMessage, cliMessage]) {
      const short = build(1_205);
      const long = build(MEASURED_MS);
      expect(short).toContain("measured 1205ms");
      expect(long).toContain("measured 1502ms");
      expect(short).not.toContain("1502ms");
      expect(long).not.toContain("1205ms");
      expect(short).not.toBe(long);
    }
  });
});

describe("the readiness budget guard", () => {
  it("refuses a budget EQUAL to the governing test timeout", () => {
    for (const admit of GUARDS) {
      const message = refusal(() => admit(30_000, 30_000));
      expect(message).toContain("the readiness budget (30000ms)");
      expect(message).toContain("strictly below");
      expect(message).toContain("(30000ms, vitest.config.ts:4)");
    }
  });

  it("refuses a budget ABOVE the governing test timeout", () => {
    for (const admit of GUARDS) {
      expect(refusal(() => admit(REAL_TEST_TIMEOUT_MS + 1, REAL_TEST_TIMEOUT_MS))).toContain("strictly below");
    }
  });

  it("admits a budget strictly below and hands it back unchanged", () => {
    expect(admitHarnessBudget(20_000, 30_000)).toBe(20_000);
    expect(admitCliBudget(25_000, 30_000)).toBe(25_000);
  });

  it("admits each fixture's shipped budget against the timeout vitest really applies", () => {
    for (const [admit, budget] of [
      [admitHarnessBudget, HARNESS_BUDGET_MS],
      [admitCliBudget, CLI_BUDGET_MS],
    ] as const) {
      expect(() => admit(budget, REAL_TEST_TIMEOUT_MS)).not.toThrow();
      expect(budget).toBeLessThan(REAL_TEST_TIMEOUT_MS);
    }
  });

  it("keeps both fixtures' restated governing timeout equal to the real testTimeout", () => {
    expect(HARNESS_GOVERNING_TIMEOUT_MS).toBe(REAL_TEST_TIMEOUT_MS);
    expect(CLI_GOVERNING_TIMEOUT_MS).toBe(REAL_TEST_TIMEOUT_MS);
  });
});
