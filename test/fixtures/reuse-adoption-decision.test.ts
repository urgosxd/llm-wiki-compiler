/**
 * @file test/fixtures/reuse-adoption-decision.test.ts
 * @description Pins the three states of the adoption decision, as a pure table, so none of them
 * needs Docker to be checked.
 *
 * ## The defect this table exists for
 *
 * `test/fixtures/testcontainers-postgres.ts` read `TESTCONTAINERS_REUSE_ENABLE` only in teardown
 * and armed `.withReuse()` unconditionally, so the variable a run believed disabled adoption never
 * reached the decision at all: the library reads `process.env` itself, and the harness's own `env`
 * parameter could not speak to it. Measured consequence: a run with the variable set to `false`
 * printed `[test-database] adopted running pgvector container` and validated against a server it
 * did not create.
 *
 * ## Why the decision is a pure function
 *
 * The interesting row is `(reuse off, a candidate existed)` — the state that used to be adopted.
 * It cannot be produced on demand: honesty forbids deleting somebody else's container to make the
 * library hand one back while reuse is off. So the decision is a table of four inputs and four
 * outcomes, checked without a daemon, and the behavioural half lives in
 * `reuse-opt-out-adoption.test.ts` against a real container.
 *
 * The accepted vocabulary is NOT pinned here beyond `false`: for every value a run can WRITE the
 * harness keeps testcontainers' own reading (`!== "false"`), so the two readers still agree.
 * The one state the harness decides on its own is UNSET, and it decides `false`: reuse is opted
 * INTO, never inherited from silence. That default is the case `reuse-opt-out-adoption.test.ts`
 * pins against a real container, because a pure table cannot see a library reading `process.env`.
 */
import { describe, expect, it } from "vitest";

import { TEST_DATABASE_URL_ENV_VAR } from "./test-database.js";
import { adoptionOutcome, reuseOptOutRefusal } from "./testcontainers-postgres.js";

/** The variable the refusal has to name for a reader to know which switch was off. */
const REUSE_ENV_VAR = "TESTCONTAINERS_REUSE_ENABLE";

/** A container name the refusal has to name, so the reader can find what it declined. */
const CANDIDATE = "llmwiki-shared-test-db-abc123";

/** Every combination of the run's reuse setting and the library's observation, with its outcome. */
const CASES: readonly { reuse: boolean; reused: boolean; expected: string }[] = [
  { reuse: true, reused: true, expected: "adopted" },
  { reuse: true, reused: false, expected: "started" },
  { reuse: false, reused: true, expected: "refused" },
  { reuse: false, reused: false, expected: "started" },
];

describe("the adoption decision", () => {
  it.each(CASES)(
    "reports $expected when reuse is $reuse and the library reused=$reused",
    ({ reuse, reused, expected }) => {
      expect(adoptionOutcome(reuse, reused)).toBe(expected);
    },
  );
});

describe("the refusal published when reuse is off and a candidate appeared anyway", () => {
  it("names the variable, the container it declined, and the deliberate way to use it", () => {
    const reason = reuseOptOutRefusal(CANDIDATE);
    expect(reason, "the reader must know which switch was off").toContain(REUSE_ENV_VAR);
    expect(reason, "the reader must be able to find the container").toContain(CANDIDATE);
    expect(reason, "the reason must name the explicit override").toContain(
      TEST_DATABASE_URL_ENV_VAR,
    );
    expect(reason, "the container must be left running, not deleted").toContain("left running");
  });

  it("is not the schema-drift refusal, so a reader is not sent to the wrong fix", () => {
    expect(reuseOptOutRefusal(CANDIDATE)).not.toMatch(/schema|column|table/i);
  });
});
