/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-filter.ts
 * @description The ONE predicate that stops a held graph row from being served (S3).
 *
 * ## The rule, in one sentence
 *
 * A row is held while `kg_contradiction_affected_rows` names it for a finding whose
 * `kg_contradiction_blocks` row has not been JUSTIFIED. A justification lifts the hold; a rejection
 * keeps it, because rejecting a contradiction means the disagreement stands and nobody has explained
 * it away. Nothing else changes what is served.
 *
 * ## Why the predicate is stated once, here
 *
 * Eight read statements across four modules serve the graph: the entity list, the name lookup, the
 * recursive walk, the render payload's count/page/edges and the three reads behind
 * `POST /aks/v1/context` (catalog, selected entities, the edges between them). Every one of them has
 * to answer the same question about the same tables, and eight hand-written anti-joins is how two
 * surfaces start disagreeing about whether a row exists — the entity list hiding a row the render
 * payload still draws. So the fragment is written here and spliced, exactly as the ontology-verdict
 * predicate is stated once per module and spliced by everything that narrows by it.
 *
 * ## Why it is an anti-join and not a list of ids
 *
 * The question is per ROW and the caller never holds the finding id, which is why the join table
 * carries `idx_kg_contradiction_affected_rows_row on (stack_id, row_kind, row_id)` — the exact three
 * values this predicate binds. The primary key cannot serve it: its leading column after `stack_id`
 * is `finding_id`, the one value retrieval does not know. Reading the ids into the application first
 * would pay a second round trip per query and still hand back an `any(...)` array that no index can
 * probe per outer row.
 *
 * ## Why `<> 'justified'` and not `= 'open'`
 *
 * The status vocabulary is `open | justified | rejected`, and only ONE of the two verdicts lifts a
 * hold: a justification is the human saying the contradiction does not stand, while a rejection is
 * the human saying it does (the wiki hold's reject refuses the write for the same reason). Written
 * as "not justified" rather than "open or rejected", the predicate also fails CLOSED on a status
 * value this build does not know: a row still waiting for an answer and a row carrying an
 * uninterpretable status both stay hidden, instead of a hand-edited value publishing held content.
 *
 * ## Tenancy, and the one precondition
 *
 * Both tables carry the forced `tenant_isolation` policy, which compares `stack_id` against the
 * `app.stack_id` GUC. Every read path reaches this fragment AFTER it resolved its Stack, and
 * resolution is what binds that GUC for the request's transaction (`resolveStackAuthority` ->
 * `bindTenant`), so an unbound transaction would not fail here — it would read no held row and
 * serve the content. That is why this module documents the precondition instead of binding it
 * itself: a `set_config` per statement would be a second tenant binding to keep true, and the read
 * paths are the ones that know which Stack they serve.
 *
 * ## What this module does NOT filter
 *
 * `GET /aks/v1/export` and the rendered pages stay wide, deliberately (D3): the export is the
 * archival contract — a bundle that silently omitted rows would not be a copy of the Stack — and a
 * page is a synthesis of everything the documents said, which a quarantined edge does not un-say.
 * Both carry the contradiction's own record instead, through the contradiction surfaces that list
 * it.
 */
import { sql } from "drizzle-orm";

import type { AffectedRowKind } from "../contradiction/affected-rows.js";

/**
 * The table qualifier one read path uses for `ontology_relationships`.
 *
 * Only the recursive walk aliases the table, and only as `r`. A narrowed union rather than a free
 * string because the value is spliced into a statement with `sql.raw`: a caller cannot hand this
 * function arbitrary text, so the fragment has no injection surface to guard.
 */
export type QuarantineAlias = "r";

/**
 * The conjunction that hides a held row.
 *
 * Empty for the caller in the only sense that matters: it narrows nothing when no block is open, so
 * a Stack with no judgement answers exactly what it answered before this predicate existed.
 *
 * @param stackId - The Stack being served; the tenant must already be bound to it.
 * @param kind - Which table the row lives in: `ontology_entities` or `ontology_relationships`.
 * @param alias - The walk's own qualifier, when the statement joins the relationship table as `r`.
 * @returns The `and not exists (...)` fragment to splice into the statement's `where`.
 */
export function quarantineClause(
  stackId: string,
  kind: AffectedRowKind,
  alias?: QuarantineAlias,
): ReturnType<typeof sql> {
  const rowId = sql.raw(alias === undefined ? "id" : `${alias}.id`);
  return sql`
    and not exists (
      select 1
      from kg_contradiction_affected_rows held_row
      where held_row.stack_id = ${stackId}
        and held_row.row_kind = ${kind}
        and held_row.row_id = ${rowId}
        and exists (
          select 1
          from kg_contradiction_blocks held_block
          where held_block.stack_id = held_row.stack_id
            and held_block.finding_id = held_row.finding_id
            and held_block.status <> 'justified'
        )
    )
  `;
}
