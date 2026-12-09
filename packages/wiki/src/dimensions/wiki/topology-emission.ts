/**
 * @file The ROW SIDE of wiki topology emission: the port the resolver calls before it writes a
 * page, implemented against the shared event store and the page batch's own transaction.
 *
 * ## Where this sits, and why it is not the trust type
 *
 * `page-apply.ts` declares {@link PageTopologyEmitter} structurally, so the resolver can emit
 * without learning what a database is. THIS module is the implementation, built where the Stack
 * and the handle are already known (`resolvePageSeams`) and never imported by the trust path or
 * by the resolver. The split is the same one `PageSink`/`createPageWriteSink` uses, for the same
 * reason: a resolver that named a pool would be a trust-path module that cannot run without one.
 *
 * ## Why the facts ride the AMBIENT transaction, and never one of their own
 *
 * The ambient handle exists exactly during a page batch (`activePageBatchTransaction`). The
 * emitter joins it -- it does not open, close or re-enter a transaction -- because a fact about a
 * page has to commit or roll back WITH that page (binding rule 5). A failure while appending
 * therefore fails a compile that used to succeed, and that is the honest cost of shadows living
 * in the same transaction rather than being discovered later: a log that cannot be written is a
 * compile that must not claim to have written its topology.
 *
 * An append reached with NO ambient transaction throws instead of opening one. There is no
 * correct answer for that shape: opening a transaction here would commit the fact while the page
 * it describes was still pending, or was never written at all.
 *
 * ## Why the version fold is loaded ONCE per emission scope, and never per page
 *
 * `loadWikiStreamVersions` is one pass over the Stack's whole wiki log. An emitter that folded
 * per page would turn every compile that rewrites N pages into N full log scans, and no
 * functional assertion would notice -- every version would still be correct. So the fold is
 * loaded lazily, at most once, and the SAME mutable map is passed to every append: T3's contract
 * says the cursor advances as a batch is built, which is what makes a second append of the same
 * stream continue instead of re-stating version 1 for a row this transaction already wrote and the
 * store's own read cannot see. The loader is injectable so a test can count the folds.
 *
 * ## Why a declaration is suppressed when the node's stream already holds history
 *
 * `ConceptDeclared` states that a concept came into existence, so a page that already has a node
 * stream must not state it again: repeating it every compile would be the per-run heartbeat this
 * feature forbids, and it would put a fact in the log that is not true. The caller's `created`
 * flag is the run's own declaration of what it created, and the compile folds its seed slugs into
 * that set for inbound resolution (`finalizeWiki`, `index.ts`) even when the seed page already
 * existed -- so the flag alone cannot be trusted to mean "did not exist before". The fold this
 * emitter already holds answers it exactly: absence of the node stream is what "never declared"
 * looks like. This is why the suppression lives here and not in the resolver: the answer belongs
 * to the log, and the resolver has no log.
 *
 * ## Why `ConceptMerged` is stated from the ORPHAN pass, and what its repeat rule is
 *
 * The compile already decides that one page's identity was superseded by another's
 * (`supersededPageSlugs`), and the same decision names what to do about it: the alias page is
 * ORPHANED, never deleted (D3). So the merger states its fact where that write is APPLIED, and the
 * fact's subject is the ALIAS page's node stream (T3 documents that choice; this module inherits it
 * and does not re-open it). No second merge decision is computed here: the alias→canonical map is
 * handed in exactly as the compile decided it.
 *
 * THE REPEAT RULE IS THE WRITE GATE, and it is a fact about the compile rather than a suppression:
 * a merge is stated exactly when this run actually orphans the alias page. `orphanPage` refuses a
 * page that is ALREADY orphaned, so a later run over the same merge produces no write and states
 * nothing -- and because the fact and the write share one transaction, "the log already holds it"
 * and "the page is already orphaned" cannot disagree: there is no state in which one is true and
 * the other is not. Conversely, a merge that genuinely happens AGAIN (the alias page came back and
 * was superseded a second time) states the same fact at a new version, which is a new statement of
 * a new occurrence and not a duplicate. No count, no fold check and no memory of a previous run is
 * involved, and none is invented: the code knows whether it orphaned the page, and that is what it
 * states.
 *
 * ## What is deliberately NOT emitted here
 *
 * `ConceptDeprecated` and `SourceAttached`, the two DECLARED-not-PRODUCED S4 entries: the wiki
 * compile has no deprecation action to observe, and source attribution is provenance rather than
 * topology (see T8's record in the feature document). This port carries page links, a declaration,
 * a merge and a genesis backfill, and nothing else.
 *
 * ## GENESIS: the ONE legitimate read of the read model, and why it is necessary
 *
 * Everything else this file states is bounded by the pages a run REWROTE, so a page nothing rewrote
 * states nothing and a Stack that has just started emitting holds a log that describes only part of
 * its topology (the limitation T7 measured and the feature document records as L10). Genesis closes
 * that gap: given the resolver's whole index it states, ONCE, the `ConceptDeclared` of every page
 * whose NODE STREAM HAS NO HISTORY and the `LinkEstablished` of every link that page's CURRENT body
 * resolves to.
 *
 * THAT READ IS NECESSARY AND IT IS THE ONLY ONE. A backfill of facts that were never observed can
 * only come from the state they are a backfill OF, and that state is the page tables -- there is no
 * other source, and inventing one (a marker, a snapshot table) would be a second read model. So the
 * links arrive here already resolved by the resolver (which owns that rule, S6) and this file reads
 * ONLY the log to decide which pages have been stated. No second genesis-shaped read exists
 * anywhere in this feature: after genesis every page has node history, so the only facts that can
 * follow are DELTAS observed by a run, and a replay is therefore a function of the LOG and of
 * nothing else. Determinism AFTER genesis depends only on the log; determinism OF genesis depends on
 * the read model, which is exactly why every fact it states is flagged.
 *
 * Each genesis fact carries `metadata.genesis = true` (see `topology-events.ts`'s `metadataOf`), so a
 * probe can always tell a fact BACKFILLED from the tables from a fact OBSERVED in a run. Without
 * that flag the two would be indistinguishable in the log, and "which facts did we ever actually
 * see happen" would stop being answerable.
 *
 * THE FLAG IS DECIDED PER PAGE, AND THAT IS WHAT KEEPS IT HONEST. The resolver's index is built
 * AFTER the run wrote its pages, so a page this run CREATED is in the genesis population: genesis
 * must still cover it (its initial links are nowhere else in the log), but nothing about that page
 * was read out of an older table state — this run wrote its body, in the transaction these facts
 * join. So genesis states a created page's facts WITHOUT the flag (as the run's own observations)
 * and everything else WITH it. A flag that were true for observed facts could not answer "was this
 * fact seen, or reconstructed", which is the whole reason condition (b) exists. The two populations
 * leave as two appends in the SAME scope; the fallback rule is unchanged, so a created page is still
 * declared exactly once per run — by genesis, never twice.
 *
 * ## Why genesis is idempotent at the STREAM level, and why a race is never absorbed
 *
 * A second genesis pass emits NOTHING, and the reason is a fact about the LOG: `cursor` (the fold's
 * next-version map, seeded from the per-stream MAX) already holds this node's stream, which is true
 * exactly when the node has been declared -- by an earlier genesis, or by an observing run. No count
 * of rows, no "already backfilled" marker and no state outside the log is involved, which is also
 * why a page that appears LATER is still picked up by the next pass instead of being silently
 * skipped by a marker whose invalidation nobody wrote.
 *
 * A `23505`/`ConcurrencyError` from the append is NOT caught here and NOT read as "already stated".
 * A conflict means two writers raced on one stream, and the loser's fold could not see the winner's
 * uncommitted row; swallowing that would turn a real race into a silent no-op and would hide a log
 * that disagrees with the topology. So the error SURFACES to the caller, and the transaction it rode
 * fails whole. There is no `try`/`catch` around the append in this file, deliberately.
 *
 * ## Condition (c): the selection is ONE query, and its bound is REPORTED rather than hidden
 *
 * "Which pages have no node stream history" is answered from the SAME fold this scope loads for the
 * version cursor -- one `readFrom` over this Stack's `wiki` log, loaded at most once per emission
 * scope and never once per page. Genesis therefore issues NO extra statement of its own: a run with
 * a port folds the log once (the same fold T7 needs) and asks it a second question. The rejected
 * alternative is a per-page `readStream`, which is one statement per page (N+1) and which the
 * `folds the log once` case in `test/resolver-emission.test.ts` already pins on the sibling path.
 *
 * THE BOUND IS NOT SUBLINEAR, and it is reported as a number rather than smoothed: the fold returns
 * every `wiki` event this Stack holds, so its cost grows with the LOG (and its rows fetched are the
 * log's rows, not zero), while a set-difference semi-join against `graph_events` would return ZERO
 * rows in the steady state but cost an index probe per candidate page. Both are linear in something;
 * neither is O(log). A per-Stack "genesis done" marker WOULD be O(1) and is deliberately NOT
 * shipped: a marker cannot be invalidated for a page that appears later (an OKF import that emitted
 * nothing, F4), so it would silently defeat the recovery genesis exists to provide. That trade is
 * the Manager's decision, not this module's, and the measured numbers are in the feature document.
 */
import type { DatabaseHandle } from "@repo/foundation";
import {
  createEventStore,
  type EventStore,
} from "@repo/foundation/graph-events";

import type {
  PageTopologyEmitter,
  PageTopologyGenesis,
  PageTopologyMerge,
  PageTopologyPageFacts,
} from "../../trust/page-apply.js";
import { activePageBatchTransaction } from "./page-batch-transaction.js";
import { wikiNodeStreamKey } from "./page-topology-identity.js";
import {
  appendWikiTopology,
  loadWikiStreamVersions,
  wikiTopologyFact,
  type WikiTopologyFact,
  type WikiTopologyInput,
} from "./topology-events.js";

/**
 * What the emitter may be configured with.
 *
 * Only one thing so far, and it is not a preference: the fold loader is injected so a test can
 * prove the log is folded ONCE for a run touching several pages. A per-page fold would be a full
 * log scan per page and would stay invisible to every assertion about the rows themselves.
 */
export interface PageTopologyEmissionOptions {
  /** The fold loader; defaults to {@link loadWikiStreamVersions}. */
  readonly loadVersions?: (store: EventStore, stackId: string) => Promise<ReadonlyMap<string, number>>;
}

/**
 * A Stack's wiki log, folded once, plus the cursor an append of this scope writes through.
 *
 * ONE MAP, TWO QUESTIONS, and that is not a convenience: the cursor is seeded from the fold, so its
 * PRESENCE answers "this stream was ever written" (by a committed fact) and its VALUE answers "what
 * version must the next fact take". A stream this scope appends to acquires the key too, which is
 * exactly what makes a second question -- "has this node been stated, committed or pending?" --
 * answerable inside the SAME transaction. Genesis needs that second question to hold for a node it
 * declared a moment ago, and the deltas of the same run need it to keep from re-declaring what
 * genesis just declared.
 */
interface FoldedLog {
  /**
   * The version EACH stream must take next, which is what T3's append consumes.
   *
   * `loadWikiStreamVersions` folds a MAX over `stream_version`, while `appendWikiTopology`'s
   * cursor semantics are "the version to write": its first fact on a stream takes
   * `cursor.get(key) ?? 1` and then advances the entry past it. Seeding the cursor with the MAX
   * therefore states a version the stream ALREADY holds, and the store refuses it as a gap —
   * measured, not assumed: without this `+ 1` a second compile that withdraws a link already in
   * the log dies with `EventAppendError: stream ... is at version 1 where the next event must be
   * version 2`. A stream is never present at zero, so `has` is the "ever stated" test.
   */
  readonly cursor: Map<string, number>;
}

/**
 * Fold one Stack's wiki log into the cursor this emission scope writes through.
 *
 * @param load - The fold loader, the real one or a caller's measured wrapper.
 * @param store - The event store.
 * @param stackId - The Stack whose log is folded.
 * @returns The cursor, seeded one past the highest version each stream holds.
 */
async function foldOf(
  load: (store: EventStore, stackId: string) => Promise<ReadonlyMap<string, number>>,
  store: EventStore,
  stackId: string,
): Promise<FoldedLog> {
  const highest = await load(store, stackId);
  return { cursor: new Map([...highest].map(([key, version]) => [key, version + 1])) };
}

/**
 * Whether this node's stream has been stated in this scope — committed, or pending in this
 * transaction.
 *
 * @param folded - The scope's fold.
 * @param slug - The page's slug.
 * @returns True when a declaration for this node is already in the log or in flight.
 */
function alreadyStated(folded: FoldedLog, slug: string): boolean {
  return folded.cursor.has(wikiNodeStreamKey(slug));
}

/**
 * Build the emitter one Stack-mode run appends its wiki topology through.
 *
 * ONE instance is one emission scope: the fold is loaded at most once for it, the version cursor
 * is shared by every append it makes, and the instant stamped on its facts is fixed the first
 * time it emits -- so every fact of one run shares one `occurred_at`, and no replay depends on a
 * per-fact clock.
 *
 * @param db - The run's database handle, used for the store's reads and for nothing else.
 * @param stackId - The tenant this run's log belongs to.
 * @param options - The injectable fold loader; omitted, the log is folded by the real one.
 * @returns The port the resolver's write sink calls before storing each page.
 */
export function createPageTopologyEmitter(
  db: DatabaseHandle,
  stackId: string,
  options: PageTopologyEmissionOptions = {},
): PageTopologyEmitter {
  const store = createEventStore(db);
  const load = options.loadVersions ?? loadWikiStreamVersions;
  // The emission scope's fold. Loaded at most once, whatever it cost: `cursor` is `Map` and not
  // `ReadonlyMap` because T3's append ADVANCES it, and every append of this scope shares it.
  let fold: Promise<FoldedLog> | undefined;
  const scope: EmissionScope = { store, versions: () => (fold ??= foldOf(load, store, stackId)) };
  return Object.assign(
    async (request: PageTopologyPageFacts) => await emitPageFacts(scope, request),
    {
      merge: async (request: PageTopologyMergeRequest) => await emitMergedFact(scope, request),
      genesis: async (request: PageTopologyGenesisRequest) => await emitGenesis(scope, request),
    },
  );
}

/**
 * The state ONE emission scope shares across every fact it appends.
 *
 * `occurredAt` is absent until the scope first emits, and is filled in place: that is what makes
 * every fact of one run carry one instant, and it is the only mutable field here.
 */
interface EmissionScope {
  /** The store, built once from the run's handle. */
  readonly store: EventStore;
  /** The fold, loaded at most once for the scope and shared by every append. */
  readonly versions: () => Promise<FoldedLog>;
  /** The scope's one instant, fixed the first time it emits. */
  occurredAt?: Date;
}

/** The merge a caller asks for, as T8's port carries it. */
type PageTopologyMergeRequest = Parameters<PageTopologyMerge>[0];

/** The index a genesis caller hands over, as this port carries it. */
type PageTopologyGenesisRequest = Parameters<PageTopologyGenesis>[0];

/**
 * Append one scope's facts inside the ambient page batch transaction.
 *
 * @param scope - The emission scope.
 * @param folded - The scope's fold, for the version cursor.
 * @param facts - The facts to state; an empty set writes nothing.
 * @param subject - The page the facts are about, for the refusal message.
 * @throws Error when no batch transaction is ambient, because the facts would commit alone.
 */
async function appendFacts(
  scope: EmissionScope,
  folded: FoldedLog,
  facts: readonly WikiTopologyFact[],
  subject: string,
  genesis = false,
): Promise<void> {
  if (facts.length === 0) return;
  const tx = activePageBatchTransaction();
  if (tx === undefined) {
    throw new Error(
      `wiki topology emission for ${subject} ran outside a page batch transaction — ` +
        "its facts would commit alone, before the page they describe",
    );
  }
  scope.occurredAt ??= new Date();
  await appendWikiTopology(scope.store, tx, {
    occurredAt: scope.occurredAt, jobId: null, genesis, streamVersions: folded.cursor, facts,
  });
}

/**
 * State the topology of every page this Stack's log has never stated.
 *
 * The selection is the fold this scope already holds -- no statement of its own, and never one per
 * page -- and it is asked a question about STREAM HISTORY, not about a count: a node whose stream the
 * fold (or this transaction) holds has been declared and is skipped. That is the whole of the
 * idempotency rule, and it is why a second pass states nothing.
 *
 * Ordering is per page, in the index order the caller supplied: the declaration first, then the links
 * that page's current body resolves to. Nothing is sorted, because the page order is the resolver's
 * and re-sorting it here would be a second answer to a question this module did not ask.
 *
 * @param scope - The emission scope.
 * @param request - The resolver's whole index, with the links each page currently resolves to.
 */
async function emitGenesis(
  scope: EmissionScope,
  request: PageTopologyGenesisRequest,
): Promise<void> {
  // An empty index has nothing to state, and the fold is a full log read: not even loading it.
  if (request.pages.length === 0) return;
  const folded = await scope.versions();
  const backfilled: WikiTopologyFact[] = [];
  const observed: WikiTopologyFact[] = [];
  for (const page of request.pages) {
    if (alreadyStated(folded, page.slug)) continue;
    // PROVENANCE IS DECIDED PER PAGE, never per append. Genesis COVERS a page this run created — its
    // initial links are nowhere else in the log — but it does not CLAIM it: the body was written by
    // this run inside the transaction these facts join, so what is stated about it is OBSERVED. Every
    // other page it covers is stated from tables a previous run wrote, and carries the flag.
    const facts = page.created ? observed : backfilled;
    facts.push(wikiTopologyFact({ type: "ConceptDeclared", slug: page.slug }));
    for (const to of page.links) {
      facts.push(wikiTopologyFact({ type: "LinkEstablished", from: page.slug, to }));
    }
  }
  // Two appends, ONE scope: the same fold, the same instant and the same ambient transaction, so the
  // versions continue across them and a run over a mixed Stack stays one atomic statement of it.
  await appendFacts(scope, folded, backfilled, "genesis (backfilled)", true);
  await appendFacts(scope, folded, observed, "genesis (observed)", false);
}

/**
 * State what one page's rewrite made true.
 *
 * A rewrite that changed nothing is not a topology event, so the log is not even folded for it.
 *
 * @param scope - The emission scope.
 * @param request - The page, and what its rewrite changed.
 */
async function emitPageFacts(scope: EmissionScope, request: PageTopologyPageFacts): Promise<void> {
  const nothingHappened =
    !request.created && request.established.length === 0 && request.withdrawn.length === 0;
  if (nothingHappened) return;
  const folded = await scope.versions();
  await appendFacts(scope, folded, factsOf(request, folded), `"${request.slug}"`);
}

/**
 * State that one page's identity was superseded by another's.
 *
 * No suppression is applied here, and none is invented: whether the merge happened again is the
 * caller's answer, and the caller's answer is the orphaning write it just applied.
 *
 * @param scope - The emission scope.
 * @param request - The alias page, and the page that absorbed it.
 */
async function emitMergedFact(
  scope: EmissionScope,
  request: PageTopologyMergeRequest,
): Promise<void> {
  const folded = await scope.versions();
  const fact = wikiTopologyFact({
    type: "ConceptMerged",
    aliasSlug: request.aliasSlug,
    canonicalSlug: request.canonicalSlug,
  });
  await appendFacts(scope, folded, [fact], `"${request.aliasSlug}"`);
}

/**
 * The facts one page's rewrite makes true, in the order they became true.
 *
 * Declaration first (the node exists before it links anywhere), then what the rewrite
 * established, then what it withdrew.
 *
 * @param request - The page, and what its rewrite changed.
 * @param folded - The scope's fold, asked whether this node has been stated at all.
 * @returns The unversioned facts; empty when nothing is left to state.
 */
function factsOf(
  request: PageTopologyPageFacts,
  folded: FoldedLog,
): WikiTopologyFact[] {
  const inputs: WikiTopologyInput[] = [];
  // The fold answers both "committed" and "stated a moment ago by this transaction's genesis",
  // which is what keeps a page genesis just declared from being declared AGAIN by its own rewrite.
  if (request.created && !alreadyStated(folded, request.slug)) {
    inputs.push({ type: "ConceptDeclared", slug: request.slug });
  }
  for (const to of request.established) {
    inputs.push({ type: "LinkEstablished", from: request.slug, to });
  }
  for (const to of request.withdrawn) {
    inputs.push({ type: "LinkWithdrawn", from: request.slug, to });
  }
  return inputs.map(wikiTopologyFact);
}
