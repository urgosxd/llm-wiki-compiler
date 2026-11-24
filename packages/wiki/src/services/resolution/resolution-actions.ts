/**
 * @file packages/wiki/src/services/resolution/resolution-actions.ts
 * @description S2, S3, S10, S11: the two decisions a human can take about a blocked ingest, as
 * domain operations over the durable records the earlier tasks built.
 *
 * ## Why these are DOMAIN actions and not the API/MCP surface
 *
 * The human's justification arrives "via api or mcp", but neither transport owns the behaviour: a
 * justify is one transaction-shaped story — read the durable record, replay the held artifact, record
 * the decision, close the record — and a surface that spelled it a second time would be free to
 * commit before validating, or to record an acceptance without the evidence it covered. So the story
 * lives here once, transport-free, and a surface only has to render its outcome.
 *
 * ## What justify does, in order, and why that order
 *
 * 1. **Refuse anything that is not a resolvable decision.** A malformed token, a record past its TTL
 *    (S12), and a record that already carries a decision are refused with a typed reason. That last
 *    one is how "exactly once" (S2) is enforced: the token is not consumed, its status moves on, so a
 *    second justify finds a record that is no longer `pending` instead of finding nothing and having
 *    to guess.
 * 2. **Commit the held artifact.** No model, no compile, no re-ingest — the artifact is replayed
 *    verbatim (S11), because the human approved THAT document and a re-run would publish another.
 * 3. **Record one acceptance per resolution key, with the fingerprint captured at block time** (S10).
 *    After the commit and not before: a suppression recorded for something that never published would
 *    silence a contradiction while leaving its document unwritten.
 * 4. **Close the record as `resolved`.**
 *
 * ## What reject does, and what it deliberately does NOT do
 *
 * Nothing is written to the wiki, and NO acceptance is recorded: S5 is about contradictions that were
 * RESOLVED, and a rejection resolves nothing, so recording one would suppress a finding the human
 * explicitly refused to accept. What reject returns is the part the human actually asked for (S3):
 * per finding, what is wrong and what that document must change. The outcome also states the step
 * that follows, because a rejection discards the held artifact: the corrected document has to be
 * ingested again.
 *
 * ## Purity of the FINGERPRINT, not of the module
 *
 * The fingerprint is never recomputed here. It was derived at block time by `evidenceFingerprint`,
 * persisted in the record and is copied into the acceptance unchanged, so the decision covers exactly
 * the evidence the human was shown. Recomputing it would mean classifying findings again, which is
 * the compile this feature exists to avoid running twice.
 *
 * ## Why a justify takes the project lock, and a reject does not
 *
 * A justify WRITES the wiki: it replays the held artifact through the dimension's own commit, which
 * is the same mutation an ingest performs, so it excludes every other mutation of the project the
 * way an ingest does — through the one lock the mutation path already owns, not a second scheme of
 * its own. Without it two concurrent justifies of the same token could both read a record that says
 * `pending` and both commit, leaving the exactly-once guarantee (S2) resting on commit idempotency
 * alone. With it, the second call finds the lock occupied (a `LockBusyError`, the codebase's retry
 * signal) or, once the first has committed, a record that is no longer `pending`.
 *
 * A reject writes nothing at all — no commit, no page, no acceptance — so it needs no lock to keep
 * that property: there is no write for a concurrent mutation to interleave with. Taking the lock
 * there would only make a refusal wait behind a compile it is not touching.
 */
import type { DimensionsPort } from "../../sdk/core-types.js";
import type { Dimension } from "../../dimensions/types.js";
import { EMPTY_EVIDENCE_FINGERPRINT } from "../../dimensions/review-hold.js";
import { CONTRADICTION_KEY_PREFIX } from "../../linter/contradiction-key.js";
import { tryWithOrdinaryMutationLock } from "../../utils/mutation-lock.js";
import { LockBusyError } from "../../utils/lock.js";
import type { WriteStatus } from "../../utils/types.js";
import { commitHeldWikiArtifact } from "../ingest/service.js";
import { recordAcceptance } from "./acceptance-store.js";
import {
  InvalidPendingResolutionTokenError,
  isExpired,
  listPendingResolutions,
  markPendingResolutionStatus,
  readPendingResolution,
} from "./pending-store.js";
import type { FindingRemediation, PendingResolution } from "./types.js";

/**
 * The sentinel `review-hold.ts` stores for a key that names no contradiction.
 *
 * The empty string, which is why a recorded value is judged by trim: a `wf:` fallback key covers no
 * evidence set, so S10's fingerprint has nothing to describe, and the hold says exactly that instead
 * of inventing a value. Spelled here as the shape it is rather than imported as a constant, so this
 * module cannot end up coupled to an encoding it only has to recognise.
 */
const NO_FINGERPRINT_SENTINEL = "";

/**
 * The `ev1:` fingerprint of an EMPTY evidence set.
 *
 * What a `wf:` fallback decision covers. The record carries the empty-string sentinel there, because
 * S10 fingerprints a CONTRADICTION's evidence and a finding with none has nothing to fingerprint —
 * but an acceptance must still say what it covered, so the decision records the empty set's own
 * fingerprint rather than a blank that no reader could distinguish from a bug. Derived in
 * `review-hold.ts` beside the comparison a later compilation performs, so the value a justify WRITES
 * and the value a suppression LOOKS UP cannot be two hashes that happen to agree.
 */
const NO_EVIDENCE_FINGERPRINT = EMPTY_EVIDENCE_FINGERPRINT;

/**
 * The step a rejection leaves to the caller, stated as part of the outcome (S3).
 *
 * A rejection holds nothing: the artifact is discarded, so the document must be read back into the
 * wiki by a fresh ingest once it has been edited. Saying so here keeps every surface honest without
 * each one re-deriving the consequence.
 */
const REJECT_NEXT_STEP =
  "A rejection publishes nothing and discards the held artifact: edit the document so each " +
  "`whatMustChange` holds, then re-ingest that document.";

/**
 * Why a decision was refused.
 *
 * A closed set rather than free text, so a surface can render each case differently: `malformed-token`
 * is a caller's bug (or an attack), `unresolvable-record` is a token that names nothing usable,
 * `expired` is S12's TTL, `not-pending` is S2's exactly-once, `missing-motive` is a decision that
 * states nothing, and `missing-fingerprint` is a contradiction whose evidence the record cannot name.
 */
export type ResolutionRefusalReason =
  // @cite-anchor: resolution-refusal-reason
  | "malformed-token"
  | "unresolvable-record"
  | "expired"
  | "not-pending"
  | "missing-motive"
  | "missing-fingerprint";

/**
 * Raised when a decision is refused, before anything is written.
 *
 * Typed so a surface never has to parse a message, and carrying the reason rather than only the text:
 * "you were too late" and "that token is not a token" are different answers to the same caller.
 */
export class ResolutionRefusedError extends Error {
  /**
   * @param reason - Which refusal this is; see {@link ResolutionRefusalReason}.
   * @param message - What was refused, in words a surface can show.
   */
  constructor(
    readonly reason: ResolutionRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = "ResolutionRefusedError";
  }
}

/** One decision recorded for one key, with the evidence fingerprint it covered (S10). */
export interface AcceptedResolution {
  /** The `cck:` key, or the `wf:` fallback key, the decision was recorded under. */
  readonly resolutionKey: string;
  /** The `ev1:` fingerprint the acceptance carries. */
  readonly evidenceFingerprint: string;
}

/** What a justify did, so a surface can report the publish and the decisions together (S2). */
export interface JustifyOutcome {
  /** The token that was resolved; it can never be resolved again. */
  readonly token: string;
  /** The Stack the artifact was published into. */
  readonly stackId: string;
  /** Absolute path of the source the commit projected. */
  readonly artifactPath: string;
  /** Created / updated / unchanged, as the commit reported it. */
  readonly writeStatus: WriteStatus;
  /** Every acceptance recorded, one per resolution key, in the record's own order. */
  readonly accepted: readonly AcceptedResolution[];
  /** The stamped finding identities the decision covers. */
  readonly findingIds: readonly string[];
}

/** What a reject answered: nothing was published, and here is what must change (S3). */
export interface RejectOutcome {
  /** The token that was rejected; it can never be resolved again. */
  readonly token: string;
  /** The Stack whose block was answered. */
  readonly stackId: string;
  /** Every key the block covered, untouched: a rejection suppresses none of them. */
  readonly resolutionKeys: readonly string[];
  /** The stamped finding identities the answer is about. */
  readonly findingIds: readonly string[];
  /** Per finding, what is wrong and what that document must change (S9). */
  readonly remediation: readonly FindingRemediation[];
  /** The step that follows, stated so a surface does not have to infer it. */
  readonly nextStep: string;
}

/**
 * One pending decision, as a listing surface needs it — WITHOUT the held artifact.
 *
 * The artifact can carry a whole source document, and a list is not a place to ship one: the surface
 * needs to name the decision, show what the block is about and let the human choose. The artifact is
 * reached only by the justify that commits it.
 */
export interface PendingResolutionView {
  /** The token the decision names. */
  readonly token: string;
  /** The Stack whose ingest was blocked. */
  readonly stackId: string;
  /** When the block happened, ISO-8601. */
  readonly createdAt: string;
  /** When the record stops being resolvable, ISO-8601 (S12). */
  readonly expiresAt: string;
  /** The keys the decision will be recorded under, primary first (S7). */
  readonly resolutionKeys: readonly string[];
  /** The stamped finding identities the decision covers. */
  readonly findingIds: readonly string[];
  /** Per finding, what is wrong and what must change (S9). */
  readonly remediation: readonly FindingRemediation[];
}

/** What a caller must supply to justify a block (S2). */
export interface JustifyRequest {
  /** The token the blocked response returned. */
  readonly token: string;
  /** Why the human accepted it; required, and required to say something (S2). */
  readonly motive: string;
  /** The instant to judge expiry against; defaults to now, injected so a case never races it. */
  readonly now?: Date | undefined;
  /** Environment the commit reads; defaults to this process's own. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** The dimensions, supplied by a caller that owns them; absent means resolve internally. */
  readonly port?: DimensionsPort<Dimension> | undefined;
}

/** What a caller must supply to reject a block (S3). */
export interface RejectRequest {
  /** The token the blocked response returned. */
  readonly token: string;
  /** Why the human refused it; required, so a rejection is a decision and not a shrug. */
  readonly motive: string;
  /** The instant to judge expiry against; defaults to now. */
  readonly now?: Date | undefined;
}

/**
 * The motive a decision must state, trimmed, or a refusal.
 *
 * @param motive - What the caller supplied.
 * @returns The trimmed motive, which is what gets recorded.
 * @throws {ResolutionRefusedError} when it says nothing.
 */
function requireMotive(motive: string): string {
  const trimmed = motive.trim();
  if (trimmed === "") {
    throw new ResolutionRefusedError("missing-motive", "a resolution must state its motive");
  }
  return trimmed;
}

/**
 * The record a token names, read through the store's own validated path.
 *
 * The store refuses a token that could not be a filename with its own typed error; that refusal is
 * translated here so every caller of this module has ONE error type to handle.
 *
 * @param root - Absolute project root.
 * @param token - The token to read.
 * @returns The record, or `null` when there is nothing usable under it.
 * @throws {ResolutionRefusedError} when the token is not a token at all.
 */
async function readRecord(root: string, token: string): Promise<PendingResolution | null> {
  try {
    return await readPendingResolution(root, token);
  } catch (error) {
    if (error instanceof InvalidPendingResolutionTokenError) {
      throw new ResolutionRefusedError("malformed-token", "that token is not a pending resolution token");
    }
    throw error;
  }
}

/**
 * The record a decision may act on, or a refusal naming why it may not.
 *
 * The three conditions are ordered deliberately: a token that is not a token is refused before a
 * filesystem lookup, a record past its TTL is refused before its status is considered (the held
 * artifact no longer reflects a document a human is looking at), and a record that already carries a
 * decision is refused last, because that is the one answer that proves exactly-once worked.
 *
 * @param root - Absolute project root.
 * @param token - The token the decision names.
 * @param now - The instant to judge expiry against, if the caller fixed one.
 * @returns The record, which is `pending`, unexpired and usable.
 * @throws {ResolutionRefusedError} for each of the reasons in {@link ResolutionRefusalReason}.
 */
async function requirePendingRecord(
  root: string,
  token: string,
  now: Date | undefined,
): Promise<PendingResolution> {
  const record = await readRecord(root, token);
  if (record === null) {
    throw new ResolutionRefusedError(
      "unresolvable-record",
      "no resolvable pending resolution exists for that token; it was never created, or it holds no artifact",
    );
  }
  if (isExpired(record, now ?? new Date())) {
    throw new ResolutionRefusedError(
      "expired",
      `that pending resolution expired at ${record.expiresAt}; ingest the document again`,
    );
  }
  if (record.status !== "pending") {
    throw new ResolutionRefusedError(
      "not-pending",
      `that pending resolution was already ${record.status}, and a token is resolved exactly once`,
    );
  }
  return record;
}

/**
 * The evidence fingerprint one key's acceptance must carry.
 *
 * A contradiction key MUST carry the fingerprint captured at block time: without it the acceptance
 * would suppress a contradiction whose evidence nobody approved (S10). A `wf:` fallback key carries
 * the sentinel in the record, by design, and gets the empty-evidence fingerprint here.
 *
 * @param resolutionKey - The key the decision is recorded under.
 * @param stored - The fingerprint the record holds for that key.
 * @returns A non-empty fingerprint.
 * @throws {ResolutionRefusedError} for a contradiction whose evidence the record cannot name.
 */
function acceptanceFingerprint(resolutionKey: string, stored: string): string {
  if (stored.trim() !== NO_FINGERPRINT_SENTINEL) return stored;
  if (resolutionKey.startsWith(CONTRADICTION_KEY_PREFIX)) {
    throw new ResolutionRefusedError(
      "missing-fingerprint",
      `the record holds no evidence fingerprint for ${resolutionKey}, so the decision cannot cover it`,
    );
  }
  return NO_EVIDENCE_FINGERPRINT;
}

/** Every fingerprint the record's keys need, aligned with them. */
function fingerprintsOf(record: PendingResolution): readonly string[] {
  return record.resolutionKeys.map((key, index) => acceptanceFingerprint(key, record.evidenceFingerprints[index] ?? ""));
}

/** One acceptance recorded for one key, through the store's own write path (S10). */
async function acceptKey(
  root: string,
  record: PendingResolution,
  key: string,
  fingerprint: string,
  motive: string,
  now: Date | undefined,
): Promise<AcceptedResolution> {
  await recordAcceptance(root, {
    stackId: record.stackId,
    resolutionKey: key,
    motive,
    evidenceFingerprint: fingerprint,
    ...(now === undefined ? {} : { now }),
  });
  return { resolutionKey: key, evidenceFingerprint: fingerprint };
}

/**
 * Justify a block: publish the held artifact exactly as the human saw it, and record the decision.
 *
 * See the file header for the order and for why it cannot be rearranged. On success the record is
 * `resolved`, so the same token can never commit again (S2).
 *
 * The refusal path is checked BEFORE the lock is taken, which is why the record is read twice: a
 * token that names nothing is refused without creating a `.llmwiki` directory for a project that
 * holds no record, and the authoritative check runs again inside the lock, where a concurrent
 * justify can no longer interleave between the check and the commit.
 *
 * @param root - Absolute project root.
 * @param request - The token, the motive, and the seams a caller owns; see {@link JustifyRequest}.
 * @returns What was published and which acceptances were recorded.
 * @throws {ResolutionRefusedError} when the decision may not be taken.
 * @throws {LockBusyError} when another mutation holds the project lock; retry.
 * @throws {HeldArtifactCommitError} when the held artifact cannot be published.
 */
export async function justifyPendingResolution(
  root: string,
  request: JustifyRequest,
): Promise<JustifyOutcome> {
  const motive = requireMotive(request.motive);
  await requirePendingRecord(root, request.token, request.now);
  const locked = await tryWithOrdinaryMutationLock(
    root,
    () => justifyUnderLock(root, request, motive),
    request.env === undefined ? {} : { env: request.env },
  );
  if (locked.busy) throw new LockBusyError(0);
  return locked.value;
}

/**
 * The justify body, run while the project lock is held.
 *
 * The record is re-read HERE and not reused from the pre-lock check: between the two reads another
 * justify may have resolved the token, and committing an artifact whose record already carries a
 * decision is exactly the second commit S2 forbids.
 *
 * @param root - Absolute project root.
 * @param request - The token, the motive, and the seams a caller owns.
 * @param motive - The motive, already trimmed and non-blank.
 * @returns What was published and which acceptances were recorded.
 */
async function justifyUnderLock(
  root: string,
  request: JustifyRequest,
  motive: string,
): Promise<JustifyOutcome> {
  // @cite-anchor: justify-under-lock
  const record = await requirePendingRecord(root, request.token, request.now);
  const fingerprints = fingerprintsOf(record);
  const committed = await commitHeldWikiArtifact(root, {
    stackId: record.stackId,
    artifact: record.artifact,
    ...(request.env === undefined ? {} : { env: request.env }),
    ...(request.port === undefined ? {} : { port: request.port }),
  });
  const accepted: AcceptedResolution[] = [];
  for (const [index, key] of record.resolutionKeys.entries()) {
    accepted.push(await acceptKey(root, record, key, fingerprints[index] ?? "", motive, request.now));
  }
  await markPendingResolutionStatus(root, record.token, "resolved");
  return {
    token: record.token,
    stackId: record.stackId,
    artifactPath: committed.artifactPath,
    writeStatus: committed.writeStatus,
    accepted,
    findingIds: record.findingIds,
  };
}

/**
 * Reject a block: publish nothing, suppress nothing, and name what must change (S3).
 *
 * The absence is the requirement, so it is worth being explicit: no commit, no page, no source file
 * and no acceptance. The record is `rejected`, so the same token can never be justified afterwards.
 *
 * @param root - Absolute project root.
 * @param request - The token and the motive; see {@link RejectRequest}.
 * @returns The per-finding remediation and the step that follows it.
 * @throws {ResolutionRefusedError} when the decision may not be taken.
 */
export async function rejectPendingResolution(
  root: string,
  request: RejectRequest,
): Promise<RejectOutcome> {
  // @cite-anchor: reject-pending-resolution
  requireMotive(request.motive);
  const record = await requirePendingRecord(root, request.token, request.now);
  await markPendingResolutionStatus(root, record.token, "rejected");
  return {
    token: record.token,
    stackId: record.stackId,
    resolutionKeys: record.resolutionKeys,
    findingIds: record.findingIds,
    remediation: record.remediation,
    nextStep: REJECT_NEXT_STEP,
  };
}

/** One stored record as a listing surface sees it, with the held artifact left behind. */
function viewOf(record: PendingResolution): PendingResolutionView {
  return {
    token: record.token,
    stackId: record.stackId,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    resolutionKeys: record.resolutionKeys,
    findingIds: record.findingIds,
    remediation: record.remediation,
  };
}

/**
 * The decisions a Stack is still waiting on, oldest first.
 *
 * Only records that are still `pending` and still inside their TTL: a record that already carries a
 * decision is not a question, and an expired one cannot be answered, so listing either would invite
 * a surface to offer a decision that will be refused.
 *
 * @param root - Absolute project root.
 * @param stackId - The Stack whose pending decisions are wanted.
 * @param now - The instant to judge expiry against; defaults to now.
 * @returns One view per waiting record, in creation order.
 */
export async function listPendingResolutionsForStack(
  root: string,
  stackId: string,
  now: Date = new Date(),
): Promise<readonly PendingResolutionView[]> {
  // @cite-anchor: list-pending-resolutions-for-stack
  const records = await listPendingResolutions(root);
  return records
    .filter((record) => record.stackId === stackId && record.status === "pending" && !isExpired(record, now))
    .map(viewOf);
}
