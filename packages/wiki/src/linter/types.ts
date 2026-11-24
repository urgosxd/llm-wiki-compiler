/**
 * Type definitions for the wiki linter.
 * Defines the shape of lint results, summaries, and rule functions
 * used across all lint rules and the orchestrator.
 */
import type { Threat } from "@repo/foundation";

/**
 * One side of a disagreement a finding reports (S7).
 *
 * The identity is canonical: it names the assertion or claim itself, not the document that stated
 * it, because the same disagreement must be recognisable when a LATER source re-detects it. The
 * evidence is what backs the side and GROWS as sources accumulate, which is why it is not part of
 * the contradiction key and is fingerprinted separately (S10) to decide staleness.
 */
export interface ContradictionSide {
  /** Canonical identity of one side of the contradiction. */
  readonly identity: string;
  /** Identities of the assertions/evidence backing this side. Grows as sources accumulate. */
  readonly evidence: readonly string[];
}

/**
 * A disagreement between exactly two sides, as S7 defines it.
 *
 * A tuple, not a list: a contradiction is pairwise by definition, and a shape that admitted three
 * sides would leave the key's derivation — hash the two sides sorted — undefined for the input it
 * was handed.
 */
export interface Contradiction {
  readonly sides: readonly [ContradictionSide, ContradictionSide];
}

export interface LintResult {
  rule: string;
  severity: "error" | "warning" | "info";
  file: string;
  message: string;
  line?: number;
  /**
   * Declared entity type a finding belongs to, set only by profile-aware
   * checks over non-default entity pages. Default-profile findings omit it,
   * so the field is absent (not `undefined`) on the default lint output and
   * the frozen parity golden stays byte-identical.
   */
  entityType?: string;
  /**
   * How much this finding threatens an ingest, when the rule says more than its severity does.
   *
   * Stored beside `severity` but NOT derived from it: an ABSENT value means "the default for
   * my severity", so a reader must never read this field directly — `threatOf`
   * (`@repo/foundation`) is the one place that default is filled, and reading `undefined` here and
   * calling it "no threat" is the mistake the field exists to prevent. The blocking class is
   * therefore reachable only by a rule that declares it explicitly, which is what keeps this
   * axis's arrival from promoting any shipped `error` rule to blocking.
   *
   * Optional on the TYPE only, so every existing producer keeps building a `LintResult` unchanged
   * and the frozen parity goldens stay byte-identical: JSON omits a field that is not there.
   */
  readonly threat?: Threat;
  /**
   * The two conflicting sides, when this finding IS a contradiction (S7).
   *
   * Carried so the human's decision can survive later compilations of OTHER sources: a `HIGH` that
   * is a contradiction resolves on the contradiction key derived from these two sides, which is the
   * same key no matter which source reported it or in what order, whereas the per-occurrence
   * finding id would name one report row and a re-report from another source would be a new row.
   *
   * DECLARED, NOT VESTIGIAL — and nothing fills it in production today. This field is the wiki-side
   * half of the one channel a KG-origin contradiction would reach the resolution machinery through:
   * a contradiction is `HIGH`, only the KG may report `HIGH` (the wiki dimension has no blocking
   * tier at all), so the finding is the KG's and the decision is the wiki's. Two halves are still
   * missing for it to carry anything, and both are known rather than forgotten:
   *
   * 1. NO PRODUCER, and the reason is specific — there is NO PAIR SOURCE. The semantic engine
   *    assesses a PAIR of claims, and nothing in production supplies one; the KG package's
   *    `core-index.ts` states that boundary in words: "pairs come from the caller".
   * 2. NO TRANSPORT YET. `portFindings` (`dimensions/kg/index.ts`) is where a KG finding is
   *    translated into this shape, and it does not copy this field across.
   *
   * Until both exist, `resolutionKeyOf` (`dimensions/review-hold.ts`) always takes its `wf:`
   * fallback, so no production record is keyed on a `cck:` value.
   *
   * WHAT MUST NEVER FILL IT: the wiki dimension. Contradictions are DISABLED for the wiki and
   * ENABLED for the KG, and that exclusion is pinned rather than asserted —
   * `./contradiction-surface.test.ts` fails if a wiki rule ever sets this field or mints a
   * `cck:`-keyed finding.
   *
   * DELETION WAS CONSIDERED AND REJECTED. Removing this field, its adapter
   * (`./contradiction-key.ts`) and the fixtures would change no behaviour — nothing produces the
   * field — and would still foreclose the enabled-for-KG path and delete the only proof that a
   * KG-origin finding resolves on a `cck:` key. An undeclared vestige and a declared exclusion are
   * indistinguishable to a reader, so the choice is stated here instead of being left as an absence.
   *
   * Optional on the TYPE only, so every existing producer keeps building a `LintResult` unchanged
   * and the frozen parity goldens stay byte-identical: JSON omits a field that is not there.
   */
  readonly contradiction?: Contradiction;
}

export interface LintSummary {
  errors: number;
  warnings: number;
  info: number;
  results: LintResult[];
  /**
   * The health axes this run could and could not measure, each carrying the
   * population it was measured against or the reason it was not.
   *
   * OPTIONAL on the TYPE only, so consumers that build a summary by hand keep
   * compiling unchanged: `lint` always populates it, and the frozen parity goldens
   * record it, so a run that stopped reporting it would redden rather than pass.
   */
  readonly health?: import("./health.js").HealthReportV1;
}

export type LintRule = (root: string) => Promise<LintResult[]>;

/**
 * Schema-aware lint rule signature. Some rules need the resolved schema
 * (e.g., per-kind cross-link minimums) and would require redundant disk
 * reads to load it themselves on every call.
 */
export type SchemaAwareLintRule = (
  root: string,
  schema: import("../schema/index.js").SchemaConfig,
) => Promise<LintResult[]>;
