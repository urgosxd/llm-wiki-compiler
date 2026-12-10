/**
 * @file packages/llmwiki-kg/ts/src/routes/aks/export.ts
 * @description `GET /aks/v1/export` — a portable AKS bundle.
 */

import { sql } from "drizzle-orm";
import type { Request, Response } from "express";

import {
  EXPORT_ENTITY_COLUMNS,
  EXPORT_RELATIONSHIP_COLUMNS,
  aksConfidenceSql,
  fetchContributingDocuments,
  rowToExportEntity,
  rowToExportRelationship,
  toPostgresArrayLiteral,
} from "../../core/aks_serializers.js";
import type { ExportEntityRow, ExportRelationshipRow } from "../../core/aks_serializers.js";
import { resolveStackAuthority } from "../../core/stack-authority.js";
import { retirementClause } from "../../core/retirement-filter.js";
import type { StackRow } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import { AKSBundle, AKSDocumentSummary } from "../../dto.js";
import type { AKSBundleDto } from "../../dto.js";
import { toFastApiValidationError } from "../../errors.js";
import { isFilterSet, pydanticUtcNow, sendApiError, sendValidationError } from "./response.js";
import { EXPORT_QUERY_KEYS, ExportQuery, readQuery } from "./query-params.js";

// GET /aks/v1/export
// ---------------------------------------------------------------------------

/** One `stack_documents` row as the bundle export reads it. */
type BundleDocumentRow = {
  id: string;
  filename: string;
  ingested_at: string;
  source_hash: string;
  truncated: boolean;
  original_length: number | null;
  audit: unknown;
};

/** The filters a bundle applies, already validated. */
type ExportFilters = ReturnType<typeof ExportQuery.parse>;

/** Every row one bundle is assembled from. */
interface BundleContents {
  readonly entityRows: readonly ExportEntityRow[];
  readonly relationshipRows: readonly ExportRelationshipRow[];
  readonly documentRows: readonly BundleDocumentRow[];
  readonly contributing: ReadonlyMap<string, readonly string[]>;
}

/**
 * The ontology-verdict predicate, or nothing at all for the wide default.
 *
 * Both bundle reads use this one fragment: the entity select and the relationship
 * select filter the same column, so a caller who narrows receives a bundle whose
 * entities AND edges are the accepted ones. Returning `sql.empty()` on the default is
 * load-bearing — the statement a caller who never uses the flag runs is then
 * byte-identical to the one this route ran before the flag existed.
 *
 * @param acceptedOnly - The caller's flag; absent and `false` are the same answer.
 * @returns The conjunction to splice in, or an empty fragment.
 */
function verdictClause(acceptedOnly: boolean): ReturnType<typeof sql> {
  return acceptedOnly ? sql`and ontology_verdict = 'accepted'` : sql.empty();
}

/**
 * Loads every row a bundle needs, in the Python order.
 *
 * The contributing-documents read takes the entity ids from the first read, so
 * the three loads cannot be reordered.
 */
async function loadBundleContents(
  tx: Database,
  stackId: string,
  filters: ExportFilters,
): Promise<BundleContents> {
  const entityRows = await loadExportEntities(
    tx,
    stackId,
    filters.min_confidence,
    filters.verified_only,
    filters.entity_type,
    filters.accepted_only,
  );
  const entityIds = entityRows.map((row) => row.id);
  const relationshipRows = await loadExportRelationships(
    tx,
    stackId,
    entityIds,
    filters.accepted_only,
  );
  const documentRows = await loadExportDocuments(tx, stackId);
  const contributing = await fetchContributingDocuments(tx, entityIds);
  return { entityRows, relationshipRows, documentRows, contributing };
}

/**
 * `GET /aks/v1/export` — the whole Stack as an AKS Bundle.
 *
 * The bundle is assembled from four reads: entities (filtered), the relationships
 * whose **both** endpoints survived that filter, every document in the Stack, and
 * the contributing-document map for the surviving entities.
 *
 * Two details that look like bugs and are not:
 *
 * 1. **`document_count` is not affected by entity filters.** Documents are listed
 *    per Stack, not per selected entity, so `?min_confidence=1` on a Stack with no
 *    confident entities still reports `document_count: 1`. Measured.
 * 2. **Relationships are filtered by endpoint survival, twice.** An edge is kept
 *    only when *both* ends are in the filtered entity set, so a high
 *    `min_confidence` cannot leak a low-confidence neighbour through an edge.
 *    The entity query is skipped entirely when no entities survive, which is why
 *    `relationship_count` is 0 rather than an error.
 *
 * `compiled_at` is the request time, never a stored value: a bundle describes the
 * graph as it was when it was produced.
 *
 * ## The one surface whose `accepted_only` default is `true`
 *
 * A bundle is the only payload in this service validated against a vendored contract,
 * and that contract closes `AKSRelationship` (`SCHEMA.json:562`,
 * `additionalProperties: false`, no `properties` map), so an ontology-refused edge
 * cannot be marked here at all. The default therefore returns the accepted class only,
 * which also keeps the default bundle byte-identical to what this service emitted
 * before ontology-refused rows existed. `accepted_only=false` opts into the refused
 * rows, and they arrive unmarked: refuse-ability is not published on this surface
 * because the envelope is closed too (`SCHEMA.json:19`), so the written contract is the
 * only channel that can state it.
 */
/**
 * Load the entities the export filter selects, with their classification columns.
 *
 * ## The ORDER BY is the contract, not decoration
 *
 * This query had none, so the bundle's entity order was whatever plan Postgres
 * happened to pick. It was heap order for as long as `idx_entities_stack` was the
 * only stack-leading index, and the open-classification migration added
 * `(stack_id, name)` and `(stack_id, identity_key)`, which changed the plan and
 * therefore the response order of an endpoint nobody asked to change. The order is
 * now stated: `name`, then `id`, so two homonyms sharing a name still resolve to one
 * total order instead of swapping between plans.
 *
 * ## `min_confidence` filters the projected confidence
 *
 * The bundle reports the documented formula's value, so the filter has to read the
 * same expression (`aksConfidenceSql`). Filtering the raw column while reporting a
 * reduced number would let a client asking for `>= 0.5` receive an item displaying
 * `0.375`. Rows with no support judgement keep factor 1, so their selection is
 * unchanged.
 *
 * ## `accepted_only` is a class filter, never a score
 *
 * The ontology's verdict is its own axis: no numeric bound stands in for it, and no
 * confidence value is touched by it. The polarity is the one every graph surface uses —
 * `accepted_only: true` narrows to the accepted class — but the DEFAULT here is not:
 * this is the ONE endpoint that is accepted-only unless told otherwise
 * (`ExportQuery`, `pydanticBoolean().default(true)`, `query-params.ts:160`). A refused
 * entity is therefore OMITTED by default and appears only when the caller opts in with
 * `accepted_only=false` — and the edges that ended at an omitted entity go with it,
 * because an exported edge never dangles.
 *
 * That asymmetry with the other graph surfaces is deliberate, not an oversight: a bundle
 * is the only payload in this service validated against a vendored contract that closes
 * `AKSRelationship`, so a refused row cannot be marked on this surface at all (see the
 * route block above), and the default must not hand unmarked refused rows to the
 * consumer least able to notice. Under `accepted_only=false` refused rows do arrive,
 * unmarked.
 */
async function loadExportEntities(
  tx: Database,
  stackId: string,
  minConfidence: number,
  verifiedOnly: boolean,
  entityType: string | null,
  acceptedOnly: boolean,
): Promise<ExportEntityRow[]> {
  const verifiedClause = verifiedOnly ? sql`and verified = true` : sql.empty();
  const typeClause = isFilterSet(entityType) ? sql`and type = ${entityType}` : sql.empty();

  return tx.execute<ExportEntityRow>(sql`
    select ${sql.raw(EXPORT_ENTITY_COLUMNS)}
    from ontology_entities
    where stack_id = ${stackId}
      and ${aksConfidenceSql()} >= ${minConfidence}
      ${retirementClause()}
      ${verifiedClause}
      ${typeClause}
      ${verdictClause(acceptedOnly)}
    order by name, id
  `);
}

/**
 * Load the edges whose BOTH endpoints are being exported.
 *
 * Ordered for the same reason as the entity query above: `(type, from, to)` is a
 * total order inside a Stack because `unique_edge_per_stack` already forbids a
 * repeated triple, and it keeps the bundle's edge list independent of the plan. The
 * order is over the STORED `type`, not the projected one, because it is a paging
 * order rather than a statement about classification.
 */
async function loadExportRelationships(
  tx: Database,
  stackId: string,
  entityIds: readonly string[],
  acceptedOnly: boolean,
): Promise<ExportRelationshipRow[]> {
  if (entityIds.length === 0) return [];
  return tx.execute<ExportRelationshipRow>(sql`
    select ${sql.raw(EXPORT_RELATIONSHIP_COLUMNS)}
    from ontology_relationships
    where stack_id = ${stackId}
      and from_entity_id = any(${toPostgresArrayLiteral(entityIds)}::uuid[])
      and to_entity_id = any(${toPostgresArrayLiteral(entityIds)}::uuid[])
      ${retirementClause()}
      ${verdictClause(acceptedOnly)}
    order by type, from_entity_id, to_entity_id
  `);
}

/** Load every document in the stack, newest first. */
async function loadExportDocuments(tx: Database, stackId: string): Promise<BundleDocumentRow[]> {
  // A FORGOTTEN document is not exported (S21e): the row stays, closed, and an export is a served
  // read — a bundle that carried text the Stack no longer holds as a source would be the erasure's
  // own text coming back through the side door.
  return tx.execute<BundleDocumentRow>(sql`
    select distinct sd.id, sd.filename, sd.ingested_at,
           sd.source_hash, sd.truncated, sd.original_length, sd.audit
    from stack_documents sd
    where sd.stack_id = ${stackId} and sd.forgotten_at is null
    order by sd.ingested_at desc
  `);
}

export async function exportBundle(req: Request, res: Response, tx: Database): Promise<void> {
  const raw = readQuery(req, EXPORT_QUERY_KEYS);
  const query = ExportQuery.safeParse(raw);
  if (!query.success) {
    sendValidationError(res, toFastApiValidationError(query.error, "query", raw));
    return;
  }

  const { stackId, domain } = query.data;

  const resolved = await resolveStackAuthority(tx, { stackId, domain });
  if (!resolved.ok) {
    sendApiError(res, resolved.error);
    return;
  }
  const stack: StackRow = resolved.stack;

  const contents = await loadBundleContents(tx, stack.id, query.data);

  const bundle: AKSBundleDto = {
    aks_version: "0.2.0",
    domain: stack.domain,
    stack_id: stack.id,
    stack_name: stack.name,
    compiled_at: pydanticUtcNow(),
    scope: stack.scope,
    entity_count: contents.entityRows.length,
    relationship_count: contents.relationshipRows.length,
    document_count: contents.documentRows.length,
    compilation_strategy: stack.compilation_strategy,
    documents: contents.documentRows.map((row) => AKSDocumentSummary.parse(row)),
    entities: contents.entityRows.map((row) =>
      rowToExportEntity(row, contents.contributing.get(row.id) ?? []),
    ),
    relationships: contents.relationshipRows.map(rowToExportRelationship),
  };

  res.json(AKSBundle.parse(bundle));
}

// ---------------------------------------------------------------------------
