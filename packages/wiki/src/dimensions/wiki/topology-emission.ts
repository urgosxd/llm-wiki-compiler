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
 * topology (see T8's record in the feature document). This port carries page links, a declaration
 * and a merge, and nothing else.
 */
import type { DatabaseHandle } from "@repo/foundation";
import {
  createEventStore,
  type EventStore,
} from "@repo/foundation/graph-events";

import type { PageTopologyEmitter, PageTopologyMerge, PageTopologyPageFacts } from "../../trust/page-apply.js";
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
 * TWO SHAPES, and the difference between them is the one measured trap of this file.
 */
interface FoldedLog {
  /**
   * The highest version each stream holds — exactly what `loadWikiStreamVersions` answers.
   *
   * Absent means "this stream was never written", which is what a declaration is suppressed on.
   */
  readonly highest: ReadonlyMap<string, number>;
  /**
   * The version EACH stream must take next, which is what T3's append consumes.
   *
   * `loadWikiStreamVersions` folds a MAX over `stream_version`, while `appendWikiTopology`'s
   * cursor semantics are "the version to write": its first fact on a stream takes
   * `cursor.get(key) ?? 1` and then advances the entry past it. Seeding the cursor with the MAX
   * therefore states a version the stream ALREADY holds, and the store refuses it as a gap —
   * measured, not assumed: without this `+ 1` a second compile that withdraws a link already in
   * the log dies with `EventAppendError: stream ... is at version 1 where the next event must be
   * version 2`. The MAX is kept beside it because "next version" cannot answer whether a node
   * was ever declared.
   */
  readonly cursor: Map<string, number>;
}

/**
 * Fold one Stack's wiki log into the pair this emission scope needs.
 *
 * @param load - The fold loader, the real one or a caller's measured wrapper.
 * @param store - The event store.
 * @param stackId - The Stack whose log is folded.
 * @returns The highest version per stream, and the cursor seeded from it.
 */
async function foldOf(
  load: (store: EventStore, stackId: string) => Promise<ReadonlyMap<string, number>>,
  store: EventStore,
  stackId: string,
): Promise<FoldedLog> {
  const highest = await load(store, stackId);
  return { highest, cursor: new Map([...highest].map(([key, version]) => [key, version + 1])) };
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
    { merge: async (request: PageTopologyMergeRequest) => await emitMergedFact(scope, request) },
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
    occurredAt: scope.occurredAt, jobId: null, streamVersions: folded.cursor, facts,
  });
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
  await appendFacts(scope, folded, factsOf(request, folded.highest), `"${request.slug}"`);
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
 * @param highest - The fold's highest version per stream, read to decide whether the node is new.
 * @returns The unversioned facts; empty when nothing is left to state.
 */
function factsOf(
  request: PageTopologyPageFacts,
  highest: ReadonlyMap<string, number>,
): WikiTopologyFact[] {
  const inputs: WikiTopologyInput[] = [];
  // `has` on the fold is "this node has history": its stream is absent when it was never
  // declared, and a stream is never present at version zero (T3's fold contract).
  if (request.created && !highest.has(wikiNodeStreamKey(request.slug))) {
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
