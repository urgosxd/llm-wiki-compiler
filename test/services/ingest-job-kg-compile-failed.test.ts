/**
 * @file test/services/ingest-job-kg-compile-failed.test.ts
 * @description `odd/tasks/kg-compile-phase.md` S5 class 2/3, S6 and S10, read off the SETTLED JOB
 * RECORD: a KG compile that refuses leaves the ingest `succeeded`, the KG's compile `failed`, and its
 * lint step `no-ejecutado` with `reason: "compile-failed"` -- never a zero, never `pendiente`.
 *
 * ## Why this is the pin the slice was missing
 *
 * The compile move is pinned where it happens (`test/dimensions/kg-compile-phase.test.ts`), but the
 * RECORD that a client polls is written one layer up, by `runCompileHalf`. The derivation there --
 * "any compiled dimension failed ⇒ the half is `failed`", and the skip that names why the KG never
 * linted -- had no test at all: a regression that dropped the skip, or spelled the reason
 * differently, would have been invisible to every suite in the tree.
 *
 * ## Why the double, and not the shipped dimension
 *
 * The subject is the RUNNER's derivation, not the graph write: a dimension double that reports no
 * findings and whose `compile` throws is exactly the input that derivation must survive. The shipped
 * KG path's own refusal is pinned one layer down, over real rows, by the compile-phase suite.
 */
import { describe, expect, it } from "vitest";

import { dimensionNamed, runJob } from "../fixtures/ingest-job-run.js";
import type { Dimension } from "../../packages/wiki/src/dimensions/types.js";

/** The message a refusing compile throws, as the reason a reader would read. */
const REFUSAL = "the kg compile was refused by kg.relationship-required-missing";

/**
 * A dimension whose own compile phase throws, everything else unchanged.
 *
 * @returns The `kg` double, with a compile that refuses.
 */
function refusingKgCompile(): Dimension {
  return {
    ...dimensionNamed("kg"),
    compile: async () => {
      throw new Error(REFUSAL);
    },
  };
}

describe("a refused KG compile, as the settled job record carries it", () => {
  it("keeps the ingest succeeded, fails the compile and skips the lint with its reason", async () => {
    const settled = await runJob([dimensionNamed("wiki"), refusingKgCompile()]);
    const job = settled.registry.get(settled.jobId);
    expect(job, "the registry lost the job").toBeDefined();

    // THE INGEST LANDED. The write is a different transaction from the compile, so this is the pair
    // S6 exists to represent rather than a contradiction.
    expect(job?.ingest.status).toBe("succeeded");
    // THE COMPILE FAILED, in its OWN per-dimension entry.
    expect(job?.compile.dimensions?.kg?.state.status).toBe("failed");
    // AND THE HALF IS THE CONJUNCTION (D4): the wiki's walk succeeded, the aggregate did not.
    expect(job?.compile.status).toBe("failed");

    // THE LINT STEP: it never ran, and the step SAYS WHY. `no-ejecutado` is the third fact --
    // "aún no llegó" is `pendiente`, and a result is `complete` with counts beside it.
    const step = job?.lint?.steps?.kg;
    expect(step).toEqual({ status: "no-ejecutado", reason: "compile-failed", detail: REFUSAL });

    // THE ABSENCE THAT GIVES IT MEANING: a step carries no count member at all, so a lint that never
    // executed cannot be drawn as "found nothing". The step is exactly three keys, and `pendiente`
    // is not among its states.
    expect(Object.keys(step ?? {}).sort()).toEqual(["detail", "reason", "status"]);
    expect("findingCount" in (step ?? {})).toBe(false);
    expect(step?.status).not.toBe("pendiente");
  }, 120_000);
});
