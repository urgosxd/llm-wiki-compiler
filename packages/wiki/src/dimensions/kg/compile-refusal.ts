/**
 * @file packages/wiki/src/dimensions/kg/compile-refusal.ts
 * @description The one error the KG's compile phase throws: a refusal decided over the graph it just
 * wrote, thrown INSIDE its transaction so the throw is the rollback.
 *
 * ## Why it is its own module, and its own class
 *
 * Its own MODULE because the adapter's file is at its size ceiling and this is the one thing in it
 * that is not about writing a graph. Its own CLASS because it may not be confused with the
 * coordinator's `IngestReviewRefusal`: this refusal happens after the ingest has committed, and
 * nothing that unwraps an ingest refusal may match it by accident.
 *
 * ## Why the DECISION is not made here, and the vocabulary is not spelled here
 *
 * Whether these findings refuse a compile is the gate's answer, not this file's: the adapter hands
 * them to `refusalForFindings` (`@repo/kg`) and throws what comes back. `core/lint/lint-verdict.test.ts`
 * pins that confinement by NAME, scanning both ingest trees for the verdict vocabulary and allowing
 * it in exactly three files — `verdict-gate.ts` and the two routes that call it. A dimension that
 * folded its own verdict was the violation that pin was re-raised for, so this file names no
 * verdict, no fold and no decision function of its own: it is a CARRIER of an outcome somebody else
 * reached.
 *
 * The causes are therefore carried STRUCTURALLY rather than as this dimension's finding type. A
 * `wiki`-side file may not reach `@repo/kg` (the boundary ratchet counts every specifier per file,
 * and `dimensions/kg/index.ts` already spends that import), and a carrier holding a finding's whole
 * payload would be claiming to hold findings, which it never did.
 */
import type { LintResult } from "../../linter/types.js";

/**
 * The minimum a refusal needs from a finding that decided it: the rule that refused the compile.
 *
 * A projection of {@link LintResult} rather than the type itself, so a caller may pass its own
 * finding shape as long as it carries a `rule`, and so this file depends on nothing a `wiki`-side
 * module cannot import.
 */
export type CompileRefusalCause = Pick<LintResult, "rule">;

/**
 * A refusal reached INSIDE the compile's transaction, thrown to roll the graph back.
 *
 * WHY AN ERROR, AND WHY ITS OWN CLASS. The decision is made after the graph write, inside the
 * transaction, and the only way to make "the graph was refused" mean that no row landed is to fail
 * that transaction: Postgres undoes the registration, both consolidations and the chunk-hash ledger
 * together, and no compensating delete exists anywhere. The class is separate from the coordinator's
 * `IngestReviewRefusal` on purpose -- this refusal may NOT touch the ingest, which committed before
 * this phase began, so nothing that unwraps an ingest refusal can match it by accident.
 */
export class KgCompileRefusal extends Error {
  /**
   * @param causes - The findings the gate refused the compile for, in the order it named them, so
   *   a caller reads the rules that decided it without re-deriving the decision.
   */
  constructor(readonly causes: readonly CompileRefusalCause[]) {
    const rules = [...new Set(causes.map((cause) => cause.rule))].slice(0, 5);
    super(`the kg compile was refused by ${rules.join(", ")}`);
    this.name = "KgCompileRefusal";
  }
}
