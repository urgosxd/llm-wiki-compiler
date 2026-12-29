/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts
 * @description The durable contradiction VERDICTS: one row per evaluation the engine was BILLED
 * for, written beside the findings in the same transaction and read back by a reader of its own.
 *
 * ## Why this table is a sibling of `kg_contradiction_findings` and not a flag on it
 *
 * The findings table holds CONCLUSIONS. A candidate the severity gate rejected produced no
 * conclusion: the model answered, the answer was paid for, and the gate declined to report it. A
 * boolean column on the findings table saying "this row is not really a finding" would push that
 * condition into every reader that already treats those rows as findings — `list_contradictions`,
 * the flow's `contradiction_cases` operation, `accept_finding` — and the first reader that forgot
 * would answer a withheld candidate as a contradiction somebody has to resolve. A finding and an
 * evaluation are different things, so they are different tables, different stores and different
 * payloads.
 *
 * ## What a row here means, and what it deliberately does not
 *
 * It records what was PAID for. Only a candidate that reached the classifier is written: the
 * heuristics that run BEFORE a request — an undeclared class, a multi-valued predicate, an empty
 * change set, the pair ceilings — never billed anything, so no model judged them, and they must not
 * appear here as evaluations. That distinction is structural rather than a check: the caller
 * receives its rows from the list the engine produced by AWAITING a request per candidate, so a
 * skipped candidate has nothing to hand over. "We paid and this is what came back" and "we never
 * asked" are different facts, and only the first is a verdict.
 *
 * The five judgement columns are nullable because absence is honest and a zero is not: a verdict
 * whose answer carried no severity band was never asked the question. `became_finding` and
 * `finding_id` say what the gate decided, so the audit trail is complete on its own — a reader can
 * tell a confirmed contradiction from a rejected judgement without joining anything.
 *
 * ## The upsert discipline, unchanged from the findings table
 *
 * `(stack_id, candidate_key)` is the conflict target because every candidate already carries a
 * stable, order-independent key: `stackId|subject|predicate|objectA|objectB` for an edge pair
 * (`core/contradiction/candidates.ts`) and `stackId|kind|left|right` for a node pair
 * (`core/contradiction/node-candidates.ts`). A re-evaluation therefore UPDATES the row it already
 * has, moves `last_seen_at` and increments `runs`, and never touches `first_seen_at` — when the
 * engine first judged this candidate is history. The judgement itself IS re-written on conflict,
 * `became_finding` and `finding_id` included: a re-evaluation is a fresh answer, and this row states
 * the LATEST one, exactly as `message` and the judgement columns do on the findings table.
 *
 * ## The anchor: WHICH two claims the judgement was about, and the TWO different NULLs
 *
 * A verdict records what a judgement was about, and for the relationship pass that is two
 * `ontology_relationships` rows: `claim_a_id` / `claim_b_id`, filled at the write site from the
 * candidate's own `touchedEdge` / `peerEdge` (`core/lint/semantic-contradiction.ts`).
 *
 * Only an `edge-pair` verdict carries an anchor, and that is a fact about the passes rather than a
 * convention. `node-ontology` compares one entity against a `class:<Name>` literal that is not a
 * row of any table, and a HISTORICAL `node-node` row compared two `ontology_entities` rows — an
 * ENTITY id written into this column would join to no relationship. Neither has a claim to name.
 *
 * That mistake would be invisible: the two columns are bare `text` with NO foreign key and NO
 * check, deliberately (`db/schema.sql`, "Mirrors
 * `migration_contradiction_verdict_claim_anchor.sql`"), because a verdict must outlive the edge it
 * judged. Nothing at the database would refuse an entity id or a `class:` string, and the read
 * would render it as a false ABSENCE — an anchor that answers nothing, which is indistinguishable
 * from one whose row was retired.
 *
 * So a NULL anchor has two incompatible meanings, and they never collapse into one reading:
 *
 * - `kind` is not `edge-pair`: the verdict's subject is NOT a claim. A stated fact.
 * - `kind` is `edge-pair` and the anchor is NULL: it was never recorded — every row written before
 *   the column existed. An unknown.
 *
 * {@link VerdictClaimAnchor} names which of the two a row is in, and {@link
 * StoredContradictionVerdict.claimA} / `.claimB` say, per claim, whether the graph states it. A
 * claim whose anchored row is GONE is `unknown`, never absent and never partly filled: the verdict
 * is still served, because a judgement does not stop having happened when its referent retires.
 *
 * ## Why the claim content is read with TEXT equality, and why it reuses the normalizer
 *
 * The anchor is `text` and the row id is `uuid`, so the join is `relationship.id::text = any(...)`
 * — the cast goes on the UUID side, never on the stored text, for the two reasons
 * `db/migration_contradiction_case_claim_indexes.sql` states: a cast on the indexed text column is
 * non-sargable, and it THROWS on a stored value that is not a valid uuid, which a read path must
 * not acquire from a value it merely stored.
 *
 * The projection reuses `toRelationshipEdges` / `normalizeEdge` rather than re-deriving a statement
 * and a force: those two functions are where the graph decides what a row asserts and what a row
 * that states NO force means (`STATED_FORCE`, S10). A second reading here would be a second answer
 * to the same question, and the served evidence would stop being the evidence the judge saw.
 *
 * ## The evidence: which DOCUMENTS stated a claim, as a COLLECTION
 *
 * A claim is a projection of one `ontology_relationships` row, and the documents behind an edge are
 * `relationship_source_documents` -> `stack_documents` (`db/schema.sql`, GROUP 17 and GROUP 3). That
 * hop is EDGE level and it is a SET: the attribution table is keyed `(relationship_id, document_id)`,
 * so one claim row may cite MANY documents, and a single document field would answer one source for
 * a claim two sources stated.
 *
 * `A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED".` — the schema's own
 * sentence beside that table. Every edge written before the table existed has ZERO rows there, and
 * so does every row a path that holds no document wrote, so an empty list is NOT a measurement. The
 * served evidence therefore carries a NAMED `resolution` beside the items and answers
 * `documents: null` when nothing measured it; `[]`, `0` or "none" for an unmeasured claim is a
 * reported count nobody took, which is the exact false green this surface exists to remove. A claim
 * object is where it lives because the documents belong to the claim, not to the verdict that
 * compared it — and the two states stay distinguishable from a claim that was never served at all.
 *
 * A CLOSED ATTRIBUTION IS NOT SUPPORT (`core/source-forget.ts`, S21a). A row whose `detached_at` is
 * set records that a document STOPPED being a source; every read that answers "who supports this"
 * filters it, and this one splices `openSupportClause` rather than re-spelling it, so the served
 * evidence and the retirement rule cannot disagree about what support is. What forgetting a
 * document does is CLOSE its attribution, so the same filter is what keeps a forgotten document off
 * this payload; the SUPERSESSION triple on `stack_documents` is a different axis that NO path
 * writes (`core/kg-events/column-policy.ts`), so it is neither filtered nor served — a permanently
 * null field on the wire is noise, not a measurement.
 *
 * ## Why the SQL is written with `sql` tags, and why tenancy is bound here
 *
 * The same two reasons `contradiction-store.ts` gives. `../../schema.ts` is where typed mirrors live
 * and a mirror nobody compares is a second definition of the table, so the statements follow the
 * convention the registry stores already use: `tx.execute<T>(sql\`...\`)` with parameter binding,
 * never a spliced value. And the table carries the forced `tenant_isolation` policy, whose predicate
 * compares against the `app.stack_id` GUC **including for the table owner**, so {@link bindTenant}
 * — the one place that knows the GUC's name and the transaction-local flag — is called rather than
 * re-implemented, which is why both functions take a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { toPostgresArrayLiteral } from "../aks_serializers.js";
import type { Modality, Polarity } from "../claim-force.js";
import type { BilledEvaluationKind } from "../contradiction/evaluate.js";
import { toRelationshipEdges } from "../contradiction/neighbourhood.js";
import { normalizeEdge } from "../contradiction/normalize.js";
import { retirementClause } from "../retirement-filter.js";
import { openSupportClause } from "../source-forget.js";
import { bindTenant } from "../stack_resolver.js";
import { compareText } from "./findings.js";

/**
 * The closed vocabulary the `kind` column holds: the engine's passes plus the HISTORICAL
 * `node-node` member.
 *
 * `node-node` is no longer produced (`odd/tasks/node-pass-cull.md` S1 removed the family), but rows
 * already stored under it are still read back here: dropping the member would make a stored
 * verdict unreadable and fail the whole Stack's payload. Keeping it explicit gives those rows
 * their own name instead of reporting them under a current pass.
 */
export type StoredVerdictKind = BilledEvaluationKind | "node-node";

/** The closed vocabulary the `kind` column holds: the engine's passes plus the historical member. */
const STORED_KINDS: readonly StoredVerdictKind[] = ["edge-pair", "node-node", "node-ontology"];

/** The columns one stored verdict carries, for the read below. */
const STORED_COLUMNS = sql.raw(
  "stack_id, candidate_key, kind, claim_a_id, claim_b_id, rule, classification, severity_band," +
    " confidence, sufficiency, explanation, became_finding, finding_id, runs, first_seen_at," +
    " last_seen_at",
);

/**
 * One billed evaluation, as the engine's own run hands it over.
 *
 * Everything but `candidateKey`, `kind`, `becameFinding` and `findingId` is the model's verbatim
 * answer, nullable, because absence is honest: a column nobody answered keeps NULL rather than a
 * zero that would read as an answer.
 */
export interface ContradictionVerdictInput {
  /** The candidate's own stable key; half of its identity. */
  readonly candidateKey: string;
  /** Which pass produced it, or the historical `node-node` member of a stored row. */
  readonly kind: StoredVerdictKind;
  /**
   * The relationship row the pair's first claim is, or `null` for a node pass.
   *
   * Filled ONLY for `edge-pair`, and that is the whole point of the column: the two node passes
   * judge entity ids and a `class:<Name>` literal, neither of which names a relationship row, and
   * the column carries no foreign key to refuse them.
   */
  readonly claimAId: string | null;
  /** The relationship row the pair's second claim is, or `null` for a node pass. */
  readonly claimBId: string | null;
  /** The finding rule that pass raises, so a client reads a verdict in the same vocabulary. */
  readonly rule: string;
  /** The arm the model chose, or `null` when it answered nothing to this. */
  readonly classification: string | null;
  /** The band the model named, or `null`. */
  readonly severityBand: string | null;
  /** The vendor's confidence in the classification, or `null`. */
  readonly confidence: number | null;
  /** The vendor's answer to the sufficiency question, or `null`. */
  readonly sufficiency: number | null;
  /** The assessor's deterministic sentence about why, or `null`. */
  readonly explanation: string | null;
  /** Whether the severity gate kept it as a finding. */
  readonly becameFinding: boolean;
  /** The stored `kgf:` id when it was kept, and `null` when it was withheld. */
  readonly findingId: string | null;
}

/**
 * Which of the three relationships a verdict has to the claims it judged.
 *
 * `claim-pair` records both anchors; `not-a-claim` is a node pass, whose subject is not a claim at
 * all (a stated fact); `unrecorded` is an `edge-pair` verdict written before the anchor existed
 * (an unknown). The last two are DIFFERENT states that share a NULL, so a reader that receives
 * only `claimAId: null` cannot tell "this judgement was never about a claim" from "the anchor was
 * never recorded" — which is why this discriminator travels beside them.
 */
export type VerdictClaimAnchor = "claim-pair" | "not-a-claim" | "unrecorded";

/**
 * One DOCUMENT that stated a claim.
 *
 * The four descriptive columns are the ones a reader can act on — what the file is called, where it
 * lives, how big it is and what type it was uploaded as — and the id is what every other document
 * surface of this API is addressed by. The validity marks are NOT here: an attribution whose
 * `detached_at` is set is not evidence and is not served at all, so a `detachedAt` field would be a
 * null on every row that can reach this payload.
 */
export interface ServedClaimDocument {
  /** The `stack_documents` row that stated the claim. */
  readonly documentId: string;
  /** The original filename as uploaded. */
  readonly filename: string;
  /** Where the file lives, relative to the container's upload root. */
  readonly storagePath: string;
  /** Size of the file in bytes. */
  readonly sizeBytes: number;
  /** The MIME type from the upload, or `null` when none was stated. */
  readonly contentType: string | null;
}

/**
 * Which documents stated one claim, and whether anything measured them at all.
 *
 * The discriminator is NOT redundant with the items: `unknown` says the attribution was never
 * recorded (or every row it had is closed), and it is the only state in which `documents` is `null`.
 * A reader that treats an absent list as an empty one reports a count nobody took — the rule beside
 * the table is `ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED"`, so the state is NAMED and the list is
 * withheld rather than emptied.
 */
export interface ServedClaimEvidence {
  /** Whether the attribution was read and answered rows, or answers nothing at all. */
  readonly resolution: "stated" | "unknown";
  /** The documents that stated the claim, in the order they became sources; `null` when unknown. */
  readonly documents: readonly ServedClaimDocument[] | null;
}

/**
 * One claim a verdict was formed on, as the graph states it now.
 *
 * `resolution` is the discriminator, and it is per CLAIM rather than per verdict because one
 * anchor can name a live row while the other names a retired one: the pair is two independent
 * referents, and reporting half of it as unknown is the honest answer.
 *
 * The force is the claim's RESOLVED force, from `normalizeEdge` — the one place that decides what a
 * row stating none means (`STATED_FORCE`). Serving the raw column instead would put a second
 * reading of absence on the wire, and the whole reason this surface exists is that the evidence a
 * verdict was formed on must be the evidence the engine read.
 */
export interface ServedContradictionClaim {
  /** Whether the graph still states this claim, or the anchored row answers nothing. */
  readonly resolution: "stated" | "unknown";
  /** The claim as stated, in the form the classifier read; `null` when unknown. */
  readonly statement: string | null;
  /** The polarity half of its force; `null` when unknown. */
  readonly polarity: Polarity | null;
  /** The modality half of its force; `null` when unknown. */
  readonly modality: Modality | null;
  /** The documents that stated it, or the named state that says nothing measured them. */
  readonly evidence: ServedClaimEvidence;
}

/** One claim's assertion, before the documents that stated it are attached. */
type AssertedClaim = Pick<
  ServedContradictionClaim,
  "resolution" | "statement" | "polarity" | "modality"
>;

/** The claim an anchor names when no row answers it: unknown, and never an empty claim. */
const UNKNOWN_CLAIM: AssertedClaim = Object.freeze({
  resolution: "unknown",
  statement: null,
  polarity: null,
  modality: null,
});

/**
 * The evidence of a claim nothing measured: a named unknown, and no list to mistake for a count.
 *
 * Frozen and shared because every unmeasured claim is the same answer, and because a fresh `[]` per
 * claim is exactly the shape this rule forbids.
 */
const UNKNOWN_EVIDENCE: ServedClaimEvidence = Object.freeze({
  resolution: "unknown",
  documents: null,
});

/** One verdict as it came back out of the table. */
export interface StoredContradictionVerdict {
  /** The Stack the evaluation belongs to; half of its identity. */
  readonly stackId: string;
  /** The candidate's own stable key. */
  readonly candidateKey: string;
  /** Which pass produced it, or the historical `node-node` member. */
  readonly kind: StoredVerdictKind;
  /** Which of the three anchor states this row is in, so the two NULLs never collapse. */
  readonly claimAnchor: VerdictClaimAnchor;
  /** The first claim the judgement was about, as stored; `null` when there is none. */
  readonly claimAId: string | null;
  /** The second claim the judgement was about, as stored; `null` when there is none. */
  readonly claimBId: string | null;
  /** What the first anchor resolves to, or `null` when this verdict names no claim. */
  readonly claimA: ServedContradictionClaim | null;
  /** What the second anchor resolves to, or `null` when this verdict names no claim. */
  readonly claimB: ServedContradictionClaim | null;
  /** The finding rule that pass raises. */
  readonly rule: string;
  /** The arm the model chose, or `null`. */
  readonly classification: string | null;
  /** The band the model named, or `null`. */
  readonly severityBand: string | null;
  /** The vendor's confidence, or `null`. */
  readonly confidence: number | null;
  /** The vendor's sufficiency answer, or `null`. */
  readonly sufficiency: number | null;
  /** The assessor's sentence about why, or `null`. */
  readonly explanation: string | null;
  /** Whether the severity gate kept it as a finding. */
  readonly becameFinding: boolean;
  /** The stored `kgf:` id when it was kept, `null` when it was withheld. */
  readonly findingId: string | null;
  /** How many evaluations have seen this candidate, including the first. */
  readonly runs: number;
  /** When the engine first judged it; never moved by a re-evaluation. */
  readonly firstSeenAt: string;
  /** When an evaluation last judged it. */
  readonly lastSeenAt: string;
}

/**
 * What one row of the table holds, as the driver returns it.
 *
 * An ALIAS and not an interface, for the reason `contradiction-store.ts` states: `execute` constrains
 * its row type to `Record<string, unknown>`, and only aliases of object types get TypeScript's
 * implicit index signature.
 */
type StoredVerdictRow = {
  readonly stack_id: string;
  readonly candidate_key: string;
  readonly kind: string;
  readonly claim_a_id: string | null;
  readonly claim_b_id: string | null;
  readonly rule: string;
  readonly classification: string | null;
  readonly severity_band: string | null;
  readonly confidence: number | null;
  readonly sufficiency: number | null;
  readonly explanation: string | null;
  readonly became_finding: boolean;
  readonly finding_id: string | null;
  readonly runs: number;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
};

/**
 * Narrow one stored `kind` onto the closed vocabulary the store declares.
 *
 * The table carries no check constraint — its shape is the sibling table's, and a new constraint
 * over live rows is a migration failure waiting for the first unexpected value — so a hand-edited
 * row could hold a pass nothing can interpret. Failing loudly beats serving a verdict whose origin
 * nothing downstream can weigh.
 *
 * EXPORTED so the aggregate view (`contradiction-veracity.ts`) narrows a count of rows by the SAME
 * vocabulary this reader narrows a row: a second copy of the pass names would agree today and
 * drift the first one an engine pass is added, and the drift would be a count nothing could weigh.
 * The historical `node-node` member is part of that vocabulary so stored rows keep reading.
 *
 * @param value - The stored text.
 * @returns The pass, or the historical `node-node` member, narrowed.
 * @throws {Error} When the stored value is not one of the store's kinds.
 */
export function storedKind(value: string): StoredVerdictKind {
  if (!(STORED_KINDS as readonly string[]).includes(value)) {
    throw new Error(
      `kg_contradiction_verdicts.kind holds "${value}", which is not one of ${STORED_KINDS.join(", ")}`,
    );
  }
  return value as StoredVerdictKind;
}

/**
 * Which of the three anchor states one stored row is in.
 *
 * The kind decides it, not the columns: a node pass has no claim even if a hand-edited row left an
 * id in the column, and an `edge-pair` row is `unrecorded` unless BOTH anchors are present — half a
 * pair is not a pair, and reporting one id as if it were the pair would name a claim the judgement
 * never had.
 *
 * @param kind - The stored kind, already narrowed onto the store's vocabulary.
 * @param row - The driver's row.
 * @returns The anchor state.
 */
function anchorOf(kind: StoredVerdictKind, row: StoredVerdictRow): VerdictClaimAnchor {
  if (kind !== "edge-pair") return "not-a-claim";
  return row.claim_a_id === null || row.claim_b_id === null ? "unrecorded" : "claim-pair";
}

/**
 * What one anchor resolves to, given the claims and the documents the graph answered.
 *
 * A claim the anchor read did not answer is UNKNOWN — assertion and evidence alike — even if the
 * attribution read happened to hold rows for its id: the anchor names no row, so nothing it reached
 * belongs to a claim this verdict can serve. Half an answer is not an answer.
 *
 * @param anchor - The row's anchor state; only a recorded pair resolves one.
 * @param claimId - The stored id, or `null`.
 * @param claims - The claims the second read answered, keyed by relationship row id.
 * @param documents - The documents the third read answered, keyed by relationship row id.
 * @returns The served claim, or `null` when this verdict names no claim at all.
 */
function claimOf(
  anchor: VerdictClaimAnchor,
  claimId: string | null,
  claims: ReadonlyMap<string, AssertedClaim>,
  documents: ReadonlyMap<string, readonly ServedClaimDocument[]>,
): ServedContradictionClaim | null {
  if (anchor !== "claim-pair" || claimId === null) return null;
  const claim = claims.get(claimId);
  if (claim === undefined) return { ...UNKNOWN_CLAIM, evidence: UNKNOWN_EVIDENCE };
  return { ...claim, evidence: evidenceOf(claimId, documents) };
}

/**
 * The evidence one measured claim serves, or the named state that nothing measured it.
 *
 * @param claimId - The anchor id.
 * @param documents - The documents the attribution read answered, keyed by relationship row id.
 * @returns The evidence, with `documents: null` when the key is absent.
 */
function evidenceOf(
  claimId: string,
  documents: ReadonlyMap<string, readonly ServedClaimDocument[]>,
): ServedClaimEvidence {
  const found = documents.get(claimId);
  return found === undefined ? UNKNOWN_EVIDENCE : { resolution: "stated", documents: found };
}

/**
 * Map one stored row onto the value a caller reads.
 *
 * @param row - The driver's row.
 * @param claims - The claims the anchor read answered, keyed by relationship row id.
 * @param documents - The documents the attribution read answered, keyed by relationship row id.
 * @returns The verdict as a reader sees it.
 */
function asStoredVerdict(
  row: StoredVerdictRow,
  claims: ReadonlyMap<string, AssertedClaim>,
  documents: ReadonlyMap<string, readonly ServedClaimDocument[]>,
): StoredContradictionVerdict {
  const kind = storedKind(row.kind);
  const anchor = anchorOf(kind, row);
  return {
    stackId: row.stack_id,
    candidateKey: row.candidate_key,
    kind,
    claimAnchor: anchor,
    claimAId: row.claim_a_id,
    claimBId: row.claim_b_id,
    claimA: claimOf(anchor, row.claim_a_id, claims, documents),
    claimB: claimOf(anchor, row.claim_b_id, claims, documents),
    rule: row.rule,
    classification: row.classification,
    severityBand: row.severity_band,
    confidence: row.confidence,
    sufficiency: row.sufficiency,
    explanation: row.explanation,
    becameFinding: row.became_finding,
    findingId: row.finding_id,
    runs: row.runs,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

/**
 * Every relationship row id the anchors of these verdicts name, without repeats.
 *
 * A loop rather than a `filter`/`flatMap` pair with assertions: the ids are nullable columns, and
 * the point of this function is that the absence survives to the read instead of being asserted
 * away on the way here.
 *
 * @param rows - The verdict rows.
 * @returns The distinct claim ids, or an empty list when every verdict is a node pass.
 */
function anchoredIdsOf(rows: readonly StoredVerdictRow[]): readonly string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "edge-pair") continue;
    if (row.claim_a_id !== null) ids.add(row.claim_a_id);
    if (row.claim_b_id !== null) ids.add(row.claim_b_id);
  }
  return [...ids];
}

/**
 * One anchored relationship row, as the claim projection consumes it.
 *
 * A `type` alias for the reason {@link StoredVerdictRow} is one: `execute` constrains its row type
 * to `Record<string, unknown>`.
 */
type ClaimRow = {
  readonly id: string;
  readonly from_entity_id: string;
  readonly to_entity_id: string;
  readonly type: string;
  readonly from_name: string | null;
  readonly to_name: string | null;
  readonly polarity: string | null;
  readonly modality: string | null;
};

/** One attribution row joined to the document it names, as the driver returns it. */
type ClaimDocumentRow = {
  readonly relationship_id: string;
  readonly document_id: string;
  readonly filename: string;
  readonly storage_path: string;
  readonly size_bytes: number;
  readonly content_type: string | null;
};

/**
 * Group the attribution rows by the claim they state, preserving the order the statement gave them.
 *
 * @param rows - The joined rows, already in servable order.
 * @returns One document list per claim id that has at least one OPEN row.
 */
function documentsByClaim(
  rows: readonly ClaimDocumentRow[],
): Map<string, readonly ServedClaimDocument[]> {
  const grouped = new Map<string, ServedClaimDocument[]>();
  for (const row of rows) {
    const document: ServedClaimDocument = {
      documentId: row.document_id,
      filename: row.filename,
      storagePath: row.storage_path,
      sizeBytes: row.size_bytes,
      contentType: row.content_type,
    };
    const existing = grouped.get(row.relationship_id);
    if (existing === undefined) {
      grouped.set(row.relationship_id, [document]);
    } else {
      existing.push(document);
    }
  }
  return grouped;
}

/**
 * Read the documents that stated these claims, in ONE statement.
 *
 * The attribution table and the document table are joined in a single read rather than read in turn:
 * both are answered for every anchored claim of the Stack at once, so the page costs one round trip
 * per table and never one per claim.
 *
 * THREE clauses are load-bearing here and none is decoration. `support.stack_id` is the tenant
 * scope; `document.stack_id` is a SECOND scope, because the two parents of an attribution row carry
 * their own `stack_id` and a row whose document belongs to a sibling tenant must not put that
 * tenant's filename on this payload; and `openSupportClause` is the closure rule — a document that
 * STOPPED being a source is not evidence of support. The last one is spliced from
 * `core/source-forget.ts` rather than re-spelled, so this read and the retirement rule are the same
 * sentence about the same column.
 *
 * The comparison is TEXT equality against the rendered uuid — `support.relationship_id::text =
 * any(...)` — for the reason this file's header gives: the cast goes on the UUID side, never on a
 * stored text value, so it is index-usable and it cannot throw on a value that is not a uuid.
 *
 * The order is the order the documents became sources, with filename and id as tiebreaks: two
 * documents attached in one transaction share an instant, and the payload must not reorder itself
 * between two reads of the same rows.
 *
 * @param tx - The caller's transaction, with this Stack's tenant already bound.
 * @param stackId - The Stack the read is scoped to; another Stack's rows never contribute.
 * @param claimIds - The distinct anchor ids; an empty list issues no statement at all.
 * @returns The documents each claim cited, keyed by relationship row id.
 */
async function readClaimDocuments(
  tx: Database,
  stackId: string,
  claimIds: readonly string[],
): Promise<ReadonlyMap<string, readonly ServedClaimDocument[]>> {
  if (claimIds.length === 0) return new Map();
  const wanted = toPostgresArrayLiteral(claimIds);
  const rows = await tx.execute<ClaimDocumentRow>(sql`
    select support.relationship_id::text as relationship_id,
           document.id::text as document_id,
           document.filename as filename,
           document.storage_path as storage_path,
           document.size_bytes as size_bytes,
           document.content_type as content_type
    from relationship_source_documents support
    join stack_documents document on document.id = support.document_id
    where support.stack_id = ${stackId}
      and support.relationship_id::text = any(${wanted}::text[])
      and document.stack_id = ${stackId}
      and ${openSupportClause("support")}
    order by support.contributed_at, document.filename, document.id
  `);
  return documentsByClaim(rows);
}

/**
 * Read the source documents that backed these relationship rows, in ONE statement.
 *
 * This is the provenance half of a refuted claim: `refutedRelationshipIds` names the sides a
 * refutation retired, and these are the OPEN attribution rows behind them. It splices the same
 * three clauses {@link readClaimDocuments} does — `support.stack_id` and `document.stack_id` so a
 * row whose support or document belongs to a sibling tenant cannot contribute, and
 * `openSupportClause` so a document that stopped being a source is not provenance — and compares
 * the rendered UUID against the text ids so the cast stays on the UUID side.
 *
 * Ordered by code unit AFTER the read, never by the database's collation, and deduplicated: one
 * document that stated two refuted sides is named once.
 *
 * EXPORTED because the resolution answer (`mcp/resolve-contradiction.ts`) is its one caller and the
 * read belongs to this store beside {@link readClaimDocuments}.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack the read is scoped to; another Stack's rows never contribute.
 * @param relationshipIds - The refuted sides; an empty list issues no statement at all.
 * @returns The distinct document ids, sorted in code units; `[]` when none.
 */
export async function readRelationshipSourceDocumentIds(
  tx: Database,
  stackId: string,
  relationshipIds: readonly string[],
): Promise<readonly string[]> {
  if (relationshipIds.length === 0) return [];
  await bindTenant(tx, stackId, null);
  const wanted = toPostgresArrayLiteral(relationshipIds);
  const rows = await tx.execute<{ readonly document_id: string }>(sql`
    select distinct support.document_id::text as document_id
    from relationship_source_documents support
    join stack_documents document on document.id = support.document_id
    where support.stack_id = ${stackId}
      and support.relationship_id::text = any(${wanted}::text[])
      and document.stack_id = ${stackId}
      and ${openSupportClause("support")}
  `);
  return rows.map((row) => row.document_id).sort(compareText);
}

/**
 * Read the claims these anchors name, in ONE statement.
 *
 * The retirement predicate is spliced for the same reason every other read of the table splices it:
 * a retired row is absent from every read, exactly as if it had been deleted. What that means HERE
 * is stated rather than implied — such a claim renders `unknown` while its verdict is still served,
 * because a judgement does not stop having happened when the row it judged retires.
 *
 * @param tx - The caller's transaction, with this Stack's tenant already bound.
 * @param stackId - The Stack the read is scoped to; another Stack's rows never contribute.
 * @param claimIds - The distinct anchor ids; an empty list issues no statement at all.
 * @returns The claims the graph states, keyed by relationship row id.
 */
async function readAnchoredClaims(
  tx: Database,
  stackId: string,
  claimIds: readonly string[],
): Promise<ReadonlyMap<string, AssertedClaim>> {
  if (claimIds.length === 0) return new Map();
  const wanted = toPostgresArrayLiteral(claimIds);
  const rows = await tx.execute<ClaimRow>(sql`
    select relationship.id::text as id,
           relationship.from_entity_id::text as from_entity_id,
           relationship.to_entity_id::text as to_entity_id,
           relationship.type as type,
           relationship.polarity as polarity,
           relationship.modality as modality,
           source_entity.name as from_name,
           target_entity.name as to_name
    from ontology_relationships relationship
    left join ontology_entities source_entity on source_entity.id = relationship.from_entity_id
    left join ontology_entities target_entity on target_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
      and relationship.id::text = any(${wanted}::text[])
      ${retirementClause("relationship")}
  `);
  const claims = new Map<string, AssertedClaim>();
  for (const edge of toRelationshipEdges(rows, stackId)) {
    const claim = normalizeEdge(edge, stackId);
    claims.set(edge.id, {
      resolution: "stated",
      statement: claim.statement,
      polarity: claim.polarity,
      modality: claim.modality,
    });
  }
  return claims;
}

/**
 * Upsert one verdict and answer whether the write landed.
 *
 * The conflict target is the primary key, and `excluded` carries what this evaluation answered, so
 * a re-evaluation replaces the judgement while `first_seen_at` survives untouched — it is absent
 * from the `do update` list on purpose. `runs` counts the evaluations that saw the candidate.
 *
 * @param tx - The caller's transaction, with this Stack's tenant bound.
 * @param stackId - The Stack the evaluation belongs to.
 * @param verdict - The evaluation to store.
 * @returns One, because an upsert either inserts or updates exactly one row.
 */
async function upsertVerdict(
  tx: Database,
  stackId: string,
  verdict: ContradictionVerdictInput,
): Promise<number> {
  const rows = await tx.execute<{ candidate_key: string }>(sql`
    insert into kg_contradiction_verdicts
      (stack_id, candidate_key, kind, claim_a_id, claim_b_id, rule, classification, severity_band,
       confidence, sufficiency, explanation, became_finding, finding_id)
    values (${stackId}, ${verdict.candidateKey}, ${verdict.kind}, ${verdict.claimAId},
            ${verdict.claimBId}, ${verdict.rule},
            ${verdict.classification}, ${verdict.severityBand}, ${verdict.confidence},
            ${verdict.sufficiency}, ${verdict.explanation}, ${verdict.becameFinding},
            ${verdict.findingId})
    on conflict (stack_id, candidate_key) do update set
      kind = excluded.kind,
      claim_a_id = excluded.claim_a_id,
      claim_b_id = excluded.claim_b_id,
      rule = excluded.rule,
      classification = excluded.classification,
      severity_band = excluded.severity_band,
      confidence = excluded.confidence,
      sufficiency = excluded.sufficiency,
      explanation = excluded.explanation,
      became_finding = excluded.became_finding,
      finding_id = excluded.finding_id,
      last_seen_at = now(),
      runs = kg_contradiction_verdicts.runs + 1
    returning candidate_key
  `);
  return rows.length;
}

/**
 * Store the verdicts of one assessment, idempotently, inside the caller's transaction.
 *
 * One statement per verdict: an assessment yields a handful of them, and a hand-built multi-row
 * `values` list would be a second, unread version of the same upsert for no measurable gain. The
 * call rides the caller's transaction — the same one the findings of that assessment are written in
 * — so a rollback loses both and the two tables cannot disagree about what the run concluded.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose change set was judged.
 * @param verdicts - The billed evaluations; an empty list writes nothing.
 * @returns How many rows this call wrote, which is one per evaluation.
 */
export async function persistContradictionVerdicts(
  tx: Database,
  stackId: string,
  verdicts: readonly ContradictionVerdictInput[],
): Promise<number> {
  if (verdicts.length === 0) return 0;
  await bindTenant(tx, stackId, null);
  let written = 0;
  for (const verdict of verdicts) {
    written += await upsertVerdict(tx, stackId, verdict);
  }
  return written;
}

/**
 * Read one Stack's stored verdicts back.
 *
 * The claim content comes from a SECOND statement and the documents that stated it from a THIRD,
 * rather than from one join: each is answered for every anchor of the Stack at once, so the read is
 * one round trip per table and never one per claim. Both are scoped by the same `stack_id`, and both
 * use TEXT equality against the rendered uuid (`relationship.id::text = any(...)`), never a cast on a
 * stored text value — see this file's header for both reasons.
 *
 * Ordered by candidate key in CODE UNITS after the read, never by the database's collation: the same
 * rows must come back in the same order on every host, or the endpoint's output would change with
 * the server's locale — the rule the findings reader already keeps.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose verdicts are wanted; another Stack's rows never contribute.
 * @returns The Stack's verdicts, or an empty list when it has none.
 */
export async function readContradictionVerdicts(
  tx: Database,
  stackId: string,
): Promise<readonly StoredContradictionVerdict[]> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<StoredVerdictRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_verdicts
    where stack_id = ${stackId}
  `);
  const claimIds = anchoredIdsOf(rows);
  const claims = await readAnchoredClaims(tx, stackId, claimIds);
  const documents = await readClaimDocuments(tx, stackId, claimIds);
  return rows
    .map((row) => asStoredVerdict(row, claims, documents))
    .sort((left, right) => compareText(left.candidateKey, right.candidateKey));
}
