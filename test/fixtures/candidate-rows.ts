/**
 * @file test/fixtures/candidate-rows.ts
 * @description Seed one `wiki.review_candidates` row with TEST-ONLY SQL.
 *
 * ## Why a fixture writes a row that no product code writes any more
 *
 * The row store's WRITE half is retired, and the retirement is now the code's shape, not
 * a comment: `saveStoredCandidate` had no production caller, the only thing that wired it
 * up was the `save` member of the candidate seam, and `compileAndReport` throws rather
 * than promote a held candidate (`packages/wiki/src/compiler/index.ts:352-353`). Both
 * members and the `save` wiring are deleted, so
 * `packages/wiki/src/dimensions/wiki/candidate-store.ts` only lists, reads and deletes.
 *
 * The suites that need a row in a Stack's queue as a PRECONDITION still need one, and the
 * queue is genuinely consumed: the broken-link rule reads it
 * (`packages/wiki/src/linter/rules.ts:83`), the repair resolver reads it
 * (`packages/wiki/src/compiler/link-repair.ts:359`) and the compile-time lookup reads it
 * (`packages/wiki/src/compiler/resolver.ts:631`). Reintroducing a production write to keep
 * those cases standing would restore exactly the capability this commit removed, so the
 * row comes from HERE instead: one INSERT a fixture owns, which can fabricate the
 * precondition without claiming the product can produce it.
 *
 * ## Why the column list is the table's whole width
 *
 * An absent optional must stay NULL, not become an empty value: the reader
 * (`candidate-store.ts`) rebuilds `ReviewCandidate` by spreading an optional only when its
 * column is non-null, and `review show` prints an absent `trustDecision` differently from
 * an empty one. Writing the full width here keeps that distinction in the seed, so a
 * read-path case still proves what it was written to prove.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { toArrayLiteral } from "../../packages/wiki/src/dimensions/wiki/sql-array.js";
import type { ReviewCandidate } from "../../packages/wiki/src/utils/types.js";

/**
 * Map a record onto the exact column values the INSERT binds.
 *
 * Every optional becomes NULL rather than an empty value, which is the distinction the
 * reader rebuilds: an absent `trustDecision` prints differently from an empty one, and
 * `contradicted` has three states, not two.
 *
 * @param candidate - The record to map.
 * @returns One value per bound column, in the statement's order.
 */
function columnValuesOf(candidate: ReviewCandidate) {
  const optional = (value: unknown): string | null =>
    value === undefined ? null : JSON.stringify(value);
  return {
    sourceLiteral: toArrayLiteral(candidate.sources),
    targetDirectory: candidate.targetDirectory ?? "concepts",
    targetEntityType: candidate.targetEntityType ?? null,
    heldReasons: JSON.stringify(candidate.heldReasons),
    trustDecision: candidate.trustDecision ?? null,
    expectedTargetHash: candidate.expectedTargetHash ?? null,
    expectTargetAbsent: candidate.expectTargetAbsent === true,
    sourceStates: optional(candidate.sourceStates),
    promptModifiers: candidate.promptModifiers ?? null,
    schemaViolations: optional(candidate.schemaViolations),
    provenanceViolations: optional(candidate.provenanceViolations),
    okfPath: candidate.okfPath ?? null,
    candidateKind: optional(candidate.candidateKind),
    citationManifest: optional(candidate.citationManifest),
    connectorProvenance: optional(candidate.connectorProvenance),
    confidence: candidate.confidence ?? null,
    contradicted: candidate.contradicted ?? null,
  };
}

/**
 * Insert one candidate row into a Stack's queue, as a precondition for a read or a delete.
 *
 * Runs inside one transaction with `app.stack_id` bound, which is what the table's
 * `tenant_isolation` policy requires: the policy's `with check` compares `stack_id` with
 * `current_setting('app.stack_id')`, so a bare INSERT outside that setting would be
 * refused by Postgres rather than written to the wrong tenant.
 *
 * The statement never upserts. A case that needs two rows with the same id is asking the
 * store to reconcile them, and the store has no write to reconcile with.
 *
 * @param db - Handle on the database the Stack lives in.
 * @param stackId - The Stack that owns the row.
 * @param candidate - The record to store, mapped onto columns exactly as the reader expects.
 * @returns The record exactly as stored, so a caller can assert against its own input.
 */
export async function insertCandidateRow(
  db: DatabaseHandle,
  stackId: string,
  candidate: ReviewCandidate,
): Promise<ReviewCandidate> {
  const values = columnValuesOf(candidate);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`
      insert into wiki.review_candidates (
        stack_id, candidate_id, target_directory, target_entity_type, title, slug,
        summary, body, sources, generated_at, review_mode, held_reasons,
        trust_decision, expected_target_hash, expect_target_absent, source_states,
        prompt_modifiers, schema_violations, provenance_violations, okf_path,
        candidate_kind, citation_manifest, connector_provenance, confidence, contradicted
      ) values (
        ${stackId}, ${candidate.id}, ${values.targetDirectory}, ${values.targetEntityType},
        ${candidate.title}, ${candidate.slug}, ${candidate.summary}, ${candidate.body},
        ${values.sourceLiteral}::text[], ${candidate.generatedAt}::timestamptz,
        ${candidate.reviewMode}, ${values.heldReasons}::jsonb, ${values.trustDecision},
        ${values.expectedTargetHash}, ${values.expectTargetAbsent},
        ${values.sourceStates}::jsonb, ${values.promptModifiers},
        ${values.schemaViolations}::jsonb, ${values.provenanceViolations}::jsonb,
        ${values.okfPath}, ${values.candidateKind}::jsonb,
        ${values.citationManifest}::jsonb, ${values.connectorProvenance}::jsonb,
        ${values.confidence}, ${values.contradicted}
      )
    `);
  });
  return candidate;
}
