/**
 * @file packages/wiki/src/services/resolution/types.ts
 * @description The persisted shape of a blocked ingest waiting on a human decision (S8).
 *
 * ## Why this record is a FILE and not a held-open transaction
 *
 * S4: the justification "may arrive via api or mcp". The decision therefore arrives out of band,
 * in another request or another process, and no database transaction, no lock and no open handle
 * can survive the response that reported the block. Everything the decision needs is written to
 * disk BEFORE that response is sent: the token that names the record, the key the decision will be
 * recorded under, and the artifact that the decision will commit. A process restart between the
 * block and the decision loses nothing, and a caller that never decides leaks nothing beyond its
 * TTL (S12).
 *
 * ## Why the artifact is HELD as data rather than recomputed
 *
 * S11: the compile is a language-model call and therefore non-deterministic. Re-running it on
 * justify would commit an artifact the human never saw — they would be approving one document and
 * publishing another, with no trace of the substitution. So the prepared write is captured as
 * PLAIN JSON at the moment of the block and replayed verbatim on justify. That is also why
 * {@link PendingResolution.artifact} is `StoredWikiWrite` and not a private copy of its three
 * fields: the value `commit` reads and the value held on disk must be one shape, or the held copy
 * could drift from the one that gets written.
 *
 * ## The record holds NO compiled pages and NO source document
 *
 * It holds the prepared write: what `prepare` already worked out (`input`, `slug`,
 * `writeStatus`). The source document lives in the caller's request, and the compiled pages do
 * not exist yet — they are produced BY the commit. Persisting either would duplicate a truth this
 * record does not own.
 */

import type { StoredWikiWrite } from "../../dimensions/wiki/store-dimension.js";

/**
 * Where a pending record stands in its lifecycle.
 *
 * `pending` is the only state this store writes on creation. `resolved` and `rejected` are the
 * two decisions a human can take (S2, S3) and `expired` is the TTL's verdict (S12); both are
 * named here because a reader must be able to classify every record it finds, not just the fresh
 * ones this module minted.
 */
export type PendingResolutionStatus = "pending" | "resolved" | "rejected" | "expired";

/**
 * What is wrong with ONE finding, and what that document must change to pass (S9, T5).
 *
 * Two fields, never one, because the two answers are different questions: "why is this blocked"
 * explains the disagreement, and "what must change" is the edit the document needs. A single
 * message field would collapse them into the unhelpful sentence the ingest error carries today
 * (`INGEST_BLOCKED_BY_THREAT_MESSAGE`), which is neither actionable nor per-finding.
 *
 * Defined here, in the persisted record's own types, because this is a PAYLOAD: T5 fills the
 * text, and this store's only job is to carry it to and from disk unchanged.
 */
export interface FindingRemediation {
  /** The stamped finding identity (`wf:`) this text is about. */
  readonly findingId: string;
  /** Why this finding blocks the ingest. */
  readonly whatIsWrong: string;
  /** What this document must change for the finding to stop reporting. */
  readonly whatMustChange: string;
}

/**
 * One blocked ingest, waiting for a human decision.
 *
 * Identified by {@link PendingResolution.token} on the wire and stored under it on disk, but
 * RESOLVED by {@link PendingResolution.resolutionKey}: the token names one held artifact, while
 * the decision is about a contradiction that outlives any single compilation (S7). Both are
 * carried so the decision surface never has to derive one from the other.
 */
export interface PendingResolution {
  /** The filename stem: `res_` plus a ULID (S8). */
  readonly token: string;
  /** The Stack this ingest was writing to. */
  readonly stackId: string;
  /** When the block happened, ISO-8601. */
  readonly createdAt: string;
  /** When this record stops being resolvable, ISO-8601 (S12). */
  readonly expiresAt: string;
  /** Where this record stands; see {@link PendingResolutionStatus}. */
  readonly status: PendingResolutionStatus;
  /** The key the acceptance will be recorded under (S7's `cck:`, or a `wf:` fallback). */
  readonly resolutionKey: string;
  /** The stamped finding identities this decision covers. */
  readonly findingIds: readonly string[];
  /** Per-finding text naming what is wrong and what must change (S9). */
  readonly remediation: readonly FindingRemediation[];
  /** The prepared write, held as data so justify can commit exactly this artifact (S11). */
  readonly artifact: StoredWikiWrite;
}
