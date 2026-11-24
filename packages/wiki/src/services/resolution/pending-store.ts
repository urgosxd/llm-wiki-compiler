/**
 * @file packages/wiki/src/services/resolution/pending-store.ts
 * @description The durable store of blocked ingests: one JSON record per token under
 * `.llmwiki/pending-resolutions/`, expiring on a TTL (S8, S12).
 *
 * ## Why the record is durable on DISK
 *
 * S4: "the justification may arrive via api or mcp", so it cannot be a held-open transaction. By
 * the time the blocked response is written there is no transaction, no lock and no database
 * handle left to hold — the only thing that can carry the block forward is a file. This store
 * writes that file BEFORE returning, through the shared atomic writer with its durability flag on,
 * so a torn or half-published record is impossible: a reader sees the whole record or nothing.
 * A process restart between the block and the decision therefore loses nothing.
 *
 * ## Why the artifact is HELD, not recomputed
 *
 * S11: the compile is non-deterministic. A justify that re-ran it would commit a document the
 * human never saw, so the prepared write is captured as plain JSON (`StoredWikiWrite`) and
 * replayed verbatim. This module never inspects the artifact beyond checking that its fields are
 * the right kinds on read: it is a payload in transit, and anything else it did with the value
 * would be a second opinion about a shape it does not own.
 *
 * ## The token is a FILENAME, so it is validated before it is joined
 *
 * `readPendingResolution(root, "../../etc/passwd")` must never reach `path.join` — a storage
 * surface that accepts an unvalidated name is a local file-read primitive reachable from whatever
 * authenticated the caller least. Every entry point therefore refuses a token that does not match
 * {@link TOKEN_PATTERN} with {@link InvalidPendingResolutionTokenError} before any path is built,
 * and the refusal creates nothing. Minting is internal (`res_` + the shared ULID), so a caller
 * cannot even ask for a token of its own choosing.
 *
 * ## Confinement, and what a hostile leaf can and cannot do
 *
 * The directory is resolved through the same confined resolvers the other `.llmwiki` stores use
 * (`resolveConfinedPrivateDir` on write, the no-mkdir sibling on read), so a planted
 * `.llmwiki` → out-of-tree symlink fails closed instead of redirecting a write. Leaves are opened
 * with `O_NOFOLLOW` and read only when they are regular files under
 * {@link MAX_PENDING_RESOLUTION_BYTES}, mirroring the pending-embeddings marker: `.llmwiki` is
 * local/sync-controllable, so an oversize or symlinked leaf is reported as "no record" rather than
 * slurped.
 *
 * ## Nothing here writes to the wiki
 *
 * Holding a record is not a write to the compiled output, and expiring one discards only this
 * file. The commit of a held artifact belongs to the justify path (S2), not to the store.
 */

import { constants as fsConstants } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { atomicWrite } from "../../utils/atomic-write.js";
import {
  DEFAULT_PENDING_RESOLUTION_TTL_MS,
  PENDING_RESOLUTIONS_DIR,
  PENDING_RESOLUTION_TTL_ENV_VAR,
} from "../../utils/constants.js";
import { openFileNoFollow } from "../../utils/no-follow-open.js";
import {
  resolveConfinedPrivateDir,
  resolveExistingConfinedPrivateDir,
} from "../../utils/private-dir.js";
import { ulid } from "../../utils/ulid.js";
import type { StoredWikiWrite } from "../../dimensions/wiki/store-dimension.js";
import type { FindingRemediation, PendingResolution, PendingResolutionStatus } from "./types.js";

/** Prefix every pending-resolution token carries, mirroring the `ing_` job convention. */
const TOKEN_PREFIX = "res_";

/**
 * What a token may contain: URL-safe characters only, and nothing else.
 *
 * Deliberately a whitelist. A token is joined into a path, so a denylist would have to enumerate
 * every way a name can escape (`..`, an absolute path, a separator, a NUL, a Windows drive) and
 * would stay one encoding trick away from missing one. The minted tokens (`res_` + Crockford
 * base32) always pass, and a caller has no reason to supply anything else.
 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Suffix of a stored record, so a directory listing can be filtered. */
const RECORD_SUFFIX = ".json";

/**
 * Resource cap on ONE record read, mirroring the pending-embeddings marker's bound.
 *
 * `.llmwiki` is local/sync-controllable and this read runs on a resolution surface the human is
 * waiting on, so an oversize leaf (or a `/dev/zero` symlink target) is reported as "no record"
 * instead of being slurped. 16 MiB sits far above a legitimate record — the held artifact carries
 * one source document, itself capped well below this — and still bounds the read.
 */
const MAX_PENDING_RESOLUTION_BYTES = 16 * 1024 * 1024;

/** Every lifecycle state a stored record may carry; see {@link PendingResolutionStatus}. */
const STATUSES: readonly PendingResolutionStatus[] = ["pending", "resolved", "rejected", "expired"];

/** What a caller must supply to hold a blocked ingest on disk. */
export interface CreatePendingResolutionInput {
  /** Absolute project root. */
  readonly root: string;
  /** The Stack the blocked ingest was writing to. */
  readonly stackId: string;
  /** The keys the decisions will be recorded under (S7), report order, primary first. */
  readonly resolutionKeys: readonly string[];
  /**
   * The evidence fingerprint each key stands on (S10), aligned with
   * {@link CreatePendingResolutionInput.resolutionKeys}.
   *
   * REQUIRED ALIGNMENT, supplied by the service from the hold it was handed. OPTIONAL on the TYPE
   * only, so a caller that predates S10 keeps creating records: an absent list is filled with one
   * {@link NO_EVIDENCE_FINGERPRINT} per key, which states the truth about such a record — it holds
   * no evidence — instead of dropping the field and leaving the alignment invariant unexpressible.
   * A list of any OTHER length is refused by name, because a record whose fingerprints do not line
   * up with its keys cannot answer which evidence a decision covered.
   */
  readonly evidenceFingerprints?: readonly string[] | undefined;
  /** The stamped finding identities the decision will cover. */
  readonly findingIds: readonly string[];
  /** Per-finding text carried to the decision surface unchanged (S9). */
  readonly remediation: readonly FindingRemediation[];
  /**
   * The prepared write, held so justify commits exactly what the human saw (S11).
   *
   * OPTIONAL on the TYPE only, and never acceptable when absent: a caller that could not
   * serialize the held write has no artifact to hold, and the creation is REFUSED by name rather
   * than persisted as a record a justify could only fail on. It stays optional so the refusal is
   * the store's own decision instead of a caller's silent omission — the write path and the read
   * path then answer "this record is unusable" the same way.
   */
  readonly artifact?: StoredWikiWrite | undefined;
  /** The block's instant; defaults to now. Injected so a case never races the clock. */
  readonly now?: Date;
  /** Environment the TTL override is read from; defaults to this process's own. */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Raised when a token cannot safely become a filename.
 *
 * A typed error rather than a silent `null`, because "this name is not a token at all" and "no
 * record exists under this token" are different answers: the second is a normal miss on a
 * well-formed request, and the first is a caller (or an attacker) asking for something this store
 * will never do. A storage surface must not blur the two.
 */
export class InvalidPendingResolutionTokenError extends Error {
  /**
   * @param token - The refused token. Carried in the message so a surface can name it, and only
   * in the message: the value is never used to build a path, not even for reporting.
   */
  constructor(token: string) {
    super(`invalid pending resolution token: ${token}`);
    this.name = "InvalidPendingResolutionTokenError";
  }
}

/**
 * Raised when a record this store was asked to CREATE could never be used.
 *
 * The read path already refuses such a record (`coerceRecord` answers `null` for one), and refusing
 * only on read was half a guard: a caller could write a record no decision surface would ever find —
 * a token minted for nothing, holding an artifact nobody could commit. Creation is where an
 * unusable record is still the caller's mistake, so it refuses HERE, naming the field, and writes
 * nothing.
 *
 * A typed error rather than a silent skip for the reason the token error is typed: "this input is
 * unusable" and "no record exists" are different answers, and a storage surface must not blur
 * them.
 */
export class InvalidPendingResolutionInputError extends Error {
  /**
   * @param field - The input field that is unusable, so a caller can fix the right one.
   */
  constructor(readonly field: string) {
    super(`invalid pending resolution input: ${field}`);
    this.name = "InvalidPendingResolutionInputError";
  }
}

/**
 * How long a newly blocked ingest stays resolvable (S12).
 *
 * Same parsing rule as the provider timeouts and the ingest job bounds
 * (`resolveMirrorFlushTimeoutMs`, `resolveIngestJobStuckAfterMs`): unset, empty, non-numeric, zero
 * and negative all fall back to the named default rather than inventing a second convention. A
 * zero would expire every record before the response carrying its token was even sent, so falling
 * back is the only safe reading of a nonsensical override.
 *
 * @param env - Environment to read; defaults to this process's own.
 * @returns A positive TTL in milliseconds.
 */
export function resolvePendingResolutionTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  // @cite-anchor: resolve-pending-resolution-ttl
  const raw = env[PENDING_RESOLUTION_TTL_ENV_VAR]?.trim();
  const parsed = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PENDING_RESOLUTION_TTL_MS;
  return Math.trunc(parsed);
}

/** Refuse a token that is not one, before any path is derived from it. */
function assertSafeToken(token: string): void {
  if (!TOKEN_PATTERN.test(token)) throw new InvalidPendingResolutionTokenError(token);
}

/** A string a record can carry, or a refusal naming the field that held none. */
function requireText(value: string, field: string): void {
  if (value.trim() === "") throw new InvalidPendingResolutionInputError(field);
}

/** Every entry of a list a non-blank string, or a refusal naming the list. */
function requireEachText(values: readonly string[], field: string): void {
  for (const value of values) requireText(value, field);
}

/**
 * The keys a record is resolved by: at least one, each non-blank (S7).
 *
 * The same rule `parseKeyList` applies on read, applied where it can still name the caller: a
 * record covering no key can never be found by the decision that resolves it, so holding one pins
 * an artifact forever and answers no lookup.
 */
function requireResolutionKeys(keys: readonly string[]): void {
  if (keys.length === 0) throw new InvalidPendingResolutionInputError("resolutionKeys");
  requireEachText(keys, "resolutionKeys");
}

/** One remediation entry: all three fields are text a human will read (S9). */
function requireRemediationEntry(entry: FindingRemediation): void {
  requireText(entry.findingId, "remediation");
  requireText(entry.whatIsWrong, "remediation");
  requireText(entry.whatMustChange, "remediation");
}

/**
 * The held artifact, re-shaped exactly as a read re-shapes it, or a refusal.
 *
 * Re-shaped rather than trusted, and that is the ONE place a caller-supplied value is narrowed: the
 * prepared write arrives as an opaque dimension handle, so the store checks it is a
 * {@link StoredWikiWrite} before it is ever persisted or committed.
 */
function requireArtifact(value: StoredWikiWrite | undefined): StoredWikiWrite {
  const artifact = value === undefined ? null : asStoredWikiWrite(value);
  if (artifact === null) throw new InvalidPendingResolutionInputError("artifact");
  return artifact;
}

/**
 * Mint the token that becomes a record's FILENAME, refusing a mint that is not one.
 *
 * The suffix is checked as well as the whole token: `res_` with nothing after it matches
 * {@link TOKEN_PATTERN}, so a minter that produced nothing would name a record any later mint could
 * overwrite — two decisions sharing one file, silently.
 */
function mintToken(): string {
  // @cite-anchor: mint-token
  const token = `${TOKEN_PREFIX}${ulid()}`;
  if (token.slice(TOKEN_PREFIX.length).trim() === "") {
    throw new InvalidPendingResolutionInputError("token");
  }
  assertSafeToken(token);
  return token;
}

/**
 * The one place a record's path is derived, inside an already-confined private dir.
 *
 * SINGLE source of the derivation, mirroring `pendingFileIn` in `utils/pending-embeddings.ts`: a
 * second copy of this join is the copy that forgets the token check.
 */
function recordPathIn(privateDir: string, token: string): string {
  assertSafeToken(token);
  return path.join(privateDir, path.basename(PENDING_RESOLUTIONS_DIR), `${token}${RECORD_SUFFIX}`);
}

/**
 * One evidence fingerprint, or the empty-string sentinel for a key that covers no evidence.
 *
 * Blankness is ALLOWED here and nowhere else in this store: the sentinel is how a `wf:` fallback
 * key says "S10 does not apply to me", and it is distinguished from a real `ev1:` value by its own
 * shape rather than by a second field.
 */
const NO_EVIDENCE_FINGERPRINT = "";

/**
 * The fingerprint list a record will be persisted with: aligned with its keys, or a refusal.
 *
 * The alignment is the invariant a decision depends on. A justify records one acceptance per key, so
 * a list shorter than the keys would leave a decision covering evidence nobody recorded, and a longer
 * one would carry evidence belonging to no key. Both are refused HERE, where the caller can still be
 * named, and the same rule is applied on read.
 *
 * @param fingerprints - What the caller supplied, possibly nothing at all.
 * @param keyCount - How many keys the record resolves.
 * @returns One fingerprint per key.
 * @throws {InvalidPendingResolutionInputError} when a supplied list has the wrong length.
 */
function requireFingerprints(
  fingerprints: readonly string[] | undefined,
  keyCount: number,
): readonly string[] {
  if (fingerprints === undefined) return Array.from({ length: keyCount }, () => NO_EVIDENCE_FINGERPRINT);
  if (fingerprints.length !== keyCount) {
    throw new InvalidPendingResolutionInputError("evidenceFingerprints");
  }
  for (const value of fingerprints) {
    if (typeof value !== "string") throw new InvalidPendingResolutionInputError("evidenceFingerprints");
  }
  return [...fingerprints];
}

/**
 * Mint a token, hold the blocked ingest on disk, and return the record.
 *
 * The write is atomic and durable, so the record a caller is handed is already the record a later
 * decision will read: there is no window in which a token exists but its artifact does not.
 *
 * @param input - Everything the record must carry; see {@link CreatePendingResolutionInput}.
 * @returns The record exactly as it was persisted.
 */
export async function createPendingResolution(
  input: CreatePendingResolutionInput,
): Promise<PendingResolution> {
  requireText(input.stackId, "stackId");
  requireResolutionKeys(input.resolutionKeys);
  requireEachText(input.findingIds, "findingIds");
  for (const entry of input.remediation) requireRemediationEntry(entry);
  const evidenceFingerprints = requireFingerprints(input.evidenceFingerprints, input.resolutionKeys.length);
  const artifact = requireArtifact(input.artifact);
  const token = mintToken();
  const blockedAt = input.now ?? new Date();
  const ttlMs = resolvePendingResolutionTtlMs(input.env);
  const record: PendingResolution = {
    token,
    stackId: input.stackId,
    createdAt: blockedAt.toISOString(),
    expiresAt: new Date(blockedAt.getTime() + ttlMs).toISOString(),
    status: "pending",
    resolutionKeys: [...input.resolutionKeys],
    evidenceFingerprints,
    findingIds: [...input.findingIds],
    remediation: input.remediation.map((entry) => ({ ...entry })),
    artifact,
  };
  const privateDir = await resolveConfinedPrivateDir(input.root);
  await atomicWrite(recordPathIn(privateDir, token), JSON.stringify(record), {
    confineRoot: path.dirname(privateDir),
    durable: true,
  });
  return record;
}

/**
 * Read one record, or answer `null` when there is none to read.
 *
 * `null` covers every "nothing here" case a caller must treat the same way: no `.llmwiki`, no
 * record for this token, an unreadable or oversize leaf, corrupt JSON, and a record whose own
 * `token` disagrees with the file it was found in (a renamed file is not that token's record).
 * A token that is not a token at all is REFUSED instead — see
 * {@link InvalidPendingResolutionTokenError}.
 *
 * @param root - Absolute project root.
 * @param token - The token the blocked response returned.
 * @returns The persisted record, or `null`.
 */
export async function readPendingResolution(
  root: string,
  token: string,
): Promise<PendingResolution | null> {
  assertSafeToken(token);
  const privateDir = await resolveExistingConfinedPrivateDir(root);
  if (privateDir === null) return null;
  const record = await readRecordFile(recordPathIn(privateDir, token));
  return record !== null && record.token === token ? record : null;
}

/**
 * Every retained record, oldest first.
 *
 * Unreadable or malformed files are SKIPPED rather than failing the whole listing: one corrupt
 * record must not hide the decisions pending on the others. A project with no `.llmwiki` has no
 * records, which is an empty list and not an error.
 *
 * @param root - Absolute project root.
 * @returns The readable records, ordered by creation then token so the order is stable.
 */
export async function listPendingResolutions(root: string): Promise<readonly PendingResolution[]> {
  const privateDir = await resolveExistingConfinedPrivateDir(root);
  if (privateDir === null) return [];
  const dir = path.join(privateDir, path.basename(PENDING_RESOLUTIONS_DIR));
  const entries = await readDirEntries(dir);
  const records: PendingResolution[] = [];
  for (const entry of entries) {
    const token = tokenOfEntry(entry);
    if (token === null) continue;
    const record = await readRecordFile(path.join(dir, `${token}${RECORD_SUFFIX}`));
    if (record !== null && record.token === token) records.push(record);
  }
  return records.sort(byCreation);
}

/**
 * Record where a decision left a pending resolution, and answer with the record as persisted.
 *
 * A resolved or rejected record is KEPT rather than deleted, and that is what makes "exactly once"
 * observable instead of merely true: a second decision on the same token finds a record whose
 * status is no longer `pending` and is refused BY NAME, rather than finding nothing and having to
 * guess whether the record ever existed. It still expires with everything else (S12), so keeping it
 * cannot leak: the next sweep discards it like any other.
 *
 * @param root - Absolute project root.
 * @param token - The token whose record is being stamped.
 * @param status - The lifecycle state the decision leaves it in.
 * @returns The updated record, or `null` when the token names nothing readable.
 */
export async function markPendingResolutionStatus(
  root: string,
  token: string,
  status: PendingResolutionStatus,
): Promise<PendingResolution | null> {
  const record = await readPendingResolution(root, token);
  if (record === null) return null;
  const next: PendingResolution = { ...record, status };
  const privateDir = await resolveConfinedPrivateDir(root);
  await atomicWrite(recordPathIn(privateDir, token), JSON.stringify(next), {
    confineRoot: path.dirname(privateDir),
    durable: true,
  });
  return next;
}

/**
 * Discard one record: the decision was taken, or it expired.
 *
 * Best-effort and idempotent — a record already gone is exactly the state this asks for. The
 * token is still validated first, because `unlink` on a joined path is the same escape as a read.
 *
 * @param root - Absolute project root.
 * @param token - The token of the record to drop.
 */
export async function discardPendingResolution(root: string, token: string): Promise<void> {
  assertSafeToken(token);
  const privateDir = await resolveExistingConfinedPrivateDir(root);
  if (privateDir === null) return;
  await unlink(recordPathIn(privateDir, token)).catch(() => undefined);
}

/**
 * Discard every record past its `expiresAt` (S12), and report how many went.
 *
 * Past the TTL the held artifact is no longer something a human is looking at, so a later
 * justification would commit a document nobody reviewed; the document has to be re-ingested. The
 * sweep is EXPLICIT and caller-driven rather than a timer, matching the job registry's lazy
 * expiry: a background interval would keep a one-shot CLI process alive.
 *
 * @param root - Absolute project root.
 * @param now - The instant to judge against; defaults to now, injected so a case never races it.
 * @returns How many records were discarded.
 */
export async function expirePendingResolutions(root: string, now: Date = new Date()): Promise<number> {
  const records = await listPendingResolutions(root);
  let discarded = 0;
  for (const record of records) {
    if (!isExpired(record, now)) continue;
    await discardPendingResolution(root, record.token);
    discarded += 1;
  }
  return discarded;
}

/**
 * True when a record is past its TTL and must no longer be resolved.
 *
 * The boundary is INCLUSIVE: at exactly `expiresAt` the record is done, which is the reading that
 * makes the persisted deadline the deadline. An unparseable `expiresAt` counts as expired (fail
 * closed) — a record whose lifetime cannot be established must not be treated as immortal.
 *
 * @param record - The record to judge.
 * @param now - The instant to judge against; defaults to now.
 * @returns True when the record may no longer be resolved.
 */
export function isExpired(record: PendingResolution, now: Date = new Date()): boolean {
  const expiresAt = Date.parse(record.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt <= now.getTime();
}

/** Read one leaf under `O_NOFOLLOW` and the size cap, or answer `null`. */
async function readLeafCapped(filePath: string): Promise<string | null> {
  let handle: FileHandle;
  try {
    handle = await openFileNoFollow(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch {
    return null; // absent, symlinked, non-regular — all "no record here"
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_PENDING_RESOLUTION_BYTES) return null;
    return await handle.readFile("utf-8");
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Read and shape-check one record file, or answer `null` for anything unusable. */
async function readRecordFile(filePath: string): Promise<PendingResolution | null> {
  const body = await readLeafCapped(filePath);
  if (body === null) return null;
  try {
    return coerceRecord(JSON.parse(body));
  } catch {
    return null; // corrupt bytes are a missing record, never a thrown read
  }
}

/** A directory listing, or an empty one when the directory does not exist yet. */
async function readDirEntries(dir: string): Promise<readonly string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** The token a directory entry names, or `null` when the entry is not a record file. */
function tokenOfEntry(entry: string): string | null {
  if (!entry.endsWith(RECORD_SUFFIX)) return null;
  const token = entry.slice(0, -RECORD_SUFFIX.length);
  return TOKEN_PATTERN.test(token) ? token : null;
}

/** Stable order for a listing: creation instant, then token for ties. */
function byCreation(left: PendingResolution, right: PendingResolution): number {
  const byTime = left.createdAt.localeCompare(right.createdAt);
  return byTime === 0 ? left.token.localeCompare(right.token) : byTime;
}

/** A non-empty string, the only thing that may become an identity field. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** The lifecycle state a stored record carries, or `null` when it is not one of them. */
function parseStatus(value: unknown): PendingResolutionStatus | null {
  if (typeof value !== "string") return null;
  const known = STATUSES.find((status) => status === value);
  return known ?? null;
}

/** Every element a non-empty string, or `null`. */
function parseStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every(isNonEmptyString) ? value : null;
}

/** A non-empty list of non-empty strings, or `null`.
 *
 * The keys a record resolves are the ONE list here that may not be empty: a record covering no key
 * could never be found by the decision that resolves it, so it would pin a held artifact forever
 * and answer no lookup. Refusing it on read is what keeps such a record out of a decision surface.
 */
function parseKeyList(value: unknown): readonly string[] | null {
  const parsed = parseStringArray(value);
  return parsed !== null && parsed.length > 0 ? parsed : null;
}

/** One finding's held remediation text, re-read as its own shape. */
function parseRemediationEntry(value: unknown): FindingRemediation | null {
  if (typeof value !== "object" || value === null) return null;
  const entry = value as Partial<Record<keyof FindingRemediation, unknown>>;
  if (!isNonEmptyString(entry.findingId)) return null;
  if (typeof entry.whatIsWrong !== "string" || typeof entry.whatMustChange !== "string") return null;
  return { findingId: entry.findingId, whatIsWrong: entry.whatIsWrong, whatMustChange: entry.whatMustChange };
}

/** The whole remediation payload, or `null` when any entry is not one. */
function parseRemediation(value: unknown): readonly FindingRemediation[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: FindingRemediation[] = [];
  for (const entry of value) {
    const one = parseRemediationEntry(entry);
    if (one === null) return null;
    parsed.push(one);
  }
  return parsed;
}

/** The write outcome a held artifact records, or `null` when it is not one of them. */
function parseWriteStatus(value: unknown): StoredWikiWrite["writeStatus"] | null {
  if (value === "created" || value === "updated" || value === "unchanged") return value;
  return null;
}

/** A held artifact's `input`: its source identity, title and text, all required strings. */
function parseArtifactInput(value: unknown): StoredWikiWrite["input"] | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const source = input["source"];
  const title = input["title"];
  const document = input["document"];
  const body = input["body"];
  if (!isNonEmptyString(source) || !isNonEmptyString(title)) return null;
  if (typeof document !== "string" || typeof body !== "string") return null;
  return { source, title, document, body };
}

/**
 * The held prepared write, re-shaped as the exact shape `commit` consumes, or `null`.
 *
 * EXPORTED because the ingest service is the party that receives a dimension's OPAQUE prepared
 * handle and must narrow it before the store persists it: the coordinator never interprets a
 * handle, and a second copy of this shape check there would be free to drift from the one the read
 * path applies. One definition, both directions — a value that passes here is a value a justify can
 * commit.
 *
 * @param value - The opaque handle, or anything else a caller offered.
 * @returns The artifact, or `null` when it is not one.
 */
export function asStoredWikiWrite(value: unknown): StoredWikiWrite | null {
  if (typeof value !== "object" || value === null) return null;
  const artifact = value as { input?: unknown; slug?: unknown; writeStatus?: unknown };
  const input = parseArtifactInput(artifact.input);
  const writeStatus = parseWriteStatus(artifact.writeStatus);
  if (input === null || writeStatus === null) return null;
  if (typeof artifact.slug !== "string") return null;
  return { input, slug: artifact.slug, writeStatus };
}

/** Every element a string, blank ones included, or `null`. */
function parseFingerprintArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((entry): entry is string => typeof entry === "string") ? value : null;
}

/**
 * The fingerprints a stored record resolves by, or `null` when they cannot be trusted.
 *
 * ABSENT is not a refusal, and that asymmetry with a present-but-wrong list is deliberate: a record
 * written before S10 existed holds no fingerprints, and answering it with the sentinels states what
 * is true about it (it recorded no evidence) instead of hiding a record a human may still need to
 * reject. A list that IS there and does not align with the keys is a different answer — someone
 * wrote a record no decision can resolve — so it is refused.
 *
 * @param value - The stored field, if any.
 * @param keyCount - How many keys the record resolves.
 * @returns One fingerprint per key, or `null`.
 */
function readFingerprints(value: unknown, keyCount: number): readonly string[] | null {
  if (value === undefined) return Array.from({ length: keyCount }, () => NO_EVIDENCE_FINGERPRINT);
  const parsed = parseFingerprintArray(value);
  return parsed !== null && parsed.length === keyCount ? parsed : null;
}

/**
 * The identity fields every record must carry, kept a named shape rather than positionals.
 *
 * `evidenceFingerprints` belongs here rather than beside the payload fields because its LENGTH is
 * part of the record's identity: a record whose fingerprints do not align with its keys is not a
 * record any decision surface can resolve, so it is refused with the same "unusable" answer as a
 * record missing a token.
 */
type RecordIdentity = Pick<
  PendingResolution,
  "token" | "stackId" | "createdAt" | "expiresAt" | "resolutionKeys" | "evidenceFingerprints"
>;

/** The record's identity fields, or `null` when any of them is missing or unusable. */
function readRecordIdentity(record: Record<string, unknown>): RecordIdentity | null {
  const token = record["token"];
  const stackId = record["stackId"];
  const createdAt = record["createdAt"];
  const expiresAt = record["expiresAt"];
  const resolutionKeys = parseKeyList(record["resolutionKeys"]);
  if (!isNonEmptyString(token) || !isNonEmptyString(stackId)) return null;
  if (!isNonEmptyString(createdAt) || !isNonEmptyString(expiresAt)) return null;
  if (resolutionKeys === null) return null;
  const evidenceFingerprints = readFingerprints(record["evidenceFingerprints"], resolutionKeys.length);
  if (evidenceFingerprints === null) return null;
  return { token, stackId, createdAt, expiresAt, resolutionKeys, evidenceFingerprints };
}

/**
 * Validate one parsed record into a {@link PendingResolution}, or `null`.
 *
 * Every field is re-checked because the file is local and sync-controllable: a hand-edited record
 * must not reach a decision surface as a half-record. The artifact's `input` is required in full —
 * a held write missing its document could not be committed, and reporting it as resolvable would
 * hand the human a token that fails at commit time instead of at read time.
 */
function coerceRecord(raw: unknown): PendingResolution | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const identity = readRecordIdentity(record);
  if (identity === null) return null;
  const status = parseStatus(record["status"]);
  const findingIds = parseStringArray(record["findingIds"]);
  const remediation = parseRemediation(record["remediation"]);
  const artifact = asStoredWikiWrite(record["artifact"]);
  if (status === null || findingIds === null || remediation === null || artifact === null) return null;
  return { ...identity, status, findingIds, remediation, artifact };
}
