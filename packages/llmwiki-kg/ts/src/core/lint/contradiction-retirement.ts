/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-retirement.ts
 * @description The assessment-driven auto-retirement sweep: a still-`reported` edge-pair finding
 * whose pair is no longer a candidate moves to `auto_retired` at the persistence seam (S3).
 *
 * ## What makes a reported finding stale
 *
 * The scan excludes retired edges (`retired_at is not null`) and rejected edges
 * (`ontology_verdict = 'rejected'`), and the declared predicate cardinality can suppress a
 * distinct-object collision before it is billed. A finding stored BEFORE those facts changed would
 * otherwise stay `reported` forever — a pending question about a pair the current graph no longer
 * puts up for judgement. The sweep re-examines every `reported` finding of ONE Stack after the
 * assessment persisted and moves the ones whose pair is no longer a candidate.
 *
 * ## What it reuses, instead of deciding a second time
 *
 * Candidacy is the candidate rules themselves: the two current `ontology_relationships` rows are
 * projected through `toRelationshipEdges` and run through `selectCandidatePairs` with the Stack's
 * effective ontology (its stored declaration, or the default-ontology floor when undeclared — the
 * same resolution the assessment uses), so the same subject/predicate grouping, same-object
 * opposition rule and reversal pass decide it. Suppression is `suppressesAsMultiValued` from `evaluate.ts`, with
 * the predicate declarations parsed from the SAME environment source the assessment runtime uses
 * (`parseContradictionEngineConfig`), so the sweep cannot disagree with the spend about what a
 * declaration suppresses. The pair cap is deliberately NOT applied: a pair dropped only by
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` is still a candidate and is NOT retired.
 *
 * ## What it leaves untouched
 *
 * Only a finding whose affected rows are EXACTLY two relationship rows is eligible. Node findings
 * and findings with any other affected-row shape are left as they are — their candidacy is not this
 * edge-pair sweep's question. A PROSE finding (`class = 'prose'`) is never eligible either, whatever
 * affected rows it carries: the sweep's predicate excludes the class by construction, because a
 * prose finding's lifecycle is its own and the graph's cardinality declarations must not retire it
 * (`prose-contradiction` rule; `docs/kg-mcp.md` §`list_contradictions`). Human-resolved rows are
 * invisible to the sweep because it only reads `status = 'reported'`, and the UPDATE repeats that
 * predicate, so a decision a human recorded is never overwritten and a second sweep is idempotent
 * (the row is no longer `reported`, so it is neither selected nor rewritten).
 *
 * ## Why the transition is TERMINAL, and why the block becomes `justified`
 *
 * `auto_retired` is never auto-reopened: when the pair becomes a candidate again the assessment
 * produces the finding again, `upsertFinding` refreshes its content and `runs`, and the `on conflict`
 * rows in the stores leave `status`, `resolved_at` and the existing block untouched. So the finding
 * keeps asking nothing (`stored-contradictions.ts`) and its verdict rows stop marking edges
 * contested (`stack_graph.ts`).
 *
 * An open HIGH block on an auto-retired finding is moved to `justified`, the one block status that
 * lifts the quarantine hold (`quarantineClause` filters `status <> 'justified'`) and leaves the
 * default open queue. `rejected` would keep the rows withheld forever for a pair that is no longer
 * a contradiction, and an already answered block (`justified` or `rejected`) is never rewritten
 * because only `status = 'open'` matches. No `ResolutionRecorded` event is appended: that event is
 * the human-answer record with only `justified`/`rejected` and a pinned single producer
 * (`contradiction-quarantine-store.ts`); auto-retirement is assessment-driven, not a human answer.
 * No row is deleted — findings, verdicts and affected rows stay as history — and no `ontology_*`
 * row is written; the sweep issues SELECTs there and touches no graph event.
 *
 * ## Why no migration
 *
 * `kg_contradiction_findings.status` is plain `text` with NO check constraint by deliberate repo
 * convention (`contradiction-store.ts` module header): the vocabulary is TypeScript's closed
 * `RESOLUTION_STATUSES` for what a resolution may WRITE, and `auto_retired` is deliberately absent
 * from it, so the resolve route and MCP boundary still refuse it. Storing the literal needs no DDL.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { selectCandidatePairs } from "../contradiction/candidates.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { ContradictionEngineConfig } from "../contradiction/engine-config.js";
import { suppressesAsMultiValued } from "../contradiction/evaluate.js";
import { toRelationshipEdges } from "../contradiction/neighbourhood.js";
import type { RelationshipEdge } from "../contradiction/types.js";
import { defaultOntology, withDefaultVocabulary } from "../default_ontology.js";
import { readStackOntology } from "../stack_ontology.js";
import { bindTenant } from "../stack_resolver.js";
import { AUTO_RETIRED_STATUS, REPORTED_STATUS } from "./contradiction-store.js";

/** One affected row of one reported finding, with its joined relationship row when it is one. */
type ReportedSideRow = {
  readonly finding_id: string;
  readonly row_kind: string;
  readonly edge_id: string | null;
  readonly from_entity_id: string | null;
  readonly to_entity_id: string | null;
  readonly type: string | null;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retired: boolean | null;
  readonly ontology_verdict: string | null;
};

/** The declarations the sweep and the assessment runtime both read for candidacy. */
interface SweepDeclarations {
  readonly config: ContradictionEngineConfig;
  readonly antisymmetricRelationshipTypes: readonly string[];
}

/**
 * Group the joined affected rows per finding, preserving their order.
 *
 * @param rows - Every affected row of the Stack's reported findings.
 * @returns The rows keyed by finding id.
 */
function sidesByFinding(rows: readonly ReportedSideRow[]): ReadonlyMap<string, ReportedSideRow[]> {
  const grouped = new Map<string, ReportedSideRow[]>();
  for (const row of rows) {
    const sides = grouped.get(row.finding_id);
    if (sides === undefined) grouped.set(row.finding_id, [row]);
    else sides.push(row);
  }
  return grouped;
}

/**
 * Whether a finding is eligible for this sweep: EXACTLY two relationship affected rows.
 *
 * @param sides - The finding's affected rows.
 * @returns `true` only for an edge-pair shape; node findings and other shapes are untouched.
 */
function isEdgePair(sides: readonly ReportedSideRow[]): boolean {
  return sides.length === 2 && sides.every((side) => side.row_kind === "relationship");
}

/**
 * Project one affected side onto its LIVE admitted edge, or `undefined` when it is not one.
 *
 * A missing row (the edge no longer exists), a retired row or a rejected row is not live: the
 * scan would not read it either, so it cannot be a candidate.
 *
 * @param side - One affected row joined with its relationship row.
 * @param stackId - The Stack the sweep is scoped to.
 * @returns The live edge, or `undefined`.
 */
function liveEdgeOf(side: ReportedSideRow, stackId: string): RelationshipEdge | undefined {
  if (
    side.row_kind !== "relationship" ||
    side.edge_id === null ||
    side.from_entity_id === null ||
    side.to_entity_id === null ||
    side.type === null ||
    side.retired === true ||
    side.ontology_verdict === "rejected"
  ) {
    return undefined;
  }
  const [edge] = toRelationshipEdges(
    [
      {
        id: side.edge_id,
        from_entity_id: side.from_entity_id,
        to_entity_id: side.to_entity_id,
        type: side.type,
        polarity: side.polarity,
        modality: side.modality,
      },
    ],
    stackId,
  );
  return edge;
}

/**
 * Whether the two live edges still pass the candidate rules, independent of the pair cap.
 *
 * @param left - One live edge.
 * @param right - The other live edge.
 * @param stackId - The Stack the pair belongs to.
 * @param declarations - The antisymmetric declaration the pair selector reads.
 * @returns `true` when the pair selector still produces a candidate for these two edges.
 */
function admittedByCandidates(
  left: RelationshipEdge,
  right: RelationshipEdge,
  stackId: string,
  declarations: SweepDeclarations,
): boolean {
  const touched = [
    ...new Set([left.fromEntityId, left.toEntityId, right.fromEntityId, right.toEntityId]),
  ];
  const selection = selectCandidatePairs(
    [left, right],
    { stackId, touchedEntityIds: touched, writtenRelationships: 2 },
    { antisymmetricRelationshipTypes: declarations.antisymmetricRelationshipTypes },
  );
  return selection.candidates.length > 0;
}

/**
 * Whether a finding's pair is still a candidate under the current graph and declarations.
 *
 * @param sides - The finding's exactly-two relationship affected rows.
 * @param stackId - The Stack the sweep is scoped to.
 * @param declarations - The declaration source shared with the assessment.
 * @returns `true` when both edges are live and admitted and the pair is not suppressed.
 */
function stillCandidate(
  sides: readonly ReportedSideRow[],
  stackId: string,
  declarations: SweepDeclarations,
): boolean {
  const edges: RelationshipEdge[] = [];
  for (const side of sides) {
    const edge = liveEdgeOf(side, stackId);
    if (edge === undefined) return false;
    edges.push(edge);
  }
  const [left, right] = edges;
  if (left === undefined || right === undefined) return false;
  if (!admittedByCandidates(left, right, stackId, declarations)) return false;
  return !suppressesAsMultiValued(
    { touchedEdge: left, peerEdge: right },
    {
      exclusivePredicates: declarations.config.exclusivePredicates,
      multiValuedPredicates: declarations.config.multiValuedPredicates,
      antisymmetricPredicates: declarations.antisymmetricRelationshipTypes,
    },
  );
}

/**
 * Move one still-reported finding to `auto_retired` and close its open block.
 *
 * The UPDATE's `status = 'reported'` predicate guards both idempotence and human verdicts; the
 * block closure runs only when that update landed and only for an `open` block.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id being auto-retired.
 */
async function retireFinding(tx: Database, stackId: string, findingId: string): Promise<void> {
  const updated = await tx.execute<{ finding_id: string }>(sql`
    update kg_contradiction_findings
    set status = ${AUTO_RETIRED_STATUS}, resolved_at = now()
    where stack_id = ${stackId} and finding_id = ${findingId} and status = ${REPORTED_STATUS}
    returning finding_id
  `);
  if (updated.length === 0) return;
  await tx.execute(sql`
    update kg_contradiction_blocks
    set status = 'justified', resolved_at = now()
    where stack_id = ${stackId} and finding_id = ${findingId} and status = 'open'
  `);
}

/**
 * Resolve the Stack's effective antisymmetric relationship types EXACTLY as the assessment does.
 *
 * The stored declaration is read through `readStackOntology`, and a Stack with NO declaration falls
 * back to the default-ontology floor (`defaultOntology()`, which declares `PRECEDES` antisymmetric)
 * — the same composition `resolveStackOntology` (`routes/ingest/ontology-contract.ts`) applies,
 * built from the lowest shared core modules so core imports no route module. A declared ontology
 * keeps its own axiom list (`withDefaultVocabulary` widens entity types only).
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack being swept.
 * @returns The effective antisymmetric relationship types, empty only when none applies.
 */
async function antisymmetricTypesOf(
  tx: Database,
  stackId: string,
): Promise<readonly string[]> {
  const rows = await tx.execute<{ ontology: unknown }>(sql`
    select ontology from stacks where id = ${stackId}
  `);
  const [row] = rows;
  const effective = withDefaultVocabulary(readStackOntology(row?.ontology) ?? defaultOntology());
  return effective.antisymmetricRelationshipTypes;
}

/**
 * Read every still-`reported` finding's affected rows for one Stack, each relationship side joined
 * to its edge.
 *
 * A PROSE finding (`class = 'prose'`) is excluded in the predicate itself: its lifecycle is its own
 * and this sweep must never retire one, whatever affected rows it carries. The exclusion lives here
 * rather than only in the edge-pair shape filter so the class can never enter the sweep at all.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack being swept.
 * @returns One row per finding and affected row, ordered by finding and row id.
 */
async function reportedSideRows(tx: Database, stackId: string): Promise<readonly ReportedSideRow[]> {
  return await tx.execute<ReportedSideRow>(sql`
    select finding.finding_id as finding_id,
           affected.row_kind as row_kind,
           relationship.id::text as edge_id,
           relationship.from_entity_id::text as from_entity_id,
           relationship.to_entity_id::text as to_entity_id,
           relationship.type as type,
           relationship.polarity as polarity,
           relationship.modality as modality,
           (relationship.retired_at is not null) as retired,
           relationship.ontology_verdict as ontology_verdict
    from kg_contradiction_findings finding
    join kg_contradiction_affected_rows affected
      on affected.stack_id = finding.stack_id
     and affected.finding_id = finding.finding_id
    left join ontology_relationships relationship
      on relationship.id = affected.row_id
     and relationship.stack_id = affected.stack_id
     and affected.row_kind = 'relationship'
    where finding.stack_id = ${stackId}
      and finding.status = ${REPORTED_STATUS}
      and finding.class <> 'prose'
    order by finding.finding_id, affected.row_kind, affected.row_id
  `);
}

/**
 * Sweep one Stack's reported findings and auto-retire the ones whose pair is no longer a candidate.
 *
 * @param tx - The caller's transaction; the tenant is bound here.
 * @param stackId - The Stack whose findings are swept; another Stack's rows never contribute.
 * @param config - The predicate declarations; parsed from the assessment's env source by default.
 */
export async function retireStaleContradictionFindings(
  tx: Database,
  stackId: string,
  config: ContradictionEngineConfig = parseContradictionEngineConfig(),
): Promise<void> {
  await bindTenant(tx, stackId, null);
  const declarations: SweepDeclarations = {
    config,
    antisymmetricRelationshipTypes: await antisymmetricTypesOf(tx, stackId),
  };
  const rows = await reportedSideRows(tx, stackId);
  for (const [findingId, sides] of sidesByFinding(rows)) {
    if (!isEdgePair(sides)) continue;
    if (stillCandidate(sides, stackId, declarations)) continue;
    await retireFinding(tx, stackId, findingId);
  }
}
