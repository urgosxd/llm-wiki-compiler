/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts
 * @description The ONE aggregate entry point of the KG lint: every detector over one Stack, every
 * measurement fed the findings of its own rule, and the nine axis records composed in one fixed
 * order.
 *
 * ## Why the composition lives here and not in each caller
 *
 * A list assembled by the caller is a list a caller can shorten: the report would then serve a
 * different set of records depending on which module asked, and a record that quietly stopped
 * being produced would look exactly like a graph with nothing wrong in it. So the order is
 * declared once, in one statement, and every consumer — the health report today, the MCP tool
 * next — runs exactly this function.
 *
 * ## Why the detectors run before any measurement
 *
 * S7's one-detector rule: a measurement takes the findings a detector produced and counts them, so
 * no axis re-decides what its rule already decided. Running every detector first states that
 * dependency in the code rather than in a comment — the findings exist before the first record
 * that counts them does.
 *
 * ## Why the axis order is this order
 *
 * The nine records are appended to the report after the seven attribution, staleness, endpoint and
 * class-composition records it already serves, and among themselves they run from the counts that
 * need no declaration (A5, A6, A7) through the ones that judge a declaration (A8, A9), past the
 * cycle check a declared acyclicity axiom enables and its refusal when none is declared (A10), to
 * A11's measurement of composition. A consumer that reads a record by its place keeps finding it;
 * only new records appear, and only at the end.
 *
 * ## Why the findings are concatenated in the same order
 *
 * A rule id is what a consumer filters on, so the list's order is not a contract — but a stable
 * order is: concatenating in the axis order makes two runs over unchanged data byte-identical,
 * which is what makes a diff between two lints mean something.
 *
 * ## Why the ids are stamped here, after the concatenation and before the return
 *
 * The id a finding carries (S24) is derived from the finding's own content plus its occurrence
 * among content-identical findings, and the occurrence is assigned by scanning the composed list
 * in the order it is served. No detector can see that order, so no detector can assign it: the
 * rules answer content and this entry point answers identity, in one statement, once. Stamping
 * here also means a rule cannot mint an id of its own and quietly become a second definition of
 * what makes two findings the same.
 *
 * Read-only and deterministic (S1): every detector and every measurement issues `select`s and this
 * module issues none of its own.
 *
 * ## Why the result carries a verdict, and where it is read
 *
 * TRUE UNTIL THIS UNIT, THEN SUPERSEDED. This section was titled "Why the result carries a verdict
 * this package does not enforce", and said the decision was computed here, in the one place the
 * result is assembled, and read by nothing on the ingest path — deliberately, because that path
 * committed before it classified. Every word of that was exact about the code order it described;
 * the order is what moved. `routes/ingest/verdict-gate.ts` reads this field on the ingest path
 * now, before `extractAndSynthesize` and before the first `prepareIngest` write, and folds the
 * verdict again over the findings no human has accepted, so a refusal keeps its promise: nothing
 * written, and no extraction paid for. The heading is rewritten rather than dropped because a
 * heading is what a reader takes as this file's summary, and a true sentence about an order that
 * no longer exists stops them before the paragraph that would correct it.
 */
import type { LintVerdict } from "@repo/foundation";
import { lintVerdict } from "@repo/foundation";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { measureGraphCycles } from "./cycle-axis.js";
import { measureDuplicateEntities } from "./duplicate-entity-axis.js";
import { detectGraphCycles } from "./graph-cycles.js";
import { stampFindingIds } from "./finding-id.js";
import type { KgIdentifiedFinding } from "./findings.js";
import type { KgFinding } from "./findings.js";
import { detectMissingRelations } from "./missing-relation.js";
import { measureMissingRelations } from "./missing-relation-axis.js";
import { detectOrphanEntities } from "./orphan-entity.js";
import { measureOrphanEntities } from "./orphan-entity-axis.js";
import { detectRelationshipConsistency } from "./relationship-consistency.js";
import { measureRelationshipConsistency } from "./relationship-consistency-axis.js";
import { detectTypeConsistency } from "./type-consistency.js";
import { measureTypeConsistency } from "./type-consistency-axis.js";
import { measureTypeComposition } from "./type-composition-axis.js";

/** One Stack's lint: the findings every rule produced, and one record per axis, in fixed order. */
export interface KgLintResult {
  // @cite-anchor: kg-lint-result-verdict
  /** Every finding, concatenated in the axis order below, each carrying its own id (S24). */
  readonly findings: readonly KgIdentifiedFinding[];
  /**
   * What the findings decide about an ingest: `proceed`, or `review` naming its `HIGH` causes.
   *
   * Computed by `lintVerdict` over {@link KgLintResult.findings}, with the KG's own finding type,
   * so no wiki type is named — the shared type is parameterised for exactly this. There is ONE
   * producer of this field and it is the entry point below: a caller that built its own verdict
   * would be free to disagree with the findings it was handed.
   *
   * ENFORCED, and decided on the graph the compile produced. `routes/ingest/verdict-gate.ts` is
   * where a KG ingest reads this field: it drops the findings a human has accepted and folds the
   * verdict again over what survives, and `compileChunks` calls that gate INSIDE the transaction
   * that wrote the graph, after that write. What lets a refusal keep its promise is the rollback
   * rather than an early exit — the write is undone; the extraction that produced it was paid.
   *
   * ONLY A `HIGH` REFUSES, AND ONE SHIPPED DETERMINISTIC RULE NOW DECLARES IT. A finding whose
   * threat is `MEDIUM` or `LOW` is consumed over MCP and never blocks an ingest — a deterministic
   * finding that declares no threat derives `LOW` since `odd/tasks/high-blocks-and-quarantine.md`
   * S1 — and `lintVerdict` reviews on the threat alone (`packages/foundation/src/lint-verdict.ts`),
   * whatever the finding's provenance: a grave judgement blocks, because that is what `HIGH` means.
   *
   * THE PRODUCER is `kg.relationship-required-missing` (`../rdf/rules.ts`, emitted by the shapes
   * adapter), which DECLARES `HIGH` under S2 of `odd/tasks/ontology-cardinality-requirements.md`:
   * an entity that does not carry the relationship count its own Stack's ontology states is grave
   * and reproducible, so it arrives here through `detectRelationshipConsistency` and a Stack with
   * requirements it does not meet is answered `review`. That is a DECLARED value, not a derived one:
   * no severity reaches the blocking tier, and `kg.relationship-cycle` in `./graph-cycles.ts` still
   * reports its cycle at `MEDIUM` because nothing consumes the declared acyclicity. The other
   * blocking producer, `kg.semantic-contradiction` (`./semantic-contradiction.ts`, whose findings
   * take the tier `./semantic-judgement.ts` computes), never reaches this function at all: it is a
   * `provider-judgement` rule assessed AFTER the ingest commits, so its findings are persisted and
   * reported rather than composed into the deterministic verdict here — which is also why these
   * parameters stay `[Database, string]`, with no runtime to hand it and no transaction for it to
   * judge. What none of that licenses is inventing a rule to make a tier reachable (S11): a producer
   * has to arrive as a detector for a defect an operator can see, which is the bar both producers
   * clear.
   *
   * What the lint test pins is confinement and order, not absence: it scans every non-test file
   * under `routes/` and under the wiki's `dimensions/kg/` and fails, naming the file, if a module
   * other than `routes/ingest/verdict-gate.ts` names this vocabulary, or if the gate's call stops
   * FOLLOWING the graph write inside that transaction. That a refusal writes nothing is pinned by
   * the database fingerprint in `routes/ingest/compile-verdict-refusal.test.ts` — different evidence.
   *
   * ## What the surfaces that must SEE those findings do instead
   *
   * They take the report from `./stored-contradictions.ts`, which runs this function and then
   * COMPOSES the rows the assessment persisted — one `select` and no model call
   * (`lintKgStackWithContradictions`). Composing is not judging again: the engine bills once, at the
   * assessment, and every reader after that reads what it wrote. These parameters stay
   * `[Database, string]` because composition needs neither a runtime nor a change set to hand it,
   * which is why the arity pin in `contradiction-wiki-path.test.ts` still holds — and this
   * function's own `verdict` still reports the RULES' judgement, which is what the ingest gate
   * folds, so no ingest read composes a stored contradiction into a refusal.
   */
  readonly verdict: LintVerdict<KgIdentifiedFinding>;
  /** The nine records, in the report's fixed order. */
  readonly axes: readonly HealthAxisRecord[];
}

/**
 * Every detector {@link lintKgStack} dispatches, in dispatch order.
 *
 * The list exists so the COUNT of what a lint runs is derived from what it runs, rather than stated
 * beside it. A caller that asked "how many rules did this lint dispatch" used to have nothing to
 * read: the detectors were five separate statements and the number lived in nobody's code.
 */
const LINT_DETECTORS: ReadonlyArray<(tx: Database, stackId: string) => Promise<readonly KgFinding[]>> = [
  detectOrphanEntities,
  detectMissingRelations,
  detectTypeConsistency,
  detectRelationshipConsistency,
  detectGraphCycles,
];

/**
 * How many rule ENTRIES one Stack lint dispatches: the length of the list above, never a literal.
 *
 * Entries and rule ids are different numbers and this one counts ENTRIES. A detector may report
 * several ids (one shape's violation per relationship type, say), so a consumer that compared this
 * with a count of distinct ids a report happened to show would be comparing two different questions.
 * Written as `LINT_DETECTORS.length` so it cannot drift the first time a detector is added: a literal
 * would keep answering the old number and no test would notice.
 */
export const KG_LINT_RULES_RUN = LINT_DETECTORS.length;

/**
 * Lint one Stack: run every detector once, then measure each rule's findings.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings and the nine axis records, both in the report's fixed order, and the
 *   verdict those findings decide.
 * @throws {OntologyError} When the stored declaration is present but malformed: a lint that
 *   skipped an unreadable declaration would report a clean graph it never compared.
 */
export async function lintKgStack(tx: Database, stackId: string): Promise<KgLintResult> {
  // ONE dispatch per entry in `LINT_DETECTORS`, sequentially and in that order: the findings exist
  // before the first record that counts them, and the array a caller counts is the array this loop
  // walks. The defaults in the destructuring below are unreachable and keep the shape total.
  const detectorFindings: (readonly KgFinding[])[] = [];
  for (const detect of LINT_DETECTORS) detectorFindings.push(await detect(tx, stackId));
  const [orphanFindings = [], missingFindings = [], typeFindings = [], pairFindings = [], cycleFindings = []] =
    detectorFindings;

  const orphans = await measureOrphanEntities(tx, stackId, orphanFindings);
  const missing = await measureMissingRelations(tx, stackId, missingFindings);
  const duplicates = measureDuplicateEntities(tx, stackId);
  const [undeclared, unused] = await measureTypeConsistency(tx, stackId, typeFindings);
  const pairs = await measureRelationshipConsistency(tx, stackId, pairFindings);
  const cycles = await measureGraphCycles(tx, stackId, cycleFindings);
  const [entityComposition, relationshipComposition] = await measureTypeComposition(tx, stackId);
  const findings = stampFindingIds(stackId, [
    ...orphanFindings,
    ...missingFindings,
    ...typeFindings,
    ...pairFindings,
    ...cycleFindings,
  ]);
  return {
    findings,
    // The ONE place a KG verdict is produced. It is no longer the last place that reads it: the
    // ingest gate (`routes/ingest/verdict-gate.ts`) reads it inside the write transaction, over the
    // rows that transaction wrote, so this field decides a refusal, not a record nobody consults.
    verdict: lintVerdict(findings),
    axes: [
      orphans,
      missing,
      duplicates,
      undeclared,
      unused,
      pairs,
      cycles,
      entityComposition,
      relationshipComposition,
    ],
  };
}
