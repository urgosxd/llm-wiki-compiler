import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import type { Database } from "../db.js";
import { forceColumnsOf } from "./relationship-edge-slot.js";
import { canonicalEntityDisplayName, canonicalEntityName } from "./catalog/canonical-entity.js";
import * as kgEvents from "./kg-events/index.js";
import { mergedClass } from "./kg-events/merges.js";
import { foldedStack } from "./kg-events/declared-ids.js";
import { projectStack } from "./kg-events/live-projection.js";
import type { KgEdgeState, KgNodeState } from "./kg-events/state.js";
import { edgeKeyOf } from "./kg-events/streams.js";
import { bindCallerStack } from "./stack_resolver.js";
import {
  retireGraphRowsOnlySupportedBy,
  retireRelationshipsOnlySupportedBy,
} from "./source-forget.js";
import type { ContributionOutcome, EntityWriteMap, SupportBearingNames } from "./graph-support.js";
import { extractionModel } from "./llm/endpoints.js";
import type { ExtractedEntity, ExtractedRelationship } from "./extraction.js";
import type { OntologyClassification } from "./ontology.js";
import type { ClassificationState } from "../schema-open-classification.js";
import type { OntologyVerdict } from "../schema.js";

/**
 * @file packages/llmwiki-kg/ts/src/core/document-consolidation.ts
 * @description Document-extraction consolidation, after the flip: the command layer decides from the
 * PROJECTION, states the fact as an event, and lets the one writer (`kg-events/live-projection.ts`)
 * write the rows.
 *
 * ## What this module no longer does, and why that is the change
 *
 * It used to write `ontology_entities`, `ontology_relationships` and the two attribution tables itself:
 * a `select` to find the row, an `insert … on conflict do update` to decide what it became, and a
 * `returning ontology_verdict` to learn the class its own statement had chosen. Every one of those is
 * gone. The three questions are answered where S5 says they belong:
 *
 * - **Does this subject exist, and what does it hold?** — the folded log, once per pass
 *   (`foldedStack`), through the caller's own transaction, so the events this pass just appended are
 *   visible. Nothing reads a graph row back.
 * - **What did this mention decide?** — a pure function of (fold state, the document that stated it):
 *   {@link contributionOf} answers `new` / `revived` / `replayed`, which is the same three-way answer
 *   `recordContribution`'s two statements used to report, now derived instead of observed.
 * - **What class does the row hold afterwards?** — `mergedClass` (R5), the rule the fold applies, in one
 *   place. The write path's SQL used to spell it a second time in `case … when` arms; a rule that lives
 *   twice can only be right once.
 *
 * ## Why the fold is applied as the events are emitted
 *
 * A pass decides its SECOND fact from the projection its FIRST fact produced: two mentions of one name
 * in one extraction are one row, and the second must see the first (`S5`). The fold that was read at the
 * top of the pass cannot see events the pass appends afterwards, so every emission goes through
 * `emitAndApply`, which appends the event and folds THAT event into the pass's own state — the same
 * arms, the same stream key, the same version, the same instant a replay would read. The decision view
 * therefore cannot drift from the rebuild.
 *
 * ## One writer, and the counts this module still owes its callers
 *
 * The exported return shapes are unchanged, because their consumers are not what this change is about:
 * `EntityWriteMap` still carries the name→id map plus `rejectedRows`, `disagreements` and `documentId`,
 * and `RelationshipWriteOutcome` still carries `written`, `collisions` and the same two counts. What
 * changed is their SOURCE: the ids come from the declarations (S26) and the counts from the rules, never
 * from a `returning` clause that no longer exists.
 *
 * A pass ends with ONE projector call ({@link projectStack}), which folds the Stack's log and states
 * every record it holds. A second call in the same transaction is idempotent — the same fold, the same
 * rows — so an ingest that runs the entity pass and then the relationship pass pays for two passes and
 * corrupts nothing.
 */
/**
 * An extracted entity plus the metadata a CLASSIFYING caller supplies.
 *
 * Every field is optional, so a caller that does not classify (the compiler's
 * in-process path) keeps exactly the behaviour it had: no identity key means the
 * lookup stays the `lower(name)` match and this module derives the stored key with
 * {@link deriveIdentityKey}, and no classification state means the column stays NULL —
 * which the migration defines as "no decision was ever recorded", not as `pending`.
 *
 * `identityKey` is what makes two mentions ONE row (S28, S43): the caller resolves
 * identity first (T5) and this function honours it instead of re-deriving a name.
 *
 * The ontology class is optional here for the same reason as the rest: the routes that
 * never enforce a declaration keep the behaviour they had, and an absent class means the
 * row is accepted — which is the column's own default and the state every row written
 * before the class existed is in. A caller that DID enforce one always supplies it.
 */
export interface ConsolidationEntity
  extends ExtractedEntity,
    Partial<OntologyClassification> {
  /** The identity this mention resolved to; absent or blank is derived from the name here. */
  readonly identityKey?: string;
  /** What the extractor proposed, kept beside the projection label. */
  readonly proposedType?: string;
  /** Operational classification state; absent when the caller never classifies. */
  readonly classificationState?: ClassificationState;
}

/**
 * An extracted relationship plus the metadata a classifying caller supplies.
 *
 * `predicate` is the verb the document used, written once and never rewritten, so
 * a relation nobody could map keeps its meaning instead of collapsing into a
 * generic one (S31). `identityKey` is what keeps two distinct free predicates
 * between the same endpoints apart (S33).
 *
 * The ontology class rides along exactly as it does on {@link ConsolidationEntity}:
 * absent means accepted, and a caller that enforced a declaration supplies the verdict
 * and the reason, so a rejected edge is a ROW rather than a count (S1).
 */
export interface ConsolidationRelationship
  extends ExtractedRelationship,
    Partial<OntologyClassification> {
  /** The original predicate; absent leaves the trigger to copy `type`. */
  readonly predicate?: string;
  /** The predicate-derived identity key; absent leaves the trigger to derive it. */
  readonly identityKey?: string;
  /** Operational classification state; absent when the caller never classifies. */
  readonly classificationState?: ClassificationState;
}


/**
 * What one mention of an entity turned out to be, decided from the projection alone.
 *
 * The three arms are NOT interchangeable: `new` is the only one a contribution bump may run on (R3),
 * `revived` is the same document coming back (S24a) and therefore not a second agreement, and `replayed`
 * describes a retried compile that decided nothing at all.
 */
function contributionOf(existing: KgNodeState | undefined, documentId: string): ContributionOutcome {
  if (existing === undefined) return "new";
  if (!existing.documents.has(documentId)) return "new";
  return existing.detached.has(documentId) ? "revived" : "replayed";
}

/**
 * Whether one edge assertion is a NEW (or re-opened) attribution of the document that stated it.
 *
 * The same three-way question {@link contributionOf} answers for a node, at the edge grain: a free slot
 * is new, an occupied slot is new only for a document that has not stated it, and a document whose
 * attribution was closed counts again because it is a source again (S21e).
 */
function edgeContribution(stored: KgEdgeState | undefined, documentId: string | undefined): boolean {
  if (documentId === undefined) return false;
  if (stored === undefined) return true;
  return !stored.documents.has(documentId) || stored.detached.has(documentId);
}

/** The class an entity row holds after this mention: R5, from the projection and the assertion. */
function entityVerdict(existing: KgNodeState | undefined, entity: ConsolidationEntity): OntologyVerdict {
  const incoming = {
    verdict: entity.ontologyVerdict ?? "accepted",
    reason: entity.ontologyRejectionReason ?? null,
    offending: entity.ontologyOffendingType ?? null,
  };
  if (existing === undefined) return incoming.verdict;
  return mergedClass(existing, incoming).verdict;
}

/** The class an edge row holds after this assertion: the same rule, on the edge's own record. */
function edgeVerdict(stored: KgEdgeState | undefined, relationship: ConsolidationRelationship): OntologyVerdict {
  const incoming = {
    verdict: relationship.ontologyVerdict ?? "accepted",
    reason: relationship.ontologyRejectionReason ?? null,
    offending: relationship.ontologyOffendingType ?? null,
  };
  if (stored === undefined) return incoming.verdict;
  return mergedClass(stored, incoming).verdict;
}

/**
 * Notes when this run's verdict REFUSES an identity the graph already stores as accepted.
 *
 * The one condition the disagreement record counts (S9), written once so the entity and the relationship
 * pass cannot disagree about what a disagreement is. It is deliberately NOT `stored rejected, incoming
 * accepted`: the upgrade direction IS performed by the class rules and leaves its own trace, while this
 * direction is the one the rules keep silently — the stored acceptance survives and its reason is
 * cleared, so the row cannot carry the news.
 *
 * Keyed by ROW id through `into`, so two assertions folding onto one identity count once.
 *
 * @param stored - The record the identity already occupies, with the class it holds.
 * @param incoming - The class this run's extraction gave the identity.
 * @param into - The set of row ids this pass refused while they held an acceptance.
 */
function noteRefusal(
  stored: { readonly id: string | null; readonly verdict: OntologyVerdict } | undefined,
  incoming: OntologyVerdict | undefined,
  into: Set<string>,
): void {
  // An absent incoming verdict is bound as `accepted` by every event below, so it is read the same way
  // here rather than as a third state.
  if (stored?.id == null) return;
  if (stored.verdict === "accepted" && (incoming ?? "accepted") === "rejected") into.add(stored.id);
}

/**
 * One incoming entity with its stored display spelling and D3-selected identity key.
 *
 * @param raw - The entity as the extraction spelled it.
 * @param existingKeys - Keys the Stack already holds; a raw-key match takes precedence under D3.
 * @returns The entity to declare and the identity key its row carries.
 */
function admittedEntity(
  raw: ConsolidationEntity,
  existingKeys: { readonly has: (key: string) => boolean },
): { readonly entity: ConsolidationEntity; readonly identityKey: string } {
  return {
    entity: { ...raw, name: canonicalEntityDisplayName(raw.name) },
    identityKey: kgEvents.declaredIdentityKey(raw, existingKeys),
  };
}

/**
 * The name→id map a consolidation pass returns, with raw-name lookup aliases.
 *
 * Entries stay the canonical `nameToId` keys (D5); `get` also answers the raw lower-case spelling so
 * consumers that look a decision or block name up by its source spelling keep resolving it after a
 * canonicalizing admission.
 */
class EntityLookupMap extends Map<string, string> {
  readonly #aliases = new Map<string, string>();

  recordEntity(canonicalKey: string, rawLower: string, displayLower: string, id: string): void {
    this.set(canonicalKey, id);
    this.#aliases.set(rawLower, id);
    this.#aliases.set(displayLower, id);
  }

  override get(key: string): string | undefined {
    return super.get(key) ?? this.#aliases.get(key);
  }

  override has(key: string): boolean {
    return super.has(key) || this.#aliases.has(key);
  }
}

/**
 * `consolidate_entities` — decide, state and project, returning the name→id map.
 *
 * Reproduced from `app/core/consolidation.py`, including three details that are observable in the
 * database and are now properties of the RULES rather than of a statement:
 *
 * 1. **Confidence arithmetic is a double, rounded by `real` on write.** `contributionConfidence`
 *    computes `min(1.0, existing + 0.05)` in double precision; the fold applies the same rule, so the
 *    stored value is identical to the one the oracle wrote.
 * 2. **A NULL description is rewritten as the empty string**, which `contributionDescription` states
 *    as its own answer rather than leaving to SQL.
 * 3. **The description is replaced only when strictly longer** — R4, one definition (`merges.ts`).
 *
 * `extracted_by_model` is stated by the declaration (S25) and is not moved by a later mention, which
 * the fold enforces by treating it as a birth-only field.
 *
 * @returns lowercased entity name → entity id, carrying the rejected-row and disagreement counts.
 */
export async function consolidateEntityRows(
  tx: DatabaseHandle,
  stackId: string,
  documentId: string,
  extracted: readonly ConsolidationEntity[],
): Promise<EntityWriteMap> {
  // Bind the tenant before any write: every statement the projection runs is tenant-scoped, so under
  // RLS an unbound insert is refused. `stackId` is already this call's own filter.
  await bindCallerStack(tx, stackId, null);
  // One emitter for the pass: it holds this transaction's next version per stream, and the events it
  // appends commit or roll back with the projection below (S8).
  const emitter = kgEvents.createKgEmitter(tx, stackId);
  // ONE derivation for the whole pass (S25), stated by the declaration that creates a row.
  const extractedByModel = extractionModel();
  let state = await foldedStack(tx, stackId);

  const nameToId = new EntityLookupMap();
  // Keyed by ROW id, so two extractions that fold onto one entity are counted once, and the LAST
  // resolved class wins: that is the class the row ends the pass with.
  const verdictByRow = new Map<string, OntologyVerdict>();
  // Also keyed by ROW id, and for the same reason: identities, not assertions.
  const disagreedIds = new Set<string>();

  for (const raw of extracted) {
    const { entity, identityKey } = admittedEntity(raw, state.nodes);
    const existing = state.nodes.get(identityKey);
    noteRefusal(existing, entity.ontologyVerdict, disagreedIds);
    // ONE derivation of this row's address (S26): minted when the row is new, the declared one when it
    // is not. The declaration states the SAME value, so the row and its event cannot disagree.
    const rowId = existing?.id ?? kgEvents.declaredRowId();
    const contribution = contributionOf(existing, documentId);
    nameToId.recordEntity(canonicalEntityName(entity.name), raw.name.toLowerCase(), entity.name.toLowerCase(), rowId);
    // A replayed mention runs no fact and moves no class, which is why it is not counted (see the
    // `stateEntity` arms): the row's class was decided by an earlier ingest.
    if (existing === undefined || contribution !== "replayed") {
      verdictByRow.set(rowId, entityVerdict(existing, entity));
    }
    state = await kgEvents.stateEntity(
      emitter,
      state,
      documentId,
      entity,
      existing,
      contribution !== "replayed",
      // The state the INSERT binds, stated by the declaration (see `DeclarationFacts`) — ONE derivation,
      // so a rebuild writes the same value instead of the NULL the fold would otherwise hold.
      {
        id: rowId,
        extractedByModel,
        ...(entity.classificationState === undefined
          ? {}
          : { classificationState: entity.classificationState }),
      },
    );
  }

  // ONE projector call: the log folded and stated as the tables (S13).
  await projectStack(tx, stackId);

  // The map IS the return, so the counts ride on it: every existing caller binds this value directly
  // (`Map` methods, `ReadonlyMap` assignability), and turning it inside out into an outcome object
  // would break consumers this change is not about.
  return Object.assign(nameToId, {
    rejectedRows: rejectedRowCount(verdictByRow),
    disagreements: disagreedIds.size,
    documentId,
  });
}

/**
 * `consolidate_relationships` — upsert edges, report what they became.
 *
 * Returns the same {@link RelationshipWriteOutcome} its `…Detailed` sibling returns, because
 * the class a collision decided is only observable there: a caller that needs to say how
 * many rows are stored `rejected` cannot derive it from the input it passed in.
 *
 * Reproduced from `app/core/consolidation.py`. Three behaviours worth naming:
 *
 * - **Unresolvable endpoints are skipped, not invented.** `from_id` and `to_id`
 *   come only from the map built above, so an edge naming an entity the
 *   extractor never emitted is dropped silently. The Python comment says this
 *   is rare; it is also why `relationships_extracted` can exceed
 *   `relationships_written`.
 * - **The edge's confidence takes the greatest of the two** and its description
 *   follows only a strictly higher confidence (R1, R2). Because document extraction always emits
 *   0.7, a re-ingest leaves an existing edge's description and confidence untouched and still counts
 *   as written. The rule is the fold's now, not a `greatest()` inside a statement.
 * - **`written` counts attempts, not changed rows.** An update of an unchanged
 *   edge counts exactly like a fresh insert. This is why the measured re-ingest
 *   shows `relationships_written: 1` while `relationships_in_stack` grows to 2:
 *   the write happened, and the row count grew because the *other* relationship
 *   from the second run was a new edge.
 */
export async function consolidateRelationshipRows(
  tx: DatabaseHandle,
  stackId: string,
  extracted: readonly ConsolidationRelationship[],
  nameToId: SupportBearingNames,
): Promise<RelationshipWriteOutcome> {
  return consolidateRelationshipRowsDetailed(tx, stackId, extracted, nameToId);
}

/**
 * One assertion absorbed by another because both folded onto one stored edge.
 *
 * `unique_edge_per_stack` is `(stack_id, from_entity_id, to_entity_id, type)` and
 * `type` carries the LABEL the extraction folded (`deja sin efecto` and
 * `deja_sin_efecto` both become `DEJA_SIN_EFECTO`), while the identity key keeps the
 * original predicate (`core/classify/identity.ts`). Two spellings of one verb between
 * the same nodes therefore reach the database as one edge whose identity key differs
 * — and the slot can only keep one of them.
 *
 * What survives and what is reported:
 *
 * - **The first predicate survives, never the last writer's.** The fold's `declareEdge` fixes
 *   `predicate` at birth and no later event carries one (R6), so the stored verb is the one the first
 *   document used. Silently replacing it would rewrite a source's wording with another source's.
 * - **The collision is reported.** The incoming assertion has no row of its own, so a
 *   caller that logs nothing is claiming a fact it does not hold, which is the
 *   silence S43 forbids.
 */
export interface RelationCollision {
  /** Folded subject name, as the extraction reported it. */
  readonly fromName: string;
  /** Folded object name. */
  readonly toName: string;
  /** The predicate of the assertion that was absorbed. */
  readonly predicate: string;
  /** The folded `type` label both assertions share. */
  readonly type: string;
  /** The original predicate of the row that survived. */
  readonly storedPredicate: string;
}

/** What one relationship pass wrote, and what it could not keep apart. */
export interface RelationshipWriteOutcome {
  /** How many upserts ran, attempts included, exactly as the oracle counts them. */
  readonly written: number;
  readonly collisions: readonly RelationCollision[];
  /**
   * How many DISTINCT relationship rows this pass left stored with class `rejected`.
   *
   * Resolved by R5 from the projection and this run's verdicts, not derived from the input: a
   * duplicate identity collapses onto one slot, and a refusal that collides with an acceptance leaves
   * the ACCEPTED class (S7), so the number is the MERGE's answer.
   *
   * It is a per-call count, so a re-ingest of an earlier chunk reports the refusals it
   * wrote again. That is deliberate: `written` counts attempts by the same rule.
   */
  readonly rejectedRows: number;
  /**
   * How many RELATIONSHIP identities this pass refused while the graph stored them accepted.
   *
   * The direction {@link mergedClass} keeps silently: the stored acceptance survives, its reason and
   * offending type are cleared, and the row therefore reads `accepted`. Keyed by row id, so an identity
   * asserted twice counts once. Present on every value this function returns; optional only so a
   * hand-built value need not state it.
   */
  readonly disagreements?: number;
}

/**
 * Records the assertion this write absorbs, when the stored row has a DIFFERENT identity key.
 *
 * @param stored - The slot's record, when the projection holds one.
 * @param relationship - The incoming assertion.
 * @param collisions - The collisions collected so far.
 */
function noteCollision(
  stored: KgEdgeState | undefined,
  relationship: ConsolidationRelationship,
  collisions: RelationCollision[],
): void {
  if (stored === undefined) return;
  if (stored.identityKey === kgEvents.incomingIdentityKey(relationship)) return;
  collisions.push({
    fromName: relationship.fromEntityName,
    toName: relationship.toEntityName,
    predicate: relationship.predicate ?? relationship.type,
    type: relationship.type,
    storedPredicate: stored.predicate ?? relationship.type,
  });
}

/**
 * How many DISTINCT rows ended the pass stored `rejected`.
 *
 * Keyed by ROW id on purpose: two assertions that fold onto one row are one row, and the last verdict
 * recorded for an id is the class the row ended the pass with. Shared by the entity and the
 * relationship passes because the counting rule is the same one.
 *
 * @param verdictByRow - Every row this pass decided, mapped to the class it holds.
 * @returns The number stored `rejected`.
 */
function rejectedRowCount(verdictByRow: ReadonlyMap<string, OntologyVerdict>): number {
  let rejected = 0;
  for (const verdict of verdictByRow.values()) {
    if (verdict === "rejected") rejected += 1;
  }
  return rejected;
}

/**
 * `consolidate_relationships` with the collisions it caused, for a caller that must
 * record them.
 *
 * @param tx - Transaction carrying the appends and the projection.
 * @param stackId - Stack the edges belong to.
 * @param extracted - The folded relationships, in extraction order.
 * @param nameToId - Folded entity name → entity row id, carrying the document in scope when one is.
 * @returns The attempt count, one record per absorbed assertion, and the two counts the rules answer:
 *   rejected rows, and stored acceptances this pass refused.
 */
export async function consolidateRelationshipRowsDetailed(
  tx: DatabaseHandle,
  stackId: string,
  extracted: readonly ConsolidationRelationship[],
  nameToId: SupportBearingNames,
): Promise<RelationshipWriteOutcome> {
  await bindCallerStack(tx, stackId, null);
  // One emitter for the pass, and the endpoints' identities AND row ids read from the LOG's
  // declarations (`kg-events/declared-ids.ts`): an endpoint the log never declared is refused by name
  // rather than guessed from the table.
  const emitter = kgEvents.createKgEmitter(tx, stackId);
  const extractedByModel = extractionModel(); // ONE derivation for the pass (S25).
  const endpoints = await kgEvents.declaredEndpoints(tx, stackId, extracted, nameToId);
  let state = await foldedStack(tx, stackId);
  let written = 0;
  const collisions: RelationCollision[] = [];
  const verdictByRow = new Map<string, OntologyVerdict>();
  const disagreedIds = new Set<string>();
  const documentId = nameToId.documentId;

  for (const relationship of extracted) {
    const from = endpoints.get(canonicalEntityName(relationship.fromEntityName));
    const to = endpoints.get(canonicalEntityName(relationship.toEntityName));
    // An endpoint the extraction never emitted is not in the map at all, and the edge is SKIPPED —
    // never invented, which is the behaviour `consolidate_relationships` has always had.
    if (from === undefined || to === undefined) continue;

    // The force is refused HERE, before any event or statement, so a document carrying an unreadable
    // value states nothing at all (S8).
    forceColumnsOf(relationship.polarity, relationship.modality);
    const claim = kgEvents.edgeClaimOf(relationship, from, to);
    const stored = state.edges.get(edgeKeyOf(claim));
    noteCollision(stored, relationship, collisions);
    noteRefusal(stored, relationship.ontologyVerdict, disagreedIds);

    // ONE derivation of the row's address (S26): minted when the slot is free, the declared one when
    // it is not. The declaration states it only in the first case, which is the only case in which
    // this pass creates the row.
    const edgeId = stored?.id ?? kgEvents.declaredRowId();
    const attributed = edgeContribution(stored, documentId);
    verdictByRow.set(edgeId, edgeVerdict(stored, relationship));
    state = await kgEvents.stateEdge(emitter, state, relationship, claim, stored, nameToId, attributed, {
      id: edgeId,
      extractedByModel,
      ...(relationship.classificationState === undefined
        ? {}
        : { classificationState: relationship.classificationState }),
    });
    written += 1;
  }

  // ONE projector call: the log folded and stated as the tables (S13).
  await projectStack(tx, stackId);

  const rejectedRows = rejectedRowCount(verdictByRow);
  return { written, collisions, rejectedRows, disagreements: disagreedIds.size };
}
/** What the compiler knows about a source it wants to register as a document. */
export interface DocumentRegistration {
  /** Stack the document belongs to. */
  readonly stackId: string;
  /** Identity of the source, e.g. its URL or file path. */
  readonly source: string;
  /** Full text that was extracted. */
  readonly body: string;
  /** Human-facing title, used as the stored filename. */
  readonly title: string;
}

/**
 * Register a source as a document row and return its id.
 *
 * WHY THIS EXISTS. `consolidate_entities` writes `entity_source_documents`, whose
 * `document_id` is a FOREIGN KEY onto `stack_documents`. The upstream server only
 * ever inserted that parent row from its HTTP upload handler
 * (`routes/documents/upload.ts`), so the in-process path had no way to satisfy the
 * constraint: every consolidation failed with a foreign-key violation and the
 * graph dimension could never write anything. This closes that gap with the same
 * SQL shape the upload handler uses.
 *
 * ADDRESSED BY `(stack_id, storage_path)`, NOT BY THE DIGEST. A compiler-registered
 * document stores its source identity in `storage_path`, so that pair names the document this
 * registration IS. A row already there is UPDATED IN PLACE — the caller never invents an id,
 * Postgres owns it, and a re-ingest of one source cannot fork a second document at one path.
 * Nothing is addressed by `source_hash` any more: the digest is a content-derived column, kept
 * and healed by the ordinary write, so a row written by an older formula is still found by its
 * path and updated without a migration or a backfill (forward-only).
 *
 * THE UPDATE WRITES EXACTLY WHAT AN INSERT OF THE SAME INPUT WOULD: `source_hash`, `size_bytes`,
 * `content_type`, `truncated`, `original_length`, `filename` and `forgotten_at`. `ingested_at` is
 * left alone — it is the row's own ingestion stamp, not a content-derived column — and so is
 * `storage_path`, which already holds the identity being addressed.
 *
 * THE BRANCHES THIS DECIDES, each pinned by `core/document-identity-registration.test.ts`:
 *
 * - **No row at that path.** INSERT, exactly as before.
 * - **One live row there** (`superseded_at is null`). UPDATE it. A row a forget closed
 *   (`forgotten_at is not null`) is REVIVED by the same statement, which clears `forgotten_at`:
 *   the same source is back and the row that carries it is the row this source IS. Revival is
 *   the pattern the graph half already uses (`entityUpdateSql` clears `retired_at`), and without
 *   it a forgotten source could never be re-ingested: the document surface would 404 its id and
 *   the graph would attribute nothing to it.
 * - **More than one live row there.** Legal in the schema (`idx_docs_current` is not unique) and
 *   exactly the residue the old hash addressing left behind, so this does not refuse: it picks
 *   deterministically — newest `ingested_at` first, then the smaller `id` — and never leaves the
 *   pick to the planner.
 * - **Only superseded rows there** (`superseded_at is not null`). REFUSED, never resurrected: the
 *   write throws `already_superseded: <documentId>` before any statement that could write, so the
 *   whole transaction rolls back and nothing lands. The message leads with the token the PUT
 *   surface already publishes (`ReplaceRefusalCode`), because the ingest surface has no `code`
 *   member to carry it and the refusal reaches a caller as the compile's error text.
 * - **The digest this write would store belongs to ANOTHER row.** REFUSED, for the same reason
 *   the PUT's `hashHolder` refuses: `unique_hash_per_stack` covers every row of the Stack,
 *   forgotten and superseded ones included, and a raw `23505` escaping into the compile's error is
 *   the defect that check exists to remove. The message leads with the published `hash_conflict`
 *   token: `hash_conflict: <existingDocumentId>`.
 *
 * Both refusals are raised as an error named `DocumentRegistrationRefusal` carrying the published
 * token as `code` and the document it is about as `documentId`.
 *
 * ## Why this binds the tenant like its two siblings
 *
 * Every statement here is tenant-scoped, and `stack_documents` carries a
 * `tenant_isolation` policy with a `WITH CHECK`, so an insert whose bound tenant
 * does not match `stack_id` is REFUSED. Measured under the application role:
 * SQLSTATE 42501, `new row violates row-level security policy for table
 * "stack_documents"`, which failed the whole graph write.
 *
 * `consolidateEntityRows` and `consolidateRelationshipRows` already bound before
 * their writes; this function did not, and the asymmetry was invisible because
 * every suite connects as `aks` -- a SUPERUSER with `BYPASSRLS`, where no policy
 * runs at all. Binding here is what makes the three writes consistent and the
 * dimension work under the role production is meant to use.
 *
 * @param tx - Transaction that will also carry the consolidation writes.
 * @param registration - Source identity, body, and title.
 * @returns The document row's id.
 * @throws A `DocumentRegistrationRefusal` when the addressed row is superseded, or when another
 *   row already holds the digest this registration would store.
 */
export async function registerDocumentRow(
  tx: DatabaseHandle,
  registration: DocumentRegistration,
): Promise<string> {
  // Before the insert, for the same reason the consolidation functions do it:
  // the policy validates what is written against the bound tenant.
  await bindCallerStack(tx, registration.stackId, null);

  const sourceHash = createHash("sha256")
    .update(registration.source)
    .update("\u0000")
    .update(registration.body)
    .digest("hex");
  // One statement decides the address: the live row wins over any superseded one, and among
  // equals the newest ingestion wins, then the smaller id (no bare unordered `limit 1`).
  const [held] = await tx.execute<{ id: string; superseded: boolean }>(sql`
    select id, superseded_at is not null as superseded from stack_documents
    where stack_id = ${registration.stackId} and storage_path = ${registration.source}
    order by superseded_at is not null, ingested_at desc, id limit 1
  `);
  if (held?.superseded === true) throw Object.assign(new Error(`already_superseded: ${held.id}`), {
    name: "DocumentRegistrationRefusal", code: "already_superseded", documentId: held.id });
  const [rival] = await tx.execute<{ id: string }>(sql`
    select id from stack_documents where stack_id = ${registration.stackId}
      and source_hash = ${sourceHash} and id is distinct from ${held?.id ?? null}::uuid
    order by id limit 1
  `);
  if (rival !== undefined) throw Object.assign(new Error(`hash_conflict: ${rival.id}`), {
    name: "DocumentRegistrationRefusal", code: "hash_conflict", documentId: rival.id });
  const sizeBytes = Buffer.byteLength(registration.body, "utf8");
  const rows = held === undefined
    ? await tx.execute<{ id: string }>(sql`
        insert into stack_documents (stack_id, filename, storage_path, size_bytes, content_type, source_hash)
        values (${registration.stackId}, ${registration.title}, ${registration.source},
          ${sizeBytes}, 'text/markdown', ${sourceHash}) returning id`)
    : await tx.execute<{ id: string }>(sql`
        update stack_documents set source_hash = ${sourceHash}, size_bytes = ${sizeBytes},
          content_type = 'text/markdown', truncated = false, original_length = null,
          filename = ${registration.title}, forgotten_at = null
        where id = ${held.id}::uuid and stack_id = ${registration.stackId} returning id`);
  const row = rows[0];
  if (row === undefined) throw new Error("registerDocumentRow returned no row");
  return row.id;
}

/**
 * Mark every document row a source owns as forgotten, stating the facts that removal is first.
 *
 * WHY `storage_path` IS THE MATCH COLUMN. The compiler has no filename to give the
 * graph, so it registers a document with the SOURCE IDENTITY (a URL or path) in
 * `storage_path`. That column is therefore the only link between a source string
 * and its rows.
 *
 * MARKS ALL GENERATIONS, BY DESIGN. A source whose content changed produces a
 * different `source_hash` and therefore a different row. Forgetting the source
 * must close every one of them, not only the newest, or the graph keeps serving
 * text the source no longer has.
 *
 * THE ROWS ARE CLOSED AND KEPT (S21e). `forgotten_at` is the document's own validity mark, exactly as
 * `retired_at` is the graph's and `detached_at` is the attribution's: a row that may not be erased is
 * marked, and every read that lists, serves or counts a document or a chunk filters the mark. What the
 * `delete` used to take — the chunks, the attribution, the evidence — stays as rows, and the two
 * `on delete restrict` keys on the attribution (S21b) mean it could not be taken silently even if this
 * statement tried. `forgotten_at is null` keeps a repeated forget from moving the instant, so a
 * reconciler's retry is a no-op in the tables as well as in the log.
 *
 * THE ATTRIBUTIONS ARE CLOSED, NOT ERASED (S21, S21a; `kg-events/attribution-detach.ts`).
 * Every `entity_source_documents` / `relationship_source_documents` row this source's documents
 * supported gains `detached_at` and KEEPS its `contributed_at`, so the projection can still say
 * which document stated the subject and when it stopped. Each closed row is stated as a
 * `DocumentDetached` on this same transaction, which is what makes the closure replayable.
 *
 * RETIRES THE COMPILED ROWS THE SOURCE ALONE SUPPORTED, FIRST. The compiled graph carries no
 * document column, so the closure cannot reach it: `ontology_entities` and
 * `ontology_relationships` would keep being served after their only source was retracted.
 * {@link retireRelationshipsOnlySupportedBy} closes the edges nothing else stated and
 * {@link retireGraphRowsOnlySupportedBy} the entities nothing else supported — and both have to run
 * BEFORE the mark below, because the support they read is what the source's documents still carry.
 *
 * THE ORDER IS EXPLICIT AND NO LONGER DECIDES WHAT SURVIVES. While this statement deleted, the
 * relationships had to be closed first: an entity `DELETE` cascaded its edges and their support rows
 * away, so after it an unattributed edge and one whose attribution had just vanished were
 * indistinguishable. Every statement here is an `UPDATE`, so each fact is stated on the caller's
 * transaction before the document rows are marked, and nothing gains from reordering them. The
 * historical order is kept.
 *
 * @param tx - Transaction carrying the closure, the detachments and the mark.
 * @param stackId - Stack the source belongs to; scoping prevents a cross-stack mark.
 * @param source - Source identity recorded at ingest time.
 */
export async function forgetDocumentRows(
  tx: Database,
  stackId: string,
  source: string,
): Promise<void> {
  await retireRelationshipsOnlySupportedBy(tx, stackId, source);
  await retireGraphRowsOnlySupportedBy(tx, stackId, source);
  // The attribution half of the same ruling, and it has to run while the document rows are still
  // live: the closure matches a source through `storage_path`, and the facts it states are what the
  // document rows keep (S21b).
  await kgEvents.detachDocumentAttributions(tx, stackId, { source });
  // The projection ran inside the attribution closure above, which is the last statement of this
  // command that changes a projected table: the retirements and the closures are one fold, and the
  // document's own mark is `stack_documents`, which the projection does not write.
  await kgEvents.markDocumentsForgotten(tx, stackId, { source });
}


/**
 * Forget exactly ONE document row: the same three facts a source-wide forget states, for one row.
 *
 * The per-document delete routes (`DELETE /stacks/:stackId/documents/:doc_id`, and the retraction's
 * row-scoped form) reach this instead of a `delete`, which is what S21b's `restrict` keys are for: a
 * `delete from stack_documents` on an attributed document is REFUSED by the schema (`23503`), so a
 * route that still issued one answered `500` where the baseline answered `204`. Nothing here is a
 * deletion — the attribution is CLOSED (`detached_at`, stated as `DocumentDetached`) and the row is
 * MARKED (`forgotten_at`) — so every read that serves documents or attribution stops presenting it
 * while the rows and their history stay replayable.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: retire the graph rows the document supported. The baseline
 * delete cascaded the chunks, the attribution and the evidence, and left `ontology_entities` /
 * `ontology_relationships` exactly as they were — so an entity shared with another source stayed
 * served, and one this document alone supported stayed served too. Retiring here would be a fact
 * nobody stated before, so this function only restates the baseline's observable outcome with rows
 * that survive. The source-wide form ({@link forgetDocumentRows}) is where retirement belongs,
 * because that is the command that knows a whole source left.
 *
 * @param tx - Transaction carrying the closure and the mark.
 * @param stackId - Stack the document must belong to; scoping prevents a cross-stack mark.
 * @param documentId - The `stack_documents` row to close.
 */
export async function forgetDocumentRow(tx: DatabaseHandle, stackId: string, documentId: string): Promise<void> {
  await kgEvents.detachDocumentAttributions(tx, stackId, { documentId });
  await kgEvents.markDocumentsForgotten(tx, stackId, { documentId });
}
