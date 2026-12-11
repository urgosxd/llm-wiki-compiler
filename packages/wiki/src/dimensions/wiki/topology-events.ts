/**
 * @file The wiki dimension's topology EVENT VOCABULARY and its emitter: the six names spec S4
 * states, one payload per event, the unversioned fact builder, the version fold, and the append
 * that joins the caller's transaction.
 *
 * ## What this module decides, and the one thing it never decides
 *
 * It decides the SHAPE of a wiki topology fact: which stream kind it belongs to, which key that
 * stream carries, which S4 name it is written as, and what its payload holds. It never decides WHEN
 * a fact became true — that is the caller's domain judgment (S6: the link resolver emits, at the
 * moment it resolves a mention to a destination). Nothing here reads a page, a body, a compile
 * state or the clock: `occurredAt` and `jobId` arrive in the batch, because an emitter that stamped
 * its own instant would make a replay depend on when the replay ran rather than on what happened.
 *
 * Nothing calls this module yet. T3 is the vocabulary plus the emitter, proven against a real
 * `public.graph_events`; the wiring into the resolver seam is a later task, and the absence of a
 * caller is why no behaviour of the compile changes here.
 *
 * ## Why every stream key comes from `page-topology-identity`
 *
 * S5 is blocking: two spellings of one identity would mint two half-histories that each look
 * complete, and no projection diff could see the duplication because it is already in the key. So
 * this module never re-derives a key from a template literal, and it does not import
 * `nodeStreamKey`/`edgeStreamKey` at all: {@link wikiNodeStreamKey} and {@link wikiEdgeStreamKey}
 * are the ONE derivation (the node's qualified page id, and the full five-component edge identity),
 * and going through them is what keeps this vocabulary and the T1 canonicalisation from drifting.
 *
 * ## Why the payloads carry canonical page ids and never slugs
 *
 * A slug is half of an identity and a page id is the whole of it. A payload holding `networks`
 * would oblige every reader to know which directory that slug is qualified by, and a second reader
 * could reasonably choose a different directory — the identity decision S5 forbids making twice.
 * So the builder derives `concepts/<slug>` through {@link wikiPageId} and stores THAT, which is the
 * same spelling `wiki.curated_links.source_page_id`/`target_page_id` carry.
 *
 * The payloads carry no discriminant field: the event's name is `event_type`, a column the store
 * indexes and the replay reads, and a copy inside the payload would be a second spelling of the
 * same fact, free to disagree with the column it was written beside. The pairing of name and payload
 * shape is exact because this module is the only producer of both.
 *
 * ## Why `ConceptMerged` is a stream of the ALIAS page, and not of the edge or the canonical page
 *
 * A reader will ask this, so it is answered here rather than left to be inferred.
 *
 * - NOT an edge. An edge stream's key is `(from, to, type, polarity, modality)`, so a merge event
 *   would have to invent a merge relation type that no resolver ever produces. That edge would then
 *   exist in the log and not in the resolver's topology, which is exactly the one-directional
 *   difference S7's acceptance criterion refuses ("la topologia reconstruida tiene que ser identica
 *   a la que el resolvedor produce hoy"). A merge is not an enlace between two concepts; it is the
 *   end of one of them.
 * - The ALIAS page's node stream. The compile already ORPHANS the superseded alias page rather than
 *   deleting it (`orphanSupersededAliasPages`, D3), so the fact being recorded is that this page's
 *   identity has been superseded. Replaying that node's stream therefore yields that node's WHOLE
 *   history — declared, then merged away — with no need to find facts about it inside anyone else's
 *   stream.
 * - NOT the canonical page's stream, for the same reason inverted: the canonical node's history
 *   would then hold a fact about a different page, and a replay reading one stream "for this node"
 *   would have to inspect every payload to find out whether it belongs to the node it asked about.
 *
 * `SourceAttached` is a node fact on the page the source supports for the same structural reason:
 * its subject is one page, and its payload adds only where the fact came from.
 *
 * ## Why the version fold is a MAX over `stream_version`, and why `seq` gaps do not touch it
 *
 * `seq` is a database-wide registration order and it GAPS: the identity counter is not
 * transactional, so a rolled-back transaction's values are returned to nobody (spec S4 of the store
 * contract). A `COUNT(*)` over a Stack's rows is therefore not a per-stream version and never was.
 * `stream_version` is contiguous PER STREAM by the store's own chain rule — a new stream starts at 1
 * and every later event is exactly one more — so the highest version a stream holds IS its next
 * version minus one, whatever happened to `seq` in between. That is why this module folds a MAX and
 * why the fold is one pass over the Stack's `wiki` log rather than one query per stream.
 *
 * ## Why the version cursor is MUTABLE, and why that is not an accident
 *
 * {@link appendWikiTopology} advances the map it is given. The map is the emitter session's cursor,
 * not a value: the store's reads run on the store's own connection, so a fold cannot see rows this
 * transaction has appended and not yet committed. A second batch in the SAME transaction must
 * therefore continue from what the first batch assigned, or it would re-state version 1 for a stream
 * that already holds an uncommitted 1 — which the store refuses as a version gap, correctly. An
 * emitter that appends twice per transaction loads the fold once and passes the same map to both
 * calls; a caller that needs the fold unchanged afterwards copies it (`new Map(fold)`).
 *
 * ## What the emitter does NOT do for its caller
 *
 * It does not pre-check a version against the database. The unique constraint on
 * `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` is the arbiter of two writers
 * racing on one stream, and a read-then-write check here would be a race dressed as a rule: the
 * store translates the conflict into `ConcurrencyError` and nothing above it needs to guess.
 */
import type { DatabaseHandle } from "@repo/foundation";
import {
  REPLAY_START,
  SCHEMA_VERSION,
  type EventMetadata,
  type EventStore,
  type GraphEventEnvelope,
  type GraphKind,
  type StoredEvent,
  type StreamKind,
} from "@repo/foundation/graph-events";

import { pageDirectoryFromPageId, slugFromPageId } from "../../utils/page-id.js";
import {
  WIKI_PAGE_DIRECTORY,
  wikiEdgeStreamKey,
  wikiNodeStreamKey,
  wikiPageId,
} from "./page-topology-identity.js";

/**
 * The six event names spec S4 states, in the order S4 states them.
 *
 * Frozen and spelled exactly as the spec spells them, because these strings are what
 * `graph_events.event_type` holds: the column has no CHECK on the vocabulary, so this constant is
 * the only place the vocabulary is stated and a typo here would be a silently new event type.
 */
export const WIKI_TOPOLOGY_EVENT_TYPES = Object.freeze([
  "ConceptDeclared",
  "ConceptMerged",
  "ConceptDeprecated",
  "LinkEstablished",
  "LinkWithdrawn",
  "SourceAttached",
] as const);

/** One of the six S4 event names, as the log stores it. */
export type WikiTopologyEventType = (typeof WIKI_TOPOLOGY_EVENT_TYPES)[number];

/**
 * The graph this whole vocabulary belongs to.
 *
 * `graph_kind` discriminates the wiki log from the KG's in one table, and a wiki event written under
 * the other label would be projected by the wrong replay. Module-private on purpose: the fold and
 * the envelope both read it here, and an export with no consumer is a second name the next caller
 * would take as the vocabulary's public shape before the wiring that needs it exists.
 */
const WIKI_TOPOLOGY_GRAPH_KIND: GraphKind = "wiki";

/**
 * The provenance a wiki topology fact carries: the store's own set, plus the ONE flag this
 * dimension adds.
 *
 * `EventMetadata` is the store's contract and is not widened here or anywhere: this interface
 * EXTENDS it, so an envelope still satisfies the store's type and the extra key travels in the same
 * free-form `metadata` jsonb the store already carries. `genesis: true` marks a fact a genesis pass
 * reconstructed from the read model; its absence marks a fact a run observed. See `metadataOf`.
 */
interface WikiEventMetadata extends EventMetadata {
  /** True when a genesis pass backfilled this fact from the read model, never from an observation. */
  readonly genesis?: true;
}

/** A concept page came into existence. */
export interface ConceptDeclaredPayload {
  /** The page's canonical qualified id, e.g. `concepts/networks`. */
  readonly pageId: string;
}

/** A concept page's identity was superseded by another page's. */
export interface ConceptMergedPayload {
  /** The page that was orphaned, whose stream carries this event. */
  readonly aliasPageId: string;
  /** The page that now owns the merged-away names. */
  readonly canonicalPageId: string;
}

/** A concept page stopped being current without being merged into another. */
export interface ConceptDeprecatedPayload {
  /** The page's canonical qualified id. */
  readonly pageId: string;
}

/** A resolved mention established a link edge. */
export interface LinkEstablishedPayload {
  /** The linking page's canonical qualified id. */
  readonly fromPageId: string;
  /** The linked page's canonical qualified id. */
  readonly toPageId: string;
}

/** A previously established link edge stopped holding. */
export interface LinkWithdrawnPayload {
  /** The linking page's canonical qualified id. */
  readonly fromPageId: string;
  /** The linked page's canonical qualified id. */
  readonly toPageId: string;
}

/** A source document is attributed to a concept page. */
export interface SourceAttachedPayload {
  /** The page's canonical qualified id. */
  readonly pageId: string;
  /** The source the page's content came from, as the compile names it. */
  readonly sourceIdentity: string;
}

/** The body of any wiki topology event, narrowed by its `eventType`. */
export type WikiTopologyPayload =
  | ConceptDeclaredPayload
  | ConceptMergedPayload
  | ConceptDeprecatedPayload
  | LinkEstablishedPayload
  | LinkWithdrawnPayload
  | SourceAttachedPayload;

/**
 * What a caller tells this module happened, in domain terms.
 *
 * It states page SLUGS and not page ids, because a slug is what the compile holds: the qualified id
 * and the stream key are both derived here, through the one identity module, so no caller can spell
 * either of them its own way.
 */
export type WikiTopologyInput =
  | { readonly type: "ConceptDeclared"; readonly slug: string }
  | { readonly type: "ConceptMerged"; readonly aliasSlug: string; readonly canonicalSlug: string }
  | { readonly type: "ConceptDeprecated"; readonly slug: string }
  | { readonly type: "LinkEstablished"; readonly from: string; readonly to: string }
  | { readonly type: "LinkWithdrawn"; readonly from: string; readonly to: string }
  | { readonly type: "SourceAttached"; readonly slug: string; readonly sourceIdentity: string };

/**
 * ONE unversioned fact: everything a domain input determines, and nothing a batch determines.
 *
 * Unversioned on purpose — the version belongs to the stream, not to the fact — so the same fact
 * built twice is the same value, and the appended version is the caller's cursor's answer.
 */
export interface WikiTopologyFact {
  /** Whether the subject is a node (a page) or an edge (a resolved link). */
  readonly streamKind: StreamKind;
  /** The stream's domain identity, as `page-topology-identity` derives it. */
  readonly streamKey: string;
  /** Which of the six S4 names this fact is written as. */
  readonly eventType: WikiTopologyEventType;
  /** The event body, carrying qualified page ids. */
  readonly payload: WikiTopologyPayload;
}

/**
 * A node fact on one page.
 *
 * @param eventType - The S4 name.
 * @param slug - The page's slug.
 * @param payload - The body, already carrying the qualified page id.
 * @returns The unversioned fact.
 */
function nodeFact(
  eventType: WikiTopologyEventType,
  slug: string,
  payload: WikiTopologyPayload,
): WikiTopologyFact {
  return { streamKind: "node", streamKey: wikiNodeStreamKey(slug), eventType, payload };
}

/**
 * An edge fact on the wiki link edge `from -> to`.
 *
 * @param eventType - The S4 name.
 * @param from - The linking page's slug.
 * @param to - The linked page's slug.
 * @param payload - The body, already carrying both qualified page ids.
 * @returns The unversioned fact.
 */
function edgeFact(
  eventType: WikiTopologyEventType,
  from: string,
  to: string,
  payload: WikiTopologyPayload,
): WikiTopologyFact {
  return {
    streamKind: "edge",
    streamKey: wikiEdgeStreamKey(from, to),
    eventType,
    payload,
  };
}

/**
 * Build one unversioned fact from a domain input.
 *
 * The stream kind is the event's own subject, never the caller's choice: a declaration, a merge, a
 * deprecation and a source attachment are facts about ONE page, while establishing and withdrawing a
 * link are facts about one edge identity.
 *
 * @param input - What happened, in domain terms.
 * @returns The fact: stream kind, stream key, S4 name and payload.
 * @throws InvalidStreamKeyError when a slug names no page.
 */
export function wikiTopologyFact(input: WikiTopologyInput): WikiTopologyFact {
  switch (input.type) {
    case "ConceptDeclared":
      return nodeFact(input.type, input.slug, { pageId: wikiPageId(input.slug) });
    case "ConceptDeprecated":
      return nodeFact(input.type, input.slug, { pageId: wikiPageId(input.slug) });
    case "SourceAttached":
      return nodeFact(input.type, input.slug, {
        pageId: wikiPageId(input.slug),
        sourceIdentity: input.sourceIdentity,
      });
    case "ConceptMerged":
      return nodeFact(input.type, input.aliasSlug, {
        aliasPageId: wikiPageId(input.aliasSlug),
        canonicalPageId: wikiPageId(input.canonicalSlug),
      });
    case "LinkEstablished":
      return edgeFact(input.type, input.from, input.to, {
        fromPageId: wikiPageId(input.from),
        toPageId: wikiPageId(input.to),
      });
    case "LinkWithdrawn":
      return edgeFact(input.type, input.from, input.to, {
        fromPageId: wikiPageId(input.from),
        toPageId: wikiPageId(input.to),
      });
  }
}

/**
 * One edge stream as this Stack's log last stated it.
 *
 * The endpoints travel as SLUGS because the emitter builds a withdrawal fact from them through
 * {@link wikiTopologyFact}, which takes slugs and derives the ids. `valid` is the direction of the
 * LAST fact that moved the edge: a stream whose newest such fact is `LinkEstablished` currently
 * holds its edge, one whose newest is `LinkWithdrawn` does not, and one whose endpoint page's
 * identity ENDED after its establishment holds it no more either — see {@link foldNodeState}, which
 * is the reason this state is folded from NODE facts as well. That is exactly the question
 * reconciliation asks of the log, and it is why a version map alone cannot answer it.
 */
export interface WikiEdgeStreamState {
  /** The linking page's slug. */
  readonly fromSlug: string;
  /** The linked page's slug. */
  readonly toSlug: string;
  /** True when the stream's newest fact is `LinkEstablished`. */
  readonly valid: boolean;
}

/**
 * One NODE stream as this Stack's log last stated it: who the page is, and whether it is CURRENT.
 *
 * The slug travels for the same reason {@link WikiEdgeStreamState}'s endpoints do — the caller builds
 * a fact through {@link wikiTopologyFact}, which takes slugs — and `current` is the one question a
 * version map cannot answer: a stream's PRESENCE says a page was stated at some point, while its
 * NEWEST fact says whether that statement still holds. `ConceptDeclared` makes a node current;
 * `ConceptMerged` and `ConceptDeprecated` end it. A node whose newest fact is a retirement is NOT
 * stated any more, which is what lets it be declared again when its page comes back.
 */
export interface WikiNodeStreamState {
  /** The page's slug, read back from the fact that stated it. */
  readonly slug: string;
  /** True when the stream's newest fact is `ConceptDeclared`. */
  readonly current: boolean;
}

/**
 * A Stack's wiki log folded once: the version map, plus the current state of every edge stream.
 *
 * IT IS STILL A MAP, and that is deliberate rather than convenient: the version fold is what
 * {@link appendWikiTopology}'s cursor consumes, three callers already read it as a `Map`, and a
 * caller that only wants versions must not have to learn a second shape. The edge state rides
 * beside those entries as {@link WikiLogFold.edges}, filled by the SAME single pass — so a caller
 * that needs both questions answered pays one read, never two.
 */
export interface WikiLogFold extends ReadonlyMap<string, number> {
  /** The edges this Stack's log holds a stream for, by stream key, at their last-stated direction. */
  readonly edges: ReadonlyMap<string, WikiEdgeStreamState>;
  /**
   * The NODE streams this Stack's log holds, by stream key, at their last-stated state.
   *
   * It rides the SAME single pass as the versions and the edge state — one read, three questions —
   * and it is what makes "has this page been stated" answerable without one stream read per page.
   * A stream absent from this map is not a node stream at all (an edge stream whose payload named
   * another directory, or a stream that states no node fact), never a node that is simply gone.
   */
  readonly nodes: ReadonlyMap<string, WikiNodeStreamState>;
}

/**
 * The direction one LINK fact states, when it states one.
 *
 * Only the two S4 link names move an edge's direction this way; a node fact states no edge here, and
 * the retirement that closes the edges incident to a node is {@link foldNodeState}'s business. An
 * event whose payload names a page of another directory is not an edge of this wiki graph — the
 * same guard `topology-projection.ts` applies before it stores a row — so it is ignored here rather
 * than folded into a set reconciliation would then try to withdraw.
 *
 * @param event - One stored wiki event.
 * @returns The edge it states, or undefined when it states none.
 */
function edgeStateOf(event: StoredEvent<unknown>): WikiEdgeStreamState | undefined {
  if (event.eventType !== "LinkEstablished" && event.eventType !== "LinkWithdrawn") {
    return undefined;
  }
  const { fromPageId, toPageId } = event.payload as LinkEstablishedPayload;
  const fromSlug = slugFromPageId(fromPageId);
  const toSlug = slugFromPageId(toPageId);
  const endpoints = [fromPageId, toPageId].every(
    (pageId) => pageDirectoryFromPageId(pageId) === WIKI_PAGE_DIRECTORY,
  );
  if (!endpoints || fromSlug === "" || toSlug === "") return undefined;
  return { fromSlug, toSlug, valid: event.eventType === "LinkEstablished" };
}

/** The node fact that DECLARES a page, i.e. the only one that makes a node current. */
const DECLARING_EVENT = "ConceptDeclared";

/** The two node facts that END a page's identity, and therefore close the edges incident to it. */
const RETIRING_EVENTS: ReadonlySet<string> = new Set(["ConceptMerged", "ConceptDeprecated"]);

/**
 * The page id a node fact is about, or `undefined` when the event is not a node fact at all.
 *
 * A `ConceptMerged` names the page whose identity was superseded, which is the subject of that fact
 * (the module header has the reason a merge is stated on the ALIAS page's stream); the declaring
 * and the deprecating facts name their own page. The directory guard is the same one the projector
 * applies before it stores a row: an id qualified by another namespace names no page of this graph.
 *
 * @param event - One stored wiki event.
 * @returns The qualified page id, or undefined.
 */
function nodeSubjectOf(event: StoredEvent<unknown>): string | undefined {
  if (event.eventType !== DECLARING_EVENT && !RETIRING_EVENTS.has(event.eventType)) return undefined;
  const payload = event.payload as { readonly pageId?: unknown; readonly aliasPageId?: unknown };
  const pageId = event.eventType === "ConceptMerged" ? payload.aliasPageId : payload.pageId;
  if (typeof pageId !== "string" || pageDirectoryFromPageId(pageId) !== WIKI_PAGE_DIRECTORY) {
    return undefined;
  }
  return pageId;
}

/**
 * Close every edge the log currently holds that is incident to a page whose identity ENDED.
 *
 * THE PROJECTION'S OWN RULE, stated once. `retireNode` (`topology-projection.ts`) closes every
 * interval incident to the retired page in either direction, so this is not a rule this module may
 * choose: it is the rule `wiki.page_links` already applies, mirrored here so the emitter's answers
 * cannot disagree with the table's. Two callers share it and that is the point of it — the FOLD
 * (every stored retirement) and an emission SCOPE's own advance (the retirement it appended a moment
 * ago), which must not be two copies free to drift.
 *
 * The caller decides WHETHER a retirement has anything to close; that guard is each side's own state
 * (the fold's `currentNodes`, the scope's `nodes` map) and is the projector's `retiredAt !== null`
 * early return. It is never made unconditional here: closing an edge the projection still holds
 * current is the divergence in the other direction.
 *
 * The closed edges are RETURNED so a caller that keeps a derived index over them advances that index
 * from the same state change. The emission scope's per-page `held` map is exactly such an index, and
 * a scope that closed `edges` without closing `held` would still state the withdrawal the merge
 * already made true — the F14 defect, one level down at the incremental state.
 *
 * @param edges - The edge state to close in, mutated in place.
 * @param slug - The page whose identity ended.
 * @returns Every edge this closed, as it now stands, in the map's own order.
 */
export function closeIncidentEdges(
  edges: Map<string, WikiEdgeStreamState>,
  slug: string,
): readonly WikiEdgeStreamState[] {
  const closed: WikiEdgeStreamState[] = [];
  for (const [key, edge] of edges) {
    if (edge.fromSlug !== slug && edge.toSlug !== slug) continue;
    const ended = { ...edge, valid: false };
    edges.set(key, ended);
    closed.push(ended);
  }
  return closed;
}

/**
 * Advance the fold's NODE state by one event: the node's newest fact, and the edges a retirement
 * ends.
 *
 * ## Why the newest fact is recorded and not only its side effect on edges
 *
 * A page's node stream says two different things at two different times. Its PRESENCE says the page
 * was stated; its NEWEST FACT says whether that statement still holds. An emitter that asked only
 * the first would treat a RETIRED node exactly like a current one, so a page that vanished, was
 * retired, and then came back could never be declared again — the declaration would be suppressed
 * for the rest of the Stack's life while the edge half self-repaired on every run. That is the F9
 * limitation, and {@link WikiNodeStreamState.current} is the answer: a retirement ends the
 * statement, so a later declaration of the same identity is a NEW fact rather than a repeat.
 *
 * ## Why the fold reads node facts at all, and what it costs the emitter not to
 *
 * A retirement — a merge, or a page's deprecation — ends a page's identity, and the PROJECTOR acts
 * on that: `retireNode` (`topology-projection.ts`) closes every interval incident to the alias, so
 * `wiki.page_links` stops holding those edges as current the moment the fact is in the log. This
 * fold reads the SAME log, so it has to answer the same question, or the two sides of this feature
 * disagree about which edges exist: the emitter compares the resolver's index against the edges the
 * fold says are held, and an edge the merge already closed would look CURRENT to it — so the run
 * after a merge would append a `LinkWithdrawn` the projection never needed, putting a fact in the
 * log that justifies nothing. No diff catches that: the topology was right before the redundant
 * fact and right after it, and the only thing that moved is what the log claims to have observed.
 *
 * ## Why the rule is CONDITIONAL, exactly as the projection's is
 *
 * A retirement closes the incident edges of a node the log currently DECLARES, and of no other. The
 * projector's `retireNode` returns early when the node it is told to retire has no interval to end
 * — an undeclared page, or one already retired — and then leaves that page's edges current. A fold
 * that closed them anyway would disagree in the OTHER direction: it would report an edge gone while
 * the projection still holds it, and the next reconciliation would never withdraw it, because the
 * fold it compares against would have stopped holding it first. So the state is MIRRORED here
 * rather than re-decided: {@link DECLARING_EVENT} makes a node current, {@link RETIRING_EVENTS}
 * end it, and only a retirement with an identity to end closes anything. The invariant that buys is
 * testable and tested (`test/topology-reconcile-vs-projection.test.ts`): the fold's valid edges are
 * exactly the projector's `valid_to is null` rows.
 *
 * It is also free: the same single pass over the same single read, one set membership and no stream
 * read of its own.
 *
 * @param currentNodes - The pages whose node the fold currently holds, mutated in place.
 * @param edges - The fold's edge state, mutated in place.
 * @param event - One stored wiki event that is not a link fact.
 */
function foldNodeState(
  currentNodes: Set<string>,
  nodes: Map<string, WikiNodeStreamState>,
  edges: Map<string, WikiEdgeStreamState>,
  event: StoredEvent<unknown>,
): void {
  const pageId = nodeSubjectOf(event);
  if (pageId === undefined) return;
  // The slug is the payload's page id read back through the repository's parser, never a second
  // identity decision.
  const slug = slugFromPageId(pageId);
  if (slug === "") return;
  if (event.eventType === DECLARING_EVENT) {
    currentNodes.add(pageId);
    nodes.set(event.streamKey, { slug, current: true });
    return;
  }
  // The retirement is recorded whether or not there was an interval to close: the stream's newest
  // fact is what "stated" means, and it now says this identity ended.
  nodes.set(event.streamKey, { slug, current: false });
  // An identity already ended (or never stated) has nothing left to close, which is the projector's
  // own guard.
  if (!currentNodes.delete(pageId)) return;
  closeIncidentEdges(edges, slug);
}

/**
 * Fold a Stack's whole wiki log once: the highest version each stream holds, and every edge's
 * current direction.
 *
 * ONE PASS, and it answers all three questions a reconciliation needs: `stream_version` is
 * contiguous per stream while `seq` gaps, so the version is a MAX per stream; the newest fact that
 * moves an edge is the last one in `seq` order that carries a higher version, so the direction is
 * the LAST-WINS answer; and the newest NODE fact says whether a page is still stated. The read is
 * this Stack's `wiki` log from the start and there is no second one.
 *
 * A stream with no rows is ABSENT from the map rather than present as zero, so "no history" and
 * "history at version zero" cannot be confused; the append treats absence as "start at 1".
 *
 * @param store - The event store.
 * @param stackId - The Stack whose log is folded.
 * @returns The highest version per stream key, carrying each edge's and each node's current state.
 */
export async function loadWikiStreamVersions(
  store: EventStore,
  stackId: string,
): Promise<WikiLogFold> {
  const events = await store.readFrom(stackId, WIKI_TOPOLOGY_GRAPH_KIND, REPLAY_START);
  const versions = new Map<string, number>();
  const edges = new Map<string, WikiEdgeStreamState>();
  const nodes = new Map<string, WikiNodeStreamState>();
  // The pages whose node the log currently holds as CURRENT, which is what decides whether a
  // retirement has an identity to end (see `foldNodeState`). It is this pass's local working set;
  // the published answer is the `nodes` map beside it.
  const currentNodes = new Set<string>();
  for (const event of events) {
    // `leading` means this event is the NEWEST fact seen so far for its stream. A stream's versions
    // are written in order, but the fold states the rule instead of relying on it: only the newest
    // version may decide an edge's direction, so a replay that returned rows out of order would
    // still fold to the same answer.
    const seen = versions.get(event.streamKey) ?? 0;
    if (event.streamVersion < seen) continue;
    if (event.streamVersion > seen) versions.set(event.streamKey, event.streamVersion);
    const edge = edgeStateOf(event);
    if (edge !== undefined) {
      edges.set(event.streamKey, edge);
      continue;
    }
    foldNodeState(currentNodes, nodes, edges, event);
  }
  return Object.assign(versions, { edges, nodes }) as WikiLogFold;
}

/** One unit of emission: the facts that became true together, and the provenance they share. */
export interface WikiTopologyBatch {
  /** When the facts became true in the domain — the caller's instant, never this module's clock. */
  readonly occurredAt: Date;
  /** The compile or ingest job that produced them, or `null` when no job produced them. */
  readonly jobId: string | null;
  /**
   * Whether this batch was BACKFILLED from the read model by a genesis pass, and not observed.
   *
   * It travels with the batch rather than with each fact because a genesis pass has one nature:
   * every fact it states is a reconstruction. Omitted is `false`, so no existing caller of this
   * module changes shape, and a probe reads the answer from `metadata.genesis`.
   */
  readonly genesis?: boolean;
  /**
   * The emitter session's version cursor: the highest version folded or assigned per stream key.
   *
   * Advanced by {@link appendWikiTopology} after every fact, so a stream stated twice in one batch —
   * or in two batches of the same transaction — continues instead of colliding.
   */
  readonly streamVersions: Map<string, number>;
  /** The facts, in the order they should be registered. */
  readonly facts: readonly WikiTopologyFact[];
}

/**
 * The provenance set an event carries beside its payload.
 *
 * A `null` job is an absent provenance value, not a key holding null: `metadata` is what a read model
 * is rebuilt from, and a key present with a null value is indistinguishable from a key somebody
 * forgot to read.
 *
 * ## Why the genesis flag lives HERE, and what it has to be able to answer
 *
 * A GENESIS pass is the one place in this dimension that reads the READ MODEL (the page tables) to
 * state facts the log never observed, so the log would otherwise hold two kinds of fact that read
 * identically: one a run OBSERVED while it resolved a page, and one backfilled from the tables by
 * `createPageTopologyEmitter`'s genesis capability. The flag is what keeps them separable forever,
 * without a second table and without a marker column on the page rows: `genesis: true` means "this
 * fact was reconstructed from the read model", and its ABSENCE means a run observed it.
 *
 * It is a flag and not a timestamp or a run id because the question a probe asks is a yes/no about
 * PROVENANCE. A caller that also needs the instant already has `occurred_at`, and a caller that
 * needs the run already has `job_id` and `metadata.jobId`.
 *
 * @param jobId - The producing job, or `null`.
 * @param genesis - Whether this fact was backfilled from the read model rather than observed.
 * @returns The metadata object to store.
 */
function metadataOf(jobId: string | null, genesis: boolean): WikiEventMetadata {
  const provenance: WikiEventMetadata = jobId === null ? {} : { jobId };
  return genesis ? { ...provenance, genesis: true } : provenance;
}

/**
 * Take the next version of a fact's stream, and advance the cursor past it.
 *
 * @param fact - The fact being appended.
 * @param cursor - The emitter session's version map, mutated in place.
 * @returns The version this fact is written at.
 */
function takeVersion(fact: WikiTopologyFact, cursor: Map<string, number>): number {
  const version = cursor.get(fact.streamKey) ?? 1;
  cursor.set(fact.streamKey, version + 1);
  return version;
}

/**
 * One envelope: the fact, plus what the batch and the store determine.
 *
 * @param fact - The fact.
 * @param version - The version taken for its stream.
 * @param batch - The batch it belongs to.
 * @returns The envelope, ready to append.
 */
function envelopeOf(
  fact: WikiTopologyFact,
  version: number,
  batch: WikiTopologyBatch,
): GraphEventEnvelope<WikiTopologyPayload> {
  return {
    graphKind: WIKI_TOPOLOGY_GRAPH_KIND,
    streamKind: fact.streamKind,
    streamKey: fact.streamKey,
    streamVersion: version,
    eventType: fact.eventType,
    schemaVersion: SCHEMA_VERSION,
    jobId: batch.jobId,
    payload: fact.payload,
    metadata: metadataOf(batch.jobId, batch.genesis === true),
    occurredAt: batch.occurredAt,
  };
}

/**
 * Append one batch of wiki topology facts inside the caller's transaction.
 *
 * ONE `store.append` for the whole batch, on the `tx` the caller already holds: the events must
 * commit or roll back with the projection they feed (binding rule 5), so this function opens no
 * transaction and there is no outbox. The version of each fact is the cursor's next value for its
 * stream, and the cursor advances as the batch is built, which is what makes two facts on one stream
 * in one call become consecutive versions instead of a unique-constraint collision.
 *
 * An empty batch performs no write and returns no events: `store.append` refuses an empty batch by
 * contract (it states nothing and would open no stream), and a compile that resolved nothing must
 * not turn into a refusal.
 *
 * @param store - The event store.
 * @param tx - The caller's transaction, already bound to a Stack.
 * @param batch - The facts, the shared provenance, and the version cursor.
 * @returns The stored events, with the values the rows own.
 * @throws ConcurrencyError when another writer registered one of these stream versions first.
 * @throws InvalidStreamKeyError before any statement, when a fact's slug names no page — which the
 *   builder already refuses, so a batch cannot carry one.
 */
export async function appendWikiTopology(
  store: EventStore,
  tx: DatabaseHandle,
  batch: WikiTopologyBatch,
): Promise<readonly StoredEvent<WikiTopologyPayload>[]> {
  if (batch.facts.length === 0) return [];
  const events = batch.facts.map((fact) =>
    envelopeOf(fact, takeVersion(fact, batch.streamVersions), batch),
  );
  return await store.append(tx, events);
}
