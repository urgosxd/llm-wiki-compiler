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
re-transcription." Provenance shape: `{ sourcePath, lineRange, panelRevision, transcription:
"second-hand" }`. "A pin must assert every provenance field is non-empty".

**S3.** "every path in the fixture exists in the payload a consumer actually receives, nested
resolved, not just the top level", "It must fail if any fixture member is dropped from the payload,
and it must fail if the provenance field is emptied."

**S4.** "Do not change web.ts, the ingest route, or any produced payload member."

## Tasks

- T1 / S1 — key-set pins per level, six assertions through `GET /api/ingest/jobs/:jobId` — route: worker — commit: `87f49a6e`
- T2 / S2 — fixture v0 `test/fixtures/panel-ingest-members.ts`, second-hand with provenance — route: worker — commit: `b4cf9c0e`
- T3 / S3 — one test walking every fixture path, nested resolved, plus provenance non-empty — route: worker — commit: `BLOCKED, see L4`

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
