# Panel ingest member pins

Half A + fixture v0 of the ingest job payload contract: pin the exact key set a consumer receives
through `GET /api/ingest/jobs/:jobId`, and transcribe the panel's declared members second-hand so a
member we stop sending fails here instead of reading `undefined` on their side. Pins and a fixture
only — no produced member changes.

## Specs

**S1.** "Pin the exact key set of the ingest job payload: top level first, then each nested object
the panel's declaration names." "Do not add a subset check, a wildcard, or a 'contains at least'
assertion to spare a future diff — the diff is the mechanism." "Pin the payload as a consumer
receives it — through the route or the MCP tool, whichever the panel actually reads — not by
importing an internal builder."

**S2.** "this fixture is a transcript and is worthless the day the panel's cast moves without
re-transcription." Provenance shape: `{ sourcePath, provenanceScope, panelRevision, transcription:
"second-hand" }`. "A pin must assert every provenance field is non-empty".

**S3.** "every path in the fixture exists in the payload a consumer actually receives, nested
resolved, not just the top level", "It must fail if any fixture member is dropped from the payload,
and it must fail if the provenance field is emptied."

**S4.** "Do not change web.ts, the ingest route, or any produced payload member."

## Tasks

- T1 / S1 — key-set pins per level, six assertions through `GET /api/ingest/jobs/:jobId` — route: worker — commit: `87f49a6e`
- T2 / S2 — fixture v0 `test/fixtures/panel-ingest-members.ts`, second-hand with provenance — route: worker — commit: `b4cf9c0e`
- T3 / S3 — one test walking every fixture path, nested resolved, plus provenance non-empty — route: worker — commit: `2830c2fd`

## Log

L1 — Lead's assignment, as given: the panel consumes our ingest job payload by cast —
`(await response.json()) as IngestJob` — with no decoder and no validation, so a member the panel
names and we stop sending is `undefined` at runtime with no error, no warning and no failing test on
either side. This unit closes that gap with pins and a fixture only: T1 pins the exact sorted key
array at six levels of the payload a consumer receives through `GET /api/ingest/jobs/:jobId`
(handler `packages/api/src/host/api.ts`, which calls `readIngestJob` and hands the `IngestJob`
straight to `acceptAsyncIngest` with no projection on that path; `IngestJob` declared at
`packages/wiki/src/services/ingest/jobs/types.ts:1373-1443`; existing end-to-end suite
`packages/api/src/host/api-ingest-jobs.test.ts`), using the `expect(Object.keys(payload as
object).sort()).toEqual([...])` technique already used on the search payload
(`test/mcp/search-pages-blocks.test.ts:302`, `:257`); T2 transcribes the panel's declared member
paths second-hand from `odd/tasks/agentdocumentor-wire-answers.md` into
`test/fixtures/panel-ingest-members.ts` with a four-field provenance object; T3 walks every fixture
path nested-resolved against the same wire payload and asserts the provenance fields are non-empty.
S4 forbids touching `web.ts`, the ingest route or any produced payload member: a pin that reveals a
missing member is a report finding, not a fix.

L2 — Transcription evidence and its citation defect. Every path in the fixture comes from
`odd/tasks/agentdocumentor-wire-answers.md` at `6b2803fce0f4e1393c369b66ddf8e105138b7fe3`
(`git log -1 --format=%H -- odd/tasks/agentdocumentor-wire-answers.md`), which quotes the panel's
own declarations at their commit `d68b6e0`; we hold no panel-side revision, so `panelRevision` says
`second-hand via ...` and must never read as first-hand. The citation defect recorded here: `:367`
and `:371` of that document name NO payload member — `:367` is the guarded-read paragraph of D4 and
`:371` says "the original claim was true and unevidenced" — so nothing in this fixture was derived
from either line, and the Lead's assignment quoted them as if they were declaration sites. Two
levels therefore remain UNPINNED and are not guessed at: `ingest` and `compile`, whose declaration
the document never transcribes.

L3 — What T1 and T2 measured. T1 moved the pins OUT of `packages/api/src/host/api-ingest-jobs.test.ts`
(136 lines, but its host is an in-memory registry driven by `POST /api/ingest`, which cannot produce a
job that carries lint state) into a sibling suite
`packages/api/src/host/api-ingest-job-member-pins.test.ts`, because the payload has to come from a real
`runIngestJob` settlement and be read back over `GET /api/ingest/jobs/:jobId` — a hand-written record
would pin the fixture's own keys and would never notice the producer dropping a member. The RED was the
declaration-derived hypothesis of all declared members at each level, and the wire corrected three
levels: the job object omits `abandonedAt`/`stalledSince`/`statusReason`, a `byDimension` element omits
`skippedReason`/`contradictions`, and a `completed` `LintRun` omits `reason` — each an optional member
absent from that payload (category b), never a typo. T2 created the fixture with the 21 declared paths
exactly as issued, the exclusion block, and the provenance object at
`second-hand via odd/tasks/agentdocumentor-wire-answers.md@6b2803fce0f4e1393c369b66ddf8e105138b7fe3`.

L4 — Two fixture paths cannot be satisfied by ANY payload we produce, and this needs a decision. The S3
walk (written, RED, uncommitted) fails on exactly two entries and nothing else:
`lint.measurement` (`declaredAt 178`) is not a member of `JobLintState` — `measurement` lives on every
`byDimension[]` ELEMENT (`types.ts:510`), and `:178` of the quoting document is prose about that
per-dimension member; and `lint.byDimension[].skippedReason` (`declaredAt 157`) resolves per ENTRY, but
`run.ts:409` attaches `skippedReason` ONLY to a bucket with no findings whose report says the dimension
was skipped — so on any payload where some dimension RAN (which T1's level 3 and level 4 pins require),
at least one entry lacks it. There is no payload in which both hold, and S4 forbids changing the route to
manufacture one. The two demonstrated failures stand as required: dropping `lint.findingCount` from the
payload makes the walk fail naming it, and emptying `panelRevision` makes the provenance assertion fail.

L5 — Decision, option A: correct ONE transcription error and defer ONE member, publishing nothing. The
Lead's ruling, in its own terms: `:178`'s prose compares `DimensionMeasurement` with
`DimensionMeasurementRecord`, and since BOTH names carry "Dimension" the paragraph describes the
PER-DIMENSION record, so the lint-level spelling was the Lead's transcription error and the fixture entry
becomes `lint.byDimension[].measurement` with `declaredAt` unchanged at `178` — a fix to the
transcription, not a new member. `lint.byDimension[].skippedReason` leaves fixture v0 entirely and stays
named in the exclusion block with its source line `:157`: the panel declares it, we publish it only on a
bucket with no findings whose report says the dimension was skipped (`run.ts:395-409`), so a one-payload
presence pin cannot assert it, and the value-set problem at that position is the panel's three-value
union (§1.4) rather than a missing member. A KNOWN-ABSENT allowance and a red committed suite were both
refused, and correctly: a declared-absent list inside a presence pin is the "contains at least" softening
S1 forbids, and a red suite is not a deliverable. Fixture v0 is therefore 20 paths and its header says so:
the transcript names one member this file cannot yet pin, and points at the follow-up (pin
`skippedReason` against a payload whose dimensions all carry a skip decision). S3 is GREEN on the
corrected fixture — 20 paths resolved nested, all four provenance fields non-empty — with both required
failure demonstrations re-shown on it: dropping `lint.findingsByDimension[].truncated` fails naming that
path, and emptying `panelRevision` fails on provenance. No member was published, removed or changed outside
the test and fixture files.

L6 — Delivery record. T1 = `87f49a6e`, T2 = `b4cf9c0e`, T3 = `2830c2fd` (fixture correction, S3 pin and
L5 together), plus `175e1e3f` recording T1/T2 and the blocked finding, and the `docs(odd)` commit that
carries this line. Slice boundary, as the pre-commit gate asks: T1-T3 are ONE reviewable slice — 498
authored changed lines across four commits on `test/panel-ingest-member-pins`, all of it pins, one
fixture and this document; no production file is touched. The follow-up named in L5 (pin
`lint.byDimension[].skippedReason` against a payload whose dimensions all carry a skip decision) is the
next unit and does not belong to this slice.

L7 — Correction unit: the fixture's `declaredAt` numbers were WRONG and every one was re-derived
mechanically with `grep -n` against `odd/tasks/agentdocumentor-wire-answers.md` at
`6b2803fce0f4e1393c369b66ddf8e105138b7fe3`. The shift, as independent verification established and the
greps confirm: `:61` is the D1 table header and `:62` its `| --- |` separator, so the nine member rows are
`:63-71` (verdict 63, findingsByThreat 64, findingCount 65, untieredCount 66, blocked 67, byDimension 68,
findingsByDimension 69, unstampedCount 70, lintRuns 71); the three page members are named together on the
`findingsByDimension` row (`:69`); the `LintRun` superset statement carrying `dimension`/`scope`/`outcome`
is `:202`, and `:210` is a `---` rule; their `dimensions[]` element `{ name, status, reason }` is `:158`.
The exclusion block's citations were shifted by the same amounts and were corrected with it —
`steps` `:72`/`:198`, `omittedQuestions` `:83`, per-dimension `untieredCount` `:84`, `endedAt`/`durationMs`
`:186`/`:202`, `dimensions[].reason` `:158` — comments only, no path added or removed (20 stay 20), and
provenance `lineRange` is now `63-72, 83-84, 156-158, 178, 186, 202`. No test asserts a `declaredAt`
against the document, and the test the verifier recommended is REFUSED: `AGENTS.md` forbids a test, gate or
CI check that fails because a document drifted, is uncited, miscited or short of a count. Commit: the
`fix(test): correct the fixture's second-hand declarations to the lines that carry them` commit whose only
content is this correction and this Log entry; no sha is written into this sentence because a commit cannot
name itself (the convention stated at `odd/tasks/agentdocumentor-wire-answers.md:20`).

L8 — Decision, option (b): the per-member line citations are REMOVED, not re-derived. Three measurements
decided it. First, nothing in this repository reads `declaredAt` — the only reader of the fixture is the S3
walk, which reads `path` and the provenance object, so the 20 numbers have no consumer. Second, the one
test that could verify a citation is forbidden: `AGENTS.md`, "Documentation is consult-only", rules out a
test, gate or CI check that fails because a document drifted, is uncited, MISCITED or short of a count, and
a pin asserting `declaredAt` lines carry their member is exactly a miscitation check. Third, the numbers
already rotted inside a single merge: the document moved `6b2803fc` → `07a6f6bf19a73c9b6ceb1e423835a8f89e8cbf47`
(observed with `git log -1 --format=%H -- odd/tasks/agentdocumentor-wire-answers.md`) and of the 20
citations 13 still hit while three groups no longer did, with the pin green throughout. So 20 unverifiable
numbers were asserting more than anything checks. All 20 per-member `declaredAt` fields are dropped rather
than re-stamped, along with the `declaredAt` member of `PanelIngestMember` and every comment that promised a
line — including the exclusion block's citations into the same document, which rot for the same reason and
are no more checked than the member ones. The document's line numbers are not re-derived anywhere in the
fixture: a reader recovers a member with `grep -n '<member>' odd/tasks/agentdocumentor-wire-answers.md`. What
the fixture now claims is what it can support — these members are declared SOMEWHERE in that document at the
pinned revision. `provenanceScope` survives because the pin asserts every provenance field is non-empty;
its value is "whole document, no line anchors" rather than a list of numbers, since a range list is the same
unanchored claim spelled as data that rots. The member paths, their order and their strings are unchanged,
and the pin's expected key arrays were not touched. **No test may ever read the quoting document** — not a
line check, not a revision check, not a "fixture is current" check: a test that fails when a document moves
is forbidden, and a revision check is that same test under another name.

L9 — The two contested anchors, resolved and dropped. An earlier transcription was convicted of citing
`:367` and `:371` as declaration sites, and the resolution is that no such numbers ever existed in this
fixture: `git log -S '367'` and `git log -S '371'` over `test/fixtures/panel-ingest-members.ts` both return
nothing, so they were never written here and there is nothing to repair. Read at the observed revision
`07a6f6bf` the two numbers do not name a payload member either: line 367 is `---`, a horizontal rule, and
line 371 is the no-payload table header `| member | scope | where |` that opens the scope-discipline table.
L2 recorded the same two numbers as the guarded-read paragraph of D4 and as "the original claim was true and
unevidenced", which is what they were several revisions earlier — the anchors have since moved onto a rule
and a table header, which is the rot this unit removes. They are not re-derived and not repaired; they are
dropped as underivable.
