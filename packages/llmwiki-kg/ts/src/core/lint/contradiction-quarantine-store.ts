/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-store.ts
 * @description The write half of a quarantine: the rows a finding affects, and the BLOCK a grave
 * judgement opens and a resolver answers (S3, S4).
 *
 * ## Why a block is a row of its own, and not a column on the finding
 *
 * A finding says what the graph disagrees about. A BLOCK says that acting on that disagreement has
 * been suspended, by whom (nobody yet), until when, and how it ended — a lifecycle whose first
 * instant is not the finding's first sighting and whose end is not the finding's resolution. The
 * six verdicts a finding can be resolved with (`contradiction-store.ts`) are decisions about the
 * CLAIM; a block's three states are decisions about the DOCUMENT or row set that was held back
 * because of it. Folding one into the other would make "this claim is disputed" and "this write is
 * still waiting for an answer" the same word, and the first reader that wanted only one of them
 * would have to unpick it.
 *
 * The block references the finding by its own identity, so a block cannot outlive what it holds:
 * `on delete cascade` on `(stack_id, finding_id)` means a removed finding takes its block with it,
 * and the Stack takes both.
 *
 * ## Why the TOKEN lives on the block, and not on the finding
 *
 * The token is the handle a human submits to answer a block ("justify `res_…`"), exactly as the
 * wiki's hold does. A finding already has an identity of its own (`kgf:` + a content hash) and that
 * identity is DERIVED — it changes when the finding's content does, which is precisely what a
 * handle for an open decision cannot do. A block's token is MINTED once, stored, and never moved,
 * so a decision recorded tomorrow still names the block a caller was refused by today.
 *
 * The mint follows the repository's resolution-token convention: the `res_` prefix
 * (`packages/wiki/src/services/resolution/pending-store.ts` mints `res_` + a ULID), and a
 * `randomUUID()`-derived suffix rather than a ULID, because the wiki's generator is unreachable from
 * this package — `kg → wiki` imports are forbidden by the dimension boundary gate — and
 * `@repo/foundation` ships no id mint. The token is OPAQUE: nothing parses it, nothing joins it into
 * a path, and its only two requirements are uniqueness (the primary key enforces it) and stability
 * (the row is inserted once and never re-minted).
 *
 * ## Why the AFFECTED ROWS are a table and not an array
 *
 * The quarantine question is asked per ROW — "is this entity, or this relationship, held?" — by
 * every retrieval surface that serves the graph, and a `jsonb` array on the finding cannot be
 * indexed for that question without a GIN index over elements nobody can join to. A join table with
 * `(stack_id, row_kind, row_id)` as its secondary index answers it as one index probe, and it is
 * many-to-many in the direction that matters: two candidates that name one row are two rows here,
 * one per finding, so answering one block never silently unblocks the other.
 *
 * ## What this module does NOT do yet
 *
 * Nothing is enforced. No route refuses, no 409 is raised, no retrieval filters, and the tier
 * vocabulary is untouched: recording and resolving land BEFORE anything blocks (S5), because a block
 * that cannot be recorded is a block nobody can answer, and a refusal nobody can answer is a
 * deadlock. The listing and the answer surfaces are the next unit's, and they belong in this file
 * beside the write.
 *
 * ## Tenancy
 *
 * Both tables carry the forced `tenant_isolation` policy every tenant relation carries, and the
 * predicate compares against the `app.stack_id` GUC **including for the table owner**. The binding
 * is not re-implemented here: {@link persistContradictionFindings} binds it once per call through
 * `bindTenant` (`core/stack_resolver.ts`), which is why the functions below take a transaction and
 * document that the binding has already happened.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import type { AffectedRowInput, AffectedRowKind } from "../contradiction/affected-rows.js";

/** The closed vocabulary the `status` column holds: a block is answered, never re-opened here. */
const BLOCK_STATUSES = ["open", "justified", "rejected"] as const;

/** The one status this module writes: every block starts unanswered. */
const OPEN_STATUS: (typeof BLOCK_STATUSES)[number] = "open";

/** The prefix every block token carries, mirroring the repository's `res_` resolution tokens. */
const TOKEN_PREFIX = "res_";

/** The closed vocabulary the `row_kind` column holds, in the order a reader should expect it. */
const ROW_KINDS: readonly AffectedRowKind[] = ["entity", "relationship"];

/**
 * Narrow one row kind onto the closed vocabulary before it reaches the database.
 *
 * The table carries no check constraint — its siblings carry none either, and a constraint over
 * live rows is a migration failure waiting for the first unexpected value — so this is where a
 * projection that named a third table would be refused instead of stored as prose.
 *
 * @param kind - The kind a projection asked for.
 * @returns The kind, narrowed.
 * @throws {Error} When the value is not one the table may hold.
 */
function storedKind(kind: AffectedRowKind): AffectedRowKind {
  if (!ROW_KINDS.includes(kind)) {
    throw new Error(`kg_contradiction_affected_rows.row_kind cannot hold "${String(kind)}"`);
  }
  return kind;
}

/**
 * Mint the handle a block is answered by.
 *
 * @returns `res_` and a dash-free UUID, unique per call and never re-derived.
 */
function mintToken(): string {
  return `${TOKEN_PREFIX}${randomUUID().replace(/-/g, "")}`;
}

/**
 * Record which rows one finding affects, idempotently.
 *
 * `on conflict do nothing` because the primary key already states the fact: a re-assessment of the
 * same pair names the same rows, and a second row for one `(finding, kind, row)` would be a
 * duplicate nobody could tell from a genuine second sighting.
 *
 * @param tx - The caller's transaction, with this Stack's tenant ALREADY bound.
 * @param stackId - The Stack both the finding and the rows belong to.
 * @param findingId - The `kgf:` id of the finding the rows are affected by.
 * @param rows - The rows the judged candidate named; an empty list writes nothing.
 * @returns How many rows this call wrote.
 */
export async function persistAffectedRows(
  tx: Database,
  stackId: string,
  findingId: string,
  rows: readonly AffectedRowInput[],
): Promise<number> {
  let written = 0;
  for (const row of rows) {
    const inserted = await tx.execute<{ row_id: string }>(sql`
      insert into kg_contradiction_affected_rows (stack_id, finding_id, row_kind, row_id)
      values (${stackId}, ${findingId}, ${storedKind(row.kind)}, ${row.rowId})
      on conflict (stack_id, finding_id, row_kind, row_id) do nothing
      returning row_id
    `);
    written += inserted.length;
  }
  return written;
}

/**
 * Open the block a grave judgement is answered through, once.
 *
 * A finding that is re-assessed keeps the block it already has, because the block records a HUMAN's
 * pending decision and not the latest judgement: `on conflict (stack_id, finding_id) do nothing`
 * leaves an answered block answered, and a second compile cannot undo a justification by observing
 * the same contradiction again.
 *
 * @param tx - The caller's transaction, with this Stack's tenant ALREADY bound.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id of the finding this block holds.
 * @returns The token when this call opened the block, `undefined` when one already existed.
 */
export async function recordContradictionBlock(
  tx: Database,
  stackId: string,
  findingId: string,
): Promise<string | undefined> {
  const inserted = await tx.execute<{ block_id: string }>(sql`
    insert into kg_contradiction_blocks (stack_id, block_id, finding_id, status)
    values (${stackId}, ${mintToken()}, ${findingId}, ${OPEN_STATUS})
    on conflict (stack_id, finding_id) do nothing
    returning block_id
  `);
  return inserted[0]?.block_id;
}
