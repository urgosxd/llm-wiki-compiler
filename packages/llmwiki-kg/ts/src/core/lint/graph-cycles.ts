/**
 * @file packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts
 * @description A10's detector: every cycle among the relationships of a relationship type the
 * Stack's ontology declares ACYCLIC, read over the Stack's RDF projection.
 *
 * ## Why the detection is a traversal and not a validator (S2, S7)
 *
 * A cycle is a property of the edges the Stack stored, not of an entailment regime: an open-world
 * reasoner will not report one, because it can always imagine the edge that would break it. So this
 * module does not declare a shape, does not declare `owl:TransitiveProperty` and derives no
 * `A→C` from `A→B→C` — it hands the projection's quads to `findCycles`, which walks them and
 * nothing else. The traversal is never reused as an entailment: `core/rdf/no-entailment.test.ts`
 * pins that a chain of two edges stays two edges.
 *
 * ## Why this follows A9's arrangement rather than answering inside the axis
 *
 * One detector, one set of findings (`lintKgStack` runs every detector before any measurement): a
 * measurement that re-decided what its rule decides would be a second definition of the rule, and
 * the per-Stack `findings` list and the axis record could then disagree about the same graph. So
 * this module answers CONTENT only — no count, no population, no record — and
 * `cycle-axis.ts` measures what it returned.
 *
 * ## Why an undeclared type is silent here and refused there
 *
 * The axiom is declared per relationship type, so a Stack whose ontology declares no acyclic type
 * has nothing to answer: `[]`. That silence is NOT a clean bill of health, and saying so is the
 * axis's job — it refuses with the declaration's silence as its reason, because a `0` would be
 * indistinguishable from a serious search that found nothing. `findCycles` measures one type's
 * graph at a time (D2), so an edge of a type nobody declared acyclic can never contribute.
 *
 * ## Why a superseded edge does not participate (S6)
 *
 * Decided in `core/rdf/cycle-detection.ts` and stated in the feature document: a cycle is computed
 * over the edges the model currently asserts, and a row carrying `superseded_at` is a retracted
 * claim rather than a live one. The projection keeps superseded rows on purpose — A9's population
 * depends on that — so the exclusion lives in the detector, which reads the marker triple.
 *
 * ## Why the message states the path and the axiom (S4)
 *
 * "A cycle was detected" cannot be acted on: making the type acyclic requires removing one of these
 * edges, so the finding names the type, the axiom that makes the cycle a defect, and the whole
 * ordered cycle. The path is the canonical rotation (D4), the same one the subject hashes, so all
 * three rotations of one cycle produce one finding id and one sentence.
 *
 * Read-only and deterministic (S1): every statement here is a `select`, and the result depends only
 * on the rows present.
 */
import type { Threat } from "@repo/foundation";
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { retirementClause } from "../retirement-filter.js";
import { canonicalizeCycle, cycleKey, findCycles } from "../rdf/cycle-detection.js";
import { projectStack } from "../rdf/projection.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../rdf/rules.js";
import { sortFindingsByMessage, type KgFinding, type KgSeverity, type KgTier } from "./findings.js";
import { readStackDeclaration } from "./type-consistency.js";

/**
 * Count the Stack's relationship rows that an acyclic type declares an edge: its own type is one
 * of the declared acyclic types, and the row is not superseded.
 *
 * A10's denominator, and a different one from A9's: A9 asks what pairs a declaration forbids over
 * every relationship row, while this axis asks what a path could be walked over — so only the
 * declared types' live edges can be measured, and counting the rest would put edges in the
 * denominator that the numerator could never come from.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose rows are counted.
 * @param acyclicTypes - The relationship types the ontology declares acyclic.
 * @returns How many relationship rows the declared types' graphs hold.
 */
export async function countAcyclicRelationships(
  tx: Database,
  stackId: string,
  acyclicTypes: readonly string[],
): Promise<number> {
  if (acyclicTypes.length === 0) return 0;
  // One parameter per declared name, joined here, because a python-style array literal is a second
  // spelling of "these types" that the driver has to infer; the list is written out instead.
  const declared = sql.join(
    [...acyclicTypes].map((type) => sql`${type}`),
    sql`, `,
  );
  const rows = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total from ontology_relationships
    where stack_id = ${stackId}
      and superseded_at is null
      and type in (${declared})
      ${retirementClause()}
  `);
  return rows[0]?.total ?? 0;
}

/**
 * The cycle as the finding states it: the canonical rotation, closed again.
 *
 * @param path - The cycle, open or closed, in the direction its edges state it.
 * @returns The closed path, starting at the cycle's smallest entity id.
 */
function statedPath(path: readonly string[]): readonly string[] {
  const canonical = canonicalizeCycle(path);
  if (canonical.length === 0) return canonical;
  return [...canonical, canonical[0]!];
}

/**
 * The severity A10's finding speaks at: the wiki's vocabulary for "bad if true".
 *
 * The threat this rule speaks at arrives as the THREAT below, never as this field: `error` derives
 * `MEDIUM` from the shared table, so a severity alone can never state how loud a rule is.
 */
export const KG_RELATIONSHIP_CYCLE_SEVERITY: KgSeverity = "warning";

/** A10's provenance tier: the stored edges decide it, so re-running the lint reproduces it. */
export const KG_RELATIONSHIP_CYCLE_TIER: KgTier = "deterministic";

/**
 * The threat A10 WRITES, and the reason a cycle is reported without blocking an ingest.
 *
 * `threatForSeverity` has no `HIGH` arm on purpose (S3), so a threat is stated by the rule and
 * nowhere else: it is written here, read by the builder below, and read again by the census — three
 * readers of one value, so none of them can disagree about it.
 */
export const KG_RELATIONSHIP_CYCLE_THREAT: Threat = "MEDIUM";

/**
 * The finding for one cycle of one declared acyclic type, in A10's exact words.
 *
 * @param type - The relationship type whose acyclicity is declared and violated.
 * @param path - The cycle, open or closed.
 * @returns A `warning` in the relationship class, subject the cycle key.
 */
export function cycleFinding(type: string, path: readonly string[]): KgFinding {
  return {
    rule: KG_RELATIONSHIP_CYCLE_RULE,
    severity: KG_RELATIONSHIP_CYCLE_SEVERITY,
    tier: KG_RELATIONSHIP_CYCLE_TIER,
    class: "relationship",
    // S3: the cycle KEY, never a row id and never one rotation of the path. All three rotations of
    // one cycle derive the same subject, and therefore the same finding id.
    subject: cycleKey(type, path),
    message:
      `declared acyclic relationship type "${type}" forms a cycle: ` +
      statedPath(path).join(" -> "),
    // The traversal this package runs over the stored edges: a declared axiom over stored rows,
    // not a model's judgement. Saying so is what lets a reader weigh the claim without reading it.
    engine: "deterministic",
    // The axiom is declared and the edges are stored, so this is a violation rather than an
    // open-world possibility — and REPORTED only: nothing assumes acyclicity, so MEDIUM.
    assumption: "closed-world",
    threat: KG_RELATIONSHIP_CYCLE_THREAT,
  };
}

/**
 * Detect every A10 finding for one Stack.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `cycle-axis.ts` measures what this returns, so one detector and one set of findings feed the whole
 * axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are walked.
 * @returns The findings, ordered by rule, class, subject and message. Empty when the Stack declared
 *   no ontology, or when the declaration declares no relationship type acyclic: neither state can
 *   name a type to measure, and the refusal belongs to the axis record rather than to a silent `0`.
 * @throws {OntologyError} When the stored declaration is present but malformed — an unreadable
 *   declaration must not be reported as a graph with no cycles.
 */
export async function detectGraphCycles(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined || ontology.acyclicRelationshipTypes.length === 0) return [];
  const projected = await projectStack(tx, stackId);
  const cycles = findCycles({
    quads: projected.quads,
    acyclicTypes: ontology.acyclicRelationshipTypes,
  });
  return sortFindingsByMessage(cycles.map((cycle) => cycleFinding(cycle.type, cycle.path)));
}
