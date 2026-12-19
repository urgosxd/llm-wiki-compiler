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
import type {
  DimensionNotMeasured,
  DimensionOutcome,
  DimensionSkipReason,
} from "../../../dimensions/outcome.js";

/**
 * The closed domain of dimension names, quoted from the port so a bucket key cannot be minted here.
 * Type-only, like the imports above: this wire module names no dimension at runtime.
 */
import type { DimensionName } from "../../../dimensions/types.js";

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
 * Ordered steps of the COMPILER's own compile — the half-level `compile.stage`.
 *
 * Every value here is an existing `timeStage(...)` stage string in
 * `src/compiler/index.ts` (kebab-cased to snake_case for the wire). Naming them
 * from the pipeline rather than inventing a friendlier vocabulary is what keeps
 * the reported stage honest: a stage that is not measured cannot be reported.
 *
 * This union is the WIKI's compile vocabulary and stays closed: the KG has its own
 * steps and they are quoted in {@link KgCompileStage}, which the per-dimension entry
 * uses. Widening THIS union would have made the half's `compile.stage` claim a step the
 * compiler never takes, and it would have moved the published HTTP contract with it.
 */
export type CompileStage =
  | "detect_changes"
  | "extraction"
  | "page_generation"
  | "finalize"
  | "embeddings";

/**
 * The KG's own compile steps, quoted from the KG's audit vocabulary.
 *
 * These are the three section keys the KG's ingest writes its account under
 * (`packages/llmwiki-kg/ts/src/routes/ingest/audit.ts`: `EXTRACTION_AUDIT_KEY`,
 * `ONTOLOGY_AUDIT_KEY`, `CLASSIFICATION_AUDIT_KEY`), so a stage name here is a name the
 * KG already publishes about itself rather than a friendlier word invented at the wire.
 *
 * `extraction` is the same spelling the compiler's union uses, and that is not a collision:
 * the DIMENSION an entry belongs to is the key it sits under AND the entry's own
 * `dimension` member, so `compile.dimensions.kg.state.stage` can never be read as the
 * wiki's extraction (see {@link JobCompileDimension}).
 */
export type KgCompileStage = "extraction" | "ontology" | "classification";

/** One step name, whichever dimension's vocabulary it comes from. */
export type JobCompileStep = CompileStage | KgCompileStage;

/**
 * One dimension's compile state, with THAT dimension's step vocabulary.
 *
 * `Omit` over the half's shape rather than a re-declaration: every other member (`status`,
 * `startedAt`, `endedAt`, `progress`, `message`, `error`) means exactly what it means on the
 * half, and only the step domain widens. A second interface with the same members would be
 * the second place that answers one question.
 */
export type JobCompileStepState = Omit<CompileDimensionState, "stage"> & {
  /** The step THIS dimension's compile reached, in its own vocabulary. */
  readonly stage?: JobCompileStep;
};

/**
 * One dimension's OWN compile, as the job record carries it.
 *
 * ## Why this exists beside the half-level `compile`
 *
 * `IngestJob.compile` is the compile HALF: it says a compile ran, never which dimension ran it,
 * and on this route the half is the compiler's walk while the KG's compile is the graph write
 * inside the ingest transaction. Those are two different facts about two different dimensions, and
 * an operator who reads only the half cannot tell whether the graph exists at all — the exact
 * confusion this member removes (`S4`, and the settled-with-documents-and-no-graph scenario it
 * names).
 *
 * ## `dimension` is REQUIRED, and the key is not enough
 *
 * The entry is keyed by the dimension too, and that is deliberate redundancy on the one member a
 * reader may copy out of the map: a stage name lifted out of context (`"ontology"`) must still say
 * whose step it is, and a consumer that receives one entry must not have to receive its key with
 * it. Nothing here derives one from the other — both are written at the same site from one name.
 *
 * ## Absent means the dimension did NOT compile
 *
 * A dimension that never reached its compile (a skipped route, a failed run, a nested half that
 * answered `busy`) has NO entry: an entry with zero timings would claim a compile that never
 * started. Optional and keyed, like `byDimension`, for the same reason — an older record predates
 * the member.
 */
export interface JobCompileDimension {
  /** Which dimension this entry belongs to. */
  readonly dimension: DimensionName;
  /** That dimension's compile state, in its own step vocabulary. */
  readonly state: JobCompileStepState;
  /**
   * What that compile COUNTED, as numbers rather than as a sentence.
   *
   * `compile.message` keeps its prose (`Compiled wiki. kg: failed.`) and stays prose: a summary a
   * reader has to parse is data pretending not to be. The counts travel HERE, and they are the same
   * numbers the compile pipeline itself counted -- `compiled`/`skipped`/`deleted` as it counted them,
   * `concepts`/`pages`/`errors` as the lengths of the lists it returned.
   *
   * ABSENT, never zeroed, on a dimension that did not compile (a skipped route, a `busy` half, a run
   * whose compile never started): a zero count is a MEASUREMENT ("it compiled and changed nothing"),
   * and only a compile that ran may claim one. Zeros beside a compile that ran are therefore present
   * and are a measurement, which is the same rule {@link DimensionLintState.findingCount} follows.
   */
  readonly counts?: CompileCounts;
}

/**
 * The per-dimension compile numbers, in the shape `CompileResult` counts them.
 *
 * The three list members of that result are reduced to their lengths here and nowhere else, so a
 * reader never receives an array it did not ask for on a record that is persisted whole.
 */
export interface CompileCounts {
  /** Sources this dimension's compile compiled. */
  readonly compiled: number;
  /** Sources it skipped. */
  readonly skipped: number;
  /** Sources it deleted. */
  readonly deleted: number;
  /** Concept pages it wrote. */
  readonly concepts: number;
  /** Pages it generated. */
  readonly pages: number;
  /** Errors it collected, without failing the run. */
  readonly errors: number;
}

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
  /**
   * What EACH dimension's own compile did, keyed by that dimension's name.
   *
   * The half above is `compile`; these are the DIMENSIONS. The half says a compile ran, these say
   * which dimension compiled and when — and a dimension that did not compile has no entry at all
   * ({@link JobCompileDimension}). Absent on a record written before the member existed, which is
   * why it is optional even though this build always writes it on a run that compiled something.
   */
  readonly dimensions?: Readonly<Partial<Record<DimensionName, JobCompileDimension>>>;
}

/**
 * Record ONE dimension's compile as it happens, for the caller that renders the job.
 *
 * `started` and `settled` carry the instant from the site that measured it, exactly as
 * {@link AttemptRecord} does: the reader gets the site's own clock read, never a second one taken
 * on the way out. `stage` carries no instant because a step is a position, not a measurement — the
 * span the record owes is `startedAt`..`endedAt`.
 */
export interface DimensionCompileReporter {
  /** Record that this dimension's own compile began, at the step it begins in. */
  started(dimension: DimensionName, stage: JobCompileStep | undefined, at: string): void;
  /** Advance this dimension's compile to the step it just entered. */
  stage(dimension: DimensionName, stage: JobCompileStep): void;
  /** Record that this dimension's compile settled, how, and what it counted. */
  settled(dimension: DimensionName, status: JobCompileStatus, at: string, counts?: CompileCounts): void;
}

/** How a DIMENSION's own compile settled. Never a verdict: nothing here judges anything. */
export type JobCompileStatus = "succeeded" | "failed" | "busy";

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
 * One dimension's own contribution to the lint phase, as the job record carries it.
 *
 * It exists because the aggregate below answers "how much lint found, and did it refuse the run"
 * and cannot answer "which dimension found it". The counts are this dimension's ALONE, read off the
 * stamp its own run put on each finding before the fold.
 */
export interface DimensionLintState {
  readonly findingCount: number;
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /**
   * How many of this dimension's findings carried NO `threat` at all.
   *
   * `0` IS a measurement here — every finding this dimension produced declared a tier — unlike an
   * absent key in {@link DimensionLintState.findingsByThreat}, which means that level was not
   * observed. A threat-less finding is not "informational": it is a finding whose producer assigned
   * no tier, and this is the member that says so.
   *
   * ## The reconciliation this member exists to close
   *
   * Per dimension: `Σ findingsByThreat.values + untieredCount === findingCount`.
   * `findingsByThreat` counts ONLY the findings that CARRY a `threat` (`findingsByThreatOf`, in
   * `lint-findings.ts`), so without this member a threat-less finding would be counted nowhere and
   * the total beside it would be unaccounted for. Both numbers come out of ONE pass over the same
   * list as `findingCount`, which is what makes the equality structural instead of a promise.
   *
   * ## Required on new records, and what an OLD record holds instead
   *
   * `wiki.ingest_job.payload` is never deleted (`reaper.ts`: "It SETTLES. It never deletes.") and
   * reads are typed access with no runtime schema. So a record written before this member existed
   * carries NO `untieredCount` at all while this type declares it present: the declaration describes
   * records written from now on, and a reader of an older row must treat the member as UNKNOWN —
   * never as `0`. The old row's fabricated `LOW` counts are on `findingsByThreat` and stay there
   * forever: there is no migration, and the meaning of these counts changes only for records written
   * from now on. A reader comparing an old job with a new one therefore sees `{ LOW: n }` where the
   * new one shows `untieredCount: n` — that difference is this fix, not a regression.
   */
  readonly untieredCount: number;
  /**
   * Whether the counts above are a complete measurement, and why not when they are not.
   *
   * ## The marker lives HERE, beside the counts it qualifies
   *
   * `findingCount` and `findingsByThreat` are the numbers a client draws, so the fact that qualifies
   * them belongs on the same object. A panel reads `byDimension[d].findingCount`; a status that lived
   * elsewhere in the record would be read by nobody drawing that number, and a floor could be drawn as
   * if it were exact. {@link DimensionFindingsPage}'s `findings`/`omittedCount` are derived from the
   * SAME stamped set as `findingCount`, so the page's completeness IS this state's completeness, and
   * one member states it for both.
   *
   * ## The dimension RAN and its linter did not complete, so this is not `skippedReason`
   *
   * `skippedReason` means the dimension did not run ({@link DimensionSkipReason}: `not-in-route`,
   * `disabled`, `declined`, `not-attempted`). A `not-measured` state is the opposite situation: the
   * dimension committed, its findings are counted here, and the corpus lint that would have completed
   * the picture either threw or outlived its budget. Folding that into the skip union would say the
   * dimension never ran, which is false, and it would re-use a union whose every member already has a
   * meaning that would then be wrong.
   *
   * ## A dimension that did not run says `not-run`, and `skippedReason` is the ONE reason
   *
   * A dimension that did not run still gets a state from this build, and its `skippedReason` says
   * why. The status beside it is `not-run` and can never be `complete`: `complete` is reserved for a
   * run that HAPPENED, so a skipped dimension cannot be rendered as "measured, 0 findings" — the
   * exact inversion this arm removes. The `not-run` arm carries NO reason and NO detail, because
   * `skippedReason` is already on this same object: one reason, one place, and duplicating it here
   * would be the second source of truth this shape exists to remove. The status only says *do not
   * read the counts beside it as a measurement*.
   *
   * ## `detail` is bounded, is never a stack trace, and is REQUIRED on its arm
   *
   * It is the caught message or the exhausted budget, reduced to one bounded line: this record
   * travels in a job payload with no size bound, and a stack is the part of an error nobody acts on
   * from there. It is required, not optional: a `not-measured` state without a detail would be an
   * empty page without a stated reason, which the requirement forbids.
   *
   * ## On a `not-measured` state the counts above are a FLOOR, not a corpus measurement
   *
   * They carry only the findings that were actually produced -- the document-scoped classifier
   * findings committed with the write -- so a lower count is NOT an absence of findings, and the
   * corpus was not searched for more. The client must therefore render those counts as NOT MEASURED
   * rather than as a clean or complete result; reading them as a measurement is the exact misreading
   * this member exists to make impossible.
   *
   * ## Absence is its own state: UNKNOWN, never complete and never clean
   *
   * An absent `measurement` is THE SAME KIND OF STATEMENT AS AN ABSENT `byDimension` -- this record
   * PREDATES THE FIELD, not this page is clean. It is a fact about the record's AGE and never about
   * the dimension the member would have qualified. So this member has FOUR states, and a renderer
   * must not spell them alike:
   *
   *   - ABSENT: the build that wrote the record predates the member, so nothing on it answers this
   *     question. It is UNKNOWN. Rendering it as `{ status: "complete" }`, or as a count worth
   *     trusting, claims a measurement nobody made. Absence never means "did not run": that is
   *     spelled below, precisely because a reader cannot decide it from a missing member.
   *   - `{ status: "not-run" }`: the dimension did not run, and `skippedReason` on this same state
   *     says why. The counts beside it are zeros nothing looked for.
   *   - `{ status: "complete" }`: the dimension RAN and its lint finished, so the counts beside it
   *     are a full measurement. This arm is reachable only from a run that happened.
   *   - `{ status: "not-measured", reason, detail }`: the dimension ran and its corpus measurement
   *     did not complete, so the counts beside it are a FLOOR.
   *
   * ## Optional because OLD records are durable, never because a new one may omit it
   *
   * `wiki.ingest_job.payload` is persisted and never deleted (`reaper.ts`: "It SETTLES. It never
   * deletes."), so a record written before this member existed is read forever. A REQUIRED member
   * would make this type lie about those records or make reading one produce an invalid value, and
   * both are worse than the failure a required member was guarding against. Optional is the price of
   * that durability, not a licence for a producer: every state THIS build writes carries it.
   *
   * The danger a required member guarded against has not gone away -- an OPTIONAL member is what a
   * client that ignores unknown members drops, and a dropped status reads as a measured count -- and
   * the four-state shape is what makes that danger SURVIVABLE across old records: a consumer that
   * ignores the member sees no `complete` claim where none was made, and the count beside it is
   * already documented as a floor rather than a corpus total. What no shape can do is decide for a
   * reader who chooses not to look, which is why ABSENT is spelled UNKNOWN here, in those words.
   *
   * ## Closed by `status`, so a state cannot be misread once one is present
   *
   * `{ status: "complete" }` is the only spelling of "this dimension measured", and it is reachable
   * only from a run that happened — a skipped dimension is `not-run`, so the counting arm cannot be
   * reached by omission. The `status` discriminant is also the only way to reach a reason: a reader
   * that handles `complete` cannot read one off that member, and one that handles `not-measured`
   * must carry the reason instead of inventing a clean count.
   */
  readonly measurement?: DimensionMeasurement;
  /**
   * `false` here does NOT mean this dimension passed the gate — it means it does
   * not participate in the gate at all. BLOCKING_DIMENSIONS is ["kg"], so a wiki
   * HIGH cannot refuse a run. Never render `false` as a pass: "found nothing
   * grave" and "would not block even if it did" are different claims.
   */
  readonly blocked: boolean;
  readonly skippedReason?: DimensionSkipReason;
  /**
   * The semantic contradictions this dimension's own assessment judged, beside the counts and never
   * inside them.
   *
   * ## Why this is a SEPARATE member and not a bucket of `findingsByThreat`
   *
   * A deterministic finding and a judged contradiction are DISJOINT sets: the first comes from
   * `lintKgStack` over the stored graph, the second from the semantic engine over the change set the
   * compile committed, and the engine persists its own rows to `kg_contradiction_findings` instead of
   * composing them into the lint report (`stored-contradictions.ts`). Counting one in the other would
   * move `findingCount` and the equality `Σ findingsByThreat + untieredCount === findingCount` that
   * number owes, so the contradictions travel HERE — measured, visible, and outside the invariant.
   *
   * ## What absence means: UNKNOWN, never zero and never clear
   *
   * `wiki.ingest_job.payload` is never deleted, so a record written before this member existed is
   * read forever. An ABSENT `contradictions` therefore means ONE of two things and a reader must not
   * tell them apart by guessing: the record PREDATES the field, or no assessment ran on this run (an
   * engine the deployment never configured). Both are UNKNOWN. The spelling of "assessed and
   * consistent" is a PRESENT member with `status: "evaluated"` and empty `questions` and
   * `reported`, which is a measurement nobody can mistake for silence.
   */
  readonly contradictions?: JobContradictionState;
}

/**
 * One semantic contradiction, as a job's panel lists it.
 *
 * Trimmed to what a list renders, exactly as {@link JobLintFinding} is, and with the same substrate
 * rule: `subject` is the identity the KG states for the pair (its order-independent candidate key) and
 * `message` is the judged sentence, which quotes BOTH stored assertions verbatim. Nothing here parses
 * that sentence apart: the two assertions reach a reader inside it, in the engine's own words.
 *
 * ## `findingId` is COPIED, so one finding has one identity on every surface
 *
 * It is declared here because every producer of this shape carries one: the judgements this record
 * lists are `AfterCommitContradictionFinding`s, and that port member carries the id already
 * (`dimensions/types.ts`). The id is minted ONCE upstream, by `stampFindingIds`
 * (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts`), so this record projects a value rather
 * than deriving one — a second derivation would be a second identity for one finding.
 *
 * Without it a reader holding {@link JobContradictionQuestion} beside this list could only tell that
 * the two entries are the SAME finding by matching `rule`+`subject`+`message`, which is a heuristic,
 * and a heuristic merge hides one finding behind another. Copying the id is what makes the pairing a
 * lookup instead of a guess.
 */
export interface JobContradictionFinding {
  /**
   * The stable `kgf:` id of the stored finding: the SAME string the judgement was minted with, and
   * the same one a question about this finding carries.
   *
   * ## Emitted UNCONDITIONALLY, declared OPTIONAL, and what absence means
   *
   * Every producer of this shape holds the id, and every record written from now on carries it —
   * the copy is unconditional. The member is declared optional for ONE reason: `wiki.ingest_job`
   * rows written before that copy existed are still read forever (`reaper.ts`: "It SETTLES. It never
   * deletes."), reads are typed access with no runtime schema, and a REQUIRED member those rows lack
   * is a type that lies to its reader.
   *
   * Absence therefore does NOT mean "this finding has no identity". It means **the record was written
   * before the cutover**, and the reader's obligation follows from that: an id-less listed entry is a
   * row from before this field existed, so a reader must treat its identity as UNKNOWN — never as
   * "no id", never as an empty string, and never as licence to pair the two surfaces by their
   * content instead. There is no migration and none is planned: old rows keep what they were written
   * with, and this difference between an old job and a new one is the fix, not a regression.
   *
   * The same reasoning is why {@link DimensionLintState.untieredCount} is required on new records
   * while its own historical arm is documented rather than typed away: optionality here is a
   * statement about HISTORY, never a licence for this producer to omit the member.
   */
  readonly findingId?: string;
  /** The rule that raised it: `kg.semantic-contradiction` or one of the node rules. */
  readonly rule: string;
  /** The identity a reader recognizes: the subject both assertions share. */
  readonly subject: string;
  /** The judged sentence, quoting both stored assertions. */
  readonly message: string;
  /** The blocking class the judgement declared. This engine answers `HIGH` or `MEDIUM`. */
  readonly threat: Threat;
}

/**
 * One question a grave judgement asks, and the handles that answer it.
 *
 * ## One entry per HIGH, and the list is UNCAPPED on purpose
 *
 * Every `HIGH` travels. Capping this list would produce a question that is never asked: a panel would
 * show the first two hundred, a human would answer those, and the two-hundred-and-first would block
 * forever with nobody told it exists. {@link JobContradictionState.reported} carries the cap instead,
 * because a `MEDIUM` is reported and never asked.
 *
 * ## Two handles, both existing, neither invented here
 *
 * `findingId` is the `kgf:` id `resolve_contradiction` takes, and it is present on every question.
 * `token` is the `res_` block handle a grave judgement is held by, present while the block is OPEN —
 * the store collects it from the write that created the finding (`persistContradictionFindings`), so
 * it is never a second read of the same question. A `HIGH` whose block a human already answered has
 * NO token and stays listed: it is still a stored finding, and it is still answerable by id.
 */
export interface JobContradictionQuestion extends JobContradictionFinding {
  /** The stable `kgf:` id of the stored finding: the handle `resolve_contradiction` names. */
  readonly findingId: string;
  /** The `res_` block token while the block is open; absent once a human answered it. */
  readonly token?: string;
  /**
   * The tier the judgement DECLARED, copied rather than narrowed.
   *
   * It used to be `Extract<Threat, "HIGH">`, because a question was only ever asked about a grave
   * judgement. That reading is WITHDRAWN ("todo viaja al job", 2026-12-01): every judged
   * contradiction is asked about, and this member is what says at which tier. It stays the CLOSED
   * `Threat` union — no new token is admitted, and the reader's closed order is unchanged — and it
   * is still copied from the judgement rather than spelled here, so this package declares no tier of
   * its own.
   */
  readonly threat: Threat;
}

/**
 * The two lists a contradictions member carries, whatever the engine managed to do.
 *
 * Present on EVERY arm — empty on a failed one — so a panel that renders the lists needs no branch: it
 * is `status` that says whether an empty list is a verified clear or a graph nobody looked at.
 */
interface JobContradictionLists {
  /**
   * One entry per JUDGED contradiction the assessment kept, at its declared tier.
   *
   * Every HIGH travels — the grave tier is rare and a HIGH nobody is asked about blocks a run — while
   * the frequent tier is bounded by `MAX_FINDINGS_PER_DIMENSION` so a large ingest cannot post a
   * thousand questions. What the bound withholds is counted in {@link omittedQuestions}.
   */
  readonly questions: readonly JobContradictionQuestion[];
  /** The non-grave contradictions, ordered and capped like a findings page. */
  readonly reported: readonly JobContradictionFinding[];
  /** How many the cap dropped from `reported`; `0` when it dropped none. */
  readonly omittedCount: number;
  /**
   * How many MEDIUM judgements `questions` dropped at its cap — a SECOND count, never folded.
   *
   * The two counts measure different lists, and one shared number would make "what was left out of
   * the payload" ambiguous at exactly the moment a reader needs it. `HIGH sin cap, MEDIUM con cap`
   * is the decision this member makes measurable: the grave tier always travels, the frequent tier
   * is bounded and its withheld rows are counted here, so nothing disappears without a total.
   */
  readonly omittedQuestions: number;
}

/**
 * One dimension's semantic contradictions, as the job record carries them, and WHETHER they were
 * judged at all.
 *
 * ## `questions` is uncapped and `reported` is capped, and the asymmetry is the specification
 *
 * The two lists answer two different questions about the same assessment, and only one of them is a
 * decision owed by a human. A `HIGH` is asked about one at a time, so its list is bounded by the
 * assessment itself and never by this record — see {@link JobContradictionQuestion}. A `MEDIUM` is
 * reported and never blocks, so it takes the same bound the deterministic page takes
 * ({@link DimensionFindingsPage}: 1000, the only size bound `wiki.ingest_job.payload` has) with the
 * same `omittedCount` beside it.
 *
 * ## `omittedCount` is a measurement, and it counts `reported` only
 *
 * `0` means the cap dropped nothing from the reported list. It never counts a question, because no
 * question is ever dropped.
 *
 * ## Three arms, and the third one is AGE, not a state this build writes
 *
 * `evaluated` means the engine RAN: empty lists there are a verified clear, and that is the sentence
 * a panel renders for them. `failed` means no judgement exists and `reason` names the cause class
 * (`credentials`, `timeout`, `provider-error`, `budget-exhausted`, `assessment-failed`) in one
 * bounded line — never a stack, never vendor text, because this record is rendered and kept forever.
 * The third arm is the durability fact: a member written BEFORE `status` existed carries the lists
 * and NO status, and it reads **UNKNOWN** — never `evaluated`, never clear. The guarantee "this job
 * says whether the algorithm ran" applies to records written from that commit on; what an older
 * record owes a reader is this silence, spelled as absence so nobody has to guess what it meant.
 */
export type JobContradictionState =
  | (JobContradictionLists & {
      /** The engine ran to a result. Empty lists here mean VERIFIED clear, never "not looked at". */
      readonly status: "evaluated";
      readonly reason?: never;
    })
  | (JobContradictionLists & {
      /** No judgement exists: the engine could not run, or could not complete. */
      readonly status: "failed";
      /** One bounded line naming the cause class. Required when `status` is `failed`. */
      readonly reason: string;
    })
  | (JobContradictionLists & {
      /** ABSENT on a record written before this member carried a status: UNKNOWN, never clear. */
      readonly status?: undefined;
      readonly reason?: never;
    });

/**
 * One finding, in the shape a LIST needs: what it is, how grave, where, and the sentence.
 *
 * ## Why this is narrower than either dimension's own finding type
 *
 * A job is a wire record with no size bound (see {@link DimensionFindingsPage}), so the shape here is
 * trimmed to what a panel renders and nothing else. Dropped on purpose, and they stay dropped:
 * `engine`, `assumption`, `confidence`, `classification`, `severityBand`, `explanation`, `id` and
 * `tier`. A list needs none of them. `engine`/`assumption`/`tier` answer how far to trust a finding
 * and that question was already answered by whoever produced it; `confidence`, `classification` and
 * `severityBand` are a judgement's own inputs, useful to the analyst and never to a list; `id` is
 * the handle a RESOLUTION surface names one finding by, and resolution does not exist on this
 * record; `explanation` is a paragraph, and a page of two hundred paragraphs is a different
 * artefact from a page of two hundred findings.
 *
 * ## One substrate, and the graph's arrives PACKED
 *
 * A `JobLintFinding` carries exactly ONE substrate: `file`, with an optional `line`. A wiki finding
 * names the page it judged, so that is its identity outright. A graph finding judges a row, and a row
 * has no file — so its substrate reaches this record packed INTO `file` as `class:subject`, because
 * that is what the port produces today (`packages/wiki/src/dimensions/kg/index.ts`, `portFindings`).
 * Consumers therefore read one string and, for a graph finding, cannot tell a table from a path
 * without parsing it.
 *
 * `subject` and `class` as separate members are DELIBERATELY NOT declared here: nothing populates
 * them across this port, and an unpopulated field is a promise the wire does not keep. Separating
 * them is a named follow-up that would change what `file` contains for KG findings — other readers
 * may parse it, so it is a decision with its own blast radius and not a rename
 * (`odd/tasks/job-lint-findings-detail.md`, FU1). Absent means the finding states no substrate at
 * all, never "empty": no key is written with an `undefined` value.
 *
 * ## `threat` is COPIED, and is ABSENT when the finding declared none
 *
 * Materialized from `threatOf` (`@repo/foundation`), which is the bare declared read: a finding
 * whose producer assigned no tier arrives here with NO `threat` key — never filled in with a
 * default, and never written as `threat: undefined`. An absent key means *no tier was assigned*,
 * which is a statement this record can make and a fabricated `LOW` is not; the ones that carry no
 * key are counted in {@link DimensionLintState.untieredCount}.
 */
export interface JobLintFinding {
  /** The rule's stable id, e.g. `A6` or `kg.type-undeclared`. */
  readonly rule: string;
  /** How loud the finding is. Not how grave: see {@link JobLintFinding.threat}. */
  readonly severity: "error" | "warning" | "info";
  /**
   * How much it threatens the ingest, when the producer DECLARED a tier — ABSENT when it declared
   * none. Absent means *no tier was assigned*, never `LOW`; see the interface docs.
   *
   * A reader must therefore branch on PRESENCE. A threat-less finding is outside the verdict path
   * rather than merely quiet: `HIGH` is the only tier a `review` verdict is formed from, and
   * `threatOf(finding) === "HIGH"` is false for an absent value exactly as it was for the fabricated
   * `LOW` this record used to carry, so the verdict a run settles with did not move with this change.
   */
  readonly threat?: Threat;
  /** What the rule found, in its own sentence. */
  readonly message: string;
  /** The page this finding judged — the wiki substrate, and the graph's packed `class:subject`. */
  readonly file?: string;
  /** The line within {@link JobLintFinding.file}, when the rule stated one. */
  readonly line?: number;
  /**
   * The stable `kgf:` id of the finding, WHEN the surface that produced it had one.
   *
   * OPTIONAL, ADDITIVE, and deliberately UNPOPULATED: no producer writes it today, so adding it
   * costs this record exactly nothing at runtime. It is declared so a producer that DOES hold an id
   * can carry it without a second widening of this shape.
   *
   * ## Why absence is the honest answer here, and not a value to fill in
   *
   * A page row and a contradiction are different populations: a row is a deterministic
   * `severity`/`file`/`line` violation of a DOCUMENT's shape, while a contradiction is a judged
   * disagreement about an ENTITY, and the two are measured apart on purpose (see
   * {@link JobContradictionState}).
   *
   * Two ids exist upstream of these rows and NEITHER reaches them. The `kgf:` id a KG finding is
   * stamped with (`stampFindingIds`) is dropped at the port: `portFindings`
   * (`dimensions/kg/index.ts`) copies rule, severity, file, message and threat into a `LintResult`
   * and leaves the id behind. The wiki linter does mint ids of its own for its report
   * (`linter/finding-id.ts`, `IdentifiedLintResult`, `wf:`-prefixed), but no job page row is built
   * from a stamped result: `findingsPageOf` trims a `LintResult`, and `LintResult` declares no id
   * member at all. So a row arrives here carrying no identity, and filing one in would be this
   * record claiming an id no producer minted for it; a placeholder is worse, because it would make
   * every page finding look like the same finding. Absent means *no id was carried*, never "empty",
   * and no writer sets it today.
   */
  readonly findingId?: string;
}

/**
 * One dimension's findings, as the job carries them: ALREADY ordered and ALREADY capped.
 *
 * ## Why the cap exists at all
 *
 * `wiki.ingest_job.payload` has no size bound — no TTL, no row cap, no byte cap (`job-store.ts`,
 * `reaper.ts`) — so this cap is the ONLY bound on what a single job can add to that table. It is
 * 200 rather than 50 because the real job that motivated the field carries 118 findings, and a
 * bound the observed case cannot fit under would clip the very panel this record exists for.
 *
 * ## Why `truncated` and `omittedCount` are two members and not one
 *
 * `truncated` alone says something was dropped, which is not enough to render anything honest;
 * `omittedCount` alone makes a reader compare against a count that lives in another field. Together
 * they let a client write "showing the kept count of N" without recomputing `N`, and the pair is
 * asserted against `byDimension[d].findingCount` in the tests and in any client that reads this page.
 *
 * ## `omittedCount: 0` when nothing was dropped
 *
 * `0` here IS a measurement — nothing was left out — unlike an absent count elsewhere on this
 * record, which means nobody measured. It is required and always present for that reason.
 *
 * ## Completeness is declared BESIDE the count, never on this page
 *
 * There is no measurement status here, and its absence is a decision rather than an omission.
 * `findings` and `omittedCount` are derived from the SAME stamped set as
 * {@link DimensionLintState.findingCount}, so this page's completeness IS that state's
 * completeness: a page that lists every finding its dimension produced is complete exactly when the
 * count beside it is, and nothing about the cap or the ordering can make one whole and the other
 * partial.
 *
 * So the status lives ONCE, on `byDimension[d]` ({@link DimensionLintState.measurement}), beside the
 * number it qualifies. A second member here would be two sources of truth that can disagree about
 * ONE measurement, and therefore a wire contract two places would have to reconcile — with the
 * "disagree" case answering nothing a client could act on.
 *
 * The cost is stated rather than hidden: **a page read in isolation carries no completeness claim**,
 * and a client holding only a page must read the state it belongs to. The page is reachable only
 * THROUGH `findingsByDimension`, which sits on the same record as `byDimension`, so that read is
 * always available. The benefit is the property this record exists for: whoever draws the count —
 * which is what a panel does — cannot miss the status, because the status is in the same object.
 */
export interface DimensionFindingsPage {
  /** The findings, ordered by threat descending, then rule, then `file`. Capped. */
  readonly findings: readonly JobLintFinding[];
  /** Whether the cap dropped anything from the END of the ordered list. */
  readonly truncated: boolean;
  /** How many of the dimension's findings the cap dropped; `0` when it dropped none. */
  readonly omittedCount: number;
}

/**
 * Whether one dimension's counts are a complete measurement, why they are a floor, or why nothing was
 * measured at all.
 *
 * Closed by `status`, so a reader that handles `complete` cannot accidentally read a reason off it and
 * one that handles `not-measured` must carry the reason instead of inventing a clean count. The
 * `not-measured` arm is {@link DimensionNotMeasured} intersected with the discriminant, so the wire
 * vocabulary for WHY a measurement is missing has exactly one home (`dimensions/outcome.ts`), and its
 * `detail` stays REQUIRED.
 *
 * ## `not-run` carries no reason and no detail, on purpose
 *
 * `skippedReason` is already a member of the state that carries this union
 * ({@link DimensionLintState}), so a reason here would be the second place that answers one question
 * — the defect this whole shape exists to remove. The arm states one thing only: this dimension did
 * not run, so do not read the counts beside it as a measurement. WHY it did not run is on
 * `skippedReason`, and the status outranks it in one direction only: when a dimension did not run,
 * `not-run` wins over any not-measured report, because a dimension that ran nothing measured nothing.
 */
export type DimensionMeasurement =
  | { readonly status: "complete" }
  | ({ readonly status: "not-measured" } & DimensionNotMeasured)
  | { readonly status: "not-run" };

/**
 * Why a dimension's lint never ran.
 *
 * `compile-failed` — that dimension's own compile failed, so judging its output would judge a graph
 * or a corpus that does not exist. `dimension-skipped` — the dimension did not run at all (the route
 * excluded it, the switch disabled it, the run declined it), so there was nothing to lint. Two
 * reasons, never one, because they blame different things.
 */
export type JobLintSkipReason = "compile-failed" | "dimension-skipped";

/**
 * One dimension's lint STEP, as the run performs it.
 *
 * ## This is a step, not a result
 *
 * No counts, no findings, no verdict: `pendiente` and `running` carry none by construction, so the
 * provisional zero a panel draws from an empty list cannot be built out of this union. What the lint
 * FOUND lands at settle, on {@link JobLintState}'s counts, exactly as it does today.
 *
 * ## The three named facts, and the two that are results
 *
 * `pendiente` is "triggered, no result yet"; `running` is "the linter is executing"; `complete` is
 * "it ran to a result" — and the RESULT is read off the counts beside it, where `findingCount: 0`
 * under `complete` is the measurement "found nothing". `no-ejecutado` is the third fact: it never
 * ran, and `reason` says why. "Aún no llegó" is never `no-ejecutado`, and never a zero.
 */
export type JobLintStep =
  | { readonly status: "pendiente"; readonly startedAt: string }
  | { readonly status: "running"; readonly startedAt: string }
  | { readonly status: "complete"; readonly endedAt: string }
  | {
      readonly status: "no-ejecutado";
      readonly reason: JobLintSkipReason;
      readonly detail?: string;
    };

/**
 * The lint phase while its steps are still running: the step per dimension, and NO results.
 *
 * This is what a job carries DURING the run — `lint.steps[k]` says whether that dimension's lint is
 * pending, running, complete or never ran. It is a member of {@link IngestJob.lint} beside
 * {@link JobLintState}, and the two are distinguishable: a settled record has `verdict`, a running
 * one has only `steps`.
 */
export interface JobLintSteps {
  /**
   * The step each dimension's own lint has reached, keyed by that dimension's name.
   *
   * OPTIONAL on the type and ALWAYS written by the settle: a value assembled by a path that reports
   * findings without reporting steps (the refusal record, a record written before this member) must
   * be able to say nothing rather than invent a step nobody observed. Absence is therefore "this
   * value does not say", and every settled record this build writes says.
   */
  readonly steps?: Readonly<Partial<Record<DimensionName, JobLintStep>>>;
}

/**
 * Record ONE dimension's lint step as it happens, for the caller that renders the job.
 *
 * Written at two transitions per dimension: the trigger (that dimension's own compile ended) and the
 * arrival (its lint produced its result), plus the skip when it never ran. It carries no findings,
 * because findings are the settle's business: the lint is not live, its STEPS are.
 */
export interface DimensionLintReporter {
  /** That dimension's compile ended, so its lint is triggered and has nothing yet. */
  triggered(dimension: DimensionName, at: string): void;
  /** That dimension's linter is executing. */
  running(dimension: DimensionName, at: string): void;
  /** That dimension's lint produced its result. */
  arrived(dimension: DimensionName, at: string): void;
  /** That dimension's lint will never run, and why. */
  skipped(dimension: DimensionName, reason: JobLintSkipReason, at: string, detail?: string): void;
}

/**
 * The lint phase's own outcome, carried on a job whenever a classifier OBSERVED the run.
 *
 * ## What presence means now, and what absence still means
 *
 * The ONE place on the ingest path where a run's findings are classified is the coordinator's
 * chokepoint (`dimensions/coordinator.ts`, `findings = options.classifyThreats?.(input) ?? []`),
 * and the wiki ingest service supplies the wiki dimension's own classifier there by default. So a
 * run that SETTLES has an observation, and this record now carries it: `verdict: "proceed"` with
 * `blocked: false` for a run the gate let through, `verdict: "review"` with `blocked: true` for
 * the run it refused.
 *
 * The distinction the previous wording existed to protect survives the change instead of being
 * retired with it. "Lint ran and found nothing this gate blocks on" is NOT "lint did not run", and
 * a reader tells them apart by KEY PRESENCE on {@link IngestJob.lint} — never by `blocked` and
 * never by a zero count, because a zero is indistinguishable from an observed nothing:
 *
 *   - ABSENT: no classifier ran, so nobody looked. The shape that still omits the observation is a
 *     caller that comes to the coordinator without a classifier; no ingest ROUTE in this package
 *     takes it, because the service supplies the wiki classifier on both of its authorities.
 *     Nothing here can be claimed about a phase that did not execute.
 *   - PRESENT and empty — `{ verdict: "proceed", findingsByThreat: {}, findingCount: 0,
 *     untieredCount: 0, blocked: false }` — lint ran over this document and found nothing at this
 *     gate's level. The empty object IS the fact, and it is why the block is carried rather than
 *     omitted.
 *
 * The counts, the levels, and why `blocked` is stated rather than derived are documented on the
 * fields themselves.
 */
export interface JobLintState extends JobLintSteps {
  /**
   * What the gate decided about this run.
   *
   * The whole `LintDecision` union, `proceed` included, because a passing run carries its verdict
   * now: `proceed` is what every run that settles carries, `review` is what a refusal carries, and
   * `dismiss` is declared by the same union for the review store that does not exist yet, so a
   * client that branches on the vocabulary is right about each value it can receive.
   */
  readonly verdict: LintDecision;
  /**
   * How many findings the run observed per threat class — and only the levels it DID observe.
   *
   * An absent level means NOT OBSERVED, never "no finding of that class": a level the run did not
   * produce is left OUT rather than written as `0`. So `{}` is how a run that found nothing says
   * so, and `{ MEDIUM: 1 }` is how a run that found one medium finding says so. A level promised
   * at zero reads to a client as a positive claim — "no medium finding exists" — that the
   * observation behind this record never made.
   *
   * Counted over the findings that CARRY a `threat` and nothing else, through `threatOf`
   * (`@repo/foundation`), which answers the declared tier or `undefined`. A finding whose producer
   * assigned none contributes NO key here and is counted in
   * {@link JobLintState.untieredCount} instead — it never takes a default, because there is no
   * `severity -> threat` table any more and a fabricated `LOW` is not a tier this record may
   * publish. See that member for what an OLD record holds in its place.
   *
   * Typed over the WHOLE `Threat` vocabulary because the observed set is not narrowed to one level:
   * a semantic judgement may declare `MEDIUM` or `HIGH` (`packages/llmwiki-kg/ts/src/core/lint/
   * semantic-judgement.ts`), and only a `HIGH` can form a refusal.
   */
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /**
   * How many findings the run observed in total: `Σ findingsByThreat.values + untieredCount`.
   * `0` on a run that observed nothing, which is a measurement rather than an omission.
   *
   * The sum is stated in those terms rather than as "the sum of findingsByThreat" because a
   * threat-less finding is counted ONLY in {@link JobLintState.untieredCount}: the two members
   * together account for every finding, and that is the reconciliation a reader may rely on.
   */
  readonly findingCount: number;
  /**
   * How many of this run's findings carried NO `threat` at all.
   *
   * The aggregate counterpart of {@link DimensionLintState.untieredCount}, and required for the same
   * reason it is required there: this record publishes `findingCount` and `findingsByThreat`, so an
   * aggregate without it would report a total it cannot account for. `0` is a MEASUREMENT — every
   * finding the run observed declared a tier.
   *
   * ## Required on new records, and what an OLD record holds instead
   *
   * `wiki.ingest_job.payload` is never deleted and reads are typed access with no runtime schema, so
   * a record written before this member existed carries NO `untieredCount` at all while this type
   * declares it present. The declaration describes records written from now on; a reader of an
   * older row must treat the member as UNKNOWN, never as `0`.
   *
   * The fabricated counts those records DO carry stay on `findingsByThreat` forever: old records
   * carry the `LOW` no producer assigned, there is no migration, and the field's meaning changes
   * only for records written from now on. A reader comparing an old job with a new one will see
   * `{ LOW: n }` where the new one shows `untieredCount: n`. That difference is the correction, not
   * a regression, and no panel should read it as one.
   */
  readonly untieredCount: number;
  /**
   * Whether lint refused this run.
   *
   * `true` on the refusal and `false` on the pass, stated rather than left to be derived from
   * `verdict` because "did lint block this" is the question a client renders first, and the status
   * union it would otherwise read does not answer it: `ingest.status: failed` is also what an
   * unreadable source settles.
   */
  readonly blocked: boolean;
  /**
   * Each dimension's own contribution, keyed by the stamp its run put on its findings.
   *
   * Additive and OPTIONAL, and the key-presence rule is the same one {@link IngestJob.lint} follows:
   * an ABSENT `byDimension` means this build predates the field, never "no dimension reported".
   * Inside a present record, a dimension's OWN entry carries one of exactly two claims, and a
   * renderer must not spell them alike — that is the distinction this field exists for:
   *
   *   - `skippedReason` present: this dimension contributed nothing and the reason says why, in the
   *     operator's own terms. Every count in such an entry is `0` and `blocked` is `false`, because a
   *     dimension that produced nothing cannot have produced a finding — the precedence is the
   *     FINDINGS': a bucket that carries findings is counted under its dimension and never carries a
   *     reason, so a reason appears only beside zero counts. `declined` is the one member
   *     of that union whose wording says the dimension RAN and wrote nothing, which is why the reason
   *     travels instead of being derived from the counts.
   *   - `skippedReason` absent: the report says this dimension RAN, or the dimension CONTRIBUTED
   *     FINDINGS — the absence of a reason does NOT by itself mean "it ran". Where the report says it
   *     ran and nothing was found, `findingCount: 0` is a MEASUREMENT ("ran and found nothing") and
   *     not an omission; where it contributed findings, the counts state that whatever the report says
   *     about the dimension's own run. An entry with neither a reason nor counts behind it is a
   *     defect in the producer, not an empty state a client should render.
   *
   * Only `disabled`, `not-attempted` and `declined` can arrive in `skippedReason`. `not-in-route` is
   * NOT observable here: the async ingest's route is the constant `INGEST_DIMENSIONS`, which names
   * every known dimension, so this layer can only lose one to the switch or to a failure upstream of
   * the dispatch. `not-in-route` stays in the union because another caller composes a narrower route
   * (`compileReportOf` in `@repo/api`), NOT because it is reachable here — nobody should manufacture
   * it later to tidy a render.
   *
   * `Partial` is not decoration, and the file authority is why: a present-but-EMPTY record —
   * `byDimension: {}` — is what the ingest route that runs NO dimension carries, because no dimension
   * has a measurement there. An absent key therefore means NO MEASUREMENT of that dimension, never
   * "did not run": a route that knows a dimension did not run says so with `skippedReason` on a
   * PRESENT key, and collapsing the two would render "unknown" as a decision. A dimension absent
   * from a record that names some OTHER dimension is emitted by no producer today.
   */
  readonly byDimension?: Readonly<Partial<Record<DimensionName, DimensionLintState>>>;
  /**
   * The findings THEMSELVES, per dimension: ordered by the producer, capped by the producer.
   *
   * `byDimension` answers "how much did this dimension find" and cannot answer "which findings"; this
   * is that answer, and it arrives BESIDE the bucket rather than widening it, so the counts keep the
   * meaning they already had.
   *
   * ## Ordering and the cap are ONE operation, and both live in the producer
   *
   * Threat descending (`HIGH`, `MEDIUM`, `LOW`), then `rule` ascending, then `file` ascending,
   * all by CODE UNIT and never by `localeCompare` — the order is a property of the data
   * and must not move with a locale. The cap keeps the first
   * `MAX_FINDINGS_PER_DIMENSION` findings of that order and counts the rest in `omittedCount`.
   *
   * The reason both live here and not in a client: a client that sorts a capped list is not showing
   * the fifty most severe — it is showing the first fifty that arrived, then sorted. Ordering after
   * a cap is a different list, and no client can recover the one that was thrown away.
   *
   * ## Key presence follows the same rule as `byDimension`, with one addition
   *
   * An ABSENT `findingsByDimension` means this build predates the field, never "no findings". Inside
   * a present record, a dimension gets a page when it RAN — and NO KEY AT ALL when it did not run,
   * because an entry carrying `skippedReason` beside a page reading
   * `{ findings: [], truncated: false, omittedCount: 0 }` is a present key that LIES: it says nobody
   * found anything where the truth is that nobody looked. A dimension that ran and found nothing DOES
   * get a page with no findings, and says so with an empty `findings`.
   *
   * ## The invariant, and where it must NOT live
   *
   * Per dimension, whenever a page is present:
   * `findings.length + omittedCount === byDimension[d].findingCount`. It is ASSERTED in the tests and
   * enforced in any client that reads the page — and it is never asserted or thrown in the producer,
   * because a producer that throws on a reporting inconsistency turns a wrong panel into a lost
   * ingest.
   *
   * ## The refusal arm is a DECLARED asymmetry, not a silent one
   *
   * A refused run's record is built from `verdict.causes`, the blocking-eligible subset of the report
   * (today the `kg` origin alone). So a refused job carries a `wiki` page that is EMPTY BY
   * CONSTRUCTION — not because the wiki found nothing, but because only the causes were passed to
   * this record. A client must not read that page as "the wiki was clean" on a refusal. The asymmetry
   * is pinned in the tests and is out of this field's scope to fix; what a refusal's wiki findings
   * were is a question for the report, not for the job.
   *
   * OPTIONAL for the reason {@link JobLintState.byDimension} is: the store persists this record whole,
   * so rows written before the field existed must read back as they always did.
   */
  readonly findingsByDimension?: Readonly<Partial<Record<DimensionName, DimensionFindingsPage>>>;
  /**
   * How many of this record's findings carried NO stamped dimension.
   *
   * Optional on read, always present on write: a record written before this member existed
   * lacks it, and every settled record written by the lint route carries it even when the
   * measured value is `0`. Absence never means a measured zero from that point forward; it can
   * still mean a measured zero that an earlier build withheld, so a reader treats absence as
   * unknown and computes nothing. The exact cutover is recorded in `docs/ingest-lint-contract.md`.
   * Do not make this member required: older rows would become unsound, which is the inversion
   * of what this guarantee corrects.
   *
   * Such a finding is never redistributed to a dimension — that would invent the provenance the gate
   * depends on — and never dropped, which would lose a finding the run reported. This count is where
   * it is accounted for instead, and it is what keeps
   * `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount` true.
   */
  readonly unstampedCount?: number;
  /**
   * Every lint invocation this run performed: one row per run, each written by the run itself.
   *
   * ## The fact nothing else on this record can state
   *
   * {@link JobLintState.byDimension} answers how much each dimension FOUND. Nothing here answered
   * WHICH lint ran, how many rule entries it dispatched, when it ran, how long it took, or how it
   * ended -- and that fact is derivable from no other member: a finding count cannot say how many
   * rules produced it, and a threat map cannot say whether a lint FAILED or ran and found nothing.
   *
   * ## Absent means AGE, never "no lint ran"
   *
   * Optional, and read with the same key-presence rule as {@link JobLintState.byDimension} and
   * {@link DimensionFindingsPage.measurement}: an ABSENT `lintRuns` means the record PREDATES the
   * field. `wiki.ingest_job.payload` is persisted and never deleted (`reaper.ts`: it SETTLES, it
   * never deletes), so a row written before this member existed is read forever. Every record THIS
   * build writes carries the member, and "lint did not run" is therefore expressed by an EMPTY array
   * -- or by a dimension's absence from `byDimension` -- and never by an absent key.
   *
   * ## One row per run, up to three, and never reconstructed from counts
   *
   * An ingest performs at most three lints: the document-scoped threat classifier inside the write
   * transaction, the `kg` dimension's own stack lint on that same transaction, and the wiki corpus
   * lint at `afterCommit`. So this array carries 0 to 3 rows depending on which dimensions are
   * active, in the order the runs happened, and NOTHING here caps it below three.
   *
   * Each row is written by the site that performed the run, about that run: the dimension's `commit`
   * writes its own into {@link CommittedWrite.lintRun}, and the post-commit lint writes its own onto
   * the report it returns. No aggregator infers a row from counts, from `byDimension`, from
   * `findingsByThreat` or from a dimension list -- that inference is precisely the fact nobody can
   * derive today, and a site that cannot say what it ran writes NO row rather than a guessed one.
   *
   * ## The reconciliation that does NOT hold, MEASURED
   *
   * `Σ lintRuns[d].findings === byDimension[d].findingCount` is NOT an invariant of this record, it is
   * asserted nowhere, and it must not be: three real ingests were measured
   * (`test/services/lint-run-reconciliation.test.ts`).
   *
   *   - A caller-supplied `classifyThreats` is a lint that records NO row -- the coordinator asks it
   *     before any dimension commits, and it is not one of the three sites above -- so its findings are
   *     in the bucket and absent from the sum. Measured: sum `1`, bucket `2`. THE SUM IS LESS, and this
   *     is the case that breaks the equality.
   *   - One malformed citation reaches the record from two doors, the document-scoped classifier and the
   *     corpus walk, and nothing collapses them: `mergeCorpusFindings` drops only findings whose rule,
   *     file, line, message and threat all match, and the two doors report different files. Measured:
   *     sum `5`, bucket `5`, with `malformed-claim-citation` listed twice on the wiki page. **The
   *     invariant is satisfied and the data is wrong** -- the panel counts one malformed citation as
   *     two, which is the defect class an equality of totals structurally cannot detect.
   *   - The file-authority route does NOT break it, although it was expected to: `byDimension` is built
   *     FROM the findings (`byDimensionOf`), so a route whose classifier found something carries the
   *     matching bucket. Measured: sum `1`, bucket `1`.
   *
   * What a reader may rely on instead: each row states what ITS OWN run produced, and the bucket states
   * what the record counted after folding, which only ever removes findings. So the sum is a LOWER floor
   * on nothing -- it is a per-run measurement -- and a sum below the bucket means a lint ran outside the
   * recorded sites, never that a row is wrong.
   */
  readonly lintRuns?: readonly LintRun[];
}

/**
 * The scope one lint invocation measured.
 *
 * Two arms, each produced by a site that exists: `threat-classifier` is the document-scoped pass a
 * dimension runs over the input it just wrote, and `corpus` is a lint that walks the whole corpus.
 * There is no third arm, and no finer-grained one: a scope no site produces is a promise the wire does
 * not keep, because a value nothing can write is indistinguishable to a reader from a run that never
 * happened. Add the arm when a site produces it, in the commit that produces it.
 */
export type LintRunScope = "corpus" | "threat-classifier";

/**
 * How one lint invocation ended.
 *
 * The three values are this ledger's own vocabulary and map from what the run already knows (see
 * {@link LintRun}): `completed` for a lint that finished, `skipped-budget` for one that outlived its
 * wall-clock budget, `failed` for one that threw. `skipped-budget` is NEW spelling in this package --
 * the budget arm used to be reported only as `DimensionNotMeasuredReason` `"lint-timeout"`, which
 * said how the measurement was lost but existed only inside a dimension's page. Nothing outside this
 * ledger uses the value.
 */
export type LintRunOutcome = "completed" | "skipped-budget" | "failed";

/**
 * One lint invocation, as the run that performed it recorded it about itself.
 *
 * ## `rulesRun` counts DISPATCHED RULE ENTRIES, never rule ids
 *
 * One dispatched entry can emit several ids: the wiki corpus linter dispatches 17 entries today
 * (`linter/index.ts`: 15 without schema + 1 schema-aware + 1 freshness-aware) while those entries can
 * emit 26 DIFFERENT rule ids, because `checkEventChain` alone reports 8. So this number answers "how
 * much did the run actually execute" and must never be compared against a count of distinct ids a
 * report happened to show. The document-scoped threat classifier answers `1`: one classifier pass,
 * and its single entry is the pass itself.
 *
 * Derived at each site from the list that is DISPATCHED, never written as a literal -- a literal
 * drifts silently the first time somebody adds a rule, and a number that drifts is worse than none.
 *
 * ## `outcome`, and the reason two of its three values must carry
 *
 * `completed` is a lint that finished, including one that finished with nothing to report: an empty
 * `findings` beside `completed` is a measurement, not an omission. `skipped-budget` is a lint that
 * outlived its wall-clock budget and `failed` is one that threw, and BOTH must carry a non-empty
 * {@link LintRun.reason} -- a run that did not complete has to say why, exactly as a dimension's
 * `measurement` does, because "did not complete" and "ran and found nothing" are different claims
 * and the reason is the only member that tells them apart. `completed` OMITS the reason rather than
 * writing `undefined`.
 *
 * The two failure values map from what the run already records: `"lint-timeout"` (the existing
 * {@link DimensionNotMeasuredReason}) becomes `skipped-budget`, `"lint-failed"` becomes `failed`, and
 * the bounded `detail` that accompanied either becomes this row's `reason` unchanged.
 *
 * ## The clock is real, and `durationMs` exists so nobody subtracts date strings
 *
 * `startedAt` and `endedAt` are one `Date.now()` pair read at the site, one on entry and one on exit,
 * and `durationMs` is the difference of THOSE two reads -- never a second measurement, never a
 * constant, never derived from the strings. A consumer that needs the span reads `durationMs`; the
 * ISO strings are the same two reads and exist so a human can place the run in time.
 *
 * ## Nothing here gates anything
 *
 * No `blockingEligible`, no verdict, no `blocked`. Eligibility derives from `BLOCKING_DIMENSIONS` and
 * the verdict lives on the job record; a second place for either is the defect this member must not
 * create. A reader must never take a row here as evidence about whether a run was refused.
 */
export interface LintRun {
  /** Which dimension ran this lint. */
  readonly dimension: DimensionName;
  /** What it measured: the whole corpus, or the threat classifier. See {@link LintRunScope}. */
  readonly scope: LintRunScope;
  /** How many rule ENTRIES it dispatched -- not distinct rule ids; see the interface docs. */
  readonly rulesRun: number;
  /** ISO-8601 instant the run started, from the same clock read `durationMs` is computed from. */
  readonly startedAt: string;
  /** ISO-8601 instant the run settled, from the same clock read `durationMs` is computed from. */
  readonly endedAt: string;
  /** `endedAt - startedAt` in milliseconds, so no consumer ever subtracts date strings. */
  readonly durationMs: number;
  /** How many findings this run itself produced. `0` beside `completed` is a measurement. */
  readonly findings: number;
  /** How the run ended. See the interface docs for the reason each value carries. */
  readonly outcome: LintRunOutcome;
  /** Why the run did not complete; required for `skipped-budget`/`failed`, absent for `completed`. */
  readonly reason?: string;
}

/** What one site says about its own run before the clock settles it. */
export interface LintRunSite {
  /** Which dimension is running this lint. */
  readonly dimension: DimensionName;
  /** What the run measures. See {@link LintRunScope}. */
  readonly scope: LintRunScope;
  /** How many rule entries it dispatches, derived from the dispatched list at the site. */
  readonly rulesRun: number;
}

/**
 * How a run settled, as the site observed it.
 *
 * Closed so a run that did not complete cannot be built without a reason: the `completed` arm has no
 * `reason` member to read, and both failure arms require one.
 */
export type LintRunSettlement =
  | { readonly outcome: "completed"; readonly findings: number }
  | {
      readonly outcome: Exclude<LintRunOutcome, "completed">;
      readonly findings: number;
      readonly reason: string;
    };

/**
 * Build one ledger row from the site's own clock pair.
 *
 * The exit clock read happens HERE and nowhere else, so the two instant strings and `durationMs`
 * always come from one measurement: a site passes the instant it started and what its run settled
 * with, and cannot hand in a timestamp it did not read.
 *
 * @param site - Which dimension, which scope, and how many entries it dispatched.
 * @param startedAtMs - The instant the site measured on entry, from `Date.now()`.
 * @param settlement - How the run ended, with the reason the two failure arms require.
 * @returns The row, ready to be carried by the port or the post-commit report.
 */
export function lintRunOf(
  site: LintRunSite,
  startedAtMs: number,
  settlement: LintRunSettlement,
): LintRun {
  const endedAtMs = Date.now();
  return {
    dimension: site.dimension,
    scope: site.scope,
    rulesRun: site.rulesRun,
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    durationMs: endedAtMs - startedAtMs,
    findings: settlement.findings,
    outcome: settlement.outcome,
    ...(settlement.outcome === "completed" ? {} : { reason: settlement.reason }),
  };
}

/**
 * Collect the ledger rows the sites wrote, in the order the runs happened.
 *
 * The ONE collection rule: concatenate records that runs produced. An `undefined` entry is a site
 * that could not say what it ran -- a lint with no transaction to read on, a dimension with no
 * linter of its own -- and it contributes NOTHING rather than a placeholder, because a filled-in row
 * for a run nobody made is the inference this ledger exists to make unnecessary.
 *
 * @param inTransaction - The rows the transaction's own lints wrote, in commit order.
 * @param postCommit - The rows the post-commit lints wrote, in projection order.
 * @returns Every row that was actually written, in run order.
 */
export function lintRunsOf(
  inTransaction: readonly (LintRun | undefined)[],
  postCommit: readonly (LintRun | undefined)[] = [],
): readonly LintRun[] {
  return [...inTransaction, ...postCommit].filter((row): row is LintRun => row !== undefined);
}

/**
 * The admission contract a graph extraction runs under: `open`, `strict` or `persist`.
 *
 * Declared here rather than imported from the knowledge-graph package because this package sits
 * below the `api` joiner and may not name it; the strings are the same vocabulary KG's
 * `INGEST_CONTRACTS` declares, and the api route is the one place that validates the two agree.
 */
export type IngestOntologyContract = "open" | "strict" | "persist";

/** A complete job, as the wire sees it. Immutable: every transition replaces it. */
export interface IngestJob {
  /** Job identity, of the form `ing_<ULID>`. */
  readonly id: string;
  /** Source identity the job was created for. */
  readonly source: string;
  /**
   * The EFFECTIVE admission contract this job's graph extraction runs under.
   *
   * Recorded at creation and read by the runner, so the snapshot a client polls and the contract
   * the run obeys can never disagree. OPTIONAL because the store persists the record whole as
   * `payload jsonb`, so a row written before the field existed reads back with no key — and such a
   * legacy row runs the default contract, which is what every run before this field did anyway.
   */
  readonly ontologyContract?: IngestOntologyContract;
  /** ISO-8601 creation timestamp. */
  readonly createdAt: string;
  /** ISO-8601 timestamp of the last transition. */
  readonly updatedAt: string;
  readonly ingest: IngestDimensionState;
  readonly compile: CompileDimensionState;
  /**
   * The lint phase, carried whenever a classifier OBSERVED this run: a pass and a refusal alike.
   *
   * ABSENT — not empty — on a run where lint did not run, and that absence is itself the
   * information: nothing classified the document, so nothing can be claimed about it. A reader tells
   * the two shapes apart by KEY PRESENCE, never by `blocked` and never by a zero count; see
   * {@link JobLintState}.
   *
   * OPTIONAL because the store persists the record whole as `payload jsonb` (`job-store.ts`), so
   * every row written before the field existed lacks the key and must read back as it always did —
   * and because the absent shapes above are real runs, not legacy ones.
   */
  readonly lint?: JobLintSteps | JobLintState;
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
  /**
   * The EFFECTIVE admission contract, so the caller learns it from the accept itself.
   *
   * REQUIRED here (unlike the snapshot): a 202 is minted by the request, which always settled an
   * effective value, and a client that had to poll the job to learn how its run will treat the
   * ontology would be reading the visible truth one request too late.
   */
  readonly ontologyContract: IngestOntologyContract;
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
  /** Each dimension's OWN compile, which the half above cannot name. */
  readonly dimensionCompile: DimensionCompileReporter;
  /** Each dimension's OWN lint step: pending, running, complete, or namelessly never run. */
  readonly dimensionLint: DimensionLintReporter;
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
