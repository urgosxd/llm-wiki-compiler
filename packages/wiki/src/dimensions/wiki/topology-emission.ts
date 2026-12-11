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
 * `SourceAttached`, the one remaining DECLARED-not-PRODUCED S4 entry: source attribution is
 * provenance rather than topology (see T8's record in the feature document). This port carries page
 * links, a declaration, a merge, a retirement and a reconciliation backstop, and nothing else.
 *
 * `ConceptDeprecated` USED to be in that list, and it is not any more: reconciliation produces it
 * when a page it can no longer justify has to be RETIRED (see `vanishedNodesOf`). It is the only
 * event that retires a node whose identity ended without being merged, and without it a vanished
 * page's node stays current in the log forever -- which an edge-only diff cannot see.
 *
 * ## THE SOURCE: a page's delta compares the LOG, not the page's previous body (T11)
 *
 * The fact a page's rewrite states is the difference between the links its FINAL, gate-approved
 * body resolves to and the edges the LOG currently holds for it. The page's previous body is not an
 * input to that decision at all — it remains the baseline for the WRITE decision (`rewritePage`
 * compares against it), which is a different question and did not change.
 *
 * That is what makes the generation stage's edits stateable in the run that made them. Generation
 * stores a page's new body BEFORE the resolver reads it, so a before/after comparison has the
 * model's typed link on BOTH sides: the difference is empty, and the edge would only be stated a run
 * later, by the backstop. Comparing against the log instead states it in the SAME run, from the
 * gate's verdict — and the LINK GATE remains the sole authority on which links exist, which is
 * exactly why the emission lives in the resolver and not in the generation stage: an emitter there
 * would state links the gate may then demote, i.e. facts about edges that never existed.
 *
 * ## RECONCILIATION: the second permitted read of the read model, and a BACKSTOP only
 *
 * ## THE NODE HALF ASKS THE NEWEST FACT, NOT THE STREAM'S EXISTENCE (F9)
 *
 * `alreadyStated` used to be "the log holds this node's stream", which is true forever once a page is
 * declared — including after the page vanished and its node was RETIRED. A page that vanished, was
 * deprecated and then returned could therefore never be re-declared, so the node half of the diff
 * stayed non-empty for the rest of the Stack's life while the edge half self-repaired on every run.
 * The rule is now the one the log itself states: the newest fact on the node's stream decides, a
 * `ConceptDeclared` makes the node current, `ConceptMerged`/`ConceptDeprecated` end it, and a
 * retirement therefore leaves the identity DECLARABLE again. `WikiLogFold.nodes` carries that state
 * out of the same single fold — no extra read per page — and this scope advances it with its own
 * appends so a declaration that is still uncommitted still answers "stated".
 *
 * The source states the pages a run HANDS the resolver — every page whose final body this run read
 * and judged, whether or not the composed body differed from the stored one (F10) — so a page this
 * run never read states nothing about itself: a Stack that has just started emitting holds a log
 * describing only part of its topology (the limitation T7 measured and the feature document records
 * as L10). {@link emitReconcile} closes that by comparing the log against the resolver's whole index
 * — the handed pages included, since reconciliation also covers their NODES — and stating the
 * difference. Nodes are declared for a page whose node stream has no history, and RETIRED for a node
 * whose page the index no longer holds: a page that VANISHED from the index states no event of its
 * own, and reconciliation is the only thing that can retire its node or close its edges. Edges are
 * the rest, and they include that same vanished page's outgoing edges, withdrawn here because
 * nothing else can.
 *
 * ONE COMPARISON RULE, ONE LOG STATE, TWO POPULATIONS. Reconciliation's rule is `resolved links \\
 * log` and `log \\ resolved links`; the per-page delta's rule is the same, over the same fold. The
 * only difference is WHICH PAGES each owns: a page the run handed to the resolver arrives with
 * `sourced: true` and reconciliation leaves its edges to that page's own facts, while every other
 * page — and every page that vanished — is the backstop's. If the two ever disagreed about a page
 * they both held, that would be a bug in this file, not a policy.
 *
 * THE "ONE RUN LATE" LIMIT T10 RECORDED NOW HAS A NARROWER DOMAIN, and the feature document says
 * so. A link generation typed into ANY page the resolver is handed — rewritten or not — is stated in
 * the run that typed it, because the comparison is against the log and not against the page's
 * previous bytes. What remains for a later run is a page NO stage of this run hands the resolver: a
 * page a LATER stage of the same run edits (link repair runs after this seam), and a path that
 * carries no topology port at all (the OKF import, F4). That population is the backstop's whole
 * domain, and its latency is the backstop's whole cost.
 *
 * THAT READ IS NECESSARY AND IT IS THE SECOND ONE THIS FEATURE PERMITS. A statement about edges that
 * were never observed can only come from the state it is a statement of, and that state is the page
 * tables — there is no other source, and inventing one (a marker, a snapshot table) would be a third
 * read model. The bytes arrive here from the resolver's own gate, and this file resolves them with
 * the ONE rule the index is built with (`resolvedTargets`, narrowed by the membership below) and
 * reads ONLY the log to decide what the log already says.
 *
 * THE MANAGER'S RULING, recorded here because it governs what this capability may ever become: it
 * is a REPAIR NET, NOT THE MECHANISM. Reconciliation reads the current page state, so if it were the
 * mechanism that kept the log true the feature would invert — after the flip the read model would be
 * the source of truth and the log a derived transcript needing repair on every run, which is the
 * opposite of the objective (S1), and no diff would reveal it because the diff compares exactly
 * those two sides. It is therefore ALLOWED as a backstop and FORBIDDEN as the mechanism of record.
 * The mechanism is the source — each HANDED page's approved body against the log (T11, widened to
 * every handed page by F10) — and the placement of that comparison is what makes this file the one
 * place the two answers cannot differ.
 * **Every future read of the read model inside this feature is a reportable event** — reported
 * before it ships, never introduced as an implementation detail.
 *
 * Each backfilled fact carries `metadata.genesis = true` (see `topology-events.ts`'s `metadataOf`), so
 * a probe can always tell a fact BACKFILLED from the tables from a fact OBSERVED in a run. Without
 * that flag the two would be indistinguishable in the log, and "which facts did we ever actually
 * see happen" would stop being answerable — which is also how a fact stated by the SOURCE is told
 * apart from one the net had to repair. The flag name is T9's and is kept: it names the provenance,
 * not the capability.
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
 * two set differences scan every page of the index and its body (so they grow with the PAGE SET).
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
  PageTopologyRewrite,
} from "../../trust/page-apply.js";
import { resolvedTargets } from "../../compiler/resolved-targets.js";
import { activePageBatchTransaction } from "./page-batch-transaction.js";
import { createIndexMembershipSource } from "./page-scan-source.js";
import { rebuildWikiPageLinks } from "./topology-projection.js";
import { wikiEdgeStreamKey, wikiNodeStreamKey } from "./page-topology-identity.js";
import {
  appendWikiTopology,
  closeIncidentEdges,
  loadWikiStreamVersions,
  wikiTopologyFact,
  type WikiEdgeStreamState,
  type WikiLogFold,
  type WikiNodeStreamState,
  type WikiTopologyInput,
} from "./topology-events.js";

/**
 * What the emitter may be configured with.
 *
 * Two things, and neither is a preference: the fold loader is injected so a test can prove the log
 * is folded ONCE for a run touching several pages (a per-page fold would be a full log scan per page
 * and would stay invisible to every assertion about the rows themselves), and the membership loader
 * is injected for the same reason one level down — the derivation that decides what a mention NAMES
 * is the port's own, never a caller's, so a test that wants to prove it is loaded once per scope has
 * to be able to measure the loader.
 */
export interface PageTopologyEmissionOptions {
  /** The fold loader; defaults to {@link loadWikiStreamVersions}. */
  readonly loadVersions?: (store: EventStore, stackId: string) => Promise<WikiLogFold>;
  /**
   * The index-membership loader, asked at most once per emission scope.
   *
   * DEFAULTS TO THE RESOLVER'S OWN ROWS through `createIndexMembershipSource`: the same corpus the
   * title index is built from, narrowed by the same rule (`index-membership.ts`). It is never a
   * parameter a stage supplies, because a stage that supplies one can supply a different one.
   */
  readonly loadIndexMembership?: () => Promise<ReadonlySet<string>>;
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
   * once and then compared in memory against the index. It is MUTABLE and advanced by every append
   * this scope makes, because the store's read cannot see this transaction's own rows: a scope that
   * compared the second page against a log that predated the first page's facts would state facts
   * the log already held, and no assertion about a single page would notice.
   */
  readonly edges: Map<string, WikiEdgeStreamState>;
  /**
   * Every NODE stream the log holds, at its newest fact's state — the same map the fold publishes.
   *
   * It is what "this page has been stated" MEANS here, and it is MUTABLE for the same reason
   * {@link edges} is: the store's read cannot see this transaction's rows, so a declaration this
   * scope appended a moment ago has to be visible to the next question this scope asks.
   */
  readonly nodes: Map<string, WikiNodeStreamState>;
  /**
   * The edges the log CURRENTLY holds, keyed by the linking page: the set every fact decision here
   * is compared against.
   *
   * A derived index over {@link edges}, kept beside it and advanced by the same appends, so the
   * per-page question ("what does the log hold for THIS page") is a lookup and never a scan of the
   * whole log per page.
   */
  readonly held: Map<string, Set<string>>;
}

/**
 * Fold one Stack's wiki log into the state this emission scope works from.
 *
 * @param load - The fold loader, the real one or a caller's measured wrapper.
 * @param store - The event store.
 * @param stackId - The Stack whose log is folded.
 * @returns The cursor seeded one past the highest version each stream holds, and the edge state.
 */
async function foldOf(
  load: (store: EventStore, stackId: string) => Promise<WikiLogFold>,
  store: EventStore,
  stackId: string,
): Promise<FoldedLog> {
  const fold = await load(store, stackId);
  const edges = new Map(fold.edges);
  const held = new Map<string, Set<string>>();
  for (const edge of edges.values()) if (edge.valid) holdEdge(held, edge.fromSlug, edge.toSlug);
  return {
    cursor: new Map([...fold].map(([key, version]) => [key, version + 1])),
    edges,
    nodes: new Map(fold.nodes),
    held,
  };
}

/**
 * Record one edge as currently held by the log, in the per-page index the fact decisions read.
 *
 * @param held - The per-page index.
 * @param from - The linking page's slug.
 * @param to - The linked page's slug.
 */
function holdEdge(held: Map<string, Set<string>>, from: string, to: string): void {
  const edges = held.get(from) ?? new Set<string>();
  held.set(from, edges);
  edges.add(to);
}

/**
 * Advance this scope's view of the log with the facts it just appended.
 *
 * ONE PLACE, and that is the whole reason it exists: reconciliation and the per-page delta must
 * answer the log with ONE voice. The store's reads run on the store's own connection, so a fold
 * cannot see rows this transaction appended and has not committed; a scope that did not advance its
 * own state would let the first pass state an edge and the second pass state it AGAIN, at the next
 * version, and every equality assertion about either pass alone would still hold.
 *
 * The NODE half is advanced for exactly the same reason: reconciliation declares a page and the
 * delta of a page it also rewrote asks "has this been stated" a moment later, and a state that only
 * knew about committed rows would declare it twice.
 *
 * AND A RETIREMENT ADVANCES BOTH HALVES, which is F14: the state change is the node fact, the edge
 * closure it implies is the fold's own rule ({@link markNodeState}), and a scope that advanced only
 * the node half would state a withdrawal the projection never needed.
 *
 * @param folded - The scope's fold.
 * @param inputs - The facts, in domain terms, that were just appended.
 */
function stateAppended(folded: FoldedLog, inputs: readonly WikiTopologyInput[]): void {
  for (const input of inputs) {
    markNodeState(folded, input);
    if (input.type !== "LinkEstablished" && input.type !== "LinkWithdrawn") continue;
    const valid = input.type === "LinkEstablished";
    folded.edges.set(wikiEdgeStreamKey(input.from, input.to), {
      fromSlug: input.from, toSlug: input.to, valid,
    });
    if (valid) holdEdge(folded.held, input.from, input.to);
    else folded.held.get(input.from)?.delete(input.to);
  }
}

/**
 * Record what a NODE fact makes true of its page's stream, in this scope's view of the log.
 *
 * A declaration makes the node CURRENT and the two retirements end it. Nothing is recorded for the
 * facts that are about an edge, and nothing is recorded for `SourceAttached`: it states provenance
 * about a page, not whether the page exists.
 *
 * A RETIREMENT ALSO ENDS THE EDGES INCIDENT TO THE PAGE, and that half is the difference F14
 * measured: `loadWikiStreamVersions` already closes them (`foldNodeState`, through the same
 * {@link closeIncidentEdges}), so a scope that recorded only the node half disagreed with its OWN
 * fold the moment a merge landed in it — the projection closed the interval, the table was right,
 * and the next reconcile in the SAME scope appended a `LinkWithdrawn` for an edge the merge had
 * already closed. ONE STATE CHANGE ADVANCES THE STATE ONCE: the closure and the `held` update are
 * derived from the one call, never re-derived here, so the two cannot drift.
 *
 * THE GUARD IS THE FOLD'S, not a convenience: a retirement ends the edges of a node the log
 * CURRENTLY declares, and the projector's `retireNode` refuses one that has no interval to end. A
 * close that ran unconditionally would report an edge gone while the projection still holds it, and
 * the next reconciliation would never withdraw it because the state it compares against had stopped
 * holding it first.
 *
 * ## Why a MERGE closes the incident edges here and a DEPRECATION does not
 *
 * The asymmetry is about WHEN the retirement reaches the log, and it is the reason this is not a
 * blanket rule. A `ConceptMerged` is stated by the compile's orphan pass, BEFORE the resolution seam
 * of the same run, so by the time this run's reconciliation and its per-page deltas decide an edge,
 * the fold they are reading has already applied the merge — that is what the loaded fold does
 * (`foldNodeState`), and closing it here is the scope catching up to the state it claims to hold.
 *
 * A `ConceptDeprecated` is stated BY reconciliation, in the same pass that decides the edges of the
 * pages it is deprecating, and the edges are decided from the state as it stood BEFORE that
 * deprecation (`reconcileFacts` computes every fact before anything is appended). Its incident edges
 * are closed by their own `LinkWithdrawn` facts — the sweep's for a page no stage hands, the source's
 * for a page a stage does (the two-fact rule T12 pins in `test/genesis-emission.test.ts` and
 * `test/resolver-emission.test.ts`) — so closing them HERE would erase the statement the pass is
 * about to make, and a vanished page's edge would go unstated. That is not a preference: it was
 * measured as the regression this narrowing fixes (the same-scope merge turned
 * `emits no edge for a target the resolver's index does not hold` red, with the withdrawal gone).
 *
 * @param folded - The scope's fold.
 * @param input - One fact this scope just appended.
 */
function markNodeState(folded: FoldedLog, input: WikiTopologyInput): void {
  const retired = input.type === "ConceptDeprecated" || input.type === "ConceptMerged";
  if (!retired && input.type !== "ConceptDeclared") return;
  const slug = input.type === "ConceptMerged" ? input.aliasSlug : input.slug;
  const key = wikiNodeStreamKey(slug);
  const current = folded.nodes.get(key)?.current === true;
  folded.nodes.set(key, { slug, current: !retired });
  if (input.type !== "ConceptMerged" || !current) return;
  // The derived per-page index is advanced from WHAT WAS CLOSED, never by a second scan of its own.
  for (const edge of closeIncidentEdges(folded.edges, slug)) {
    folded.held.get(edge.fromSlug)?.delete(edge.toSlug);
  }
}

/**
 * Whether this node is CURRENTLY stated in this scope — committed, or pending in this transaction.
 *
 * PRESENCE IS NOT ENOUGH, and that is the whole of F9: a node stream's newest fact may be a
 * RETIREMENT, in which case the page is not a node any more and a later declaration states a new
 * fact rather than repeating an old one. Asking only "does the stream exist" made a returning page
 * — one that vanished, was retired, and came back — permanently undeclarable, so the node half of
 * the diff stayed non-empty for the rest of the Stack's life while the edge half self-repaired on
 * every run. The projector already re-declares such a node (`declareNode` resets `declared_at` and
 * clears `retired_at`), so this is the emitter agreeing with a rule the table already states.
 *
 * @param folded - The scope's fold.
 * @param slug - The page's slug.
 * @returns True when a CURRENT declaration for this node is in the log or in flight.
 */
function alreadyStated(folded: FoldedLog, slug: string): boolean {
  return folded.nodes.get(wikiNodeStreamKey(slug))?.current === true;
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
 * @param stackId - The tenant this run's log belongs to; every read the scope makes is bound to it.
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
  // The membership a post-seam `rewrite`'s two bodies are judged against. LAZY, because a run that
  // writes only through the resolution seam never asks it: that seam reconciles an index, and the
  // index's own slugs answer the question without a read.
  const membership = options.loadIndexMembership ??
    createIndexMembershipSource(db, stackId).membership;
  let rows: Promise<ReadonlySet<string>> | undefined;
  const scope: EmissionScope = {
    store,
    versions: () => (fold ??= foldOf(load, store, stackId)),
    known: async () => scope.reconciled ?? (rows ??= membership()),
  };
  return Object.assign(
    async (request: PageTopologyPageFacts) => await emitPageFacts(scope, request),
    {
      merge: async (request: PageTopologyMergeRequest) => await emitMergedFact(scope, request),
      reconcile: async (request: PageTopologyReconcileRequest) => await emitReconcile(scope, request),
      materialize: async () => await materializeProjection(stackId),
    },
  );
}

/**
 * Rewrite both projection tables from the log, on the batch transaction the facts were appended in.
 *
 * THE FOLD READS THE AMBIENT TRANSACTION, and that is the whole reason this function exists rather
 * than a one-line call at the seam. `createEventStore(db)` — the store the scope appends through —
 * reads on the POOLED connection, which cannot see rows this transaction has not committed yet, so a
 * fold there would rebuild the projection from the log as it was BEFORE this run and write tables that
 * lag by exactly one compile. `createEventStore(tx)` reads what this unit of work stated, committed or
 * pending, which is what makes the tables describe the same instant as the facts.
 *
 * NO GUARD, NO FLAG, NO ENV VAR decides whether this runs. `rebuildWikiPageLinks` is delete-then-insert
 * from the log, so it is idempotent, and rebuilding on EVERY compile is what makes a previously stale
 * projection self-heal — a "facts were emitted" condition would leave the Stack this exists to repair
 * exactly as it was.
 *
 * The projector is the SOLE writer of both tables (S3, pinned by
 * `test/dimensions/wiki-projection-sole-writer.test.ts`); this call adds no statement to it, it is the
 * production call site the pin's inventory needed.
 *
 * @param stackId - The Stack whose log is folded and whose rows are replaced.
 * @throws Error when no page batch transaction is ambient, because the projection would be rebuilt
 * outside the unit of work whose facts it is derived from.
 */
async function materializeProjection(stackId: string): Promise<void> {
  const tx = activePageBatchTransaction();
  if (tx === undefined) {
    throw new Error(
      "wiki topology materialization ran outside a page batch transaction — the projection would be " +
        "rebuilt from a log this unit of work has not committed, beside the facts it derives from",
    );
  }
  await rebuildWikiPageLinks(createEventStore(tx), tx, stackId);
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
  /**
   * The membership in force for this scope: the slugs a mention can NAME.
   *
   * ONE membership per scope, and the precedence is the whole rule. A scope that has RECONCILED an
   * index uses the slugs that index holds — the resolver's own population, which is the membership
   * the title index was built with, so a page's facts and the index entry it also appears in cannot
   * resolve against different wikis. Before any reconcile (a post-seam `rewrite`, which is handed two
   * bodies and no index) it asks the port's own rows through `createIndexMembershipSource`, the rule
   * `PageTopologyRewrite` already states. NO caller supplies a set in either case: the page list a
   * reconciliation states is the corpus it must state anyway, and the slugs are derived here.
   */
  readonly known: () => Promise<ReadonlySet<string>>;
  /**
   * The slugs of the index this scope reconciled against, absent until {@link emitReconcile} runs.
   *
   * Mutable for the same reason {@link occurredAt} is: it records a fact about the scope's own
   * history. Reconciliation reads it to derive its edges and writes nothing back, so the order the
   * seam uses (reconcile, then the handed pages' facts) is what makes one membership serve both.
   */
  reconciled?: ReadonlySet<string>;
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
 * The facts enter the scope's LOG STATE here and nowhere else: after the append, the edges they
 * moved are recorded in the same fold every later decision of this scope reads, so a page appended
 * first is not stated again by a page appended second. See {@link stateAppended}.
 *
 * @param scope - The emission scope.
 * @param folded - The scope's fold, for the version cursor and the log's edge state.
 * @param inputs - The facts to state, in domain terms; an empty list writes nothing.
 * @param subject - The page the facts are about, for the refusal message.
 * @param genesis - Whether this batch was backfilled from the tables rather than observed.
 * @throws Error when no batch transaction is ambient, because the facts would commit alone.
 */
async function appendFacts(
  scope: EmissionScope,
  folded: FoldedLog,
  inputs: readonly WikiTopologyInput[],
  subject: string,
  genesis = false,
): Promise<void> {
  if (inputs.length === 0) return;
  const tx = activePageBatchTransaction();
  if (tx === undefined) {
    throw new Error(
      `wiki topology emission for ${subject} ran outside a page batch transaction — ` +
        "its facts would commit alone, before the page they describe",
    );
  }
  scope.occurredAt ??= new Date();
  await appendWikiTopology(scope.store, tx, {
    occurredAt: scope.occurredAt, jobId: null, genesis, streamVersions: folded.cursor,
    facts: inputs.map(wikiTopologyFact),
  });
  stateAppended(folded, inputs);
}

/**
 * Reconcile this Stack's log against the resolver's index, in ONE pass and TWO set differences.
 *
 * The log's side is the fold this scope already holds — no statement of its own, and never one per
 * page. The index's side is the caller's list of pages and the BODY each of them currently holds: the
 * approved body for a page this run handed the gate, and the body the rows hold for every other page.
 * Reconciliation is then:
 *
 * - NODES DECLARED: a `ConceptDeclared` only for a page whose node stream has no history.
 * - NODES RETIRED: the NODE half of `log` minus `index`, i.e. every node the log still holds that the
 *   index no longer holds. It is stated as a `ConceptDeprecated` and this pass is the ONLY producer
 *   of that fact, which is why a vanished page's node stops being current (`vanishedNodesOf` below).
 * - EDGES ESTABLISHED: `index \\ log`, i.e. every edge the index resolves that the log does not
 *   currently hold. Walking the index in order keeps a page's declaration ahead of its edges.
 * - EDGES WITHDRAWN: `log \\ index`, i.e. every edge the log currently holds that the index no
 *   longer resolves. That set includes a page that VANISHED from the index, whose outgoing edges
 *   nothing else can close.
 *
 * THE REWRITTEN PAGES' EDGES ARE NOT ITS BUSINESS, and that exclusion is the boundary rather than
 * an optimisation: the SOURCE states them, from the very same comparison against the very same log
 * state, one stage later. If the two ever disagreed about a page they both held, that would be a BUG
 * in this file — there is one rule, `resolved links \\ log` and `log \\ resolved links`, and the
 * two mechanisms differ only in which pages they own.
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
 * @param request - The resolver's whole index, with the body each page currently holds.
 */
async function emitReconcile(
  scope: EmissionScope,
  request: PageTopologyReconcileRequest,
): Promise<void> {
  // An empty index has nothing to reconcile, and the fold is a full log read: not even loading it.
  if (request.pages.length === 0) return;
  const folded = await scope.versions();
  // THE INDEX THIS PASS IS HANDED *IS* THE MEMBERSHIP, and deriving it here is what keeps
  // reconciliation and the per-page deltas on ONE answer: the slugs the index holds are the pages a
  // mention can name, so a body resolved for the index and the same body resolved for the page that
  // stated it cannot disagree. Nothing reads it back from the caller.
  scope.reconciled = new Set(request.pages.map((page) => page.slug));
  const wanted = edgesResolvedBy(request.pages, scope.reconciled);
  const vanished = vanishedNodesOf(request.pages, folded);
  const { backfilled, observed } = reconcileFacts(request.pages, folded, wanted, vanished, scope.reconciled);
  // Two appends, ONE scope: the same fold, the same instant and the same ambient transaction, so the
  // versions continue across them and a run over a mixed Stack stays one atomic statement of it.
  await appendFacts(scope, folded, backfilled, "reconciliation (backfilled)", true);
  await appendFacts(scope, folded, observed, "reconciliation (observed)", false);
}

/**
 * The nodes this log still holds that the index can no longer justify.
 *
 * `log \ index` on the NODE side, and the counterpart of the withdrawn-edge sweep: a page that
 * VANISHED from the index states no event of its own (`ConceptDeprecated` had no producer at all
 * before this sweep, F5), so nothing else in the feature can retire its node, and an unretired node
 * is a current concept the resolution says does not exist. That is a NODE omission, and it is
 * invisible to an edge-only diff.
 *
 * THE CANDIDATES COME OUT OF THE FOLD, with no key decoding: `folded.cursor` holds every stream the
 * log has and the keys the index justifies are derived through the identity module, so "a stream the
 * index does not justify" is a set difference and no page-id spelling is re-derived here.
 *
 * THE NEWEST FACT IS ALREADY IN THE FOLD. `WikiLogFold.nodes` carries each node stream's last-stated
 * state, so a node the log has RETIRED is skipped without reading anything: a `ConceptMerged`-ended
 * alias is absent from the index by design (D3 orphans it), and stating a `ConceptDeprecated` for it
 * would be a second, WRONG fact, because a merged identity did not stop being current — it was
 * absorbed. A stream that is not in `nodes` at all states no node fact (an edge stream whose payload
 * named another directory) and names no node to retire.
 *
 * ZERO EXTRA READS, which is what T12 left as a per-candidate `readStream`: the same single pass that
 * answers the version cursor and the edge directions answers this too. The sweep costs one scan over
 * the log's streams and nothing per subject.
 *
 * @param pages - The index, whose pages are the nodes the log must justify.
 * @param folded - The scope's fold, for the log's stream keys, its edge streams and its node state.
 * @returns One `ConceptDeprecated` per node the index no longer justifies, in the fold's key order.
 */
function vanishedNodesOf(
  pages: PageTopologyReconcileRequest["pages"],
  folded: FoldedLog,
): WikiTopologyInput[] {
  const justified = new Set(pages.map((page) => wikiNodeStreamKey(page.slug)));
  const vanished: WikiTopologyInput[] = [];
  for (const key of folded.cursor.keys()) {
    if (justified.has(key) || folded.edges.has(key)) continue;
    const node = folded.nodes.get(key);
    if (node?.current === true) vanished.push({ type: "ConceptDeprecated", slug: node.slug });
  }
  return vanished;
}

/**
 * The edge stream keys the resolver's index resolves: the `index` side of both set differences.
 *
 * The bodies are resolved HERE, with the rule the index itself is built with, so the caller states
 * bytes and this pass decides which of their mentions are edges.
 *
 * @param pages - The index.
 * @param known - The membership in force for this scope.
 * @returns Every edge the index currently states, by the identity module's stream key.
 */
function edgesResolvedBy(
  pages: PageTopologyReconcileRequest["pages"],
  known: ReadonlySet<string>,
): ReadonlySet<string> {
  const wanted = new Set<string>();
  for (const page of pages) {
    for (const to of resolvedTargets(page.body, known)) wanted.add(wikiEdgeStreamKey(page.slug, to));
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
 * THE HANDED PAGES ARE THE SOURCE'S, in both directions: their own facts state their edges, so the
 * backstop skips them by the FROM page — the subject of an edge fact — while still declaring their
 * nodes above. A page that VANISHED is never handed over, so the withdrawal sweep still closes
 * everything a run can no longer see.
 *
 * @param pages - The index.
 * @param folded - The scope's fold, for stream history and the log's current edges.
 * @param wanted - The edges the index resolves.
 * @param vanished - The nodes the index no longer justifies.
 * @param known - The membership in force for this scope.
 * @returns The facts of each population, in the order they must be registered.
 */
function reconcileFacts(
  pages: PageTopologyReconcileRequest["pages"],
  folded: FoldedLog,
  wanted: ReadonlySet<string>,
  vanished: readonly WikiTopologyInput[],
  known: ReadonlySet<string>,
): { readonly backfilled: WikiTopologyInput[]; readonly observed: WikiTopologyInput[] } {
  const backfilled: WikiTopologyInput[] = [];
  const observed: WikiTopologyInput[] = [];
  // The pages the SOURCE states for itself. An edge fact's subject is the FROM page, so skipping by it
  // is what keeps the log from hearing one page's edges twice.
  const sourced = new Set(pages.filter((page) => page.sourced === true).map((page) => page.slug));
  for (const page of pages) pageFacts(page, folded, page.created ? observed : backfilled, known);
  // The nodes the index no longer justifies. They are BACKFILLED like every other fact this pass
  // states: the retirement was read out of the index's absence, never observed as a transition.
  backfilled.push(...vanished);
  for (const [key, edge] of folded.edges) {
    // A VANISHED page has no other way to close its edges: nothing states an event for a deleted page.
    if (!edge.valid || wanted.has(key) || sourced.has(edge.fromSlug)) continue;
    backfilled.push({ type: "LinkWithdrawn", from: edge.fromSlug, to: edge.toSlug });
  }
  return { backfilled, observed };
}

/**
 * One page's declaration and its unstated links, pushed into ITS provenance population.
 *
 * @param page - The index entry.
 * @param folded - The scope's fold.
 * @param facts - The population this page's facts belong to.
 * @param known - The membership in force for this scope.
 */
function pageFacts(
  page: PageTopologyReconcileRequest["pages"][number],
  folded: FoldedLog,
  facts: WikiTopologyInput[],
  known: ReadonlySet<string>,
): void {
  if (!alreadyStated(folded, page.slug)) facts.push({ type: "ConceptDeclared", slug: page.slug });
  // A page this run HANDED to the resolver states its own edges, from this same comparison, one stage
  // later: the source speaks and this pass is the net, so the net does not speak for it. The flag is
  // the HANDING and not the WRITE (F10): a page composed back to the bytes it already had was still
  // read and judged by this run, and leaving it here is what made the criterion depend on the net.
  if (page.sourced === true) return;
  const held = folded.held.get(page.slug);
  for (const to of resolvedTargets(page.body, known)) {
    // `index \\ log`: an edge the log already holds CURRENTLY is not re-stated, which is what keeps a
    // steady-state run silent. An edge the log holds as withdrawn is re-established here, because
    // "the log says gone" and "the page links there" must not be allowed to disagree.
    if (held?.has(to) === true) continue;
    facts.push({ type: "LinkEstablished", from: page.slug, to });
  }
}

/**
 * State what one page's rewrite made true: its declaration, and the difference between the edges its
 * APPROVED BODY states and the edges the LOG currently holds for it.
 *
 * THE LOG IS THE OTHER SIDE, and that is T11. The page's previous body is an input to the WRITE
 * decision (`rewritePage` compares against it) and to nothing here: generation has already stored
 * the run's new body by the time the resolver reads it, so a before/after comparison cannot see a
 * link generation typed into — or dropped from — the page it just rewrote. Resolving the approved
 * body and comparing it against the log states that link in the SAME run, from the gate's verdict,
 * which is the authority on which links exist.
 *
 * A rewrite whose approved body states the edges the log holds states nothing, and the fold it is
 * compared against is the scope's ONE fold — loaded at most once per run, however many pages it
 * visits, and never once per page.
 *
 * @param scope - The emission scope.
 * @param request - The page, and the body its gate approved.
 */
async function emitPageFacts(scope: EmissionScope, request: PageTopologyPageFacts): Promise<void> {
  if (!hasFactsToDecide(request)) return;
  const folded = await scope.versions();
  // The membership is asked for ONLY by the forms that resolve BYTES. A declared delta states what
  // changed against the log's own state, so it names no page a membership would have to justify.
  const known = request.body === undefined && request.rewrite === undefined
    ? NO_MEMBERSHIP
    : await scope.known();
  await appendFacts(scope, folded, factsOf(request, folded, known), `"${request.slug}"`);
}

/**
 * The membership a request whose facts are DECLARED (and not derived from a body) is compared before.
 *
 * A module constant rather than a fresh `Set` per call, and it is READ-ONLY by contract: the
 * declared-delta form names the edges it changed and never asks what a byte means, so it returns
 * before this is reached. Sharing it cannot leak a decision from one page into another.
 */
const NO_MEMBERSHIP: ReadonlySet<string> = new Set<string>();

/**
 * Whether this request carries anything a fact could be decided FROM.
 *
 * Four forms, one meaning: a declaration, the body a gate approved, the two bodies a post-seam stage
 * changed, or a delta a fixture declared. A request with none of them describes no change, and
 * loading the fold for it would be a log read per silent page.
 *
 * @param request - The page's facts request.
 * @returns True when at least one form is present.
 */
function hasFactsToDecide(request: PageTopologyPageFacts): boolean {
  if (request.created || request.body !== undefined || request.rewrite !== undefined) return true;
  return (request.established?.length ?? 0) > 0 || (request.withdrawn?.length ?? 0) > 0;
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
  await appendFacts(
    scope, folded,
    [{ type: "ConceptMerged", aliasSlug: request.aliasSlug, canonicalSlug: request.canonicalSlug }],
    `"${request.aliasSlug}"`,
  );
}

/**
 * The link set a page's fact decision compares against the log.
 *
 * ONE FORM IS THE RULE. When the caller supplies the approved BODY, that body IS the answer: it is
 * resolved here with `resolvedTargets`, narrowed by the membership this scope holds, so no stage can
 * state which of its bytes' mentions are edges. A POST-SEAM stage that holds the two bodies it
 * changed hands those over instead, and the delta is derived here from the AFTER body — see
 * {@link rewriteDelta} — so the statement of what a page means stays single. A caller that drives
 * the port with a DECLARED delta is answering the same question from the other end — the edges the
 * log holds, plus what its rewrite established and minus what it withdrew — so no form can disagree
 * about what becomes a fact; the declared one exists for fixtures and is not used by any production
 * stage (F11).
 *
 * @param request - The page's facts request.
 * @param held - The edges the log currently holds for this page.
 * @param known - The membership in force, which decides what a mention NAMES.
 * @returns The links the page ends with, as the comparison's left side.
 */
function approvedLinks(
  request: PageTopologyPageFacts,
  held: ReadonlySet<string>,
  known: ReadonlySet<string>,
): ReadonlySet<string> {
  if (request.body !== undefined) return resolvedTargets(request.body, known);
  const delta: { established?: readonly string[]; withdrawn?: readonly string[] } =
    request.rewrite === undefined ? request : rewriteDelta(request.rewrite, known);
  const approved = new Set(held);
  for (const to of delta.established ?? []) approved.add(to);
  for (const to of delta.withdrawn ?? []) approved.delete(to);
  return approved;
}

/**
 * What a POST-SEAM rewrite changed in a page's link set, DERIVED from the two bodies it touched.
 *
 * THE EMITTER DOES THE DERIVING, and that is the whole point of this form. A stage that declared
 * "this rewrite established beta" would be making a second statement of what its page means, and
 * the emitter already makes the first — so a stage could state an edge its body does not hold and
 * no diff of the log against itself would show it. Here the after body is resolved with the
 * resolver's OWN rule (`resolvedTargets`), narrowed by the membership the PORT derived from the
 * index's own rows, so the fact is a statement about the bytes the write stored AND about the pages
 * this wiki holds. A repaired link naming an ORPHANED page therefore states nothing, which is the
 * correction the caller-supplied set needed: the scan listing holds orphans, the index does not.
 *
 * ONLY THE DIFFERENCE IS ESTABLISHED OR WITHDRAWN. An edge the before body already held and the
 * after body keeps is not this stage's to state: it was already true, and stating it again would
 * make a rewrite of one mention re-state a page's whole link set.
 *
 * @param rewrite - The two bodies the stage changed.
 * @param known - The resolver's index membership, from the scope.
 * @returns What the rewrite added, and what it removed.
 */
function rewriteDelta(
  rewrite: PageTopologyRewrite,
  known: ReadonlySet<string>,
): { readonly established: readonly string[]; readonly withdrawn: readonly string[] } {
  const before = resolvedTargets(rewrite.before, known);
  const after = resolvedTargets(rewrite.after, known);
  return {
    established: [...after].filter((slug) => !before.has(slug)),
    withdrawn: [...before].filter((slug) => !after.has(slug)),
  };
}

/**
 * The facts one page's rewrite makes true, in the order they became true.
 *
 * Declaration first (the node exists before it links anywhere), then what the approved body
 * established, then what it withdrew — `approved \\ log` and `log \\ approved`, against the one log
 * state every fact decision in this scope reads.
 *
 * @param request - The page, and the body its gate approved.
 * @param folded - The scope's fold: has this node been stated, and what edges does the log hold.
 * @param known - The membership in force, for the forms that resolve BYTES.
 * @returns The unversioned facts; empty when nothing is left to state.
 */
function factsOf(
  request: PageTopologyPageFacts,
  folded: FoldedLog,
  known: ReadonlySet<string>,
): WikiTopologyInput[] {
  const inputs: WikiTopologyInput[] = [];
  // The fold answers both "committed" and "stated a moment ago by this transaction's reconcile",
  // which is what keeps a page reconciliation just declared from being declared AGAIN by its rewrite.
  if (request.created && !alreadyStated(folded, request.slug)) {
    inputs.push({ type: "ConceptDeclared", slug: request.slug });
  }
  const held = folded.held.get(request.slug) ?? new Set<string>();
  const approved = approvedLinks(request, held, known);
  for (const to of approved) {
    if (!held.has(to)) inputs.push({ type: "LinkEstablished", from: request.slug, to });
  }
  for (const to of held) {
    if (!approved.has(to)) inputs.push({ type: "LinkWithdrawn", from: request.slug, to });
  }
  return inputs;
}
