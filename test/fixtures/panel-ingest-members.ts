/**
 * @file test/fixtures/panel-ingest-members.ts
 * @description The ingest-job members the PANEL declares, transcribed second-hand from our own
 * wire document, so a member we stop sending fails here instead of reaching a consumer as
 * `undefined` through its cast: `(await response.json()) as IngestJob`.
 *
 * ## STALENESS LIMIT
 *
 * This fixture is a transcript and is worthless the day the panel's cast moves without
 * re-transcription. It is not a mirror of their code and must never be labelled first-hand.
 *
 * ## Where the transcript comes from
 *
 * `odd/tasks/agentdocumentor-wire-answers.md`, which quotes the panel's own declarations at their
 * commit `d68b6e0`. We hold no panel-side revision, so `panelRevision` names the QUOTING document's
 * revision and says `second-hand via …` in the value itself. When a first-hand transcription arrives
 * from the panel's code, this file is REPLACED, not amended, and its provenance changes with it.
 *
 * ## What a fixture entry does NOT mean
 *
 * A fixture entry is not authorization to publish a member. Every entry here must already be a
 * legitimate part of our payload shape; a member the panel declares that we do not publish gets NO
 * entry and is not implemented — it belongs in the report's discrepancy table.
 *
 * ## Excluded on purpose, with the citation that decided it
 *
 * These are transcribed positions that are NOT part of our payload shape or NOT assertable, and
 * none of them is to be implemented:
 *
 *   - `lint.steps` (`:69`, `:206`) — the panel's mirror declares no `steps` member at all.
 *   - `lint.steps[].reason` (`:156`) — same: no `steps` position exists there to carry it.
 *   - `lint.omittedQuestions` (`:207`) — "absent there".
 *   - `lint.byDimension[].untieredCount` (`:205`) — their type does not declare it.
 *   - `lint.byDimension[].skippedReason` (`:157`) — DECLARED BY THE PANEL, but we publish it only on a
 *     bucket with no findings whose report says the dimension was skipped (`run.ts:395-409`), so a
 *     one-payload presence pin cannot assert it on every entry. The value-set problem there is the
 *     panel's three-value union (§1.4), not a missing member. Follow-up
 *     (`odd/tasks/panel-ingest-member-pins.md`, L5): pin it against a payload whose dimensions ALL
 *     carry a skip decision.
 *   - `lint.lintRuns[].endedAt`, `lint.lintRuns[].durationMs` (`:210`) — optional on both sides, so
 *     presence is not assertable.
 *   - `dimensions[].reason` (`:168`, `:174`) — the quoting document records OUR side as
 *     "not established", so it is not known to be part of our payload shape.
 *
 * ## This transcript names one member v0 cannot pin, and it is not presented as complete
 *
 * `lint.byDimension[].skippedReason` is excluded above for the reason given there, not because it
 * is absent from the panel's declaration. Fixture v0 therefore pins 20 of the 21 transcribed
 * positions, and the missing one is tracked as its own follow-up rather than softened into a
 * "contains at least" or a declared-absent allowance — the diff is the mechanism.
 */

/** One member the panel declares, and the line of the quoting document that declares it. */
export interface PanelIngestMember {
  /** Dotted path, with `[]` marking "every element of this array". */
  readonly path: string;
  /** Line (or line range) in the quoting document that names this member. */
  readonly declaredAt: string;
}

/**
 * The panel's declared ingest-job members, exactly as the quoting document names them.
 *
 * `lint` is the one range rather than a line: `:58-69` is the nine-member table whose rows ARE
 * lint's members, and the job-level position they sit at is `job.lint` (`:361`).
 */
export const PANEL_INGEST_MEMBERS: readonly PanelIngestMember[] = [
  { path: "lint", declaredAt: "58-69" },
  { path: "lint.verdict", declaredAt: "60" },
  { path: "lint.findingsByThreat", declaredAt: "61" },
  { path: "lint.findingCount", declaredAt: "62" },
  { path: "lint.untieredCount", declaredAt: "63" },
  { path: "lint.blocked", declaredAt: "64" },
  { path: "lint.byDimension", declaredAt: "65" },
  { path: "lint.findingsByDimension", declaredAt: "66" },
  { path: "lint.unstampedCount", declaredAt: "67" },
  { path: "lint.lintRuns", declaredAt: "68" },
  { path: "lint.findingsByDimension[].findings", declaredAt: "66" },
  { path: "lint.findingsByDimension[].truncated", declaredAt: "66" },
  { path: "lint.findingsByDimension[].omittedCount", declaredAt: "66" },
  { path: "lint.lintRuns[].dimension", declaredAt: "210" },
  { path: "lint.lintRuns[].scope", declaredAt: "210" },
  { path: "lint.lintRuns[].outcome", declaredAt: "210" },
  // `:178`'s prose compares `DimensionMeasurement` with `DimensionMeasurementRecord`. BOTH names
  // carry "Dimension", so the paragraph describes the PER-DIMENSION record and the earlier
  // lint-level spelling was a transcription error on the Lead's side, corrected here. This is a fix
  // to the transcription, not a new member: `measurement` is on every `byDimension[]` entry.
  { path: "lint.byDimension[].measurement", declaredAt: "178" },
  { path: "dimensions", declaredAt: "168" },
  { path: "dimensions[].name", declaredAt: "168" },
  { path: "dimensions[].status", declaredAt: "168" },
];

/**
 * Where the transcript came from, as data and not only as a comment.
 *
 * `panelRevision` is the QUOTING document's own revision at transcription time
 * (`git log -1 --format=%H -- odd/tasks/agentdocumentor-wire-answers.md`), never a panel-side
 * revision: we do not have one, and the `second-hand via …` prefix must stay in the value so nobody
 * can read it as first-hand.
 */
export const PANEL_INGEST_MEMBERS_PROVENANCE = {
  sourcePath: "odd/tasks/agentdocumentor-wire-answers.md",
  lineRange: "58-69, 156-167, 168, 178, 206-211",
  panelRevision: "second-hand via odd/tasks/agentdocumentor-wire-answers.md@6b2803fce0f4e1393c369b66ddf8e105138b7fe3",
  transcription: "second-hand",
} as const;
