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
 * ## Excluded on purpose, with the reason that decided it
 *
 * These are transcribed positions that are NOT part of our payload shape or NOT assertable, and
 * none of them is to be implemented:
 *
 *   - `lint.steps` — the panel's mirror declares no `steps` member at all.
 *   - `lint.steps[].reason` — same: no `steps` position exists there to carry it.
 *   - `lint.omittedQuestions` — "absent there".
 *   - `lint.byDimension[].untieredCount` — their type does not declare it.
 *   - `lint.byDimension[].skippedReason` — DECLARED BY THE PANEL, but we publish it only on a
 *     bucket with no findings whose report says the dimension was skipped (`run.ts:395-409`), so a
 *     one-payload presence pin cannot assert it on every entry. The value-set problem there is the
 *     panel's three-value union (§1.4), not a missing member. Follow-up
 *     (`odd/tasks/panel-ingest-member-pins.md`, L5): pin it against a payload whose dimensions ALL
 *     carry a skip decision.
 *   - `lint.lintRuns[].endedAt`, `lint.lintRuns[].durationMs` — optional on both sides, so presence
 *     is not assertable.
 *   - `dimensions[].reason` — the quoting document records OUR side as "not established", so it is
 *     not known to be part of our payload shape.
 *
 * ## This transcript names one member v0 cannot pin, and it is not presented as complete
 *
 * `lint.byDimension[].skippedReason` is excluded above for the reason given there, not because it
 * is absent from the panel's declaration. Fixture v0 therefore pins 20 of the 21 transcribed
 * positions, and the missing one is tracked as its own follow-up rather than softened into a
 * "contains at least" or a declared-absent allowance — the diff is the mechanism.
 */

/** One member the panel declares, as the quoting document names it. */
export interface PanelIngestMember {
  /** Dotted path, with `[]` marking "every element of this array". */
  readonly path: string;
}

/**
 * The panel's declared ingest-job members, exactly as the quoting document names them.
 *
 * The claim each entry supports is its PATH and nothing finer: these members are declared
 * SOMEWHERE in `odd/tasks/agentdocumentor-wire-answers.md` at the revision
 * `PANEL_INGEST_MEMBERS_PROVENANCE` pins. No entry carries a line-level anchor, deliberately — no
 * permitted test can verify one (`AGENTS.md`, "Documentation is consult-only", forbids a miscitation
 * check), so a number here would assert more than anything checks and would rot silently the next
 * time the document moves. A reader recovers a member with
 * `grep -n '<member>' odd/tasks/agentdocumentor-wire-answers.md`.
 */
export const PANEL_INGEST_MEMBERS: readonly PanelIngestMember[] = [
  { path: "lint" },
  { path: "lint.verdict" },
  { path: "lint.findingsByThreat" },
  { path: "lint.findingCount" },
  { path: "lint.untieredCount" },
  { path: "lint.blocked" },
  { path: "lint.byDimension" },
  { path: "lint.findingsByDimension" },
  { path: "lint.unstampedCount" },
  { path: "lint.lintRuns" },
  // The page's three members are named together on the `findingsByDimension` row itself.
  { path: "lint.findingsByDimension[].findings" },
  { path: "lint.findingsByDimension[].truncated" },
  { path: "lint.findingsByDimension[].omittedCount" },
  { path: "lint.lintRuns[].dimension" },
  { path: "lint.lintRuns[].scope" },
  { path: "lint.lintRuns[].outcome" },
  // The document's prose compares `DimensionMeasurement` with `DimensionMeasurementRecord`. BOTH
  // names carry "Dimension", so the paragraph describes the PER-DIMENSION record and the earlier
  // lint-level spelling was a transcription error on the Lead's side, corrected here. This is a fix
  // to the transcription, not a new member: `measurement` is on every `byDimension[]` entry.
  { path: "lint.byDimension[].measurement" },
  // Their `dimensions[]` element carries all three: `{ name, status, reason }`.
  { path: "dimensions" },
  { path: "dimensions[].name" },
  { path: "dimensions[].status" },
];

/**
 * Where the transcript came from, as data and not only as a comment.
 *
 * The claim this object supports is deliberately weak, and it is the whole of it: these members are
 * declared SOMEWHERE in `sourcePath` at `panelRevision`. Line-level anchors are absent on purpose —
 * no permitted test can verify one, so a number written here would assert more than anything checks.
 *
 * `panelRevision` is the QUOTING document's own revision at transcription time
 * (`git log -1 --format=%H -- odd/tasks/agentdocumentor-wire-answers.md`), never a panel-side
 * revision: we do not have one, and the `second-hand via …` prefix must stay in the value so nobody
 * can read it as first-hand.
 *
 * `provenanceScope` stays a required field because the pin asserts every provenance field is non-empty,
 * and its value says the same thing as the object around it: the whole document, unanchored.
 */
export const PANEL_INGEST_MEMBERS_PROVENANCE = {
  sourcePath: "odd/tasks/agentdocumentor-wire-answers.md",
  provenanceScope: "whole document, no line anchors",
  panelRevision: "second-hand via odd/tasks/agentdocumentor-wire-answers.md@07a6f6bf19a73c9b6ceb1e423835a8f89e8cbf47",
  transcription: "second-hand",
} as const;
