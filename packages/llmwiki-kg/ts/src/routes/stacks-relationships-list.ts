/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationships-list.ts
 * @description `GET /stacks/:stackId/relationships` — the READ-ONLY relationship list a consumer UI
 * reads to retire the right row and to show what was retired (S1 of
 * `odd/tasks/relationships-list-contract.md`).
 *
 * ## Why this route exists beside the graph payload
 *
 * `GET /domain/kg/stacks/:stackId/graph` publishes neither the polarity/modality half of an edge's
 * identity nor the retire/supersede state, so a client that had only the graph could not tell two
 * edges between the same pair apart and could not show a mark. This read serves the identity and
 * the marks; it is the read half of the two override routes beside it, and it composes nothing a
 * write path decides — every column it answers is a column the writer already stored.
 *
 * ## Why the response is camelCase while `/stacks` is snake_case
 *
 * Deliberate, and stated as a convention in `docs/kg-event-sourced-graph.md`: the consumer UI is
 * built against the key names S1 spells (`relationshipId`, `fromLabel`, `retiredAt`, `supersededBy`
 * and the rest), so this surface answers those names and not the resource's own. The stored columns
 * keep their snake_case names in the row interface below, so the mapping from column to contract is
 * one function and one place.
 *
 * ## Why the retired filter is the ONE exported predicate
 *
 * `retirementClause` (`core/retirement-filter.ts`) is the single statement of "a retired graph row
 * is absent", and this route is the one read that may ask for the opposite. The clause is therefore
 * spliced ONLY when the caller asked for `include_retired=false`, and never into the two label
 * joins: a left join that resolved a name for an outer row is not a visibility decision, and
 * filtering it would turn a visible edge into an unnamed one.
 *
 * ## Why a superseded row is served
 *
 * Supersession is a different axis from retirement (`superseded_at` / `superseded_by` against
 * `retired_at`), and the UI has to SHOW what was superseded. No predicate of this route touches
 * those columns: `supersededBy` is served on every row the filter admits, and `include_retired=false`
 * narrows only the retirement axis.
 *
 * ## Why `include_retired` is refused instead of guessed
 *
 * The parameter is parsed by the one boolean primitive the contract already uses
 * (`pydanticBoolean`), so the textual forms it accepts are the ones every other boolean query
 * parameter accepts, an absent value takes the default `true`, and a value that cannot mean either
 * boolean is answered as the sibling routes' 422 on the `query` axis rather than silently treated as
 * "include". The Stack row is checked only AFTER the query parses: a malformed query is a malformed
 * request whether or not the Stack exists.
 */
import type { Request, Response } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { retirementClause } from "../core/retirement-filter.js";
import type { Database } from "../db.js";
import { normalizeTimestamptz } from "../db.js";
import { apiError, pydanticBoolean, toFastApiValidationError } from "../errors.js";
import { readQuery } from "./aks/query-params.js";
import { stackNotFound } from "./contradiction-block-shared.js";
import {
  boundStackId,
  sendApiError,
  sendValidationError,
  stackRowExists,
} from "./stack-request.js";

/** The one query parameter this route reads, in the order it is declared. */
const RELATIONSHIP_LIST_QUERY_KEYS = ["include_retired"] as const;

/**
 * The query schema: `include_retired` defaults to `true`.
 *
 * The default is the wide answer on purpose — an absent parameter must not hide the retired rows
 * the UI was written to display — and `false` is the caller's explicit narrowing.
 */
const RelationshipListQuery = z.object({
  include_retired: pydanticBoolean().default(true),
});

/**
 * One `ontology_relationships` row as the statement selects it, its label joins included.
 *
 * A `type` alias rather than an `interface`: the handle's `execute<T>` constrains `T` to
 * `Record<string, unknown>`, and only a type alias carries the implicit index signature that
 * constraint needs.
 */
type RelationshipRow = {
  readonly id: string;
  readonly from_entity_id: string;
  readonly to_entity_id: string;
  readonly from_label: string | null;
  readonly to_label: string | null;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retired_at: string | null;
  readonly superseded_by: string | null;
};

/** One served relationship, in the exact field names and order S1 names. */
interface ServedRelationship {
  readonly relationshipId: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly fromLabel: string | null;
  readonly toLabel: string | null;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retiredAt: string | null;
  readonly supersededBy: string | null;
}

/**
 * Format a stored instant the way this package serves every `timestamptz`, or keep a null absent.
 *
 * @param raw - The column's Postgres text, or `null`.
 * @returns The ISO-8601 instant, or `null` when the column carries no mark.
 */
function isoOrNull(raw: string | null): string | null {
  return raw === null ? null : normalizeTimestamptz(raw);
}

/**
 * Map one selected row onto the served contract.
 *
 * @param row - The row the statement answered.
 * @returns The relationship as this route serves it.
 */
function serveRelationship(row: RelationshipRow): ServedRelationship {
  return {
    relationshipId: row.id,
    fromEntityId: row.from_entity_id,
    toEntityId: row.to_entity_id,
    fromLabel: row.from_label,
    toLabel: row.to_label,
    type: row.type,
    polarity: row.polarity,
    modality: row.modality,
    retiredAt: isoOrNull(row.retired_at),
    supersededBy: row.superseded_by,
  };
}

/**
 * Read one Stack's relationship rows, ordered by type and then by id.
 *
 * Both endpoint labels come from a `left join` on `ontology_entities`: an edge whose endpoint is
 * retired is still served, and `fromLabel`/`toLabel` are null only when the entity row is absent.
 * The retirement clause is spliced only for `includeRetired=false` — see the file header.
 *
 * @param tx - The transaction the request runs in.
 * @param stackId - A validated, bound Stack id.
 * @param includeRetired - Whether the retired rows belong in the answer.
 * @returns The served relationships, in the deterministic order the contract states.
 */
async function readRelationships(
  tx: Database,
  stackId: string,
  includeRetired: boolean,
): Promise<ServedRelationship[]> {
  const retirement = includeRetired ? sql.empty() : retirementClause("r");
  const rows = await tx.execute<RelationshipRow>(sql`
    select
      r.id,
      r.from_entity_id,
      r.to_entity_id,
      ef.name as from_label,
      et.name as to_label,
      r.type,
      r.polarity,
      r.modality,
      r.retired_at,
      r.superseded_by
    from ontology_relationships r
    left join ontology_entities ef on ef.id = r.from_entity_id
    left join ontology_entities et on et.id = r.to_entity_id
    where r.stack_id = ${stackId}
      ${retirement}
    order by r.type, r.id
  `);
  return rows.map(serveRelationship);
}

/**
 * `GET /stacks/:stackId/relationships?include_retired=true|false` — the read-only relationship list.
 *
 * @param req - The request, for its `:stackId` parameter and its `?include_retired=` query value.
 * @param res - The response to write the list or the refusal to.
 * @param tx - The transaction the request runs in; the read rides it and writes nothing.
 */
export async function listStackRelationships(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return;
  const raw = readQuery(req, RELATIONSHIP_LIST_QUERY_KEYS);
  const query = RelationshipListQuery.safeParse(raw);
  if (!query.success) {
    sendValidationError(res, toFastApiValidationError(query.error, "query", raw));
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, stackNotFound(stackId)));
    return;
  }
  const relationships = await readRelationships(tx, stackId, query.data.include_retired);
  res.json({ relationships });
}
