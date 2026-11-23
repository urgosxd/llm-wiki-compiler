/**
 * @file src/services/ingest/jobs/types.ts
 * @description The wire contract and observer contracts for an ASYNC ingest job.
 *
 * ## Why a job exists at all
 *
 * `POST /api/ingest` used to be the only way to ingest, and it runs to
 * completion: fetch, one Postgres transaction across both dimensions, then a full
 * wiki compile. For a large source that is minutes of work behind a single HTTP
 * response, and there is no persisted intermediate state anywhere -- progress
 * lives in `output.status()` on stdout and in a timing file no HTTP surface
 * reads. A UI could only show "waiting" and then either the result or a closed
 * socket.
 *
 * A job changes the question the caller asks. Instead of "did this five-minute
 * request succeed", it becomes "where is this upload right now, in each
 * dimension, and what did it try". That is what this file describes.
 *
 * ## TWO dimensions, deliberately not one `status`
 *
 * The temptation is a single `status: "running"` plus a single `stage`. That
 * shape cannot express the truth, because ingest and compile are separate
 * operations that fail SEPARATELY. The synchronous endpoint already proves it:
 * `compileBusy` exists precisely because a compile can fail while the source is
 * successfully ingested (`src/host/api.ts`).
 *
 * So a job carries {@link IngestDimensionState} and {@link CompileDimensionState}
 * as independent state machines. A job whose ingest succeeded and whose compile
 * is `busy` is a real, common state -- and collapsing it into one `failed` would
 * hide which half worked and whether a retry is needed at all.
 *
 * ## `ingest.unchanged` is NOT `ingest.succeeded`
 *
 * `writeStatus === "unchanged"` means a re-ingest of identical content wrote
 * nothing and journalled nothing (`src/services/ingest/service.ts`). Reporting
 * that as success would tell a UI a write happened when none did. It is a
 * distinct terminal state because it answers a different operator question.
 *
 * ## Progress cannot be invented, so there is no percentage field
 *
 * The requirement is explicit: report the real stage and an indeterminate
 * indicator rather than fabricate a percentage. The strongest way to honour that
 * is to make fabrication impossible at the type level.
 *
 * There is no `progress: number` anywhere in this file. Progress is
 * {@link JobProgress} -- a completed count and its total -- or `null`. A client
 * that wants a percentage divides; a client that receives `null` shows an
 * indeterminate bar. Nothing here can produce "60%" from a stage that never
 * counted anything, because nothing here stores a percentage.
 *
 * Today only two stages know a denominator: page generation (merged concepts to
 * generate) and finalize (pages written). Every other stage reports `null`, and
 * `test/services/ingest-job-types.test.ts` pins that.
 *
 * ## The same contract is the observer contract
 *
 * The reporter interfaces below are what the ingest and compile pipelines call as
 * they move. They are deliberately narrow -- advance a stage, publish a progress
 * pair, record an attempt -- so the pipeline keeps its own decisions and this
 * module owns only what an observer is allowed to know. A pipeline that reported
 * an outcome here would be mutating state through a telemetry seam.
 */

/**
 * The per-dimension report, as the job record carries it.
 *
 * Imported from `dimensions/outcome.js` and NOT from `dimensions/report.js`: the job record
 * is a wire type imported by the viewer and the MCP tools, and `report.js` needs
 * `KNOWN_DIMENSIONS`, which reaches `@repo/kg` through `activation.js`. A type may not drag
 * a database driver into a read-only renderer.
 */
import type { DimensionOutcome } from "../../../dimensions/outcome.js";

/**
 * The verdict vocabulary and the threat axis, quoted from `@repo/foundation` rather than minted
 * here: `LintDecision` IS `LintVerdict<T>["decision"]` and `Threat` is the three values both
 * linters classify on. Type-only, so this wire module drags no runtime into a read-only renderer.
 */
import type { LintDecision, Threat } from "@repo/foundation";

/** Terminal and non-terminal state of the ingest half of a job. */
export type IngestStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "unchanged"
  | "failed";

/**
 * Ordered steps of an ingest, as the pipeline actually performs them.
 *
 * These mirror the real call order in `src/services/ingest/service.ts`, not a
 * marketing summary of it: detect the source type, fetch/extract its content,
 * prepare each dimension, commit the transaction, run post-commit projections,
 * then append the journal entry.
 */
export type IngestStage =
  | "detecting"
  | "fetching"
  | "extracting"
  | "preparing"
  | "committing"
  | "projecting"
  | "journaling";

/** State of the compile half of a job. */
export type CompileStatus =
  | "skipped"
  | "busy"
  | "queued"
  | "running"
  | "succeeded"
  | "failed";

/**
 * Ordered steps of a compile.
 *
 * Every value here is an existing `timeStage(...)` stage string in
 * `src/compiler/index.ts` (kebab-cased to snake_case for the wire). Naming them
 * from the pipeline rather than inventing a friendlier vocabulary is what keeps
 * the reported stage honest: a stage that is not measured cannot be reported.
 */
export type CompileStage =
  | "detect_changes"
  | "extraction"
  | "page_generation"
  | "finalize"
  | "embeddings";

/**
 * A real, countable amount of work: `completed` of `total`.
 *
 * Absent (`null`) everywhere the pipeline does not know its denominator. See the
 * file overview for why no percentage is carried.
 */
export interface JobProgress {
  /** Units finished so far. Never greater than {@link JobProgress.total}. */
  readonly completed: number;
  /** Units this stage will process in total. Always positive. */
  readonly total: number;
}

/**
 * One attempt at a unit of work that can be retried.
 *
 * Populated ONLY from retries that already exist. Today that is the coordinator's
 * transaction loop, bounded by `MAX_TX_ATTEMPTS` in
 * `src/dimensions/coordinator.ts`. This feature adds no retry policy of its own;
 * it makes an existing one visible.
 */
export interface AttemptRecord {
  /** 1-based attempt number, matching the coordinator's loop counter. */
  readonly attempt: number;
  /** ISO-8601 timestamp when the attempt began. */
  readonly startedAt: string;
  /** ISO-8601 timestamp when the attempt settled. Absent while in flight. */
  readonly endedAt?: string;
  /**
   * Message of the error this attempt threw. Absent on success.
   *
   * A message, not an error object: this value is serialized to JSON for the
   * wire and for the durable failure log, so it must survive `JSON.stringify`.
   */
  readonly error?: string;
}

/** The ingest half of a job snapshot. */
export interface IngestDimensionState {
  readonly status: IngestStatus;
  /** The step reached. Absent only while `status` is `"queued"`. */
  readonly stage?: IngestStage;
  readonly startedAt?: string;
  readonly endedAt?: string;
  /**
   * Transaction attempts in order. Empty until `stage` reaches `"committing"`,
   * since no retryable unit runs before the transaction opens.
   */
  readonly attempts: readonly AttemptRecord[];
  /** Human-facing detail for the current state. Presentation text only. */
  readonly message?: string;
  /** Message of the error that made this dimension fail. */
  readonly error?: string;
}

/** The compile half of a job snapshot. */
export interface CompileDimensionState {
  readonly status: CompileStatus;
  readonly stage?: CompileStage;
  readonly startedAt?: string;
  readonly endedAt?: string;
  /**
   * Progress within {@link CompileDimensionState.stage}, or `null` when that
   * stage has no known denominator.
   */
  readonly progress: JobProgress | null;
  /**
   * Settled work counts that are real but cannot form a ratio.
   *
   * The embeddings stage embeds pages AND, separately, the chunks those pages
   * split into — one measured run turned 93 pages into 442 chunks. A single
   * {@link JobProgress} pair cannot carry both without inventing a merged number,
   * so the bar keeps the unit a caller can reason about (pages) and these counts
   * ride alongside as text.
   *
   * Absent, never zero. A consumer must not read a missing field as "zero chunks":
   * that is the same class of lie as a fabricated `progress`. Present-and-zero is
   * also never emitted, because a stage that embedded nothing did no work worth
   * naming.
   *
   * Never summed into, or compared against, {@link progress}. The two describe
   * different units, and a renderer that adds them would imply the bar is about
   * chunks.
   */
  readonly detail?: CompileDetail;
  readonly message?: string;
  readonly error?: string;
  /**
   * True when a retry is the operator's next step AND a status surface offers one.
   *
   * Set by a status READ for a `busy` compile and never written by the mirror: `busy`
   * is settled (see `isSettled` in `registry.ts`), nothing transitions it onward, so the
   * transition out of it is an explicit retry. Absent means no retry is being offered —
   * never "retrying is pointless". Optional, so a row stored before this field existed
   * reads back unchanged.
   */
  readonly retryable?: boolean;
}

/**
 * Real cardinalities for a stage whose ratio cannot express them.
 *
 * Every field is optional and omitted rather than zeroed, for the reason
 * {@link CompileDimensionState.detail} documents.
 */
export interface CompileDetail {
  /** Chunk records embedded (or, at the end of the stage, settled). */
  readonly chunks?: number;
  /** Batched provider requests issued. */
  readonly requests?: number;
}

/**
 * The lint phase's own outcome, carried on a job ONLY when a verdict REFUSED the run.
 *
 * ## Why a pass is not represented, and why that is the honest shape rather than an omission
 *
 * The ONE place on the ingest path where a run's findings can be classified is the coordinator's
 * chokepoint (`dimensions/coordinator.ts`, `findings = options.classifyThreats?.(input) ?? []`),
 * and that option's own documentation records that NO PRODUCTION CALLER SUPPLIES IT: no shipped
 * wiki rule declares a `HIGH` threat (the default table in `@repo/foundation` maps `error` to the
 * yellow `MEDIUM`), and its only supplier is a test fixture. So on a run that COMPLETES there is
 * no observation that separates "the lint ran and passed" from "no lint ran at all" — the two
 * are the same silence. A field carrying `proceed` would assert a lint run nothing performed, and
 * a fabricated field is worse than the gap it papers over: a client would render a passed check
 * for a phase that never happened.
 *
 * A REFUSAL, by contrast, is observable from the job side and only from there: the run throws
 * `IngestBlockedByThreat` and that error's `verdict` is a public member. So the one instant at
 * which this record can state the lint phase truthfully is the instant lint refused the run, and
 * that is the only instant this field exists. Reporting `ran` and a `proceed` verdict for EVERY
 * ingest needs the chokepoint above to know whether a classifier was supplied, which is a
 * required follow-up outside this module — declared, not simulated by an invented field here.
 *
 * ## What the counts count, and what they do not
 *
 * {@link JobLintState.findingsByThreat} counts the verdict's own CAUSES through `threatOf`, and
 * never `LintResult.threat` directly: an absent `threat` on a finding means "the default for MY
 * severity", so a reader that took the raw field would call every shipped `error` finding
 * threatless. That default has exactly one home and this record goes through it.
 *
 * A refusing verdict's causes are its `HIGH` findings alone — `LintVerdict` filters to them —
 * so these counts describe what the REFUSAL NAMES, not every finding the run produced, and
 * `HIGH` is the only level the map carries today. A level the verdict did not carry is ABSENT
 * rather than `0`, for the reason the field itself states at length. The non-blocking findings a
 * run may also have produced are not part of the verdict the throw carries; they remain
 * reachable through `POST /api/lint`, and this record does not pretend to have them.
 *
 * ## Why the vocabulary is quoted rather than minted
 *
 * `verdict` is `LintDecision` (`@repo/foundation`) — the same three words `LintVerdict<T>`
 * declares, with `proceed` EXCLUDED here rather than documented away, because a pass is not
 * carried and a type that could express one would let the next writer carry it. The threat
 * spelling is `Threat`, so a client renders the values it already knows.
 */
export interface JobLintState {
  /**
   * What the verdict decided, which is never `proceed`.
   *
   * `review` today (the decision the coordinator throws `IngestBlockedByThreat` for); `dismiss` is
   * declared by the same union for the review store that does not exist yet, so a client that
   * branches on the vocabulary is right about the value it can receive.
   */
  readonly verdict: Exclude<LintDecision, "proceed">;
  /**
   * How many findings the refusal names per threat class — only the levels it DOES carry.
   *
   * An absent level means NOT REPORTED, never "no finding of that class": a level the verdict
   * did not carry is left OUT rather than written as `0`. `{ HIGH: 1, MEDIUM: 0, LOW: 0 }` reads
   * to a client as "no medium finding exists", which is false whenever the classifier returned
   * one — and on every refusal today it is false by construction, because `causes` holds the
   * refusal's `HIGH` findings alone. A level promised as `0` is a field that is empty in
   * production, and a zero standing for "not reported" is how a client renders a pass that
   * never happened.
   *
   * Typed over the WHOLE `Threat` vocabulary rather than narrowed to `HIGH`, so the follow-up that
   * lets the coordinator report every finding (`dimensions/coordinator.ts`, where `classifyThreats`
   * is consulted) fills this same field with every level it carries and NO shape changes here.
   * Until it lands, a per-run total of EVERY finding is a separate question answered by
   * `POST /api/lint`; this record does not pretend to have it.
   *
   * See the type's documentation for which findings a refusal's causes are.
   */
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /** How many findings the refusal names in total; the sum of {@link JobLintState.findingsByThreat}. */
  readonly findingCount: number;
  /**
   * Whether lint refused this run.
   *
   * Always `true` where this record is present, because only a refusal carries it. It is stated
   * rather than left to be derived from `verdict` because the question "did lint block this" is
   * the one a client renders first, and the status union it would otherwise read does not answer
   * it: `ingest.status: failed` is also what an unreadable source settles.
   */
  readonly blocked: boolean;
}

/** A complete job, as the wire sees it. Immutable: every transition replaces it. */
export interface IngestJob {
  /** Job identity, of the form `ing_<ULID>`. */
  readonly id: string;
  /** Source identity the job was created for. */
  readonly source: string;
  /** ISO-8601 creation timestamp. */
  readonly createdAt: string;
  /** ISO-8601 timestamp of the last transition. */
  readonly updatedAt: string;
  readonly ingest: IngestDimensionState;
  readonly compile: CompileDimensionState;
  /**
   * The lint phase, carried ONLY when a verdict refused this run.
   *
   * Absent on every other run — including a successful one — for the reason {@link JobLintState}
   * documents at length: with no production classifier at the chokepoint, a `proceed` verdict is
   * not distinguishable from a lint run that never happened, so this field exists only where lint
   * has spoken.
   *
   * OPTIONAL because the store persists the record whole as `payload jsonb` (`job-store.ts`), so
   * every row written before the field existed lacks the key and must read back as it always did.
   */
  readonly lint?: JobLintState;
  /**
   * What EACH dimension did on this run: ran and succeeded, was skipped and why, or failed.
   *
   * The report the operator's complaint was missing. `ingest` and `compile` are the ingest
   * and compile HALVES, not the `wiki` and `kg` DIMENSIONS -- `compile: succeeded` says a
   * compile ran, never that the graph was part of it -- so the per-dimension answer needs
   * its own field rather than being inferred from the halves.
   *
   * One entry per known dimension on every settling path, in canonical order: a missing
   * entry is indistinguishable from a dimension that was not run, which is the silence this
   * field removes. Written by the job runner from the report the ingest service builds.
   *
   * OPTIONAL because the store persists this record whole as `payload jsonb`
   * (`job-store.ts`), so every row written before the field existed lacks the key and must
   * read back as it always did. It is also absent on a run that performed no dimension work
   * at all -- the file-authority mode -- where inventing a reason per dimension would be a
   * claim nothing measured.
   */
  readonly dimensions?: readonly DimensionOutcome[];
  /**
   * Why this job is in the state it is in, as a status READ could tell.
   *
   * Attached by the read (`status.ts`) and NEVER written by the mirror, which stores the
   * live registry's own snapshot: a derived observation must not be persisted, or the
   * next read would quote this read's guess as if the pipeline had reported it. Optional,
   * so a row stored without it — every row written before this field existed — reads back
   * as it always did and the store's shape guard is unaffected.
   */
  readonly statusReason?: JobStatusReason;
  /**
   * The instant this row last moved, when it is non-terminal and silent past the bound.
   *
   * A DERIVED fact, kept in its own field rather than folded into {@link statusReason}: a
   * row can be both failed and silent (reproduction pair 3 was exactly that), and an
   * operator needs "it failed" from "and nothing has touched it since" as two facts. Like
   * `statusReason`, it is attached by a status read and never written by the mirror, and
   * it is optional so a row stored without it reads back unchanged.
   */
  readonly stalledSince?: string;
  /**
   * The instant a reap concluded this job was abandoned, ISO-8601.
   *
   * The machine-readable provenance of the sentence in `ingest.error`/`compile.error`, and the
   * reason it exists at all: a reap INFERS that the owning process stopped — nobody observed a
   * failure — so a read must be able to report that conclusion as derived instead of quoting it
   * as something a pipeline reported. The answer is therefore taken from THIS field and never
   * from the text: a read that classified by matching the sentence would be one wording change
   * away from calling an inference an observation.
   *
   * Written by `reaper.ts` and by nothing else, beside the terminal snapshot it settles. Absent
   * everywhere else: the mirror stores the live registry's own snapshot, a normally failed row
   * carries no marker and keeps reporting `kind: "observed"`, and an optional field means every
   * row stored before it existed reads back unchanged.
   */
  readonly abandonedAt?: string;
}

/**
 * The explanation a status read attaches: the text, and where the claim comes from.
 *
 * `kind` is the part an operator must not have to guess at. An `observed` reason quotes
 * something a pipeline actually recorded (a failure's error, a `busy` settle); a
 * `derived` one is this read's inference from an old timestamp. They read the same in a
 * UI only if the difference is thrown away, and "the process stopped" is a very
 * different instruction from "the upload failed".
 */
export interface JobStatusReason {
  /** Human-facing explanation of the current state. */
  readonly reason: string;
  /** Whether a pipeline reported this, or a read inferred it. */
  readonly kind: "observed" | "derived";
}

/**
 * 202 answer to an async ingest request.
 *
 * Carries the two dimensions at creation time so a client never has to make a
 * second request just to learn the job's identity and starting point.
 */
export interface IngestJobAccepted {
  readonly jobId: string;
  readonly status: IngestStatus;
  readonly stage: IngestStage | "queued";
  readonly ingest: IngestDimensionState;
  readonly compile: CompileDimensionState;
}

/** Advance the ingest dimension to a new stage. */
export interface IngestStageReporter {
  /** Record that the ingest pipeline entered `stage`. */
  stage(stage: IngestStage): void;
}

/**
 * Advance the compile dimension and publish its progress.
 *
 * `progress` is optional on {@link CompileProgressReporter.progress} callers and
 * always explicit here: a stage with no denominator reports `null` rather than
 * omitting the call, so "unknown" is a statement the pipeline makes on purpose.
 */
export interface CompileProgressReporter {
  /** Record that the compile pipeline entered `stage`. */
  stage(stage: CompileStage): void;
  /** Publish real `completed`/`total` counts for the current stage. */
  progress(progress: JobProgress | null): void;
  /**
   * Publish cardinalities the stage ratio cannot carry; see {@link CompileDetail}.
   *
   * `null` REMOVES the field rather than emptying it, so a cleared detail is
   * genuinely absent and a consumer can never mistake it for "zero chunks".
   */
  detail(detail: CompileDetail | null): void;
}

/**
 * Observe the coordinator's transaction attempts.
 *
 * Split from {@link IngestStageReporter} because attempts belong to ONE stage
 * (`committing`) and arrive in pairs, while stages advance one at a time.
 */
export interface AttemptReporter {
  /** Called immediately before attempt `attempt` opens its transaction. */
  attemptStarted(attempt: number, at: string): void;
  /**
   * Called once attempt `attempt` settles.
   *
   * @param errorMessage - The thrown message, or `undefined` when it succeeded.
   */
  attemptSettled(attempt: number, at: string, errorMessage?: string): void;
}

/**
 * Everything an ingest run may report, as one optional bundle.
 *
 * Optional as a whole rather than three separately-optional fields: a call site
 * either observes the run or does not, and three independent optionals would let
 * a caller pass attempts without stages and produce a job stuck at `queued` while
 * its transaction ran.
 */
export interface IngestJobObserver {
  readonly ingest: IngestStageReporter;
  readonly compile: CompileProgressReporter;
  readonly attempts: AttemptReporter;
}

/** Ingest dimension state for a job that has been created but not started. */
export function queuedIngestState(): IngestDimensionState {
  return { status: "queued", attempts: [] };
}

/** Compile dimension state for a job whose compile has not been decided yet. */
export function queuedCompileState(): CompileDimensionState {
  return { status: "queued", progress: null };
}
