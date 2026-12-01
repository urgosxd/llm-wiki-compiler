/**
 * @file packages/wiki/src/dimensions/kg/compile-refusal.ts
 * @description The one error the KG's compile phase throws: a `review` verdict over the graph it just
 * wrote, thrown INSIDE its transaction so the throw is the rollback.
 *
 * ## Why it is its own module, and its own class
 *
 * Its own MODULE because the adapter's file is at its size ceiling and this is the one thing in it
 * that is not about writing a graph. Its own CLASS because it may not be confused with the
 * coordinator's `IngestReviewRefusal`: this refusal happens after the ingest has committed, and
 * nothing that unwraps an ingest refusal may match it by accident.
 */
import type { LintVerdict } from "@repo/foundation";

import type { LintResult } from "../../linter/types.js";

/**
 * A `review` verdict reached INSIDE the compile's transaction, thrown to roll the graph back.
 *
 * WHY AN ERROR, AND WHY ITS OWN CLASS. The verdict is decided after the graph write, inside the
 * transaction, and the only way to make "the graph was refused" mean that no row landed is to fail
 * that transaction: Postgres undoes the registration, both consolidations and the chunk-hash ledger
 * together, and no compensating delete exists anywhere. The class is separate from the coordinator's
 * `IngestReviewRefusal` on purpose -- this refusal may NOT touch the ingest, which committed before
 * this phase began, so nothing that unwraps an ingest refusal can match it by accident.
 */
export class KgCompileRefusal extends Error {
  /**
   * @param verdict - The `review` verdict those findings produced, so a caller names the causes.
   */
  constructor(readonly verdict: LintVerdict<LintResult>) {
    const rules = [...new Set(verdict.causes.map((cause) => cause.rule))].slice(0, 5);
    super(`the kg compile was refused by ${rules.join(", ")}`);
    this.name = "KgCompileRefusal";
  }
}
