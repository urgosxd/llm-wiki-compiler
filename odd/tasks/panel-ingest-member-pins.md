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

- T1 / S1 — key-set pins per level, six assertions through `GET /api/ingest/jobs/:jobId` — route: worker — commit: `pending`
- T2 / S2 — fixture v0 `test/fixtures/panel-ingest-members.ts`, second-hand with provenance — route: worker — commit: `pending`
- T3 / S3 — one test walking every fixture path, nested resolved, plus provenance non-empty — route: worker — commit: `pending`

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
