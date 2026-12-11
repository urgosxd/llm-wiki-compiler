/**
 * @file packages/llmwiki-kg/ts/src/core/graph-support.ts
 * @description The TYPES the consolidation pass carries about attribution — and, until the flip, the
 * two statements that wrote `entity_source_documents` / `relationship_source_documents`.
 *
 * ## What left this file, and why it is not a deprecation
 *
 * `recordContribution` and `recordRelationshipSupport` were the last two statements in the tree that
 * wrote one of the four graph tables outside the projector, and (c) DELETED them rather than leaving
 * them reachable: the attribution rows are stated by `DocumentAttached` events and materialised by
 * `kg-events/live-projection.ts`, which is the one writer of all four tables (S13). Keeping a
 * second statement beside the projection — even one "no production caller reaches" — is the shape
 * this feature has refused at every step: two writers is silent corruption (S8), and a writer that
 * only a test could reach is a writer nobody would notice the day it was reached again.
 *
 * The three-way question those statements used to answer — was this document a NEW contribution, a
 * REVIVAL of a closed one, or a REPLAY that decided nothing? — is unchanged, and it is now asked of
 * the PROJECTION: `core/document-consolidation.ts`'s `contributionOf` reads the fold's
 * `documents` / `detached` sets, and `kg-events/merges.ts` states the answer as R3's gate. The type
 * stays here because the question does, and because the command layer reports it.
 *
 * ## Why the attribution rows are still the pass's business at all
 *
 * The pass does not write them any more; it STATES them. `consolidateEntityRows` emits
 * `DocumentAttached` for a document that is a source of the subject, and the projection writes the
 * row from the fold. The document id therefore still travels with the pass — in the same map that
 * carries the two counts it reports — and {@link SupportBearingNames} is that map's type. Nothing
 * below opens a transaction or names a table.
 */

/**
 * A folded entity name→row-id map, carrying the document its writer recorded the rows for.
 *
 * `documentId` is optional because a write path that holds no document passes a plain map.
 */
export type SupportBearingNames = ReadonlyMap<string, string> & {
  /** The `stack_documents` row this pass is writing for, or `undefined` when it has none. */
  readonly documentId?: string;
};

/**
 * What `consolidateEntityRows` returns: the name→id map plus the two counts the pass reports.
 *
 * `rejectedRows` is the class the run's own verdicts reported; `disagreements` is the SELECT's
 * stored class times this run's input verdicts (see this file's header history in the feature
 * document), which is why it survives a pass that writes nothing.
 */
export type EntityWriteMap = Map<string, string> & {
  /** Distinct entity rows this pass left `rejected`. */
  readonly rejectedRows: number;
  /** Stored acceptances this pass's verdicts refused without being able to change them. */
  readonly disagreements?: number;
  /** The document every row of this pass was attributed to, when the caller held one. */
  readonly documentId?: string;
};

/**
 * What one contribution turned out to be, which is the question R3's gate is asked.
 *
 * The three arms are the three outcomes the projection's own state can be in, and they are NOT
 * interchangeable:
 *
 * - `new` — the document had never stated this subject. This is the only arm that is a new
 *   contribution, and the only one R3's `+0.05` may run on.
 * - `revived` — the document is a source again after its attribution was CLOSED (`detached_at`,
 *   S21a). The contribution is the SAME one coming back, not a second one (S24a): a
 *   forget/re-ingest cycle can repeat forever and the document still agrees once, which is what
 *   `confidence` has to mean if it means anything.
 * - `replayed` — the document is already an OPEN source: a retried compile decides nothing, and the
 *   write path must not bump for it.
 *
 * The fold asks the same question of `KgNodeState.contributors`, which never loses a member: a
 * revived attribution is a member it already holds, so R3 does not run. Before S24a the write path
 * answered the third case only and treated a revival as `new`, which is the divergence
 * `document-forget-boundary.test.ts` pinned at `declared=0.7 table=0.75 fold=0.7`.
 */
export type ContributionOutcome = "new" | "revived" | "replayed";
