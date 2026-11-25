/**
 * @file packages/wiki/src/services/resolution/acceptance-store.ts
 * @description The durable store of human decisions: one JSON document at
 * `.llmwiki/acceptances.json` holding every acceptance, keyed by `(stackId, resolutionKey)` and
 * qualified by the evidence fingerprint it covered (S10, and the S5 property it enables).
 *
 * ## Why an acceptance carries the EVIDENCE it covered
 *
 * S5 asks that a resolved contradiction "must not be reported again by future compilations of OTHER
 * sources", and the human's own answer to that was "maybe a field that helps this". The field is a
 * fingerprint, and it is the difference between a decision and a blanket silence.
 *
 * A contradiction's identity (`contradictionKeyOfIdentities`, `@repo/foundation`, S7) deliberately
 * does NOT cover its evidence: the evidence is the population that grows as sources accumulate, so
 * a key that moved with it would make every new source a brand new disagreement. The key is
 * therefore stable across a growing disagreement — which is exactly what a bare "accepted" flag
 * would exploit. Accept once, and every later source that adds evidence to the same disagreement
 * would be checked against a decision taken about a smaller set of claims. The acceptance would then
 * outlive its justification: never revisited, never re-reported, silently covering evidence nobody
 * ever approved.
 *
 * Recording {@link AcceptanceRecord.evidenceFingerprint} closes that hole. The fingerprint moves when
 * the evidence population moves and not otherwise, so {@link acceptanceState} can answer `live` (the
 * human approved exactly this) or `stale` (the disagreement has grown since, so ask again). This
 * module only PERSISTS that answer; deriving the fingerprint is `evidenceFingerprintOfIdentities`
 * (`@repo/foundation`), a pure function, and deciding what to do with a `stale` verdict belongs to
 * the evaluation path.
 *
 * ## Why a lookup is scoped by STACK as well as by key
 *
 * `contradictionKeyOfIdentities` hashes only the two side identities, and it excludes `stackId` on
 * purpose (S7): the same two assertions contradict each other regardless of which Stack noticed,
 * so two Stacks carrying the same contradiction key are NOT one decision. A Stack is the boundary
 * a human reasons inside — its own sources, its own conventions, its own reviewers — and an
 * acceptance taken in one says nothing about the other. A lookup keyed only on `resolutionKey`
 * would therefore suppress a finding that nobody in the second Stack ever accepted, and it would do
 * so with no error, no log line and no stale verdict: the plainest possible silent suppression.
 * `stackId` is part of the record's identity for that reason, and `findAcceptance` requires it.
 *
 * ## Why a corrupt document must fail CLOSED, and still be repairable
 *
 * A store that fails open silences findings: a truncated or hand-edited `acceptances.json` would read
 * as "every contradiction is accepted", which is the same silent suppression reached through a
 * different door. So an unparseable document, or one whose shape this build does not recognise, is
 * reported as NO records — `findAcceptance` answers `null`, `acceptanceState` answers `absent`, and
 * every finding reports again. Nothing here throws on damage, because the evaluation path must not
 * die on a local file it can simply distrust.
 *
 * Failing closed must not become a lock-out, so the write path never refuses: `recordAcceptance` reads
 * whatever it can, drops what it cannot use, and writes the resulting set atomically. The next human
 * decision therefore REPAIRS a damaged document instead of being blocked by it. A single entry that
 * does not validate is skipped the same way, so one bad record cannot hide the good ones.
 *
 * ## Storage, and what this module does not do
 *
 * One document, not one file per record (`ACCEPTANCES_FILE`): acceptances are few and are read on
 * every evaluation, so a decision is an upsert into the same document rather than a new leaf beside
 * the one it replaces. The document is confined through the same private-dir resolvers as the other
 * `.llmwiki` stores, read under `O_NOFOLLOW` plus a byte cap, and written through the shared atomic
 * writer with durability on — a crash leaves the previous document or the next one, never a torn
 * mixture of both.
 *
 * This module is PURE OF THE LINTER (S11): it records decisions and never classifies a finding, never
 * imports a rule and never produces one. It also never writes to the wiki: an acceptance is a
 * statement about future evaluations, not a change to the compiled output.
 */

import path from "node:path";

import { atomicWrite } from "../../utils/atomic-write.js";
import { readCappedNoFollow } from "../../utils/confined-read.js";
import { ACCEPTANCES_FILE, MAX_ACCEPTANCES_BYTES } from "../../utils/constants.js";
import {
  resolveConfinedPrivateDir,
  resolveExistingConfinedPrivateDir,
} from "../../utils/private-dir.js";
import type { AcceptanceRecord, AcceptanceState } from "./types.js";

/** What a caller must supply to record a human's decision (S10). */
export interface RecordAcceptanceInput {
  /** The Stack the decision is taken in. Part of the record's identity, never decoration. */
  readonly stackId: string;
  /** The key the decision is taken under (S7's `cck:`, or a `wf:` fallback). */
  readonly resolutionKey: string;
  /** The human's justification; required, and required to say something (S2). */
  readonly motive: string;
  /** The `ev1:` fingerprint of the evidence the decision covers (S10). */
  readonly evidenceFingerprint: string;
  /** When the decision was taken; defaults to now. Injected so a case never races the clock. */
  readonly now?: Date;
}

/**
 * Raised when a record does not describe a real decision.
 *
 * A typed error rather than a silent `null`, because "an acceptance was never taken" and "an
 * acceptance was refused because it states no justification" are different answers, and a storage
 * surface must not blur them. Nothing is written when this is thrown: a refused decision leaves the
 * document exactly as it was.
 */
export class InvalidAcceptanceError extends Error {
  /**
   * @param field - Which field was refused. Carried in the message and nowhere else: the offending
   * value is never repeated into a log line or a path.
   */
  constructor(field: string) {
    super(`invalid acceptance: ${field} must be a non-empty string`);
    this.name = "InvalidAcceptanceError";
  }
}

/**
 * Record a human's decision, replacing any earlier decision about the same contradiction.
 *
 * The upsert is by `(stackId, resolutionKey)`: re-accepting a contradiction that already carries an
 * acceptance REPLACES its motive, its instant and its fingerprint in place, because a decision has
 * one current answer and a second entry beside the first would leave which one applies ambiguous.
 *
 * A damaged document does not block this: whatever reads back is repaired by this write, which is
 * what keeps a corrupt file from locking the project out of taking decisions.
 *
 * @param root - Absolute project root.
 * @param input - The decision; see {@link RecordAcceptanceInput}.
 * @returns The record exactly as it was persisted.
 */
export async function recordAcceptance(
  root: string,
  input: RecordAcceptanceInput,
): Promise<AcceptanceRecord> {
  // @cite-anchor: record-acceptance
  const record = buildRecord(input, input.now ?? new Date());
  const existing = await readAcceptances(root);
  await writeAcceptances(root, upsertRecord(existing, record));
  return record;
}

/**
 * The acceptance covering this contradiction in this Stack, or `null`.
 *
 * `null` covers every "nothing accepted here" case a caller must treat the same way: no `.llmwiki`,
 * no document, an unusable document, and simply no record for this pair. A record in another Stack
 * is a DIFFERENT decision and is reported as absent — see the header's stack-scoping section.
 *
 * @param root - Absolute project root.
 * @param stackId - The Stack the finding was reported for.
 * @param resolutionKey - The contradiction key (or `wf:` fallback) being evaluated.
 * @returns The record, or `null`.
 */
export async function findAcceptance(
  root: string,
  stackId: string,
  resolutionKey: string,
): Promise<AcceptanceRecord | null> {
  const records = await readAcceptances(root);
  return records.find((entry) => isFor(entry, stackId, resolutionKey)) ?? null;
}

/**
 * Every acceptance recorded in one Stack, in the order the decisions were taken.
 *
 * Unreadable or malformed entries are skipped rather than failing the whole listing: one bad record
 * must not hide the decisions standing beside it. Another Stack's records are not this Stack's list.
 *
 * @param root - Absolute project root.
 * @param stackId - The Stack whose decisions are wanted.
 * @returns The readable records for that Stack; empty when there are none.
 */
export async function listAcceptances(
  root: string,
  stackId: string,
): Promise<readonly AcceptanceRecord[]> {
  const records = await readAcceptances(root);
  return records.filter((entry) => entry.stackId === stackId);
}

/**
 * Withdraw one decision, answering whether there was one to withdraw.
 *
 * `true` means a record was removed; `false` means this Stack held no acceptance for that key, and
 * the document is left untouched. Idempotent in the sense that matters: withdrawing twice removes
 * nothing the second time and says so, rather than pretending a decision was withdrawn again.
 *
 * @param root - Absolute project root.
 * @param stackId - The Stack the decision was taken in.
 * @param resolutionKey - The key the decision was recorded under.
 * @returns True when a record was removed.
 */
export async function revokeAcceptance(
  root: string,
  stackId: string,
  resolutionKey: string,
): Promise<boolean> {
  const records = await readAcceptances(root);
  const remaining = records.filter((entry) => !isFor(entry, stackId, resolutionKey));
  if (remaining.length === records.length) return false;
  await writeAcceptances(root, remaining);
  return true;
}

/**
 * How far an acceptance still covers the evidence a compilation is standing on (S10).
 *
 * Equal fingerprints mean the human approved exactly this evidence population, so the finding stays
 * suppressed (S5). A different fingerprint means the evidence has moved since the decision, so the
 * acceptance is stale and the finding re-reports. No record at all is `absent`: nothing was ever
 * accepted here, which is the ordinary case and not an error.
 *
 * @param record - The acceptance found for this contradiction, or `null`.
 * @param currentEvidenceFingerprint - The `ev1:` fingerprint of the evidence as it stands now.
 * @returns The state the evaluation path acts on.
 */
export function acceptanceState(
  record: AcceptanceRecord | null,
  currentEvidenceFingerprint: string,
): AcceptanceState {
  // @cite-anchor: acceptance-state
  if (record === null) return "absent";
  return record.evidenceFingerprint === currentEvidenceFingerprint ? "live" : "stale";
}

/** Validate one decision into a record, refusing one that states no justification. */
function buildRecord(input: RecordAcceptanceInput, now: Date): AcceptanceRecord {
  return {
    resolutionKey: requireText(input.resolutionKey, "resolutionKey"),
    stackId: requireText(input.stackId, "stackId"),
    motive: requireText(input.motive, "motive"),
    acceptedAt: now.toISOString(),
    evidenceFingerprint: requireText(input.evidenceFingerprint, "evidenceFingerprint"),
  };
}

/**
 * A non-blank field, trimmed.
 *
 * A motive of spaces is not a justification, so blankness is judged AFTER trimming and the trimmed
 * value is what gets stored — a decision whose text is entirely whitespace would otherwise satisfy
 * "non-empty" while saying nothing.
 */
function requireText(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new InvalidAcceptanceError(field);
  return trimmed;
}

/** True when a record is the decision for this Stack and this key. */
function isFor(record: AcceptanceRecord, stackId: string, resolutionKey: string): boolean {
  return record.stackId === stackId && record.resolutionKey === resolutionKey;
}

/** The next document: the decision replaced in place, or appended when it is new. */
function upsertRecord(
  records: readonly AcceptanceRecord[],
  record: AcceptanceRecord,
): readonly AcceptanceRecord[] {
  const index = records.findIndex((entry) => isFor(entry, record.stackId, record.resolutionKey));
  if (index === -1) return [...records, record];
  const next = [...records];
  next[index] = record;
  return next;
}

/** The store's path inside an already-confined `.llmwiki`. */
function storePathIn(privateDir: string): string {
  return path.join(privateDir, path.basename(ACCEPTANCES_FILE));
}

/**
 * Every record this build can use, or none.
 *
 * A missing document, a project with no `.llmwiki`, an oversize or symlinked leaf and a document
 * that does not parse all answer the same thing — no records — because the caller cannot act on the
 * difference and none of those cases may silence a finding.
 */
async function readAcceptances(root: string): Promise<readonly AcceptanceRecord[]> {
  const privateDir = await resolveExistingConfinedPrivateDir(root);
  if (privateDir === null) return [];
  const read = await readCappedNoFollow(storePathIn(privateDir), MAX_ACCEPTANCES_BYTES);
  return read.kind === "ok" ? parseDocument(read.body) : [];
}

/** Parse the document into the records that validate, treating anything else as no records. */
function parseDocument(body: string): readonly AcceptanceRecord[] {
  const parsed = parseJson(body);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map(coerceRecord)
    .filter((record): record is AcceptanceRecord => record !== null);
}

/** The bytes as JSON, or undefined when they are not JSON at all. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** One stored entry as a record, or `null` when a field is missing or not a string. */
function coerceRecord(raw: unknown): AcceptanceRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { resolutionKey, stackId, motive, acceptedAt, evidenceFingerprint } = raw as Record<
    string,
    unknown
  >;
  if (!isNonEmptyString(resolutionKey) || !isNonEmptyString(stackId)) return null;
  if (!isNonEmptyString(motive) || !isNonEmptyString(acceptedAt)) return null;
  if (!isNonEmptyString(evidenceFingerprint)) return null;
  return { resolutionKey, stackId, motive, acceptedAt, evidenceFingerprint };
}

/** A non-empty string, the only thing that may become an identity field. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Replace the whole document atomically, durably, confined under the project root. */
async function writeAcceptances(
  root: string,
  records: readonly AcceptanceRecord[],
): Promise<void> {
  const privateDir = await resolveConfinedPrivateDir(root);
  const body = `${JSON.stringify(records, null, 2)}\n`;
  await atomicWrite(storePathIn(privateDir), body, {
    confineRoot: path.dirname(privateDir),
    durable: true,
  });
}
