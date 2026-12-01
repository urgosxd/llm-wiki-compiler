/**
 * @file src/dimensions/types.ts
 * @description The dimension port: the contract every ingest target implements.
 *
 * A **dimension** is one destination an ingest writes to. Today there are two:
 *
 *   - `wiki` — the compiler's own `sources/` markdown store.
 *   - `kg`   — the Agent Knowledge Standard knowledge graph.
 *
 * A dimension is written in three steps rather than one, because a dimension may
 * span systems that cannot share a transaction (a local directory and a remote
 * database, say). Splitting the write into `prepare` / `commit` / `discard` is
 * what lets the coordinator decide the order and compensate a half-finished
 * ingest:
 *
 *   1. `prepare`  — do the reversible work and return a handle. A handle that
 *      throws leaves the dimension untouched.
 *   2. `commit`   — make the prepared work visible. The only step that must not
 *      be retried blindly.
 *   3. `discard`  — undo a `prepare` that will not be committed.
 *
 * Removal is a SEPARATE lifecycle step, not a fourth phase of the same write:
 * {@link Dimension.forget} retires a source that no longer exists. It takes a
 * source identity rather than a prepared handle because by the time a removal is
 * detected there is nothing prepared — the bytes are already gone.
 *
 * A dimension never decides whether the overall ingest succeeded; it reports
 * what it did and the coordinator owns the decision.
 *
 * ## This file is a frozen contract (v1)
 *
 * Two dimensions are developed concurrently, each by a different role, and both
 * depend on this interface. So the interface is versioned and frozen rather than
 * edited opportunistically:
 *
 *   - **v1.** `wiki` and `kg` each own a directory under `src/dimensions/` and
 *     implement this port. Neither writes here.
 *   - **Changing it is a contract change.** A role that needs a different shape
 *     sends a `work_request` to the integration role; it does not edit this file.
 *     Editing it unilaterally means the other dimension compiles against a shape
 *     nobody agreed to.
 *   - **Additive changes are still changes.** The two optional fields added
 *     during Phase 0 (`writeStatus`, `artifactPath`) exist because the ingest
 *     caller needs them and only a file-backed dimension knows them. They were
 *     added while this surface was still being established, which is exactly the
 *     window that closes now.
 *
 * Nothing here knows about any concrete dimension, which is what keeps it
 * freezable: the port names no file path, no database, and no provider.
 *
 * ## An ingest is ATOMIC, and this port is its participant contract
 *
 * v3 replaced recoverability with atomicity. The earlier revision stated that a
 * shared transaction was unavailable because `wiki` wrote a local directory and
 * `kg` a remote database. That premise expired: `wiki.pages`,
 * `wiki.source_documents`, `stack_documents` and `ingest_outbox` are four tables
 * of ONE database reached through one pooled client, and
 * `test/dimensions/kg-runtime-cross-dimension-transaction.test.ts` measures that a
 * single transaction can span both (with a negative control showing the old
 * two-connection topology diverging).
 *
 * So the coordinator opens ONE transaction per attempt, binds the tenant on it,
 * and hands it to every dimension through {@link CommitScope}. What the port
 * promises now:
 *
 *   1. `prepare` may fail freely. It must not leave anything a reader can see, so
 *      a failure here needs no compensation and leaves no outbox record. It stays
 *      OUTSIDE the transaction on purpose: it runs provider calls measured in
 *      seconds, and holding a transaction open across them would pin a connection.
 *   2. `commit` joins the provided transaction when one is given. A dimension that
 *      ignores the scope and opens its own connection silently breaks atomicity --
 *      this is the single rule every implementation must honour.
 *   3. `commit` must still be idempotent, but for a weaker reason than before: the
 *      coordinator retries the whole transaction (up to two attempts) reusing the
 *      prepared handles, so a retried commit re-runs inside a fresh transaction.
 *   4. `discard` is best-effort compensation for a `prepare` that will not commit.
 *      Inside one transaction there is usually nothing to undo, which is why both
 *      shipped dimensions leave it empty.
 *
 * ## What still cannot join: a file write
 *
 * The wiki dimension also writes `sources/<slug>.md`, which no Postgres
 * transaction can cover. That write is a PROJECTION: it runs after the commit
 * through {@link CommittedWrite.afterCommit}, owned by the dimension that knows
 * the path, and it compensates itself when it fails. The rows are the truth; the
 * projection re-runs on the next compile.
 *
 * ## A dimension reports its lint; it never decides
 *
 * v4 added {@link CommittedWrite.findings}: each dimension's own linter judges the
 * state its own compile produced, and the findings travel back so the coordinator
 * can fold them INSIDE the same transaction. That split is what lets the verdict be
 * computed over compiled state without the transaction spanning a model call
 * (`prepare` is where the extraction happens and it writes nothing), and it keeps
 * every decision in one place: a dimension that returned a verdict would be a second
 * gate with its own idea of what blocks.
 */

import type { Threat } from "@repo/foundation";
import type { LintResult } from "../linter/types.js";

/**
 * The ledger row a dimension's own lint writes about itself (S1-S7 of `odd/tasks/lint-run-ledger.md`).
 *
 * Imported as a TYPE from the job record's module, which is where the shape and its key-presence rule
 * are declared: `wiki.ingest_job.payload` is persisted and never deleted, so how the field reads back
 * on an old record is a property of the wire contract and not of one dimension's port.
 */
import type { LintRun } from "../services/ingest/jobs/types.js";

/**
 * Stable identifier for a dimension. The env switch names these, and the
 * coordinator uses them as ordering and outbox keys, so the domain is closed:
 * adding a name is an interface change, not a convention.
 */
export type DimensionName = "wiki" | "kg";

/**
 * The version of this port. Bumped only through an agreed contract change.
 *
 * v2 added {@link Dimension.forget}: a source can be REMOVED, and until v2 the
 * port could only express writes, so a deleted source left its graph document and
 * entities behind forever.
 *
 * v3 added {@link CommitScope}: `commit` may join a transaction the coordinator
 * owns, which is what turned the saga into an atomic write, and
 * {@link CommittedWrite.afterCommit} for the one effect that cannot join one.
 *
 * v4 added {@link CommittedWrite.findings}, and it is a contract change even though
 * the member is optional. Optional is a promise to the IMPLEMENTORS (a dimension with
 * no linter of its own keeps building its `CommittedWrite` unchanged — and `wiki` is
 * that dimension today: it contributes dimension-stamped findings to the ingest through
 * the threat classifier and it cannot block, because `BLOCKING_DIMENSIONS` is `["kg"]`);
 * it is not a promise to the coordinator, which must fold a report that is present and
 * must not mistake an absent one for a clean one. The two halves of the change only agree
 * when both are read from the same version, which is what this number is for.
 *
 * v5 added {@link AfterCommitEffect.lint}: the post-commit seam carries a REPORT as well as a
 * projection outcome, which is how a corpus-wide lint reaches the caller without joining a
 * transaction it would have to hold open. Optional for the same reason as `findings`, and read the
 * same way: an absent `lint` means this dimension measured nothing post-commit, never that the state
 * is clean.
 *
 * v6 added {@link CommittedWrite.lintRun} and {@link AfterCommitLintOutcome.lintRun}: the same two
 * seams now also carry what the run says about ITSELF -- how many rule entries it dispatched, when it
 * ran, how long it took, and how it ended. This is an addition and not a replacement: the report keeps
 * carrying findings, and a run that found nothing still reports an empty array rather than a row that
 * looks like silence. Optional for the reason every member here is: a dimension with no linter of its
 * own keeps building its report unchanged, and the coordinator's collection of rows is a concatenation
 * of what sites wrote, never a reconstruction from counts.
 *
 * v7 added {@link Dimension.compile}: a phase a dimension performs AFTER the ingest's write has
 * committed, in a transaction OF ITS OWN. Until v6 the port could describe every part of a dimension's
 * work except the one some dimensions actually have -- the KG wrote its graph inside the ingest's
 * transaction, which made "the source is stored" and "the graph exists" one fact and one failure
 * (`odd/tasks/kg-compile-phase.md` S3.b). A port that cannot express a phase its dimension has is a
 * port that lies about that dimension, so the member exists and the KG is its first implementor. It is
 * OPTIONAL for the reason every member here is: a dimension without a compile phase keeps compiling
 * nothing, and the coordinator must never mistake an absent phase for one that ran.
 */
export const DIMENSION_PORT_VERSION = 7 as const;

/**
 * Where a document comes from and what it is called. Dimensions receive the
 * same input so the wiki page and the graph document describe one source.
 */
export interface DimensionInput {
  /** Stable source identity (URL, path, or synthesized digest). */
  readonly source: string;
  /** Human-readable title used for the wiki filename and the graph document. */
  readonly title: string;
  /** Full markdown document, frontmatter included, as written to the wiki. */
  readonly document: string;
  /** Extracted body text without frontmatter, for downstream extraction. */
  readonly body: string;
}

/**
 * What one dimension prepared. `handle` is opaque to the coordinator and is
 * only ever passed back to the same dimension's `commit` or `discard`.
 */
export interface PreparedWrite {
  /** True when the write would change nothing (`writeStatus === "unchanged"`). */
  readonly unchanged: boolean;
  /** Opaque compensation token, interpreted only by the producing dimension. */
  readonly handle: unknown;
}

/**
 * The transaction a dimension's `commit` must join.
 *
 * `tx` is `unknown` because the port names no storage: naming a concrete
 * database type here would import `drizzle-orm` into a contract both dimensions
 * share, and would make the port unusable by any future dimension that is not
 * Postgres. Each implementation narrows `tx` to its own handle and fails closed on
 * a shape it cannot use.
 *
 * The TENANT IS DELIBERATELY ABSENT. Both dimensions already hold their Stack from
 * construction (`options.stackId`) and use it for every `stack_id` value, so a
 * second copy here would be a field a caller can forget. A tenant captured at
 * construction cannot be omitted later; a tenant threaded through calls can be
 * missed at exactly one site and silently write the wrong Stack. The coordinator
 * owns the bind because it already receives `stackId` as a parameter.
 */
export interface CommitScope {
  /** Opaque transaction handle, narrowed by each implementation. */
  readonly tx: unknown;
}

/**
 * What a dimension's own compile may report while it runs.
 *
 * Two members and no more, because these are the only two facts the phase owns: WHICH step it has
 * reached, and WHEN. The step is a plain string for the reason `compile-observation.ts` gives -- the
 * dimension knows its own vocabulary and must not learn the job record's -- and the clock is handed
 * in rather than read here, so every instant a record carries comes from one source a caller
 * controls.
 */
export interface CompilePhaseObservation {
  /** Report the step this compile has reached, BEFORE the work that fills it. */
  readonly stage: (stage: string) => void;
  /** The ISO-8601 clock this compile's instants are read from. */
  readonly now: () => string;
}

/**
 * What a post-commit projection produced.
 *
 * Separate from {@link CommittedWrite} because it is known at a different time: a
 * commit that joins a transaction has not produced its file when the transaction
 * is still open.
 */
export interface AfterCommitEffect {
  /** Path the projection wrote, for the caller that reports a saved filename. */
  readonly artifactPath?: string;
  /** Outcome of the projection, in the same vocabulary as a direct write. */
  readonly writeStatus?: "created" | "updated" | "unchanged";
  /**
   * What this dimension's lint reported AFTER the transaction committed, when it ran one.
   *
   * The one channel out of {@link CommittedWrite.afterCommit}, which is why it is here rather than
   * on a second hook: a corpus-wide lint cannot run inside the transaction (it walks the corpus and
   * is measured in seconds), and the findings it produces still have to reach the caller that builds
   * the run's record. ABSENT means this dimension ran no post-commit lint -- never that the corpus is
   * clean.
   */
  readonly lint?: AfterCommitLintOutcome;
  /**
   * What this dimension's post-commit semantic assessment judged, when it ran one.
   *
   * A member of its own rather than a second kind of {@link AfterCommitEffect.lint}, and the
   * separation is the specification: a semantic contradiction is a DISJOINT set from the
   * deterministic findings the lint fold counts, and folding it there would move
   * `Σ findingsByThreat + untieredCount === findingCount`. The job record carries these on a member
   * of their own, beside the counts rather than inside them.
   *
   * ABSENT means this dimension ran no assessment -- never that the graph disagrees nowhere. An
   * engine that was configured and FAILED does not answer absence any more: it reports the `failed`
   * arm of {@link AfterCommitContradictionOutcome}, so a reader can tell a deployment that asked
   * nothing from an assessment nobody was told about. The engine persists its own findings to
   * `kg_contradiction_findings` before this value exists, so a caller that receives nothing has lost
   * a REPORT and never the findings themselves.
   */
  readonly contradictions?: AfterCommitContradictionOutcome;
}

/**
 * One judged contradiction, as a port carries it to the caller that builds the run's record.
 *
 * A structural projection of the store's own finding: the fields a list needs and nothing else, so
 * the wiki side names no KG type. `message` quotes BOTH stored assertions verbatim -- it is built
 * from `statementOf(touchedEdge)` and `statementOf(peerEdge)` in `semantic-contradiction.ts` -- and
 * `subject` is the pair's order-independent candidate key, which is the identity the assertions
 * share. `findingId` is the `kgf:` handle `resolve_contradiction` takes; it is carried rather than
 * re-derived, because a re-mint is a second place one identity could stop agreeing.
 */
export interface AfterCommitContradictionFinding {
  /** The stable `kgf:` id of the stored row, and the handle a resolver names it by. */
  readonly findingId: string;
  /** The rule that raised it: `kg.semantic-contradiction` or a node rule. */
  readonly rule: string;
  /** The identity a reader recognizes: the subject the two assertions share. */
  readonly subject: string;
  /** The judged sentence, quoting both stored assertions. */
  readonly message: string;
  /** The blocking class the judgement declared. Never `LOW` for this engine. */
  readonly threat: Threat;
}

/**
 * One block a grave judgement is still holding, as the store answered when it persisted it.
 *
 * The token is `res_`-prefixed and is the handle a resolver submits. It is COLLECTED from the write
 * that stored the finding, never re-read afterwards, so the token here is the one the row was
 * created with rather than a second answer to the same question.
 */
export interface AfterCommitContradictionBlock {
  /** The `res_` token a resolver submits. */
  readonly token: string;
  /** The `kgf:` finding the block holds. */
  readonly findingId: string;
}

/**
 * One dimension's post-commit contradiction report.
 *
 * `findings` and `openBlocks` travel together because they are one assessment: the findings are what
 * the engine judged, and the blocks are the subset a human still owes an answer to. A finding with
 * no block is not "not blocking" -- it may be a `MEDIUM`, or a `HIGH` a human already answered -- so
 * a reader pairs the two by `findingId` rather than reading the block list as a severity axis.
 *
 * ## `status` is what tells a CLEAR graph from a graph nobody judged
 *
 * The two are the opposite facts an empty list cannot separate, so the report says which one it is:
 * `evaluated` ran to a result (empty lists there mean VERIFIED clear), and `failed` produced no
 * judgement and carries the one-line `reason` naming the cause class. The dimension names itself for
 * the same reason {@link AfterCommitLintOutcome} does: the caller collects one report per run and
 * must not have to infer whose judgement it is holding.
 */
export type AfterCommitContradictionOutcome =
  | (AfterCommitContradictionEvaluated & { readonly dimension: DimensionName })
  | (AfterCommitContradictionFailure & { readonly dimension: DimensionName });

/** An assessment that ran: what it kept, and what it left waiting for a human. */
export interface AfterCommitContradictionEvaluated {
  /** The engine ran to a result. The lists beside this are its judgement, and empty means CLEAR. */
  readonly status: "evaluated";
  /** Every finding the assessment kept. An empty list means assessed and CLEAR. */
  readonly findings?: readonly AfterCommitContradictionFinding[];
  /** The open blocks of its grave judgements; empty when nothing is waiting for a human. */
  readonly openBlocks?: readonly AfterCommitContradictionBlock[];
}

/**
 * An assessment that produced no judgement, and the cause class that stopped it.
 *
 * Deliberately NOT `evaluated` with empty lists: that spelling is a verified clear, and a panel that
 * rendered this state as "sin contradicciones (verificado)" would be publishing a judgement nobody
 * made. `reason` is bounded to one line and never carries vendor text or a stack.
 */
export interface AfterCommitContradictionFailure {
  /** No judgement exists: the engine could not run, or could not complete. */
  readonly status: "failed";
  /** One bounded line naming the cause class (`credentials`, `timeout`, `provider-error`, ...). */
  readonly reason: string;
}

/**
 * One dimension's post-commit lint report: what it found, or why it could not be measured.
 *
 * ## Both halves travel, and exactly one of them is populated
 *
 * `findings` is the report a completed lint produced. `notMeasured` is present INSTEAD when the
 * dimension ran and the lint did not complete -- it threw, or it outlived its budget. The second
 * half is not an optimisation: a lint that failed and a lint that found nothing both produce an
 * empty array, and conflating them would let a client read an unmeasured corpus as a clean one.
 *
 * ## Why the dimension names itself
 *
 * The coordinator collects one of these per run and returns them as a LIST, so a second dimension
 * that grows a post-commit lint does not have its outcome dropped or merged into another's. The
 * stamp is the same kind of structured provenance {@link CommittedWrite.findings} gets: it is taken
 * from the run, never inferred from a rule name.
 */
export interface AfterCommitLintOutcome {
  /** Which dimension ran the lint. */
  readonly dimension: DimensionName;
  /** What it found, when it completed. Absent with {@link notMeasured} present. */
  readonly findings?: readonly LintResult[];
  /** Why it could not be measured, when it could not. Absent when {@link findings} is present. */
  readonly notMeasured?: import("./outcome.js").DimensionNotMeasured;
  /**
   * What the post-commit run says about ITSELF: the scope, the entries it dispatched, its clock pair,
   * and how it ended (see {@link LintRun}).
   *
   * Written by the site that performed the run, so the coordinator can collect it without inferring
   * anything: a run that ended `skipped-budget` or `failed` reports no findings, and this row is what
   * keeps that distinguishable from a corpus that was searched and came back empty.
   *
   * ABSENT when no run happened at all -- a dimension whose caller composed no corpus lint measures
   * nothing and says so through `notMeasured`, and no row is invented for it. A runner that VOIDS its
   * own "must not reject" contract is the second such case: the caller catches the rejection and
   * reports `lint-failed`, but no site returned a clock pair, so no row is written rather than a
   * fabricated one. Every other arm carries it.
   */
  readonly lintRun?: LintRun;
}

/** What a committed dimension reports back to the coordinator. */
export interface CommittedWrite {
  /**
   * Deterministic identity of what was written, used as the idempotency key
   * when the outbox is replayed after a crash. Two ingests of identical
   * content produce the same key and therefore do not double-write.
   */
  readonly idempotencyKey: string;
  /** Short human-facing description for status output. */
  readonly summary: string;
  /**
   * Outcome of the underlying write, when the dimension writes files.
   *
   * The wiki dimension distinguishes created / updated / unchanged, and callers
   * of `ingest` report that distinction to the user. It belongs here rather than
   * being recovered by parsing {@link summary}: `summary` is presentation text
   * for status output and is free to change wording, so deriving a behavioural
   * fact from it would break silently the first time someone reworded it.
   *
   * Optional because a dimension backed by a remote store (the graph) has no
   * file-write status to report.
   */
  readonly writeStatus?: "created" | "updated" | "unchanged";
  /**
   * Where the dimension's output landed, for dimensions that write a file.
   *
   * The ingest caller builds its activity-log entry and its result filename from
   * this path, and the file-backed dimension is the only component that knows it.
   * Optional for the same reason as {@link writeStatus}.
   */
  readonly artifactPath?: string;
  /**
   * What this dimension's OWN linter reported over the state its compile wrote.
   *
   * The dimension ran its linter on the transaction it was handed, so these findings
   * describe the rows the compile just produced — including its own uncommitted ones —
   * and the coordinator folds them, still inside that transaction, with the findings any
   * classifier contributed. A `HIGH` threat among them makes the run refuse, and the
   * refusal IS that transaction's rollback, so neither dimension keeps anything.
   *
   * Carried as the shared lint-result shape rather than as this dimension's own finding
   * type, for the reason the port names no storage: the coordinator folds every
   * dimension's report with ONE stamping and suppression path, and a per-dimension shape
   * would need a per-dimension fold.
   *
   * ABSENT means "my lint reported nothing", which is the truth for a dimension with no
   * linter, a commit that joined no transaction, and a compile that wrote nothing. It is
   * therefore never evidence that the state is clean: it says this dimension did not
   * look, and the coordinator's verdict over the findings it did receive stands.
   */
  readonly findings?: readonly LintResult[];
  /**
   * What this dimension's own lint says about ITSELF, when it ran one on the commit's transaction.
   *
   * The findings above answer "what did it find"; this answers "which lint was it, how much did it
   * dispatch, when did it run, how long did it take, and how did it end" (see {@link LintRun}). The
   * two travel together because they are one run, and they are separate members because they answer
   * different questions: an empty `findings` beside a `completed` row is a measurement, while an empty
   * `findings` with no row at all means nobody measured.
   *
   * ABSENT for a dimension with no linter of its own, for a commit that joined no transaction (there
   * is nothing to read, so no lint ran), and for a compile that wrote nothing. It is never inferred by
   * the coordinator: a run that cannot say what it did writes no row.
   */
  readonly lintRun?: LintRun;
  /**
   * Work that must run AFTER the transaction commits, when it cannot join one.
   *
   * The wiki dimension writes `sources/<slug>.md`, which no Postgres transaction
   * can cover. Running it post-commit has two consequences that are both wanted:
   *
   *   - When the transaction fails, the file was NEVER TOUCHED. "Clean up the
   *     source after a failed ingest" is therefore a no-op in the case that
   *     matters, instead of a delete that could destroy good content.
   *   - When the projection itself fails, the rows are already committed and the
   *     dimension owns undoing its own half -- see the wiki implementation.
   *
   * Omitted by a dimension whose whole write joined the transaction.
   */
  readonly afterCommit?: (scope: CommitScope) => Promise<AfterCommitEffect | void>;
}

/**
 * One ingest destination.
 *
 * Implementations are responsible for their own safety (path confinement for
 * the wiki, credentials for the graph) and must be safe to call twice with the
 * same input: `prepare` may be retried by the reconciler.
 */
export interface Dimension {
  /** Which dimension this is. */
  readonly name: DimensionName;

  /**
   * Perform the reversible half of the write.
   *
   * Must not make the write visible to readers. On failure the implementation
   * is responsible for cleaning up whatever it created.
   */
  prepare(input: DimensionInput): Promise<PreparedWrite>;

  /**
   * Make a prepared write visible, joining `scope.tx` when one is supplied.
   *
   * ## The one rule: a supplied scope MUST be joined
   *
   * A dimension that receives `scope` and opens its own connection instead breaks
   * atomicity silently -- the coordinator's transaction commits, this dimension's
   * writes commit separately, and a later failure leaves exactly the half state
   * this port exists to prevent. It is silent because both commits succeed.
   *
   * With no scope the dimension behaves as it always did: opens its own connection
   * and commits alone. That keeps the port able to describe a participant that
   * shares no transaction, which is why the scope is optional rather than
   * required.
   *
   * MUST be idempotent. The coordinator retries the whole transaction up to two
   * attempts reusing the same prepared handles, so a second `commit` can run
   * against a transaction that already rolled back. A second call must report the
   * same outcome the first would have: no duplicate row, and no forked slug.
   *
   * MUST NOT be relied on to undo itself. Once the transaction commits, the
   * dimension can no longer compensate.
   *
   * ## Idempotency is about REPLAY, not about resurrection
   *
   * An earlier version of this comment also promised a second `commit` would "not
   * resurrect work a `forget` has since removed". That was measured and is FALSE,
   * because it assumed `forget` removes something. The wiki's `forget` is
   * deliberately a no-op -- `compile` owns removal by marking orphaned pages -- so
   * there is no removal for a replay to undo.
   *
   * The distinction is worth stating because the two cases look alike and behave
   * oppositely. A replay after `forget` leaves exactly one row, because `forget`
   * deleted nothing. A replay after ANOTHER actor deleted the row DOES recreate it,
   * which is correct: the record says this ingest committed, so reconciliation
   * restores it. When `forget` gains teeth, that second case must start failing --
   * the wiki store suite pins it precisely so whoever gives `forget` teeth sees it go
   * red instead of discovering the interaction in production.
   */
  commit(prepared: PreparedWrite, scope?: CommitScope): Promise<CommittedWrite>;

  /**
   * Perform this dimension's own COMPILE phase, in a transaction it opens itself.
   *
   * ## Why this is not a fourth member of the write
   *
   * `prepare`/`commit` describe ONE transaction's worth of work: the write that lands with the
   * ingest. A compile is a later phase over the SAME prepared handle, and the separation is the
   * point rather than a formality -- the source can be stored while the compile fails, and that pair
   * is the shape `odd/tasks/kg-compile-phase.md` S6 exists to represent. Folding it into `commit`
   * would make "the source landed" and "the compile produced its output" one fact again, which is
   * exactly what the phase was introduced to separate.
   *
   * ## The transaction is the dimension's own
   *
   * Unlike {@link commit}, this takes NO {@link CommitScope}: the phase opens its own transaction,
   * writes in it, decides in it, and commits or rolls back as a unit. A caller cannot hand it one,
   * and that is deliberate -- an ingest transaction that could reach the compile's write would make
   * the two failure classes one again.
   *
   * ## What it may decide, and what it may not
   *
   * A compile MAY refuse itself: a finding over the state this phase just produced, at a tier the
   * dimension is allowed to block on, rolls back ITS OWN transaction and is reported as a failed
   * compile. It may NOT refuse the ingest -- the source is already stored, and nothing here runs on
   * a handle that could undo it. The assessment a dimension bills for stays OUTSIDE this
   * transaction, in `afterCommit` on the returned {@link CommittedWrite}, exactly as it does for
   * `commit`: no vendor call holds a connection.
   *
   * MUST be idempotent in the same sense as {@link commit}: a re-run of the same prepared handle
   * must not duplicate rows.
   *
   * @param prepared - The handle {@link prepare} returned for this document.
   * @param observe - Where this phase reports its steps and its clock.
   * @returns What the compile produced, including its findings and its post-commit step.
   */
  compile?(prepared: PreparedWrite, observe: CompilePhaseObservation): Promise<CommittedWrite>;

  /**
   * Undo a prepared-but-uncommitted write.
   *
   * Called by the coordinator when the run will not commit. Must be idempotent:
   * discarding an already-discarded handle is not an error.
   *
   * With v3 atomicity this is mostly vacuous, and both shipped dimensions leave it
   * empty: inside one transaction a rollback already undid everything, and a
   * `prepare` that only reads and computes left nothing behind. It stays in the
   * port for a dimension whose `prepare` allocates something outside the
   * transaction -- a staged upload, a temp file -- which is a real shape even
   * though neither current implementation has it.
   *
   * ## What this does NOT promise
   *
   * A returned promise means "I did what I could", not "the write is gone". The
   * coordinator therefore never reads a quiet return as proof of a clean rollback
   * for a dimension whose writes are already visible -- that misreading once
   * deleted the only record of a half-applied ingest. A dimension that can truly
   * compensate (the file-backed writer reverts its journal batch) is still safe,
   * because keeping a `pending` record only costs a replay that its idempotency
   * key collapses.
   */
  discard(prepared: PreparedWrite): Promise<void>;

  /**
   * Retire every trace of a source that no longer exists.
   *
   * WHY THIS IS NOT A PHASE OF THE WRITE. `prepare`/`commit`/`discard` all take a
   * handle produced by a write that is in flight. A removal has no such handle:
   * the source file is already gone, so the only thing left to name it is its
   * source identity.
   *
   * MUST be idempotent and MUST tolerate an unknown source. Forgetting something
   * that was never ingested, or was already forgotten, is a SUCCESS — the desired
   * end state ("this source is not here") already holds. A reconciler retries, and
   * a retry of a completed removal must not fail.
   *
   * MUST NOT throw for a source it cannot identify. A dimension that never knew
   * the source has nothing to retire.
   *
   * @param source - The source identity the dimension recorded at ingest time.
   */
  forget(source: string): Promise<void>;
}
