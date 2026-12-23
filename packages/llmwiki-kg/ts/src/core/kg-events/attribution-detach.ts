/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/attribution-detach.ts
 * @description A document leaving a Stack, as the FACT it is: close the attributions it supported,
 * keep the rows, state one `DocumentDetached` for each (S21, S21a, S21b), and mark the document row
 * while stating the one `DocumentForgotten` that mark is (S23).
 *
 * ## Why the DOCUMENT's own mark lives here too
 *
 * The same writer that closes the attributions is the one that closes the document, and S23's
 * condition is that the mark and its fact are inseparable: `markDocumentsForgotten` is that pair, it
 * is the only place either is written, and a caller cannot mark a document without stating it. The
 * two grains are deliberately separate events — `DocumentDetached` per attribution, `DocumentForgotten`
 * per document — because a document can leave with no attribution to close, and an attribution can be
 * closed while the document stays (the half-call below).
 *
 * ## Why this is a statement and an event and not a cascade
 *
 * The `stack_documents` delete used to reach `entity_source_documents` and
 * `relationship_source_documents` through `on delete cascade`. A cascade erases rows inside the
 * parent's own `DELETE`: no fact states the change, so no replay can rebuild it, and the graph half
 * of the same ruling already stopped doing it that way (`core/source-forget.ts` marks `retired_at`
 * instead of deleting). This module is the attribution half: `detached_at` is the mark, the row and
 * its `contributed_at` stay, and each closed row gets the event that says so.
 *
 * ## Why the closure runs BEFORE the delete, and why the order still is not load-bearing
 *
 * The only ordering that matters is the one the ruling names: the facts are stated before the
 * document row goes, so nothing the cascade used to decide is left to statement order. Both
 * statements here run on the CALLER's transaction, so they commit or roll back with the delete —
 * the schema's `on delete restrict` is what makes the delete impossible while any attribution still
 * points at the document, which is the same rule seen from the refusal side (S21b).
 *
 * ## Why the rows are read back from the UPDATE and not selected first
 *
 * The statement that closes a row is the only place that knows WHICH rows it closed, so the event
 * list cannot drift from the closure: an already closed row (`detached_at is not null`) is not
 * re-closed and therefore not re-stated, which is what makes a repeated forget a no-op in the log as
 * well as in the tables. A separate `select` would answer about a different moment.
 *
 * ## What this module is NOT
 *
 * It is not an erasure (S21c, S21d): no statement here deletes anything. It is not a retirement
 * either — a node or an edge supported by other sources stays open, because the document left and
 * the subject did not. Closing the SUBJECT is `core/source-forget.ts`'s predicate, and the two facts
 * are deliberately separate.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { bindCallerStack } from "../stack_resolver.js";
import { createKgEmitter } from "./emitter.js";
import { projectStack } from "./live-projection.js";
import type { DocumentDetachedPayload } from "./vocabulary.js";

/** One closed node attribution, read back from the statement that closed it. */
type ClosedNodeAttribution = {
  readonly identityKey: string;
  readonly documentId: string;
};

/** One closed edge attribution, resolved to identity keys rather than to uuids. */
type ClosedEdgeAttribution = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly documentId: string;
};

/**
 * Which document rows this closure is about: a whole SOURCE (every generation registered under one
 * `storage_path`) or exactly ONE row.
 *
 * Two forms because the two callers know different things: `forgetDocumentRows` forgets a source,
 * and the per-document delete routes name a row. Both must state the same three facts (the
 * detachments, the closed attribution and the marked document), so both go through this module
 * rather than through a statement of their own.
 */
export type DetachTarget =
  | { readonly source: string }
  | { readonly documentId: string };

/** What one detachment closed, per surface. Both numbers are observed, not derived from input. */
export interface DetachOutcome {
  /** Node attributions whose validity this call closed. */
  readonly entityAttributions: number;
  /** Edge attributions whose validity this call closed. */
  readonly edgeAttributions: number;
}

/**
 * Closes every OPEN attribution the source's documents supported in `stackId`, and states each one.
 *
 * "The source's documents" is matched the way the rest of the forget path matches a source: through
 * `stack_documents.storage_path`, which is where the compiler records the source identity. Both the
 * support row and its document are scoped by `stack_id`, so a sibling Stack holding the same
 * `storage_path` is untouched.
 *
 * A document with no attribution (nothing was extracted from it, or the row predates the
 * attribution tables) simply closes nothing: absence of attribution is UNKNOWN, never "owned by this
 * source", which is the rule the retirement predicates are built on and the one this module shares.
 *
 * @param tx - Transaction carrying the closure and the appends; the tenant is bound here.
 * @param stackId - Stack the source and its attribution belong to.
 * @param source - Source identity, matched against the document's `storage_path`.
 * @returns How many attributions of each kind this call closed.
 */
export async function detachDocumentAttributions(
  tx: DatabaseHandle,
  stackId: string,
  target: DetachTarget,
): Promise<DetachOutcome> {
  await bindCallerStack(tx, stackId, null);
  const nodes = await closeNodeAttributions(tx, stackId, target);
  const edges = await closeEdgeAttributions(tx, stackId, target);
  await stateDetachments(tx, stackId, [
    ...nodes.map(
      (row): DocumentDetachedPayload => ({
        eventType: "DocumentDetached",
        subject: { kind: "node", identityKey: row.identityKey },
        documentId: row.documentId,
      }),
    ),
    ...edges.map(
      (row): DocumentDetachedPayload => ({
        eventType: "DocumentDetached",
        subject: {
          kind: "edge",
          identity: {
            from: row.from,
            to: row.to,
            type: row.type,
            polarity: row.polarity,
            modality: row.modality,
          },
        },
        documentId: row.documentId,
      }),
    ),
  ]);
  // ONE projector call, at the end of the command that stated the closures: `detached_at` is a column
  // of the projection and the fact above is what states it (S13). A caller that reached this function
  // directly gets the same rows a forget does, which is what makes the attribution half a command
  // rather than a step somebody else has to remember to finish.
  await projectStack(tx, stackId);
  return { entityAttributions: nodes.length, edgeAttributions: edges.length };
}

/**
 * Mark every document row a forget closes, and state the document-level fact each mark is (S23).
 *
 * THE MARK IS WRITTEN HERE AND NOWHERE ELSE, and `DocumentForgotten` is appended in the same
 * statement's transaction, because the Manager's condition for extending the vocabulary a second time
 * is that the mark and the fact are inseparable. A writer that marks a document without stating it is
 * the defect, and `shadow-diff-validity.test.ts` measures it going red. What this function does NOT own
 * is the other direction: the CLEARING of `forgotten_at` is REVIVAL — the UPDATE `registerDocumentRow`
 * performs on the row a source path addresses, and `routes/documents/upload.ts`, clear it when that
 * source comes back — and the log states that
 * fact one grain up, as the `DocumentAttached` a re-ingest emits for the subjects the document states
 * (which the fold reads as "this document is a source again"). One writer for the departure, a
 * separate statement and a separate fact for the return; neither is a mark without its fact.
 *
 * `returning id` is why the event list cannot drift from the mark: a row that is already forgotten is
 * not re-marked, so a repeated forget is a no-op in the log as well as in the tables. The event names
 * the DOCUMENT and not the attributions the same forget closes — those are `DocumentDetached`, at
 * their own grain, and one fact stated at each grain is what makes both rebuildable on their own.
 *
 * @param tx - Transaction carrying the mark and the append.
 * @param stackId - Stack the rows must belong to; scoping prevents a cross-stack mark.
 * @param target - Which rows this forget closes: a source's every generation, or one document row.
 */
export async function markDocumentsForgotten(
  tx: DatabaseHandle,
  stackId: string,
  target: DetachTarget,
): Promise<void> {
  const rows = await tx.execute<{ id: string }>(sql`
    update stack_documents document
    set forgotten_at = now()
    where document.stack_id = ${stackId}
      and ${documentsOf(target)}
      and document.forgotten_at is null
    returning document.id as id
  `);
  if (rows.length === 0) return;
  const emitter = createKgEmitter(tx, stackId);
  for (const row of rows) await emitter.emit({ eventType: "DocumentForgotten", documentId: row.id });
}

/**
 * The document rows a closure is about, as ONE fragment: the source's every generation, or one row.
 *
 * The alias is `document` in both closures, and `::uuid` is applied here so a caller cannot pass a
 * non-uuid string into an id comparison.
 *
 * @param target - The source identity, or the document row's id.
 * @returns The predicate, with its binding already in it.
 */
function documentsOf(target: DetachTarget): SQL {
  return "source" in target
    ? sql`document.storage_path = ${target.source}`
    : sql`document.id = ${target.documentId}::uuid`;
}

/**
 * The node half: close the open attributions of this source's documents, one row at a time.
 *
 * @param tx - Transaction carrying the closure.
 * @param stackId - Stack both the support row and its document must belong to.
 * @param source - Source identity, matched against `storage_path`.
 * @returns One record per row this statement closed.
 */
async function closeNodeAttributions(
  tx: DatabaseHandle,
  stackId: string,
  target: DetachTarget,
): Promise<readonly ClosedNodeAttribution[]> {
  // A SELECT, because the closure is now the FACT below and the projection is the writer (S13): the
  // `update` this replaces decided which rows were open and closed them in one statement, which is
  // the coupling the flip removes. The `detached_at is null` predicate is unchanged and keeps a
  // repeated forget a no-op.
  return await tx.execute<ClosedNodeAttribution>(sql`
    select entity.identity_key as "identityKey", support.document_id as "documentId"
    from entity_source_documents support
    join stack_documents document on document.id = support.document_id
    join ontology_entities entity on entity.id = support.entity_id
    where support.stack_id = ${stackId}
      and document.stack_id = ${stackId}
      and ${documentsOf(target)}
      and support.detached_at is null
  `);
}

/**
 * The edge half, joined to both endpoints for their IDENTITY KEYS.
 *
 * An edge stream is the full identity tuple (S3, S14) and a database-owned uuid cannot be rebuilt
 * from the log, so the event names the keys and never the ids — the same reason
 * `core/source-forget.ts` joins its retired rows.
 *
 * @param tx - Transaction carrying the closure.
 * @param stackId - Stack both the support row and its document must belong to.
 * @param source - Source identity, matched against `storage_path`.
 * @returns One record per row this statement closed.
 */
async function closeEdgeAttributions(
  tx: DatabaseHandle,
  stackId: string,
  target: DetachTarget,
): Promise<readonly ClosedEdgeAttribution[]> {
  // The same SELECT-not-UPDATE shape as the node half, for the same reason (S13).
  return await tx.execute<ClosedEdgeAttribution>(sql`
    select source_entity.identity_key as "from",
           target_entity.identity_key as "to",
           edge.type, edge.polarity, edge.modality,
           support.document_id as "documentId"
    from relationship_source_documents support
    join stack_documents document on document.id = support.document_id
    join ontology_relationships edge on edge.id = support.relationship_id
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where support.stack_id = ${stackId}
      and document.stack_id = ${stackId}
      and ${documentsOf(target)}
      and support.detached_at is null
  `);
}

/**
 * State the detachments this transaction just applied, on the SAME transaction.
 *
 * Nothing is emitted when nothing was closed, which keeps a repeated forget — or a source nothing
 * was extracted from — a no-op in the log as well as in the tables. One emitter per call, so the
 * version seed and the in-memory next-version map behave exactly as they do on the ingest path.
 *
 * @param tx - Transaction that carries both the closure and these appends.
 * @param stackId - Stack the events belong to.
 * @param payloads - One detachment per closed attribution.
 */
async function stateDetachments(
  tx: DatabaseHandle,
  stackId: string,
  payloads: readonly DocumentDetachedPayload[],
): Promise<void> {
  if (payloads.length === 0) return;
  const emitter = createKgEmitter(tx, stackId);
  for (const payload of payloads) await emitter.emit(payload);
}
