/**
 * @file The wiki TOPOLOGY SHADOW PROJECTION: rebuild `wiki.page_links` from this Stack's wiki log
 * alone, and never from the read model it is compared against.
 *
 * ## What this module is, and the phase it belongs to
 *
 * Phase 2 of the migration order: a projection that reconstructs the wiki's topology — which
 * concepts exist, and which links join them — from `public.graph_events`, plus the material it is
 * diffed against. Reads do not move onto it, `wiki.pages` keeps its single writer, and nothing in
 * the compile calls this module. The flip is out of scope for this feature.
 *
 * The output is `wiki.page_links` (`migration_wiki_page_links.sql`), which is the topology table and
 * NOT `wiki.pages` (spec S3: a projector writing `wiki.pages` beside the markdown compiler would be
 * two writers of one table, and the result would depend on which ran last). `wiki.pages.links` stays
 * what it is — a rendered artefact owned by the compiler — and it is the INDEPENDENT side of the
 * diff, which is the whole reason it is read there and not produced here.
 *
 * ## Why the fold is `replayAll`, and why `seq` gaps are load-bearing rather than noise
 *
 * {@link projectWikiTopology} folds `store.readFrom(stackId, "wiki", REPLAY_START)` in `seq` order
 * through a pure {@link Projector}, using the harness's own `replayAll` rather than a hand-rolled
 * loop: the harness is the one place that owns "which window, in which order, from which cursor",
 * and a second reading of the log here would be free to disagree with a derived projection built
 * the same way elsewhere.
 *
 * `seq` is an ORDER and never a COUNT. The identity counter behind it is not transactional, so a
 * rolled-back transaction's values are returned to nobody and the log legitimately contains gaps
 * after any rollback in a Stack's history. Anything in this module that treated `seq` as a position
 * — "the fifth event", "count the first N" — would skip events after the first gap and would report
 * a topology that looks complete while missing exactly the links a rollback preceded. So the fold
 * reads every event the window returns, one at a time, and the only version arithmetic anywhere in
 * this feature is per-stream (`stream_version`, in `topology-events.ts`), never per-Stack.
 *
 * ## Why the nodes and edges come from `page-topology-identity`, and not from a template literal
 *
 * A node id is `concepts/<slug>` and an edge is `(from, to)`. S5 is blocking precisely because two
 * spellings of one identity mint two half-histories that each look complete, so no id is spelled
 * here: the payloads carry `wikiPageId`'s output — the emitter derived every `pageId` /
 * `fromPageId` / `toPageId` through that module — and this file's only identity decision is the
 * GUARD below, which asks the grammar module which directory an id belongs to. It reads
 * {@link WIKI_PAGE_DIRECTORY} rather than a literal `"concepts"`, so a fact qualified by another
 * namespace is refused instead of being written into this table as if it were a wiki page.
 *
 * ## Zero-length intervals are SKIPPED, and here is exactly what that asserts
 *
 * `page_links_vigencia_check` is `valid_to is null or valid_to > valid_from`, so an establish and a
 * withdraw that carry the SAME instant cannot be stored: the row the naive apply would build is
 * refused by the database, loudly, on the first same-instant withdrawal. This module therefore
 * never builds it — and the reason is semantic rather than a workaround.
 *
 * An interval whose end equals its start asserts that the edge was valid for NO time, which is
 * indistinguishable from the assertion that it never existed at all. The two are the same fact
 * about the topology, and only one of them can be written down; writing the degenerate row would
 * additionally be a claim about a duration (zero) that the log does not support, since both
 * instants are the caller's coarse wall clock rather than two observations of a real transition.
 * So the pair collapses to NO ROW, exactly as if the edge had never been established. The same
 * applies to an interval that comes out INVERTED (`valid_to` before `valid_from`) when two runs
 * carry non-monotonic clocks: it is not a duration the table may record, so it is not recorded.
 *
 * Same-instant pairs are not hypothetical: an emission scope stamps ONE instant on every fact it
 * appends (`topology-emission.ts`), so two pages written in one batch — one that adds an edge and
 * one that removes the same edge — produce exactly this shape.
 *
 * ## Why the table holds the CURRENT interval, one row per edge
 *
 * `wiki.page_links` is a read model of the current topology, not a second copy of the log: one row
 * per `(stack, from, to)`, `valid_to is null` meaning "currently valid", a withdrawal stamping
 * `valid_to`, and a re-establishment resetting `valid_from` and clearing `valid_to`. A row per
 * interval would be a second authority for the same history, which the log already is.
 *
 * `ConceptMerged` RETIRES the alias node: its identity was superseded, so it is no longer a node of
 * the current topology, and every edge incident to it is closed at the merge's instant. That is what
 * keeps this projection comparable with a page set in which the alias page is ORPHANED and
 * therefore not listed (D3). Closing rather than deleting keeps the row's own history honest and
 * lets the zero-length rule decide whether anything is stored at all. `ConceptDeprecated` retires a
 * node the same way, and it is the ONLY fact that retires a page that vanished for a reason other
 * than a merge: without it a deleted page's node stays current in the log forever.
 *
 * ## The NODE half, and why it is projected here rather than inferred from the edges
 *
 * S1 states the topology as which concepts exist AND which links join them, so a projection holding
 * only edges cannot be compared with a criterion that also names nodes: a page that vanishes while
 * its outgoing edges are empty leaves an edge diff of zero. `wiki.page_nodes` is therefore a second
 * table fed by the SAME fold — one replay, two outputs — and its rows carry the declaring and
 * retiring events' `occurred_at` values, so the node set is a pure function of the log exactly as
 * the edge set is.
 *
 * ## Idempotency: one mechanism, stated once
 *
 * {@link rebuildWikiPageLinks} DELETES this Stack's rows from `wiki.page_links` and re-inserts what
 * the fold produced, both on the CALLER's transaction. Two consequences, both intended:
 *
 * - Running it twice over the same log leaves exactly the same rows, because the second run's delete
 *   removes the first run's rows and its insert writes the identical set. The output of the fold is
 *   a pure function of the log, so the set cannot drift between the two.
 * - The delete is safe because this projection is both tables' ONLY writer: the rows it removes are
 *   its own rows, and nothing else may write `wiki.page_links` or `wiki.page_nodes`.
 *
 * That exclusivity is a PROJECTION INVARIANT, not a schema fact, and the difference is the whole
 * reason it is stated here. The DDL does NOT forbid a second writer: both migrations hand the
 * application role write privilege on these tables (`migration_wiki_page_links.sql:80`,
 * `migration_wiki_page_nodes.sql:83` — `grant select, insert, update, delete on … to llmwiki_app`,
 * the grant a table created after `migration_rls_tenancy.sql` has to make for itself), and no
 * trigger refuses a statement from a module that is not this one. What keeps a second writer out is
 * `test/dimensions/wiki-projection-sole-writer.test.ts`, which scans the production sources and
 * holds this file to being the only one that writes either table. So a stage that starts writing
 * the projection is caught by a red test, not by a rejected statement — and the sentence that used
 * to stand here, "the DDL says so", was a claim the schema never made.
 *
 * Delete-then-insert rather than upsert because a rebuild must also REMOVE rows the log no longer
 * produces (a withdrawn-then-deleted interval, or a node that became retired); an upsert can only
 * add and update, so it would leave stale rows behind on exactly the cases this table exists to get
 * right. Sharing the caller's transaction is what makes the rebuild atomic: a failure between the
 * delete and the insert leaves the previous projection in place instead of a half-written one.
 *
 * ## What this module deliberately does not do
 *
 * It never reads `wiki.pages`, `wiki.curated_links`, `wiki.page_links` or `wiki.page_nodes` to
 * build the projection — the fold's input is the log. (The rebuild writes both projection tables; it
 * does not read them.) It never opens a transaction, never appends an event and never touches
 * `wiki.pages`.
 *
 * It projects five of the six S4 event types. The one it ignores is `SourceAttached`, because it is
 * PROVENANCE rather than topology (recorded as F5 in the feature document). `ConceptDeprecated` used
 * to be ignored here for the reason it did not exist at all (declared-not-produced, F5); T12 gave
 * it a producer — reconciliation, when a page it can no longer justify has to be retired — so this
 * fold retires that node.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import {
  REPLAY_START,
  replayAll,
  type EventStore,
  type GraphKind,
  type Projector,
  type StoredEvent,
} from "@repo/foundation/graph-events";

import { pageDirectoryFromPageId, slugFromPageId } from "../../utils/page-id.js";
import { WIKI_PAGE_DIRECTORY } from "./page-topology-identity.js";
import type {
  ConceptDeclaredPayload,
  ConceptDeprecatedPayload,
  ConceptMergedPayload,
  LinkEstablishedPayload,
  LinkWithdrawnPayload,
  WikiTopologyPayload,
} from "./topology-events.js";

/** The graph this projection folds. The KG's rows are never returned by the store for this kind. */
const WIKI_TOPOLOGY_GRAPH: GraphKind = "wiki";

/** One row of `wiki.page_nodes`, as the fold states it. */
export interface WikiPageNodeRow {
  /** The page's qualified id, e.g. `concepts/networks`. */
  readonly pageId: string;
  /** The instant the node was declared: the declaring event's `occurred_at`. */
  readonly declaredAt: Date;
  /** The instant its identity was retired, or `null` while it is currently a node. */
  readonly retiredAt: Date | null;
}

/** One row of `wiki.page_links`, as the fold states it. */
export interface WikiPageLinkRow {
  /** The linking page's qualified id, e.g. `concepts/networks`. */
  readonly fromPageId: string;
  /** The linked page's qualified id. */
  readonly toPageId: string;
  /** The instant the CURRENT validity interval began: the establishing event's `occurred_at`. */
  readonly validFrom: Date;
  /** The instant it ended, or `null` while the edge is currently valid. */
  readonly validTo: Date | null;
}

/** What the log says the topology is. */
export interface WikiTopologyProjection {
  /** Every node the log currently declares, retired ones excluded, sorted. */
  readonly nodes: readonly string[];
  /** One row per node the log ever declared, sorted by page id, retired ones included. */
  readonly nodeRows: readonly WikiPageNodeRow[];
  /** One row per edge the log ever established, sorted by `(from, to)`. */
  readonly links: readonly WikiPageLinkRow[];
}

/** One node's validity interval, as the fold holds it. */
interface NodeInterval {
  readonly pageId: string;
  readonly declaredAt: Date;
  readonly retiredAt: Date | null;
}

/** One edge's current validity interval, as the fold holds it. */
interface EdgeInterval {
  readonly from: string;
  readonly to: string;
  readonly validFrom: Date;
  readonly validTo: Date | null;
}

/**
 * The fold's state: the declared nodes, and the current interval of every edge ever established.
 *
 * `nodes` maps a node id to its validity interval, so a retired node is remembered as retired
 * instead of silently vanishing: a page that comes back (a re-merge, T8's case) is re-declared and
 * becomes current again, and a retired node still has a row to be read as history.
 */
interface WikiTopologyState {
  readonly nodes: Map<string, NodeInterval>;
  readonly edges: Map<string, EdgeInterval>;
}

/**
 * Whether a payload id names a page of THIS feature's directory.
 *
 * The guard exists because the log is shared: a wiki fact is only ever written with a
 * `concepts/<slug>` id, and an id from another namespace reaching this table would be a node or an
 * edge this wiki's topology does not have. `WIKI_PAGE_DIRECTORY` is read from the identity module
 * instead of being spelled here, so the accepted directory is the one identity is derived in.
 *
 * @param pageId - A qualified page id from an event payload.
 * @returns True when the id belongs to the wiki page directory and names a page.
 */
export function isWikiPageId(pageId: string): boolean {
  return pageDirectoryFromPageId(pageId) === WIKI_PAGE_DIRECTORY && slugFromPageId(pageId) !== "";
}

/**
 * The key an edge's interval is held under.
 *
 * `JSON.stringify` of the pair, for the reason the store's stream-key module gives about its own
 * encoding: the boundaries are the array's own punctuation, so no page id can forge them.
 *
 * @param from - The linking page's id.
 * @param to - The linked page's id.
 * @returns The map key of that directed edge.
 */
function edgeKeyOf(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

/**
 * The key an edge of this wiki would be held under, or `undefined` when it is not one.
 *
 * One place decides both things an edge identity needs — that its endpoints are pages of this
 * directory, and what the pair keys to — so an establishment and a withdrawal cannot disagree about
 * which entry they refer to, and a foreign id names no entry at all instead of minting one.
 *
 * @param from - The linking page's id.
 * @param to - The linked page's id.
 * @returns The map key of that directed edge, or `undefined` when either end is not a wiki page.
 */
function wikiEdgeKey(from: string, to: string): string | undefined {
  if (!isWikiPageId(from) || !isWikiPageId(to)) return undefined;
  return edgeKeyOf(from, to);
}

/**
 * Declare a node, and clear any retirement its identity carried.
 *
 * A node that is already current keeps the `declared_at` it has: the interval began when the node
 * first became current continuously, and re-stating a declaration that never stopped holding is not
 * a new interval. A RETIRED node is re-declared here, which is the DDL's rule — the row's
 * `declared_at` resets and `retired_at` clears — the same way a re-established edge resets
 * `valid_from`.
 *
 * @param state - The folded state, mutated in place.
 * @param pageId - The declared page id.
 * @param at - When the declaration happened.
 */
function declareNode(state: WikiTopologyState, pageId: string, at: Date): void {
  if (!isWikiPageId(pageId)) return;
  const held = state.nodes.get(pageId);
  if (held?.retiredAt === null) return;
  state.nodes.set(pageId, { pageId, declaredAt: at, retiredAt: null });
}

/**
 * Retire a node, closing every edge incident to it at the instant its identity ended.
 *
 * A retirement the fold cannot hold states nothing: a node that was never declared has no interval
 * to end, and one that is already retired has nothing left to close. The retired ROW stays — it is
 * the node's own history — unless the interval it would form is not a duration, which is
 * {@link closeNode}'s rule.
 *
 * @param state - The folded state, mutated in place.
 * @param pageId - The page whose identity ended, or was superseded.
 * @param at - When it ended.
 */
function retireNode(state: WikiTopologyState, pageId: string, at: Date): void {
  if (!isWikiPageId(pageId)) return;
  const held = state.nodes.get(pageId);
  if (held === undefined || held.retiredAt !== null) return;
  closeNode(state, held, at);
  for (const [key, interval] of state.edges) {
    if (interval.from !== pageId && interval.to !== pageId) continue;
    closeEdge(state, key, interval, at);
  }
}

/**
 * Close one node's interval, dropping it when the interval is not a duration.
 *
 * THE ZERO-LENGTH RULE, on the node side and for the edge side's own reason: `at` not strictly after
 * the declaration means the node was valid for NO time, which is the same statement as "never
 * existed", and `page_nodes_vigencia_check` refuses to store the difference. Deleting the entry is
 * therefore the projection of that fact.
 *
 * @param state - The folded state, mutated in place.
 * @param node - The interval being closed.
 * @param at - When it ended.
 */
function closeNode(state: WikiTopologyState, node: NodeInterval, at: Date): void {
  if (at.getTime() <= node.declaredAt.getTime()) {
    state.nodes.delete(node.pageId);
    return;
  }
  state.nodes.set(node.pageId, { ...node, retiredAt: at });
}

/**
 * Start (or restart) an edge's current interval.
 *
 * An edge that is already valid keeps the `valid_from` it has: the interval began when the edge
 * first became valid continuously, and re-stating a link that never stopped holding is not a new
 * interval. An edge that was WITHDRAWN is re-established here, which is the DDL's rule — the row's
 * `valid_from` resets and `valid_to` clears.
 *
 * @param state - The folded state, mutated in place.
 * @param from - The linking page's id.
 * @param to - The linked page's id.
 * @param at - When the establishment happened.
 */
function establishEdge(state: WikiTopologyState, from: string, to: string, at: Date): void {
  const key = wikiEdgeKey(from, to);
  if (key === undefined) return;
  const held = state.edges.get(key);
  if (held?.validTo === null) return;
  state.edges.set(key, { from, to, validFrom: at, validTo: null });
}

/**
 * End an edge's current interval, or drop it entirely when it asserts no duration.
 *
 * A withdrawal of an edge the log never established, or of one that is already closed, states
 * nothing this projection can hold: there is no interval to end, and inventing one would put an
 * edge in the table that no establishment ever claimed.
 *
 * @param state - The folded state, mutated in place.
 * @param from - The linking page's id.
 * @param to - The linked page's id.
 * @param at - When the withdrawal happened.
 */
function withdrawEdge(state: WikiTopologyState, from: string, to: string, at: Date): void {
  const key = wikiEdgeKey(from, to);
  if (key === undefined) return;
  const held = state.edges.get(key);
  if (held === undefined || held.validTo !== null) return;
  closeEdge(state, key, held, at);
}

/**
 * Close one held interval, dropping it when the interval is not a duration.
 *
 * THE ZERO-LENGTH RULE, applied in the one place an interval can end: `at` not strictly after the
 * interval's start means "valid for no time", which is the same statement as "never existed", and
 * the table's `page_links_vigencia_check` refuses to store the difference. Deleting the entry is
 * therefore the projection of that fact, and it is why a same-instant establish/withdraw pair
 * leaves NO row rather than a row the database would reject.
 *
 * @param state - The folded state, mutated in place.
 * @param key - The entry's map key.
 * @param interval - The interval being closed.
 * @param at - When it ended.
 */
function closeEdge(
  state: WikiTopologyState,
  key: string,
  interval: EdgeInterval,
  at: Date,
): void {
  if (at.getTime() <= interval.validFrom.getTime()) {
    state.edges.delete(key);
    return;
  }
  state.edges.set(key, { ...interval, validTo: at });
}

/**
 * Fold ONE event into the state.
 *
 * Pure with respect to the event: no clock, no handle, no read model. Every instant it uses comes
 * from the event's own `occurred_at`, which is the caller's domain instant, so two folds of one log
 * produce identical rows — that is what makes the rebuild a way to CHECK the projection rather than
 * a way to change it.
 *
 * @param state - The state the earlier events produced, mutated in place.
 * @param event - One stored event, at the version this build reads.
 * @returns The same state, advanced.
 */
function foldEvent(
  state: WikiTopologyState,
  event: StoredEvent<WikiTopologyPayload>,
): WikiTopologyState {
  // The payload is narrowed BY THE EVENT NAME. Each cast states the pairing the emitter guarantees:
  // `topology-events.ts` is the only producer of both this vocabulary and these bodies, so an
  // `event_type` and its payload shape cannot disagree. The alternative — a discriminant field
  // inside the payload — would be a second spelling of the name beside the column that holds it.
  switch (event.eventType) {
    case "ConceptDeclared": {
      const payload = event.payload as ConceptDeclaredPayload;
      declareNode(state, payload.pageId, event.occurredAt);
      return state;
    }
    case "ConceptMerged": {
      const payload = event.payload as ConceptMergedPayload;
      retireNode(state, payload.aliasPageId, event.occurredAt);
      return state;
    }
    case "ConceptDeprecated": {
      const payload = event.payload as ConceptDeprecatedPayload;
      retireNode(state, payload.pageId, event.occurredAt);
      return state;
    }
    case "LinkEstablished": {
      const payload = event.payload as LinkEstablishedPayload;
      establishEdge(state, payload.fromPageId, payload.toPageId, event.occurredAt);
      return state;
    }
    case "LinkWithdrawn": {
      const payload = event.payload as LinkWithdrawnPayload;
      withdrawEdge(state, payload.fromPageId, payload.toPageId, event.occurredAt);
      return state;
    }
    default:
      // `SourceAttached`: see the header — provenance rather than topology. An unrecognised name is
      // likewise not a topology fact this projection may interpret.
      return state;
  }
}

/** The pure projector the replay harness folds. */
const wikiPageLinksProjector: Projector<WikiTopologyState, WikiTopologyPayload> = {
  name: "wiki-page-links",
  initialState: () => ({ nodes: new Map(), edges: new Map() }),
  apply: foldEvent,
};

/**
 * Read the projection out of a folded state.
 *
 * Sorted so the output is a value a caller can compare, and never a function of Map insertion
 * order: two folds of one log must be deeply equal, which they are only if ordering is derived.
 *
 * @param state - The folded state.
 * @returns The declared nodes and the recorded intervals.
 */
function projectionOf(state: WikiTopologyState): WikiTopologyProjection {
  const nodeRows = [...state.nodes.values()]
    .map((node) => ({ pageId: node.pageId, declaredAt: node.declaredAt, retiredAt: node.retiredAt }))
    .sort((left, right) => (left.pageId === right.pageId ? 0 : left.pageId < right.pageId ? -1 : 1));
  const nodes = nodeRows.filter((row) => row.retiredAt === null).map((row) => row.pageId);
  const links = [...state.edges.values()]
    .map((interval) => ({
      fromPageId: interval.from,
      toPageId: interval.to,
      validFrom: interval.validFrom,
      validTo: interval.validTo,
    }))
    .sort((left, right) => {
      if (left.fromPageId !== right.fromPageId) return left.fromPageId < right.fromPageId ? -1 : 1;
      if (left.toPageId === right.toPageId) return 0;
      return left.toPageId < right.toPageId ? -1 : 1;
    });
  return { nodes, nodeRows, links };
}

/**
 * Rebuild the wiki topology from the log, without writing anything.
 *
 * The one place the fold is performed, so "fold it twice" and "diff it against the read model" ask
 * the log the same question rather than two similar ones.
 *
 * @param store - The event store to fold.
 * @param stackId - The Stack whose `wiki` log is folded.
 * @returns The nodes and edge intervals the log states.
 */
export async function projectWikiTopology(
  store: EventStore,
  stackId: string,
): Promise<WikiTopologyProjection> {
  const outcome = await replayAll(store, wikiPageLinksProjector, {
    stackId,
    graphKind: WIKI_TOPOLOGY_GRAPH,
    fromSeq: REPLAY_START,
  });
  return projectionOf(outcome.state);
}

/** How many rows one INSERT statement carries. */
const INSERT_CHUNK = 200;

/**
 * Rebuild the wiki topology projection — BOTH its tables — from the log, on the caller's transaction.
 *
 * The delete and the insert are one unit on `tx`, so a failure leaves the previous projection
 * untouched and a commit moves both tables to exactly what the log states. See the header for why
 * this is delete-then-insert rather than an upsert, and why the delete is safe.
 *
 * ONE ENTRY POINT, TWO TABLES, AND THE NAME IS KEPT: `wiki.page_nodes` and `wiki.page_links` are two
 * halves of ONE projection folded from ONE log, so a second function would be two ways to rebuild the
 * same thing and a caller could rebuild half of it without noticing. The name is the one every
 * existing caller knows (and the one the feature document uses), so it is kept rather than renamed
 * for symmetry.
 *
 * @param store - The event store to fold.
 * @param tx - The caller's transaction, already bound to a Stack.
 * @param stackId - The Stack whose log is folded and whose rows are replaced.
 * @returns The projection that was written.
 */
export async function rebuildWikiPageLinks(
  store: EventStore,
  tx: DatabaseHandle,
  stackId: string,
): Promise<WikiTopologyProjection> {
  const projection = await projectWikiTopology(store, stackId);
  await tx.execute(sql`delete from wiki.page_links where stack_id = ${stackId}::uuid`);
  await tx.execute(sql`delete from wiki.page_nodes where stack_id = ${stackId}::uuid`);
  for (let start = 0; start < projection.links.length; start += INSERT_CHUNK) {
    await insertRows(tx, stackId, projection.links.slice(start, start + INSERT_CHUNK));
  }
  for (let start = 0; start < projection.nodeRows.length; start += INSERT_CHUNK) {
    await insertNodeRows(tx, stackId, projection.nodeRows.slice(start, start + INSERT_CHUNK));
  }
  return projection;
}

/**
 * Insert one chunk of rows.
 *
 * Values travel as driver parameters, never as a rendered literal: a page id is prose-derived text
 * and building the statement by concatenation would put it on the parse side of the line.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The tenant every row belongs to.
 * @param rows - The rows to insert.
 */
async function insertRows(
  tx: DatabaseHandle,
  stackId: string,
  rows: readonly WikiPageLinkRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const values = sql.join(
    rows.map(
      (row) => sql`(${stackId}::uuid, ${row.fromPageId}, ${row.toPageId},
        ${row.validFrom.toISOString()}::timestamptz,
        ${row.validTo === null ? null : row.validTo.toISOString()}::timestamptz)`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    insert into wiki.page_links (stack_id, from_page_id, to_page_id, valid_from, valid_to)
    values ${values}
  `);
}

/**
 * Insert one chunk of node rows.
 *
 * Same rule as {@link insertRows}: values travel as driver parameters. A node's instants are the
 * events' own `occurred_at` values, so a rebuild never stamps a clock of its own.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The tenant every row belongs to.
 * @param rows - The rows to insert.
 */
async function insertNodeRows(
  tx: DatabaseHandle,
  stackId: string,
  rows: readonly WikiPageNodeRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const values = sql.join(
    rows.map(
      (row) => sql`(${stackId}::uuid, ${row.pageId}, ${row.declaredAt.toISOString()}::timestamptz,
        ${row.retiredAt === null ? null : row.retiredAt.toISOString()}::timestamptz)`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    insert into wiki.page_nodes (stack_id, page_id, declared_at, retired_at)
    values ${values}
  `);
}
