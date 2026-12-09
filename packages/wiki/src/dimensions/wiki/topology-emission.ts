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
 * a merge and a reconciliation backstop, and nothing else.
 *
 * ## RECONCILIATION: the second permitted read of the read model, and a BACKSTOP only
 *
 * Everything else this file states is bounded by the pages a run REWROTE, so a page nothing rewrote
 * states nothing about itself and a Stack that has just started emitting holds a log that describes
 * only part of its topology (the limitation T7 measured and the feature document records as L10).
 * Generation writes a page body BEFORE the resolver reads it, so a link generation typed into — or
 * dropped from — a page that already has history is never a delta of that resolver pass either.
 *
 * {@link emitReconcile} closes both: given the resolver's whole index it compares the edges the log
 * CURRENTLY holds against the edges the index's baseline bodies resolve to, and states the
 * difference. Nodes are unchanged from genesis: a `ConceptDeclared` only for a page whose node stream
 * has no history. Edges are the new part, and they include a page that VANISHED from the index — its
 * outgoing edges are withdrawn here, because a deleted page states no event of its own
 * (`ConceptDeprecated` has no producer, F5) and reconciliation is the only thing that can close them.
 *
 * THAT READ IS NECESSARY AND IT IS THE SECOND ONE THIS FEATURE PERMITS. A statement about edges that
 * were never observed can only come from the state it is a statement of, and that state is the page
 * tables — there is no other source, and inventing one (a marker, a snapshot table) would be a third
 * read model. The links arrive here already resolved by the resolver (which owns that rule, S6) and
 * this file reads ONLY the log to decide what the log already says.
 *
 * THE MANAGER'S RULING, recorded here because it governs what this capability may ever become: this
 * is a REPAIR NET, NOT THE FIX. Reconciliation reads the current page state, so if it were the
 * mechanism that kept the log true the feature would invert — after the flip the read model would be
 * the source of truth and the log a derived transcript needing repair on every run, which is the
 * opposite of the objective (S1), and no diff would reveal it because the diff compares exactly
 * those two sides. It is therefore ALLOWED as a backstop and FORBIDDEN as the mechanism of record,
 * and the source defect is T11: the resolver's delta must reconcile the whole page against the edges
 * the log already states for it, so the stage that owns the gate's verdict states the fact at the
 * source. **Every future read of the read model inside this feature is a reportable event** — reported
 * before it ships, never introduced as an implementation detail.
 *
 * Each backfilled fact carries `metadata.genesis = true` (see `topology-events.ts`'s `metadataOf`), so
 * a probe can always tell a fact BACKFILLED from the tables from a fact OBSERVED in a run. Without
 * that flag the two would be indistinguishable in the log, and "which facts did we ever actually
 * see happen" would stop being answerable. The flag name is T9's and is kept: it names the
 * provenance, not the capability.
 *
 * THE FLAG IS DECIDED PER PAGE, AND THAT IS WHAT KEEPS IT HONEST. The resolver's index is built
 * AFTER the run wrote its pages, so a page this run CREATED is in the reconcile population: it must
 * still be covered (its initial links are nowhere else in the log), but nothing about that page was
 * read out of an older table state — this run wrote its body, in the transaction these facts join. So
 * a created page's facts leave WITHOUT the flag (they are the run's own observations) and every other
 * page's WITH it (its content really was read out of the tables a previous run wrote). The two
 * populations leave as two appends in the SAME scope; the suppression rule is unchanged, so a created
 * page is still declared exactly once per run.
 *
 * WHAT "UNSTATED" MEANS HERE, AND WHY IT IS NOT NARROWED TO "NO STREAM HISTORY": the establish rule
 * is "the log does not CURRENTLY hold this edge", never "this edge has no stream history". A narrower
 * rule would stay silent on a link generation RE-TYPED after a withdrawal — the log says gone while
 * the page links there — which is an F6-class hole of exactly the kind this pass exists to close, and
 * the Manager's ruling is that nothing in T10 is narrowed to buy silence. So re-establishment is
 * covered deliberately, at the cost of one repair fact in a synthetic Stack whose log and pages
 * disagree (see `test/resolver-emission.test.ts`, whose captured-not-stored sink produces exactly that
 * state).
 *
 * ## Why reconciliation is idempotent at the STREAM level, and why a race is never absorbed
 *
 * A run over a Stack already in sync emits ZERO facts, and the reason is a fact about the LOG: every
 * node the index holds is already declared (the fold's `cursor` has its node stream), and the set of
 * edges the index resolves and the set the log currently holds are the SAME set, so both differences
 * are empty. No count of rows, no "already reconciled" marker and no state outside the log is
 * involved, which is also why a page that appears LATER is still picked up by the next pass instead
 * of being silently skipped by a marker whose invalidation nobody wrote.
 *
 * A `23505`/`ConcurrencyError` from the append is NOT caught here and NOT read as "already stated".
 * A conflict means two writers raced on one stream, and the loser's fold could not see the winner's
 * uncommitted row; swallowing that would turn a real race into a silent no-op and would hide a log
 * that disagrees with the topology. So the error SURFACES to the caller, and the transaction it rode
 * fails whole. There is no `try`/`catch` around the append in this file, deliberately.
 *
 * ## Condition (c): the reconciliation is SET-BASED, and its cost is REPORTED rather than hidden
 *
 * The fold is the SAME `readFrom` this scope loads for its version cursor — one pass, loaded at most
 * once per emission scope and never once per page — and it now also carries each edge stream's
 * last-stated direction. Reconciliation is then two IN-MEMORY set differences against the resolver's
 * index: `index \\ log` establishes, `log \\ index` withdraws, and whatever remains is ONE append per
 * provenance population. There is no query per page and no query of its own: a run with a port issues
 * ONE log-reading statement for the whole reconciliation, whatever the index holds.
 *
 * THE BOUND IS LINEAR IN THE LOG PLUS THE PAGE SET, and it is reported as a number rather than
 * smoothed: the fold returns every `wiki` event this Stack holds (so it grows with the LOG), and the
 * two set differences scan every page of the index and its links (so they grow with the PAGE SET).
 * Neither is sublinear, and a per-Stack "already reconciled" marker is deliberately NOT shipped: a
 * marker cannot be invalidated for a page that appears later (an OKF import that emitted nothing,
 * F4), which would silently defeat the recovery this pass exists to provide. The measured numbers are
 * in the feature document, beside T9's genesis measurement, because T10 changed the per-run cost of
 * an emitting run and nobody should read the earlier figure as still current.
 */
import type { DatabaseHandle } from "@repo/foundation";
import {
  createEventStore,
  type EventStore,
} from "@repo/foundation/graph-events";

import type {
  PageTopologyEmitter,
  PageTopologyMerge,
  PageTopologyPageFacts,
  PageTopologyReconcile,
} from "../../trust/page-apply.js";
import { activePageBatchTransaction } from "./page-batch-transaction.js";
import { wikiEdgeStreamKey, wikiNodeStreamKey } from "./page-topology-identity.js";
import {
  appendWikiTopology,
  loadWikiStreamVersions,
  wikiTopologyFact,
  type WikiLogFold,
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
  readonly loadVersions?: (store: EventStore, stackId: string) => Promise<WikiLogFold>;
}

/**
 * A Stack's wiki log, folded once, plus the cursor an append of this scope writes through.
 *
 * ONE MAP, TWO QUESTIONS, and that is not a convenience: the cursor is seeded from the fold, so its
 * PRESENCE answers "this stream was ever written" (by a committed fact) and its VALUE answers "what
 * version must the next fact take". A stream this scope appends to acquires the key too, which is
 * exactly what makes a second question -- "has this node been stated, committed or pending?" --
 * answerable inside the SAME transaction. Reconciliation needs that second question to hold for a
 * node it declared a moment ago, and the deltas of the same run need it to keep from re-declaring what
 * reconciliation just declared.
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
  /**
   * Every edge the log holds a stream for, at the direction its newest fact stated.
   *
   * It rides the SAME fold as the cursor — one read, never two — and it is what makes
   * reconciliation a set difference instead of a query per page: the log's current edges are read
   * once and then compared in memory against the index.
   */
  readonly edges: WikiLogFold["edges"];
}

/**
 * Fold one Stack's wiki log into the cursor and edge state this emission scope works from.
 *
 * @param load - The fold loader, the real one or a caller's measured wrapper.
 * @param store - The event store.
 * @param stackId - The Stack whose log is folded.
 * @returns The cursor, seeded one past the highest version each stream holds, and the edge state.
 */
async function foldOf(
  load: (store: EventStore, stackId: string) => Promise<WikiLogFold>,
  store: EventStore,
  stackId: string,
): Promise<FoldedLog> {
  const fold = await load(store, stackId);
  return {
    cursor: new Map([...fold].map(([key, version]) => [key, version + 1])),
    edges: fold.edges,
  };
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
      reconcile: async (request: PageTopologyReconcileRequest) => await emitReconcile(scope, request),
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

/** The index a reconciliation caller hands over, as this port carries it. */
type PageTopologyReconcileRequest = Parameters<PageTopologyReconcile>[0];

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
 * Reconcile this Stack's log against the resolver's index, in ONE pass and TWO set differences.
 *
 * The log's side is the fold this scope already holds — no statement of its own, and never one per
 * page. The index's side is the caller's list of pages and the links each baseline body resolves to.
 * Reconciliation is then:
 *
 * - NODES, unchanged from T9: a `ConceptDeclared` only for a page whose node stream has no history.
 * - EDGES ESTABLISHED: `index \\ log`, i.e. every edge the index resolves that the log does not
 *   currently hold. Walking the index in order keeps a page's declaration ahead of its edges.
 * - EDGES WITHDRAWN: `log \\ index`, i.e. every edge the log currently holds that the index no
 *   longer resolves. That set includes a page that VANISHED from the index: nothing states an event
 *   for a deleted page (`ConceptDeprecated` has no producer, F5), so this is the only thing that can
 *   close its outgoing edges.
 *
 * Whatever remains is ONE append per provenance population, so a run over a Stack already in sync
 * writes NOTHING — and that is the whole idempotency rule. It is asked at the STREAM level (`has`
 * here means "this stream has been stated, committed or pending in this transaction"), never as a
 * count of rows.
 *
 * Ordering is the caller's index order, so nothing is re-sorted here: the page order is the
 * resolver's, and re-sorting it would be a second answer to a question this module did not ask. The
 * withdrawals follow, in the log's own order, because that is the only order that set has.
 *
 * @param scope - The emission scope.
 * @param request - The resolver's whole index, with the links each page currently resolves to.
 */
async function emitReconcile(
  scope: EmissionScope,
  request: PageTopologyReconcileRequest,
): Promise<void> {
  // An empty index has nothing to reconcile, and the fold is a full log read: not even loading it.
  if (request.pages.length === 0) return;
  const folded = await scope.versions();
  const wanted = edgesResolvedBy(request.pages);
  const { backfilled, observed } = reconcileFacts(request.pages, folded, wanted);
  // Two appends, ONE scope: the same fold, the same instant and the same ambient transaction, so the
  // versions continue across them and a run over a mixed Stack stays one atomic statement of it.
  await appendFacts(scope, folded, backfilled, "reconciliation (backfilled)", true);
  await appendFacts(scope, folded, observed, "reconciliation (observed)", false);
}

/**
 * The edge stream keys the resolver's index resolves: the `index` side of both set differences.
 *
 * @param pages - The index.
 * @returns Every edge the index currently states, by the identity module's stream key.
 */
function edgesResolvedBy(pages: PageTopologyReconcileRequest["pages"]): ReadonlySet<string> {
  const wanted = new Set<string>();
  for (const page of pages) {
    for (const to of page.links) wanted.add(wikiEdgeStreamKey(page.slug, to));
  }
  return wanted;
}

/**
 * What reconciliation has to state, split by the provenance population each fact belongs to.
 *
 * The two set differences, in one pass each: `index \\ log` per page (its declaration and every link
 * the log does not CURRENTLY hold) and `log \\ index` over the log's own edge state (every currently
 * held edge the index no longer resolves, including a vanished page's). A page the run CREATED feeds
 * the observed population — its body was written by this run — and every other page the backfilled
 * one, because its content was read out of tables a previous run wrote.
 *
 * @param pages - The index.
 * @param folded - The scope's fold, for stream history and the log's current edges.
 * @param wanted - The edges the index resolves.
 * @returns The facts of each population, in the order they must be registered.
 */
function reconcileFacts(
  pages: PageTopologyReconcileRequest["pages"],
  folded: FoldedLog,
  wanted: ReadonlySet<string>,
): { readonly backfilled: WikiTopologyFact[]; readonly observed: WikiTopologyFact[] } {
  const backfilled: WikiTopologyFact[] = [];
  const observed: WikiTopologyFact[] = [];
  for (const page of pages) pageFacts(page, folded, page.created ? observed : backfilled);
  for (const [key, edge] of folded.edges) {
    // A VANISHED page has no other way to close its edges: nothing states an event for a deleted page.
    if (!edge.valid || wanted.has(key)) continue;
    backfilled.push(wikiTopologyFact({ type: "LinkWithdrawn", from: edge.fromSlug, to: edge.toSlug }));
  }
  return { backfilled, observed };
}

/**
 * One page's declaration and its unstated links, pushed into ITS provenance population.
 *
 * @param page - The index entry.
 * @param folded - The scope's fold.
 * @param facts - The population this page's facts belong to.
 */
function pageFacts(
  page: PageTopologyReconcileRequest["pages"][number],
  folded: FoldedLog,
  facts: WikiTopologyFact[],
): void {
  if (!alreadyStated(folded, page.slug)) {
    facts.push(wikiTopologyFact({ type: "ConceptDeclared", slug: page.slug }));
  }
  for (const to of page.links) {
    // `index \ log`: an edge the log already holds CURRENTLY is not re-stated, which is what keeps a
    // steady-state run silent. An edge the log holds as withdrawn is re-established here, because
    // "the log says gone" and "the page links there" must not be allowed to disagree.
    if (folded.edges.get(wikiEdgeStreamKey(page.slug, to))?.valid === true) continue;
    facts.push(wikiTopologyFact({ type: "LinkEstablished", from: page.slug, to }));
  }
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
  // The fold answers both "committed" and "stated a moment ago by this transaction's reconcile",
  // which is what keeps a page reconciliation just declared from being declared AGAIN by its rewrite.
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
