/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts
 * @description The durable contradiction findings store: the one writer that turns a contradiction
 * the engine judged into a row, and the reader an endpoint serves it from later.
 *
 * ## Why a store at all, when every other rule's finding is re-derivable
 *
 * `lintKgStack` (`core/lint/lint-stack.ts:132`) takes `[Database, string]` and that arity is guarded
 * by a type test, so the report cannot reach the contradiction engine: no lint pass can recompute a
 * contradiction. Every other rule's finding is a function of stored rows and reappears on the next
 * lint; a contradiction is the answer to a BILLED call that is never repeated for free. Without a
 * row, the finding is told to the user once, in one response body, and is unreachable forever —
 * report-once-and-forget. This module is the row.
 *
 * It writes one table and reads that table back. It does not judge anything, does not call the
 * engine, and does not touch the graph: the assessment happens outside any transaction
 * (`assessSemanticConflict`, `core/semantic/assess.ts:334`) and lands here in a short transaction of
 * its own, which is why nothing in this file holds a lock across a network call.
 *
 * ## Why the primary key is the idempotency mechanism
 *
 * A finding id is the `kgf:` hash `core/lint/finding-id.ts` derives from the finding's own content,
 * so the same contradiction assesses to the same id on every compile. `(stack_id, finding_id)` is
 * therefore the conflict target: a re-assessment UPDATES the row it already has instead of appending
 * a second one, and the findings endpoint reports one disagreement once no matter how many compiles
 * saw it.
 *
 * The update is deliberately narrow — it moves `threat`, `tier`, `class`, `subject`, `message`,
 * `evidence_fingerprint` and `last_seen_at`, and increments `runs`. It does NOT touch
 * `first_seen_at`, because when the graph first disagreed is history, and it does NOT touch
 * `status` or `resolved_at`, because a human's decision about a finding must not be erased by the
 * next compile re-observing it. `runs` is what keeps the reminder: the row is one, but the fact that
 * the graph KEEPS disagreeing is counted rather than hidden.
 *
 * ## Why the judgement is now ROWS and not just adjectives (S3)
 *
 * `confidence`, `classification`, `severity_band` and `explanation` were computed by the assessor
 * and dropped before this statement, so the row said "HIGH" without saying what the model answered.
 * They are written here and re-written on conflict, because a re-assessment IS a fresh judgement and
 * the latest one is the row's opinion: `first_seen_at` is history, `message` and the judgement are
 * the current reading. All four are NULLABLE, deliberately — the columns describe a judgement, and a
 * future producer of findings may have none (a deterministic rule has nothing to be confident
 * about), so a `not null` here would force a later writer to invent a value. `severity_band` keeps
 * the model's own word rather than a number, so the ordered scale in `core/semantic/questions.ts`
 * stays the only table.
 *
 * ## Why the row now names its rows, its document and its block (S3)
 *
 * `evidence_fingerprint` is a HASH of the change set, so nothing downstream could tell which entity
 * or relationship rows a finding was about; `affected_rows` (`contradiction-quarantine-store.ts`)
 * records the ids the judged candidate already carried. `document_id` is the compile request's own
 * document and is NULLABLE, because rows are written by paths that hold no document and an absent
 * provenance is the honest answer — never a default and never a foreign id invented to fill it.
 *
 * A finding whose blocking class is `HIGH` also opens a BLOCK, in the same transaction and one row
 * per finding, so a grave judgement always has somewhere to be answered from (S4). Nothing here
 * enforces the block: the recording lands before the tier vocabulary starts blocking (S5), because
 * a refusal nobody can answer is a deadlock.
 *
 * ## A recorded decision, never an applied one
 *
 * {@link resolveContradictionFinding} is the writer of a HUMAN `status` and `resolved_at`, and those
 * two columns are the ONLY things this function writes. Six of the seven verdicts are names for a
 * decision a human reached — this unit does not delete, rewrite or re-version a single entity or
 * relationship. That is said here, in the module that writes the column, because a status called
 * `supersede` that changes nothing about the graph is exactly the kind of name that lies later.
 *
 * The ONE other writer is assessment-driven and lives beside this module
 * (`./contradiction-retirement.ts`): the sweep that moves a still-`reported` finding whose edge
 * pair is no longer a candidate to {@link AUTO_RETIRED_STATUS}, setting `resolved_at`. That state
 * is TERMINAL — the upsert above never touches `status` or `resolved_at`, so a later assessment
 * that produces the finding again refreshes its content and `runs` but never reopens it.
 *
 * `refuted` is the exception the rest of the package spells out: the boundary routes it through
 * `./contradiction-refutation.ts`, which flips the row with this same function and then APPENDS
 * the edge retirement(s) and the `ResolutionRecorded` through the event log, in the same
 * transaction, leaving every graph row to the one projector.
 *
 * The vocabulary is a CLOSED TypeScript union and NOT a check constraint: the table carries none
 * today, and a new constraint over live rows is a migration failure waiting for the first
 * unexpected value an operator or an older derivation left behind. So the type system and the
 * boundary that parses a caller's input enforce it ({@link resolutionStatusOf}), and the read path
 * deliberately does not: `status` stays `string` on a stored row, because narrowing on read would
 * refuse to serve a row a hand-edit already wrote, which is worse than serving its text.
 *
 * The Stack is part of the key and part of every statement, for the reason
 * `finding-acceptances.ts` states: two Stacks holding the same finding id hold two findings, and one
 * Stack's row must never answer the other's read.
 *
 * ## Why the SQL is written with `sql` tags and not through a typed table
 *
 * `../../schema.ts` is where the typed mirrors live, and a mirror nobody compares is a second
 * definition of the table. The raw statements here follow the convention the registry stores already
 * use (`core/registry/case-store.ts:85`): `tx.execute<T>(sql\`...\`)` with parameter binding, so no
 * value is ever spliced into the statement text.
 *
 * ## Why tenancy is bound here
 *
 * The table carries the same forced `tenant_isolation` policy as its sibling tenant tables, and the
 * policy compares against the `app.stack_id` GUC **including for the table owner**. The binding is
 * not re-implemented: {@link bindTenant} (`core/stack_resolver.ts:113`) is the one place that knows
 * the GUC's name and the `is_local` flag, and it is transaction-scoped — which is why both functions
 * take a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import type { Threat } from "@repo/foundation";

import type { AffectedRowInput } from "../contradiction/affected-rows.js";
import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import {
  persistAffectedRows,
  recordContradictionBlock,
} from "./contradiction-quarantine-store.js";
import type { RecordedContradictionBlock } from "./contradiction-quarantine-store.js";
import { compareText } from "./findings.js";
import type { FindingClass, KgSeverity, KgTier } from "./findings.js";

/** The closed vocabulary the `threat` column holds, as `@repo/foundation` declares it. */
const STORED_THREATS: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/** The closed vocabulary the `tier` column holds (`core/lint/findings.ts`). */
const STORED_TIERS: readonly KgTier[] = ["deterministic", "provider-judgement", "derived-view"];

/** The closed vocabulary the `class` column holds (`core/lint/findings.ts`). */
const STORED_CLASSES: readonly FindingClass[] = ["entity", "relationship", "prose"];

/** The columns one stored finding carries, for the read below. */
const STORED_COLUMNS = sql.raw(
  "stack_id, finding_id, rule, threat, tier, class, subject, message," +
    " confidence, classification, severity_band, explanation," +
    " evidence_fingerprint, status, resolved_at, runs, first_seen_at, last_seen_at, document_id," +
    " prose",
);

/**
 * The state every row starts in: no human has decided, so a re-assessment may still refresh it.
 *
 * It is also the ONLY state a resolution may move a row out of, which is what makes a second
 * resolution a refusal instead of a silent overwrite of the first one (D4).
 */
export const REPORTED_STATUS = "reported";

/**
 * The state the assessment-driven sweep moves a finding to when its edge pair is no longer a
 * candidate (S3, `./contradiction-retirement.ts`).
 *
 * Deliberately NOT a member of {@link RESOLUTION_STATUSES}: it is not a human verdict, so no
 * resolution may write it or move a row out of it. Terminal — never auto-reopened — and kept out
 * of the column vocabulary list only in the sense that the column still carries no check
 * constraint; the literal is stored as plain text like every other status.
 */
export const AUTO_RETIRED_STATUS = "auto_retired";

/**
 * The seven verdicts a resolution may record, in the order a client should read them.
 *
 * `reported` is deliberately NOT a member: it names the state before any human decided, not a
 * verdict, so resolving a row back to it is refused rather than recorded. The COLUMN holds it as
 * well — a stored row's `status` stays `string` for the reason the module comment gives — so the
 * vocabulary below is what a resolution may WRITE, not everything the column may contain.
 *
 * `refuted` is the one verdict that APPLIES something: it retires the named relationship side(s)
 * through the event log (`./contradiction-refutation.ts`), where the other six record a decision
 * and change no graph row.
 *
 * A tuple rather than a `readonly string[]`, so the union below is derived from the same list the
 * boundary parses and the two cannot disagree about a member.
 */
export const RESOLUTION_STATUSES = [
  "keep_both",
  "mark_disputed",
  "supersede",
  "reject_claim",
  "request_more_evidence",
  "human_review",
  "refuted",
] as const;

/** One verdict a resolution records. */
export type ContradictionResolutionStatus = (typeof RESOLUTION_STATUSES)[number];


/**
 * The prose detail a prose finding carries: the page paragraph, its citation and the exact source
 * span the citation resolved to. Every field is optional, and the object is ABSENT from every KG
 * finding — its presence is what makes a row a prose finding beside `rule` and `class: "prose"`.
 *
 * `documentId` is the `stack_documents` row the page's source resolved to, or `null` when it did
 * not resolve (the same convention the finding's own `documentId` uses). The other five are the
 * human-readable identity of the disagreement: the page slug, the 1-based line of the claim
 * paragraph, the claim text, the citation marker and the source fragment it named.
 */
export interface FindingProse {
  /** The `stack_documents` row the cited source resolved to, or `null` when it did not. */
  readonly documentId?: string | null | undefined;
  /** The page slug (or title) the claim was found on. */
  readonly page?: string | undefined;
  /** The 1-based line of the claim paragraph in the page body. */
  readonly line?: number | undefined;
  /** The claim paragraph text, with its citation markers stripped. */
  readonly claim?: string | undefined;
  /** The citation marker the claim carried (`file:lines`). */
  readonly citation?: string | undefined;
  /** The exact source span the citation resolved to. */
  readonly fragment?: string | undefined;
}

/**
 * The mutable shape {@link proseOf} builds before returning it as a {@link FindingProse}.
 *
 * Separate from the exported interface only because every field is assigned one at a time, and an
 * object whose optional fields are readonly is not writable while it is being validated.
 */
type MutableProse = {
  documentId?: string | null;
  page?: string;
  line?: number;
  claim?: string;
  citation?: string;
  fragment?: string;
};

/** The prose fields whose stored value must be a string, beside `documentId` and `line`. */
const PROSE_TEXT_FIELDS = ["page", "claim", "citation", "fragment"] as const;

/** Whether a stored `prose` value is a plain jsonb object (never an array or a scalar). */
function isStoredObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copy the four string-valued prose fields the record carries; an absent or bad one is dropped. */
function assignTextFields(prose: MutableProse, record: Record<string, unknown>): void {
  for (const key of PROSE_TEXT_FIELDS) {
    const value = record[key];
    if (typeof value === "string") prose[key] = value;
  }
}

/** Copy `line` when it is a finite number. */
function assignLine(prose: MutableProse, value: unknown): void {
  if (typeof value === "number" && Number.isFinite(value)) prose.line = value;
}

/** Copy `documentId` when it is a string or an explicit `null`. */
function assignDocumentId(prose: MutableProse, value: unknown): void {
  if (typeof value === "string" || value === null) prose.documentId = value;
}

/**
 * Validate a stored `prose` jsonb value into the DTO's prose object, without `any` and without
 * throwing on an unexpected shape.
 *
 * The column is untyped jsonb with no check constraint (the table's convention), so a hand-edited
 * row or a future producer could hold anything. A value that is not a plain object, or that keeps
 * none of the six known fields with a valid type, is DROPPED: the key is absent from the served
 * finding, which is the same reading a row written before the column existed has. An unreadable
 * prose value must never refuse the whole finding — the finding's own facts are still true.
 *
 * @param value - Whatever the driver returned for the `prose` column.
 * @returns The validated prose object, or `undefined` when the stored value is unusable.
 */
function proseOf(value: unknown): FindingProse | undefined {
  if (!isStoredObject(value)) return undefined;
  const prose: MutableProse = {};
  assignDocumentId(prose, value["documentId"]);
  assignLine(prose, value["line"]);
  assignTextFields(prose, value);
  return Object.keys(prose).length === 0 ? undefined : prose;
}

/**
 * One finding as the contradiction rule hands it over.
 *
 * Structurally satisfied by `ContradictionFindingRecord` (`core/lint/semantic-contradiction.ts`), which
 * is what the rule produces, so the caller passes its findings unchanged: the `id` becomes
 * `finding_id`, and the blocking class is read off the finding as the judgement declared it.
 *
 * `threat` is REQUIRED here, and optional on `KgFinding` (`core/lint/findings.ts`), because this is a
 * WRITE boundary and not a rule's vocabulary: `kg_contradiction_findings.threat` is `text not null`
 * with no default, so a row literally cannot hold "no tier". The producers of this interface are the
 * judgement (always `HIGH` or `MEDIUM`, from `judgedThreat`) and the tests that stand in for it, so
 * requiring the field costs no honest producer anything — and it turns "a finding arrived with no
 * tier" from a runtime refusal inside the write transaction into a compile error that cannot ship.
 */
export interface ContradictionFindingInput {
  /** `kgf:` and sixteen hex characters, from `deriveFindingId` (`core/lint/finding-id.ts`). */
  readonly id: string;
  /** The rule that raised it. */
  readonly rule: string;
  /** How bad it is if true, in the linter's vocabulary. */
  readonly severity: KgSeverity;
  /**
   * The blocking class this finding declares: `HIGH` for a contradiction, `MEDIUM` otherwise.
   *
   * Required rather than optional: the column it becomes is `text not null`, so there is no honest
   * value to leave out, and a type that let one be omitted only moved the refusal into a transaction.
   */
  readonly threat: Threat;
  /** Where the finding came from: a contradiction is `provider-judgement`. */
  readonly tier: KgTier;
  /** Which class the finding names: a KG table, or the prose class the store serves. */
  readonly class: FindingClass;
  /** The identity a reader recognizes. */
  readonly subject: string;
  /** What the engine judged, in one sentence. */
  readonly message: string;
  /** How confident the model was, when the rule is a judgement (S3). */
  readonly confidence?: number | undefined;
  /** The classification the model chose, when the rule is a judgement (S3). */
  readonly classification?: string | undefined;
  /** The severity band the model answered, when the rule is a judgement (S3). */
  readonly severityBand?: string | undefined;
  /** The assessor's deterministic sentence about why, when the rule is a judgement (S3). */
  readonly explanation?: string | undefined;
  /**
   * The stored rows the judged candidate named, when the caller projected them (S3).
   *
   * Absent for a producer that has no candidate — a deterministic rule's finding is about a
   * condition, not about two elements — and then no affected row is recorded, which states exactly
   * that. Present for every finding the contradiction engine kept.
   */
  readonly affectedRows?: readonly AffectedRowInput[] | undefined;
  /** The prose detail a prose finding carries; absent on every KG finding. */
  readonly prose?: FindingProse | undefined;
  /**
   * The `stack_documents` row THIS finding came from, when the producer knows one per finding.
   *
   * Absent for a producer that holds one document per write call: it passes the call-level
   * `documentId` of {@link persistContradictionFindings} instead. A prose pass judges claims from
   * several pages against several cited documents in one call, so an explicit `null` here states
   * "the cited source did not resolve" per finding, while an absent field defers to the call.
   */
  readonly documentId?: string | null | undefined;
}

/** One finding as it came back out of the table. */
export interface StoredContradictionFinding {
  /** The Stack the finding belongs to; half of its identity. */
  readonly stackId: string;
  /** Its derived `kgf:` id. */
  readonly findingId: string;
  /** The rule that raised it. */
  readonly rule: string;
  /** The blocking class the rule declared. */
  readonly threat: Threat;
  /** Where the finding came from. */
  readonly tier: KgTier;
  /** Which class the finding names: a KG table, or the prose class the store serves. */
  readonly class: FindingClass;
  /** The identity a reader recognizes. */
  readonly subject: string;
  /** The judged sentence, as the latest assessment wrote it. */
  readonly message: string;
  /** The model's confidence in the classification, or `null` for a rule that is not a judgement. */
  readonly confidence: number | null;
  /** The classification the model chose, or `null` (S3). */
  readonly classification: string | null;
  /** The severity band the model answered, or `null` when it was never asked (S3). */
  readonly severityBand: string | null;
  /** The assessor's sentence about why the judgement came out that way, or `null` (S3). */
  readonly explanation: string | null;
  /** The `ev1:` fingerprint of the change set the latest assessment judged
   * (`./contradiction-evidence.js`). */
  readonly evidenceFingerprint: string;
  /** The row's lifecycle state: `reported`, a human verdict, or `auto_retired` when the sweep
   * found its pair is no longer a candidate. */
  readonly status: string;
  /** When a human's verdict was recorded, or `null` while the row is still only `reported`. */
  readonly resolvedAt: string | null;
  /** How many assessments have seen this finding, including the first. */
  readonly runs: number;
  /** When the graph first disagreed; never moved by a re-assessment. */
  readonly firstSeenAt: string;
  /** When an assessment last saw it. */
  readonly lastSeenAt: string;
  /**
   * The `stack_documents` row the assessment came from, or `null` when the write held none (S5).
   *
   * Declared optional in the type only so a unit literal that predates the field keeps compiling:
   * {@link asStoredFinding} always sets it, so the served DTO never omits it.
   */
  readonly documentId?: string | null | undefined;
  /**
   * Every relationship id the finding's affected rows name (`row_kind = 'relationship'`), sorted in
   * code units; `[]` when the finding names none (S5).
   */
  readonly affectedRelationshipIds?: readonly string[] | undefined;
  /**
   * The subset of {@link affectedRelationshipIds} whose edge row carries `retired_at`, sorted in
   * code units; `[]` when none is retired (S5).
   */
  readonly refutedRelationshipIds?: readonly string[] | undefined;
  /**
   * The prose detail a prose finding carries, APPENDED after the 21 keys above and present only
   * when the stored `prose` jsonb holds a usable object. ABSENT on every KG finding, which is what
   * keeps the 21-key payload byte-identical for every row written before the column existed.
   */
  readonly prose?: FindingProse | undefined;
}

/**
 * What one row of the table holds, as the driver returns it.
 *
 * An ALIAS and not an interface: `execute` constrains its row type to `Record<string, unknown>`, and
 * only aliases of object types get TypeScript's implicit index signature
 * (`core/registry/case-harness.ts:70`).
 */
type StoredFindingRow = {
  readonly stack_id: string;
  readonly finding_id: string;
  readonly rule: string;
  readonly threat: string;
  readonly tier: string;
  readonly class: string;
  readonly subject: string;
  readonly message: string;
  /** The model's confidence, or `null`. Nullable because not every producer is a judgement. */
  readonly confidence: number | null;
  /** The classification the model chose, or `null`. */
  readonly classification: string | null;
  /** The severity band the model answered, or `null`. */
  readonly severity_band: string | null;
  /** The assessor's sentence about why, or `null`. */
  readonly explanation: string | null;
  readonly evidence_fingerprint: string;
  readonly status: string;
  readonly resolved_at: string | null;
  readonly runs: number;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
  readonly document_id: string | null;
  /** The prose jsonb column, unvalidated: {@link proseOf} narrows it on the way out. */
  readonly prose: unknown;
};

/** One finding's relationship sides: every affected edge, and the subset already retired. */
interface FindingRelationshipSides {
  /** Every `row_kind = 'relationship'` affected row id, sorted in code units. */
  readonly affectedRelationshipIds: readonly string[];
  /** The subset whose `ontology_relationships` row carries `retired_at`, sorted in code units. */
  readonly refutedRelationshipIds: readonly string[];
}

/** One affected relationship side as the derivation read it. */
type RelationshipSideRow = {
  readonly finding_id: string;
  readonly row_id: string;
  readonly retired: boolean;
};

/**
 * Narrow one stored text column onto the closed vocabulary it is supposed to hold.
 *
 * The table carries no check constraint (its shape is additive and frozen), so a hand-edited row
 * could hold a value nothing can interpret. Failing loudly here beats serving a finding whose threat
 * nothing downstream can weigh.
 *
 * @param value - The stored text.
 * @param allowed - The closed vocabulary for that column.
 * @param column - The column's name, so the failure says which one.
 * @returns The value, narrowed.
 */
function storedOneOf<T extends string>(value: string, allowed: readonly T[], column: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(
      `kg_contradiction_findings.${column} holds "${value}", which is not one of ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

/**
 * Map one stored row onto the value a caller reads.
 *
 * @param row - The driver's row.
 * @param sides - The finding's relationship sides, when the caller derived them.
 * @returns The finding as a reader sees it.
 */
function asStoredFinding(
  row: StoredFindingRow,
  sides?: FindingRelationshipSides,
): StoredContradictionFinding {
  const prose = proseOf(row.prose);
  return {
    stackId: row.stack_id,
    findingId: row.finding_id,
    rule: row.rule,
    threat: storedOneOf(row.threat, STORED_THREATS, "threat"),
    tier: storedOneOf(row.tier, STORED_TIERS, "tier"),
    class: storedOneOf(row.class, STORED_CLASSES, "class"),
    subject: row.subject,
    message: row.message,
    confidence: row.confidence,
    classification: row.classification,
    severityBand: row.severity_band,
    explanation: row.explanation,
    evidenceFingerprint: row.evidence_fingerprint,
    status: row.status,
    resolvedAt: row.resolved_at,
    runs: row.runs,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    documentId: row.document_id,
    affectedRelationshipIds: sides?.affectedRelationshipIds ?? [],
    refutedRelationshipIds: sides?.refutedRelationshipIds ?? [],
    // APPENDED last and only when non-null: the 21 keys above keep their exact order on every row,
    // so a KG finding serialises byte-identically to what it served before the column existed.
    ...(prose === undefined ? {} : { prose }),
  };
}

/**
 * Upsert one finding and answer whether the write landed.
 *
 * The conflict target is the primary key. `excluded` carries the values this call judged, so the
 * re-assessment's words and its evidence reference replace the stored ones, while `first_seen_at`
 * and `status` are simply absent from the `do update` list and therefore survive untouched.
 *
 * @param tx - The caller's transaction, with this Stack's tenant bound.
 * @param stackId - The Stack the finding belongs to.
 * @param finding - The finding to store.
 * @param evidenceFingerprint - The `ev1:` fingerprint of the change set it was judged against.
 * @param documentId - The `stack_documents` row the write came from, or `undefined` when the path
 *   holds no document; absent provenance is stored as NULL and never as an invented id (S3). A
 *   finding that carries its own `documentId` overrides it for that row.
 * @returns One, because an upsert either inserts or updates exactly one row.
 */
async function upsertFinding(
  tx: Database,
  stackId: string,
  finding: ContradictionFindingInput,
  evidenceFingerprint: string,
  documentId: string | undefined,
): Promise<number> {
  const provenance = finding.documentId === undefined ? documentId : finding.documentId;
  const rows = await tx.execute<{ finding_id: string }>(sql`
    insert into kg_contradiction_findings
      (stack_id, finding_id, rule, threat, tier, class, subject, message, evidence_fingerprint,
       confidence, classification, severity_band, explanation, document_id, prose)
    values (${stackId}, ${finding.id}, ${finding.rule}, ${finding.threat}, ${finding.tier},
            ${finding.class}, ${finding.subject}, ${finding.message}, ${evidenceFingerprint},
            ${finding.confidence ?? null}, ${finding.classification ?? null},
            ${finding.severityBand ?? null}, ${finding.explanation ?? null},
            ${provenance ?? null}, ${finding.prose === undefined ? null : JSON.stringify(finding.prose)}::jsonb)
    on conflict (stack_id, finding_id) do update set
      threat = excluded.threat,
      tier = excluded.tier,
      class = excluded.class,
      subject = excluded.subject,
      message = excluded.message,
      evidence_fingerprint = excluded.evidence_fingerprint,
      confidence = excluded.confidence,
      classification = excluded.classification,
      severity_band = excluded.severity_band,
      explanation = excluded.explanation,
      -- The latest provenance WINS, and an assessment that carried none keeps the one on the row:
      -- a null here is a write path holding no document, not evidence that the document vanished.
      document_id = coalesce(excluded.document_id, kg_contradiction_findings.document_id),
      -- Same rule as document_id: an assessment that carried no prose keeps the one on the row.
      prose = coalesce(excluded.prose, kg_contradiction_findings.prose),
      last_seen_at = now(),
      runs = kg_contradiction_findings.runs + 1
    returning finding_id
  `);
  return rows.length;
}

/**
 * One grave finding and the block that makes it answerable, as the compile's refusal reports them.
 *
 * Both halves travel together because a refusal that named a finding without its handle would tell
 * a caller WHICH judgement withheld the run and not how to answer it — an unanswerable refusal.
 */
export interface OpenContradictionBlock {
  /** The `res_` token a resolver submits. */
  readonly token: string;
  /** The `kgf:` finding the block holds. */
  readonly findingId: string;
}

/**
 * What one write of an assessment's findings landed, and what it left to be answered.
 *
 * `persisted` counts every row the call wrote, which is what the compile result has always reported;
 * `openBlocks` names the blocks of the GRAVE provider judgements that are still waiting for a human,
 * in the order the findings were handed over. An answered block is deliberately absent from it: a
 * refusal naming a decision a human already made would be a refusal nobody can answer.
 */
export interface PersistedContradictionFindings {
  /** How many finding rows this call wrote, which is one per finding. */
  readonly persisted: number;
  /** The open blocks of the grave judgements in this batch; empty when nothing is waiting. */
  readonly openBlocks: readonly OpenContradictionBlock[];
}

/**
 * Store the findings of one assessment, idempotently.
 *
 * One statement per finding: an assessment yields a handful of findings, and a hand-built multi-row
 * `values` list would be a second, unread version of the same upsert for no measurable gain. The
 * whole call rides the caller's transaction, so either every finding of the assessment is stored or
 * none is.
 *
 * The blocks are COLLECTED rather than re-read: `recordContradictionBlock` already returned each
 * finding's handle and its state in the same statement that stored the judgement, so asking the
 * table again would be a second answer to a question the write already answered.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose graph was assessed.
 * @param findings - The findings the assessment produced; an empty list writes nothing.
 * @param evidenceFingerprint - The `ev1:` fingerprint of the change set they were judged against.
 * @param documentId - The document the whole assessment came from, when the caller holds one (S3).
 *   One value per CALL rather than one per finding: a write path that has a document has it for
 *   every finding it produced, and a producer that has none passes nothing at all.
 * @returns How many rows this call wrote, and the open blocks of its grave judgements.
 */
export async function persistContradictionFindings(
  tx: Database,
  stackId: string,
  findings: readonly ContradictionFindingInput[],
  evidenceFingerprint: string,
  documentId?: string,
): Promise<PersistedContradictionFindings> {
  if (findings.length === 0) return { persisted: 0, openBlocks: [] };
  await bindTenant(tx, stackId, null);
  let written = 0;
  const openBlocks: OpenContradictionBlock[] = [];
  for (const finding of findings) {
    written += await upsertFinding(tx, stackId, finding, evidenceFingerprint, documentId);
    // The rows the judged candidate named, and — for the blocking class — the block that makes the
    // judgement answerable. Same transaction, so either every part of the finding is stored or none.
    await persistAffectedRows(tx, stackId, finding.id, finding.affectedRows ?? []);
    if (finding.threat === "HIGH") {
      const block: RecordedContradictionBlock = await recordContradictionBlock(tx, stackId, finding.id);
      // A grave PROVIDER JUDGEMENT is the class this dimension has to answer (S4): a deterministic
      // rule that ever declares HIGH blocks nothing here, and no shipped one does.
      if (block.status === "open" && finding.tier === "provider-judgement") {
        openBlocks.push({ token: block.token, findingId: finding.id });
      }
    }
  }
  return { persisted: written, openBlocks };
}

/**
 * Group the derivation's rows into each finding's sides, sorted in code units.
 *
 * @param rows - One row per affected relationship side.
 * @returns Each finding's sides, keyed by finding id.
 */
function groupRelationshipSides(
  rows: readonly RelationshipSideRow[],
): ReadonlyMap<string, FindingRelationshipSides> {
  const grouped = new Map<string, { affected: string[]; refuted: string[] }>();
  for (const row of rows) {
    const entry = grouped.get(row.finding_id) ?? { affected: [], refuted: [] };
    entry.affected.push(row.row_id);
    if (row.retired) entry.refuted.push(row.row_id);
    grouped.set(row.finding_id, entry);
  }
  const answer = new Map<string, FindingRelationshipSides>();
  for (const [findingId, entry] of grouped) {
    answer.set(findingId, {
      affectedRelationshipIds: [...entry.affected].sort(compareText),
      refutedRelationshipIds: [...entry.refuted].sort(compareText),
    });
  }
  return answer;
}

/**
 * Read the relationship sides of one Stack's findings in ONE statement, grouped per finding.
 *
 * The left join is what keeps this a single statement per read call: `retired_at` is read only
 * for `row_kind = 'relationship'` rows, and a side the graph no longer carries counts as not
 * retired instead of costing a second query.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack whose affected rows are read.
 * @param findingId - One finding to narrow the read to, or absent for every finding of the Stack.
 * @returns Each finding's sides, keyed by finding id; a finding with no relationship side is absent.
 */
async function readFindingRelationshipSides(
  tx: Database,
  stackId: string,
  findingId?: string,
): Promise<ReadonlyMap<string, FindingRelationshipSides>> {
  const rows =
    findingId === undefined
      ? await tx.execute<RelationshipSideRow>(sql`
          select a.finding_id, a.row_id, (rel.retired_at is not null) as retired
            from kg_contradiction_affected_rows a
            left join ontology_relationships rel
              on rel.id = a.row_id and rel.stack_id = a.stack_id
           where a.stack_id = ${stackId} and a.row_kind = 'relationship'
        `)
      : await tx.execute<RelationshipSideRow>(sql`
          select a.finding_id, a.row_id, (rel.retired_at is not null) as retired
            from kg_contradiction_affected_rows a
            left join ontology_relationships rel
              on rel.id = a.row_id and rel.stack_id = a.stack_id
           where a.stack_id = ${stackId} and a.finding_id = ${findingId}
             and a.row_kind = 'relationship'
        `);
  return groupRelationshipSides(rows);
}

/**
 * The stored judgement of one finding, as a re-audit needs it to refresh a row without re-billing.
 *
 * Only the two fields a prose finding's rebuilt explanation and confidence carry: the re-audit
 * that skips a vendor call for an already-stored finding reuses what the row already says, so the
 * upsert refreshes `runs` and `last_seen_at` without rewriting the verdict's own values.
 */
export interface StoredFindingJudgement {
  /** The stored `classification` column, or `null` when the row holds none. */
  readonly classification: string | null;
  /** The stored `confidence` column, or `null` when the row holds none. */
  readonly confidence: number | null;
}

/**
 * Read every finding id of one Stack with the judgement fields it already stores.
 *
 * One statement, tenant-bound like the reader below: the prose pass asks it to decide which pairs
 * are already stored (skip the vendor call) and, for those, which stored judgement refreshes the
 * row. A second query per finding would be a second snapshot and a second cost for one question.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose stored finding judgements are wanted.
 * @returns Finding id to its stored judgement; empty when the Stack has no row.
 */
export async function readContradictionFindingJudgements(
  tx: Database,
  stackId: string,
): Promise<ReadonlyMap<string, StoredFindingJudgement>> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<{
    readonly finding_id: string;
    readonly classification: string | null;
    readonly confidence: number | null;
  }>(sql`
    select finding_id, classification, confidence from kg_contradiction_findings
    where stack_id = ${stackId}
  `);
  return new Map(
    rows.map((row) => [
      row.finding_id,
      { classification: row.classification, confidence: row.confidence },
    ]),
  );
}

/**
 * Read one Stack's stored findings back.
 *
 * Ordered by finding id in CODE UNITS after the read, never by the database's collation and never by
 * the order rows arrived in: the same rows must come back in the same order on every host, or a
 * findings endpoint's output would change with the server's locale.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose findings are wanted; another Stack's rows never contribute.
 * @returns The Stack's findings, or an empty list when it has none.
 */
export async function readContradictionFindings(
  tx: Database,
  stackId: string,
): Promise<readonly StoredContradictionFinding[]> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<StoredFindingRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_findings
    where stack_id = ${stackId}
  `);
  const sides = await readFindingRelationshipSides(tx, stackId);
  return rows
    .map((row) => asStoredFinding(row, sides.get(row.finding_id)))
    .sort((left, right) => compareText(left.findingId, right.findingId));
}

/**
 * Read ONE stored finding back, with its derived relationship sides.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id the call named.
 * @returns The finding as a reader sees it, or `undefined` when no row carries the id.
 */
export async function readContradictionFinding(
  tx: Database,
  stackId: string,
  findingId: string,
): Promise<StoredContradictionFinding | undefined> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<StoredFindingRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_findings
    where stack_id = ${stackId} and finding_id = ${findingId}
  `);
  const [row] = rows;
  if (row === undefined) return undefined;
  const sides = await readFindingRelationshipSides(tx, stackId, findingId);
  return asStoredFinding(row, sides.get(findingId));
}

/**
 * What one resolution attempt did to the row it named.
 *
 * A tagged union instead of `StoredContradictionFinding | undefined`, because the two refusals are
 * DIFFERENT answers and one of them still has a row to report: a caller that folds them together
 * cannot tell an id nothing carries from a verdict a human already reached, and the two surfaces
 * above answer them with different statuses.
 */
export type ResolutionOutcome =
  | { readonly kind: "resolved"; readonly finding: StoredContradictionFinding }
  | { readonly kind: "already_resolved"; readonly finding: StoredContradictionFinding }
  | { readonly kind: "absent" };

/**
 * Record one human verdict about one stored finding: the status and the instant, and nothing else.
 *
 * ## The transition rule, and why a second resolution is refused
 *
 * Only a row whose `status` is still {@link REPORTED_STATUS} may be resolved. The `and status =
 * 'reported'` in the predicate is what enforces it in ONE statement, so two concurrent resolutions
 * cannot both win: the loser updates no row and falls through to the read below, which reports the
 * verdict that got there first.
 *
 * The second resolution is a REFUSAL and not an overwrite, because a status is a verdict a human
 * reached: silently replacing it would erase a decision nobody can reconstruct, and the row keeps
 * no history of which verdict it used to hold. A human who changes their mind is a different
 * operation with its own record, and this unit does not ship one.
 *
 * An absent row is a refusal too, never a silent no-op: an update that matched nothing and reported
 * success would tell a caller it recorded a verdict about a finding that does not exist.
 *
 * ## Why the row is READ AND NARROWED before the update is sent
 *
 * `threat`, `tier` and `class` are narrowed onto their closed vocabularies by {@link asStoredFinding},
 * which throws on a value nothing can interpret — the table carries no check constraint, so a
 * hand-edited row is reachable. That refusal used to fire on the `returning` row of the UPDATE, i.e.
 * AFTER the write had already mutated `status` and `resolved_at` on the caller's transaction. A check
 * that fires after a write is a check in the wrong place: it destroys confirmed work. So the candidate
 * row is read and narrowed FIRST, on the same predicate the update uses, and only a row that survives
 * the vocabulary is written. The post-update mapping stays, because the value a caller reads must
 * carry the `status` and `resolved_at` the write actually landed.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id the call named.
 * @param status - The verdict, already narrowed to the closed vocabulary at the boundary.
 * @returns The row as the resolution left it, the row that was already resolved, or `absent`.
 */
export async function resolveContradictionFinding(
  tx: Database,
  stackId: string,
  findingId: string,
  status: ContradictionResolutionStatus,
): Promise<ResolutionOutcome> {
  await bindTenant(tx, stackId, null);
  const candidate = await tx.execute<StoredFindingRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_findings
    where stack_id = ${stackId} and finding_id = ${findingId} and status = ${REPORTED_STATUS}
  `);
  const [open] = candidate;
  // No writable row, and no write sent: the answer is one of the two refusals below.
  if (open === undefined) return await resolutionOfMissingRow(tx, stackId, findingId);
  // Vocabulary first. A row the read path cannot interpret is refused HERE, before the update below.
  asStoredFinding(open);
  const updated = await tx.execute<StoredFindingRow>(sql`
    update kg_contradiction_findings
    set status = ${status}, resolved_at = now()
    where stack_id = ${stackId} and finding_id = ${findingId} and status = ${REPORTED_STATUS}
    returning ${STORED_COLUMNS}
  `);
  const [written] = updated;
  if (written !== undefined) {
    const sides = await readFindingRelationshipSides(tx, stackId, findingId);
    return { kind: "resolved", finding: asStoredFinding(written, sides.get(findingId)) };
  }
  // Nothing moved: a concurrent resolution took the row between the read and the update.
  return await resolutionOfMissingRow(tx, stackId, findingId);
}

/**
 * The answer for a resolution that found no row it may write: absent, or already decided.
 *
 * Asked instead of guessed, because the two refusals are different answers and only one of them has a
 * row. This path issues no write in either branch, so the vocabulary narrowing inside it cannot fire
 * after one.
 *
 * @param tx - The caller's transaction, with the tenant already bound.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id the call named.
 * @returns The row that already carries a verdict, or `absent` when nothing carries the id.
 */
async function resolutionOfMissingRow(
  tx: Database,
  stackId: string,
  findingId: string,
): Promise<ResolutionOutcome> {
  const existing = await tx.execute<StoredFindingRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_findings
    where stack_id = ${stackId} and finding_id = ${findingId}
  `);
  const [found] = existing;
  if (found === undefined) return { kind: "absent" };
  const sides = await readFindingRelationshipSides(tx, stackId, findingId);
  return { kind: "already_resolved", finding: asStoredFinding(found, sides.get(findingId)) };
}

/**
 * Narrow one caller-supplied status onto the closed vocabulary, or refuse it.
 *
 * The boundary the union above cannot cover: a value arriving from a JSON body or an MCP argument
 * is `unknown` whatever TypeScript says, so the membership test is the one place the vocabulary is
 * ENFORCED at runtime. `undefined` answers `undefined`, which is how an absent argument and a
 * malformed one become the same refusal.
 *
 * @param value - Whatever the caller sent.
 * @returns The verdict, or `undefined` when it is not one.
 */
export function resolutionStatusOf(value: unknown): ContradictionResolutionStatus | undefined {
  return (RESOLUTION_STATUSES as readonly unknown[]).includes(value)
    ? (value as ContradictionResolutionStatus)
    : undefined;
}
