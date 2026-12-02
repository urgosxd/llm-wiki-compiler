# The AgentDocumentor panel for an ingest job: what the wire carries, what the panel derives, and what it must not draw

Audience: the AgentDocumentor Lead and whoever writes the rendering there. This file is a **plan and
nothing else**: no code, no tests, no fixtures, and nothing implemented in this repository by it.
Every claim about the wire carries a `path:line` citation into this tree at `main @ 3ea33547`; a claim
without one is not a claim this file makes. Where a rendering needs data the wire does not carry, that
becomes an open question in §5, never a proposal to add a wire member.

Status of the doctrine in §3 and the door in §4: recorded in `docs/contradiction-false-positives.md`
and **not implemented** — `docs/contradiction-false-positives.md:68` (`Not implemented in the
claim-force slice`) and `:131` (`The next slice (registered, NOT sized)`).

**Q1 is CLOSED, by human decision, on evidence:** the panel's side has no published schema and no
generated client — its types are hand-written mirrors and its payload enters by cast — so there was
nothing there to resolve, and our artifact stays untouched (§5, Q1). Anchors: every
citation this document carried before the two-door correction is resolved against commit `3ea33547`,
not against current `main`; anchors added by that correction are resolved against the branch head
`6d3a8339` (`feat/source-retracted-observable`), the tree they were read in. Anchors added by the
executable-slice revision are resolved against this document's own branch head `9b376b64`, the tree
they were read in.

## 1. What the wire offers today (verified, not recalled)

### 1.1 The contradictions member, per dimension

`DimensionLintState.contradictions?` — `packages/wiki/src/services/ingest/jobs/types.ts:541`. It is
optional there, and the two facts its own documentation distinguishes are *record age* and *this
dimension's assessment*, never "no contradictions" (`types.ts:532-540`).

| member | declaration as it appears | cite |
|---|---|---|
| `questions[]` | `readonly questions: readonly JobContradictionQuestion[]` | `types.ts:613` |
| `reported[]` | `readonly reported: readonly JobContradictionFinding[]` | `types.ts:615` |
| `omittedCount` | `readonly omittedCount: number` | `types.ts:617` |
| `omittedQuestions` | `readonly omittedQuestions: number` | `types.ts:626` |
| `status` | `"evaluated"` \| `"failed"` \| absent | `types.ts:658-674` |

One question (`JobContradictionQuestion`, `types.ts:581`) carries exactly:

| member | declaration as it appears | cite |
|---|---|---|
| `findingId` | `readonly findingId: string` — the `kgf:` id | `types.ts:583` |
| `token?` | `readonly token?: string` — `res_` handle while the block is OPEN | `types.ts:585` |
| `rule` | `readonly rule: string` | `types.ts:554` |
| `subject` | `readonly subject: string` | `types.ts:556` |
| `message` | `readonly message: string` — quotes BOTH stored assertions | `types.ts:558` |
| `threat` | `readonly threat: Threat` — copied from the judgement | `types.ts:596` |

Two asymmetries the panel inherits, both stated as specification rather than accident:

- **`questions` is UNCAPPED and `reported` is capped.** Every `HIGH` travels, because a question
  nobody is shown blocks forever (`types.ts:566-571`); `reported` takes the same
  `MAX_FINDINGS_PER_DIMENSION` bound the deterministic page takes — `1000` at
  `packages/wiki/src/services/ingest/jobs/lint-findings.ts:151` — and the withheld rows are counted
  in `omittedCount` (`types.ts:621-626`).
- **`questions` is not "the HIGH list" and `reported` is not "the MEDIUM list".** A `MEDIUM` is listed
  on BOTH sides on purpose: asked about, and reported (`lint-findings.ts:402-407`). A `MEDIUM`
  withheld from `questions` still lands in `reported` and increments `omittedQuestions`
  (`lint-findings.ts:396-403`).

The three state arms and what each one is allowed to mean to a reader:

- `{ status: "evaluated" }` — the engine RAN; empty lists here are a **verified clear**
  (`types.ts:649`, `types.ts:660-662`).
- `{ status: "failed", reason }` — no judgement exists; `reason` is one bounded line naming the cause
  class, and the lists are empty *because nothing was judged* (`types.ts:663-669`);
  `omittedCount` is `0` there for the same reason it is `0` on a clean run
  (`lint-findings.ts:332-336`).
- `{ status?: undefined }` — absent status on a record written before `status` existed: **UNKNOWN**,
  never `evaluated`, never clear (`types.ts:670-674`, `types.ts:647-655`).

The writer is `contradictionsStateOf` — `packages/wiki/src/services/ingest/jobs/lint-findings.ts:340`
— and it reaches the record through
`packages/wiki/src/services/ingest/jobs/run.ts:461`.

### 1.2 The lint step, per dimension

`IngestJob.lint` is `JobLintSteps | JobLintState` and optional —
`packages/wiki/src/services/ingest/jobs/types.ts:1328`. Its step map is
`readonly steps?: Readonly<Partial<Record<DimensionName, JobLintStep>>>` (`types.ts:866`), and one
step is:

| arm | declaration as it appears | cite |
|---|---|---|
| not arrived | `{ readonly status: "pendiente"; readonly startedAt: string }` \| `{ readonly status: "running"; readonly startedAt: string }` | `types.ts:840-841` |
| ran | `{ readonly status: "complete"; readonly endedAt: string }` | `types.ts:842` |
| never ran | `{ readonly status: "no-ejecutado"; readonly reason: JobLintSkipReason; readonly detail?: string }` | `types.ts:843-847` |

`JobLintSkipReason` is exactly `"compile-failed" | "dimension-skipped"` (`types.ts:821`), and the two
blame different things by construction (`types.ts:813-819`). A step carries **no counts and no
findings**: `pendiente` and `running` carry none by construction, so a provisional zero cannot be
built out of this union (`types.ts:824-830`). The settle always writes `steps` when it reports
findings (`types.ts:857-866`).

### 1.3 The compile half

`IngestJob.compile` is `CompileDimensionState` (member at `types.ts:1315`, field at `types.ts:301`);
`CompileStatus` is `skipped | busy | queued | running | succeeded | failed` (`types.ts:117-125`), and
`busy`, `skipped`, `succeeded`, `failed` are all TERMINAL
(`docs/openapi/ingest.openapi.json:1671`) — a `busy` half never transitions onward, by design.

Per dimension: `compile.dimensions[k]` is `JobCompileDimension` (`types.ts:202`) with `dimension`
(`:204`), `state` (`:206`) and optional `counts` (`:220`). The dimension's own `state` is
`JobCompileStepState = Omit<CompileDimensionState, "stage"> & { stage?: JobCompileStep }`
(`types.ts:171-174`), and the phase-level fact it reports is
`readonly state: "succeeded" | "failed"` (`packages/wiki/src/dimensions/compile-phase.ts:50`).

### 1.4 The ingest half

`IngestStatus` is `queued | running | succeeded | unchanged | failed`
(`packages/wiki/src/services/ingest/jobs/types.ts:92-98`). `unchanged` is a DISTINCT terminal state
and not success — a re-ingest of identical content wrote nothing and journalled nothing
(`docs/openapi/ingest.openapi.json:1643`). "Why this job is where it is" arrives separately as
`statusReason { reason, kind: "observed" | "derived" }` (`types.ts:1395-1405`, member at
`types.ts:1357`), and a derived reason is this read's inference rather than a reported fact
(`types.ts:1387-1393`).

### 1.5 The gate facts that qualify every count

- `lint.blocked` (`types.ts:986`) states whether lint refused the run, because `ingest.status:
  failed` is also what an unreadable source settles (`types.ts:979-985`).
- `lint.verdict` (`types.ts:925`) carries the whole `LintDecision` union, `proceed` included
  (`types.ts:918-924`).
- A dimension's `blocked: false` is **not** a pass: the wiki dimension does not participate in the
  gate at all, `BLOCKING_DIMENSIONS` is `["kg"]`
  (`packages/wiki/src/dimensions/blocking-eligibility.ts:40`), and "found nothing grave" and "would
  not block even if it did" are different claims (`types.ts:512-517`).
- `omittedCount` (a page's or the reported list's) and `omittedQuestions` (the questions bound's)
  are two measurements of two lists, never one number (`types.ts:617-626`).

### 1.6 The standing of our published OpenAPI artifact: it lags a hand-written client too

`JobLintState` in `docs/openapi/ingest.openapi.json` declares exactly five members —
`verdict`, `findingsByThreat`, `findingCount`, `untieredCount`, `blocked` (schema at
`docs/openapi/ingest.openapi.json:1824`, required list at `:1829-1835`) — and `IngestJob.lint` points
at that schema (`docs/openapi/ingest.openapi.json:1949-1953`). Those five are its whole property set
(`:1827-1834`), not a required subset of a larger one.

The three counts this section rests on, counted on each side rather than recalled:

| side | `JobLintState` members declared | where |
|---|---|---|
| **our artifact** | **5** — the five named above | `docs/openapi/ingest.openapi.json:1829-1835`, properties `:1827-1834` |
| **our record** | **9** on the interface itself — the same five plus `byDimension?`, `findingsByDimension?`, `unstampedCount?`, `lintRuns?` — and it inherits `steps?` from `JobLintSteps` | `types.ts:916`, members at `:925`, `:946`, `:955`, `:977`, `:986`, `:1023`, `:1071`, `:1083`, `:1141`; inherited `steps?` at `:866` |
| **the panel's hand-written mirror** | **9** — the same nine members, with `untieredCount` optional there and required here, and no `steps` | measured in the panel's repository; this file does not read it (Log, L5) |

So the artifact is not merely lagging OUR record: it declares five members where a client in another
repository hand-wrote nine. `byDimension`, `findingsByDimension`, `lintRuns`, `steps` and
`contradictions` are absent from the artifact entirely while present on our record (`types.ts:1023`,
`:1071`, `:1141`, `:866`, `:541`). An artifact a hand-written client has already overtaken is not
the contract of record — which is the fact §5 Q1 rests on, and a fact about this artifact's standing
here rather than a statement about that client.

**And it may be STRICTER THAN REALITY, which is the half that matters more.** The panel side read our
durability record on its own and made the point; it is their finding about our artifact, not a
preference of ours. `wiki.ingest_job.payload` is a whole-snapshot JSONB written on each transition
(`packages/wiki/src/services/ingest/jobs/job-store.ts:98-115`, `payload = excluded.payload`) and
**never backfilled**: nothing rewrites an old payload to add a member that did not exist when it was
written, and a settled row never transitions again. Our own record says so — `a record written before
this member existed carries NO untieredCount at all while this type declares it present`
(`types.ts:966-975`). The one path that removes such a row is the operator's explicit versioned
delete (`job-store.ts:227`); the reaper settles and never deletes (`types.ts:413`, `:489`).

The artifact nevertheless lists `untieredCount` among five **required** members
(`docs/openapi/ingest.openapi.json:1829-1835`), so it requires a member that a legitimately
pre-existing row can lack. **That problem is ours, not the panel's:** our record declares
`untieredCount` REQUIRED (`types.ts:977`, and per dimension at `:422`) for a payload that can
definitely lack it, so our type cannot describe our own payload. `unstampedCount` is a different
case and shows the same artifact divergence — optional on our record (`types.ts:1083`) and absent
from the artifact's five altogether. The panel's `untieredCount?` and `unstampedCount?` are therefore
correct defensive typing against our durability record and our own over-tight declaration, not drift
and not two repositories disagreeing.

The artifact is also not a source of truth for where members live: its own `x-source` pointers do not
resolve in this tree — `docs/openapi/ingest.openapi.json:1897` names
`packages/wiki/src/services/ingest/jobs/types.ts:321` for `IngestJob`, declared at `types.ts:1305`,
and `:1827` names `types.ts:554` for `JobLintState`, declared at `types.ts:916`.

## 2. What the panel must DERIVE, never receive

Each rule below exists because the wire deliberately refuses to state the conclusion. The pattern is
uniform: the record carries **evidence plus its own completeness marker**, and a panel that renders
the conclusion instead of the marker publishes a claim nobody made.

**D1 — There is no `partially_failed`, and the panel must not invent one.** The compile half's
aggregate status is BINARY and DERIVED: any compiled dimension that failed makes the half `failed`,
otherwise `succeeded` (`odd/tasks/kg-compile-phase.md:111`, decided there as S12.a). The derivation
lives where the half settles (`packages/wiki/src/services/ingest/jobs/compile-half.ts:150`,
`:174`), and `"succeeded" | "failed"` is the phase's whole vocabulary
(`packages/wiki/src/dimensions/compile-phase.ts:43`, `:50`). *Reason:* a third state would be the
summary that replaces the per-dimension detail (`compile.dimensions[k]`), which is exactly what
S12.a forbids; a mixed run reads `failed` and the dimension that succeeded keeps its own entry and
its own lint.

**D2 — The three lint facts get one spelling each, and no fourth.** Read `lint.steps[k].status` and
render exactly one of:

| fact | wire | the one spelling |
|---|---|---|
| triggered, no result yet | `pendiente` or `running` (`types.ts:840-841`) | *pending / running* — two states of ONE fact, never a result |
| ran to a result | `complete` (`types.ts:842`) | *ran* — and the result is read off the counts beside it |
| never ran | `no-ejecutado` + `reason` (`types.ts:843-847`) | *not executed*, with its reason |

*Reason:* `types.ts:830-838` names the three facts and forbids collapsing them: `"Aún no llegó" is
never no-ejecutado, and never a zero` (`types.ts:837`). A panel that spells `pendiente` and
`no-ejecutado` alike tells a user to wait for something that will never happen, and one that spells
`no-ejecutado` as `complete` tells them a linter ran.

**D3 — A not-executed lint is never a zero.** On `no-ejecutado`, render the reason and no counts. The
step itself carries no counts at all (`types.ts:824-830`); the counts a panel would otherwise draw sit
on the dimension's `byDimension` entry, where they are *the zeros nothing looked for*
(`types.ts:480-481`); the per-dimension entry's `skippedReason` is the ONE reason, so the panel reads
it from there rather than from a count (`types.ts:993-1001`). The same rule governs the settled
`measurement` member: `not-run` carries no reason and no detail because `skippedReason` already
answers why (`types.ts:444-452`, `types.ts:800-806`), and its counts are not a measurement
(`types.ts:461-467`). *Reason:* zero is a measurement elsewhere on this record (`findingCount: 0`
under `complete` IS "found nothing", `types.ts:836`), so the same glyph cannot carry both meanings.

**D4 — Absence is UNKNOWN; `evaluated` with empty lists is a verified clear.** Two strings, never one:
`contradictions` absent — or `status` absent on an old row — renders *unknown / not assessed*
(`types.ts:469-485`, `types.ts:532-540`), while a PRESENT `evaluated` with empty `questions` and
`reported` renders *assessed, and consistent* (`types.ts:533-539`, `types.ts:649`). *Reason:* the
reducer names the exact defect this rule prevents — a panel reading only the two empty lists would
render the failed case as `sin contradicciones (verificado)`
(`lint-findings.ts:328-334`). Absence is a fact about the RECORD'S AGE, never about the graph
(`types.ts:469-473`), and the same key-presence rule governs `lint` itself
(`types.ts:1320-1327`), `byDimension` (`types.ts:1016-1022`), `findingsByDimension`
(`types.ts:1042-1057`), `measurement` (`types.ts:469-485`) and `lintRuns` (`types.ts:1094-1100`).

**D5 — The two omitted counts are two labels.** `omittedQuestions` ("N more questions withheld") and
`omittedCount` ("N more rows not listed") are never summed, and the sum is never rendered as a single
"omitted": they measure different lists, and one shared number makes "what was left out" ambiguous
exactly when it matters (`types.ts:621-626`). *Reason:* `omittedCount: 0` beside `omittedQuestions: 3`
is a true and important reading; one merged number destroys it.

**D6 — A dimension's counts without its status are not a measurement.** Every count a panel draws
belongs to a `DimensionLintState`, and the marker that qualifies it lives on that same object so that
whoever draws the count cannot miss it (`types.ts:424-436`); on `not-measured` the counts are a FLOOR,
not a corpus total (`types.ts:461-467`). *Reason:* a floor drawn as an exact number is a false
statement about a corpus nobody finished walking.

**D7 — `blocked: false` is not a pass.** Report-only is its own rendering (`types.ts:512-517`), and a
wiki finding never refuses a run (`docs/ingest-lint-contract.md:330-337`). *Reason:* the two claims
share no glyph: one says "found nothing grave", the other says "could not have blocked".

**D8 — The token is a handle, never a disposition.** `questions[].token` is present *while the block
is OPEN* and absent once a human answered it, and an answered `HIGH` stays listed and stays
answerable by `findingId` (`types.ts:573-580`, `types.ts:585`). *Reason:* a panel that greys out or
hides a question without a token hides a decision that still exists; a panel that treats the token as
"you may proceed" reads a handle as a verdict. See §4 for why it is also not a door.

## 3. The doctrine the panel now has to express

`docs/contradiction-false-positives.md` is the source; this section is only its translation into
rendering terms. The policy is a **fallback with three outcomes, not a rigid one**
(`docs/contradiction-false-positives.md:28-38`), and the criterion that chooses between them is one
question asked of the finding itself: *can a human ruling on the ingested artefact make this
proceed?* (`:50-58`).

| disposition | what it IS | what the panel draws | cite |
|---|---|---|---|
| **AUTO-RESOLVE** | the evidence settles it: window, context, declared non-exclusivity, a compatible modality pair | **nothing** — no row, no tier rise, no question. The conflict never reaches a human | `:34-38` |
| **ASK** | a ruling *on this artefact* could unblock it | a **question with a token**: what is wrong, what must change, and the handle that answers it | `:39-42` |
| **ABORT** | the remedy lies outside the artefact — an undeclared rule, a fused identity, a fragment the document does not hold | a **refusal with no token and no action**: the reason named, no question asked | `:43-46` |

The rules the panel owes the doctrine:

**R1 — The dominant disposition must look like the dominant disposition.** AUTO-RESOLVE is the
majority path and must remain it (`:36-38`), so the panel's contradiction surface is quiet by
default: nothing to draw is the *expected* rendering, not an empty-state failure.

**R2 — A finding a ruling cannot fix must never render an action.** `a finding a ruling cannot fix
must never mint a token` (`:63-65`): a token promises "answer this and we continue". Therefore any
control the panel offers (answer, justify, reject, "resolve") must be reachable only where a handle
exists, and a refusal must never show a disabled-looking action as if a ruling were possible
(`:43-46`).

**R3 — The tier alone does not choose the door, so the tier alone must not choose the glyph.**
`The tier alone no longer decides the door` (`:60-61`), `an ABORT and an ASK can sit at the same tier,
which is why the tier alone must not open the door` (`:117-118`). The panel may colour by `threat`
(`types.ts:596`, `types.ts:560`) and must not derive "answerable" from it.

**R4 — The two questions stay apart.** "Is this a contradiction at all?" and "which assertion
prevails?" are different questions and neither answers the other (`:70-79`). The panel shows ONE
surface for a judged contradiction and must not present its own confirmation as an answer to either.

**R5 — "Starved" is a rendering fact too, not a footnote.** A mechanism that exists and cannot fire is
indistinguishable from one that does not exist (`:81-87`), and the doctrine's table records five of
eight cases starved (`:96-111`, summary at `:113-127`). So the panel must not caption a
judged-and-clear contradiction surface as if the eight classes were being enforced: today it shows what
the assessment judged, not what the eight classes would have settled.

## 4. What the two-door refusal will need when it lands — and what must not be drawn now

**Registered, NOT implemented.** `docs/contradiction-false-positives.md:131-141` registers the
disposition split at the compile door and explicitly refuses to size it; the open question recorded
there is whether a disposition needs a wire member of its own or whether the existing
pending-resolution machinery carries it (`:138-141`).

**What exists today, and why it is one door.** The compile's refusal is a single class,
`KgCompileRefusal` (`packages/wiki/src/dimensions/kg/compile-refusal.ts:49`), thrown inside the
transaction that can undo it (`packages/wiki/src/dimensions/kg/index.ts:1110`), and the gate that
produces it is tier-only: `blocks = threatOf(finding) === "HIGH"`
(`packages/foundation/src/lint-verdict.ts:147`, used at `:200`). The doctrine names this as the
rigid fallback it replaces (`:60-67`).

**So: a `HIGH` question carries a `res_` token today, and no run continues from the answer.** The
token lives on the question member itself — `questions[].token`, `types.ts:585` — so it is present
even on a run whose `ingest` and `compile` both report `succeeded`. That is measured, not recalled:
`odd/tasks/kg-claim-polarity.md` **L5** (commit `3e87c3c2`) drives the real job runner with only the
extraction and the model replaced, reads the settled record back, and finds
`lint.byDimension.kg.contradictions.questions[0]` holding `threat: "HIGH"` and a store-minted `res_`
token beside `ingest.status: "succeeded"` and `compile.dimensions.kg.state.status: "succeeded"`.
**A token therefore EXISTS. What does not exist is a run that continues from the answer:** the
compile is withheld and answered later (`compile-block-refusal.ts:11`, `:30-35`), and the ingest is
rolled back and re-driven — so a ruling closes a block, and never resumes the run it was asked
about.

Nothing in the record states a disposition either: the whole vocabulary a contradiction carries is
the three arms of `JobContradictionState` (`types.ts:658-674`) plus the question members in §1.1. The
two-door design question is therefore ***does the run wait?***, and not *is there a token?* — the
token question is settled, and this file's first version settled it the wrong way round.

**The panel must still not draw an ASK arm — for the corrected reason.** Not because there is no
token, but because there is no continuation: an ASK arm renders "answer this and the run continues",
a promise the wire does not make. The panel may render the handle it receives; it must not render
the continuation it does not, and drawing that visual is still inventing the producer.

**How to keep the two doors visually distinct once they exist, without inventing a field now.** The
panel reserves the shape, not the data:

- **Where it reads the door from, when the door exists:** the finding's own shape and remedy, never a
  tier table (`:50-58`) — i.e. the panel branches on what the wire says about *that finding*, and the
  wire does not yet say it.
- **What is available today to distinguish outcomes without lying:** handle presence — and the two
  handle sites are NOT the same site, so the panel must never read one as evidence about the other.
  A **question's** token exists for a `HIGH` question (`questions[].token`, `types.ts:585`), and it is
  the handle D8 governs. A **refusal's** token is a different handle: `pending.tokens[]` on the
  compile-block refusal (`packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:67`) and
  the token-bearing sync refusal body (`docs/openapi/ingest.openapi.json:2079`, `:2112`) are emitted
  only for a **holdable cause, which no cause reaches today** — every refusal that door sends today
  is the structural shape, `pending: null` (`docs/openapi/ingest.openapi.json:2079`). What the job
  record contributes is narrower still: the async job path records the block as a failed ingest whose
  message carries no token at all (`docs/high-threat-resolutions.md:115-117`), which is a statement
  about *that message* and not about the record. The earlier reading held that this silent payload
  settled the door question; L5 measures otherwise. The panel may render handle presence as
  "answerable by token" versus "not answerable by API" — which is what the sync refusal body already
  instructs a client to do (`docs/openapi/ingest.openapi.json:2112`).
- **What that difference is NOT:** the disposition. A token today answers a block whose run has
  already ended — the compile is withheld and answered later (`compile-block-refusal.ts:30-35`), the
  ingest is rolled back and re-driven — so "answerable" must never be captioned "answer this and the
  run continues".
- **The reserved slot:** one component with two modes, both rendering `refused`, differing only in
  whether a handle is shown, and a caption that today reads *refused — the ruling does not resume
  this run*. The ASK mode stays undrawn until it has a producer. When the two-door slice lands, the
  ASK mode gains its question body and its continuation promise — and the ABORT mode keeps its
  tokenless shape. Nothing in the panel's data model changes if the disposition arrives as a member;
  nothing breaks if it arrives as an existing handle convention, because the panel already branches
  on handles.

## 5. Open questions for the AgentDocumentor Lead

Q1 is closed rather than open, and stays in place so the numbering of the rest does not move. The
remaining questions are answerable from that repository, and none asks for anything to be built
here.

1. **Which surface does the panel type against — the published OpenAPI artifact or the TypeScript
   record? — Q1 is CLOSED, by human decision, and closed on evidence rather than on authority: the
   contract of record on the panel's side does not exist as an artifact.** There is no published
   schema and no generated client in that repository; its types are hand-written mirrors of the
   members it needs, and the payload enters by cast rather than by decoding (Log, L5). There was
   nothing there to resolve, so the decision forbade nothing that existed — it confirmed the shape
   that already was. Our artifact stays untouched: `DELETE /stacks/:stackId/sources/:identity` will
   not be published there, and nothing else is added to it to carry state for the panel. The five
   members it omits — `byDimension`, `findingsByDimension`, `lintRuns`, `steps`, `contradictions` —
   being absent from an artifact nobody generates from is not a contract gap for this repository to
   close.
2. **Does the panel distinguish an absent `lint` key from a present `lint` with an empty
   `findingsByThreat`?** The wire requires that distinction (`types.ts:1320-1327`) and a client that
   defaults a missing key to "clean" inverts it.
3. **Where does the panel currently obtain a token, if anywhere?** The job payload carries none for a
   blocked ingest (`docs/high-threat-resolutions.md:115-117`); the sync refusal and the listing
   routes do. Does the panel read the job record only, or does it join the pending-resolution
   listing?
4. **Is the contradictions view keyed on one dimension or on all of them?** The member lives per
   dimension (`types.ts:541`) and today only the `kg` dimension's assessment produces it
   (`types.ts:523-530`). Does the panel render `lint.byDimension[*].contradictions`, or does it assume
   `.kg`?
5. **Does the panel already render a count when a dimension's `measurement` is absent?** Absence is
   UNKNOWN, never `complete` and never clean (`types.ts:469-485`), so a panel that draws the count
   regardless is drawing a floor as a total.
6. **Does the panel have a slot for the second omitted count?** If one "N omitted" label is all the
   layout supports, say so: `omittedQuestions` and `omittedCount` would then have to be merged on
   screen, which is a rendering decision that weakens a stated wire distinction
   (`types.ts:621-626`).
7. **Does the panel read `compile.status` alone anywhere?** A mixed run reads `failed` while a
   dimension keeps its own success (`odd/tasks/kg-compile-phase.md:111`) — a single-status view of
   that run is a view of a state the wire does not mean.
8. **If a disposition member lands on the wire, would the panel branch on the field, or keep
   branching on handle presence?** The doctrine leaves this open on purpose
   (`docs/contradiction-false-positives.md:138-141`); the panel's answer decides which side of that
   question is cheaper, and the answer belongs to that repository.

## Before the slice list: the sentence the retracted-state slice exists for

**Absence from a live list is exactly what never-existing looks like**, so a retracted list alone reproduces the defect D1=A was chosen to fix.

That sentence is the reason the observability unit exists, and it belongs in the plan rather than in a
report. D1=A chose a mark instead of a delete so that "removed" stays distinguishable from "never
ingested". If the only read a panel can make is the filtered live listing
(`packages/wiki/src/dimensions/wiki/source-documents-store.ts:457`, `:466`), then the rendered evidence
of that distinction is that listing's silence — and silence is exactly what a never-ingested source
produces too. A panel built on that list is correct about the wire and wrong about the world, so the
wire has to learn to say the state before any surface draws it.

## 6. The executable slice list, ordered by dependency

This section replaces the advisory "recommended order" it used to carry. Each slice states five
things, visibly labelled: **(i) Reads** — the exact wire members, each cited `path:line` in this tree,
or marked **THEIRS** when the panel hand-writes the mirror and this file has not read that repository;
**(ii) Acceptance** — statements a reviewer can look at and call pass or fail; **(iii) Must NOT be
drawn** — the specific wrong picture the slice forbids; **(iv) Ours (wire) or theirs (rendering)** —
exactly one label per slice; **(v) Depends on** — the slice ids it cannot start before, or `none`.

Ordering is dependency-first, and smallest-first only among slices that depend on nothing else. The
list is not a serial queue: slices 3 through 8 depend on no other slice and may proceed in parallel
with the blocked chain in front of them. All six facts the previous version of this section carried
survive as slices — slices 3 to 8 are those six, unchanged in substance — plus one new wire slice
(slice 1) and the rendering slice that consumes it (slice 2).

### Slice 1 — `WikiStatus.sourceDocuments`: the wire learns to say "retracted"

**(iv) Ours (wire).**

**(v) Depends on: none.** It is the prerequisite of slice 2 and of every surface that renders a
source's presence or absence; nothing in this list must land before it.

**Status: BLOCKED — on the observability unit landing, not on a decision.** The member's name and
shape are DECIDED (below). What does not exist yet is the code that produces it, so a panel cannot
render "removed" today for a reason that is about this repository and not about the decision.

#### The decided member

```ts
readonly sourceDocuments?: ReadonlyArray<{ readonly identity: string; readonly state: "live" | "retracted" }>
```

A new optional member on `WikiStatus` (`packages/wiki/src/status/collect.ts:49`). Optional is not a
formality — it is what keeps every existing `WikiStatus` payload legal, and it is what creates the
first of the four readings below.

#### Why the shape is what it is, in the terms a reader would otherwise re-litigate

- **`sourceDocuments`, not `sourceStates`.** The name states the POPULATION, not the adjective. The
  trap in this feature is two populations that look alike: `sources` counts files on disk, and
  `sourceDocuments` reports stored rows. A reader who sees both names in one payload can no longer
  silently reconcile them, because neither name pretends to be the other. The word is already this
  tree's word for the seam — `SourceDocumentListing` (`collect.ts:219`) over `listSourceDocuments` —
  so the member inherits a name a reader of the code can find.
- **An array, not a map keyed by identity.** Identity is data the client also wants to display, not a
  dictionary key, and identities are paths. **Sorted ascending by `identity`**, so the render is
  stable and a test can pin the order rather than hope for it.
- **`state` is a closed two-value union** — `"live" | "retracted"` — with no third value. A third
  value would be the panel's problem promoted into the wire; the third answer a caller actually needs
  ("never ingested") is expressed by the identity's ABSENCE from the array, which is why the array is
  the population and not a boolean per row.

#### The comparator: code-unit, never `localeCompare`

The sort is by **code-unit comparison**. This tree already made that decision for an ordering two
hosts must agree on: "The comparison is by CODE UNIT on purpose. `localeCompare` would make the key
depend on the host's collation, and then two machines computing "one" key would disagree about which
arrangement they hashed" (`packages/foundation/src/contradiction-key.ts:30-32`), restated as a
governing rule at `docs/high-threat-resolutions.md:333` ("plain code-unit comparison, not
`localeCompare`, so two hosts cannot disagree about a key"). **Two hosts must not disagree about an
ordering**, and a panel that re-sorts what the wire ordered is a second host.

What that precedent is NOT: an importable helper. `compareCodeUnits` in that file
(`contradiction-key.ts:68`) is **module-private and not exported**, and the tree carries private
copies of the same three lines (also at
`packages/llmwiki-kg/ts/src/core/contradiction/candidates.ts:109`, `changeset.ts:83`,
`node-candidates.ts:269`, `packages/llmwiki-kg/ts/src/core/registry/evidence.ts:63`,
`packages/llmwiki-kg/ts/src/core/semantic/pair.ts:42`). So the slice takes the ordering RULE — an
explicit code-unit comparison, `left < right`, or the default `Array.prototype.sort` on strings — and
not a dependency. Do not reach for `localeCompare`; it is the one comparator whose answer changes by
machine.

#### (i) Reads

Slice 1 is the writer side, so its reads are the members it must read and the members it must leave
alone:

| what | as it appears in this tree | cite |
|---|---|---|
| the member it adds | `export interface WikiStatus {` | `packages/wiki/src/status/collect.ts:49` |
| the scalar that must not change | `sources: number;`, built as `sources: listedSourceCount` | `collect.ts:62`, `:322` |
| the populations comment that already says so | "counting ROWS fixed that one case and broke the three where rows and files differ (a hidden dot-file, a config-excluded source, a row whose projected file was deleted)" | `collect.ts:317-321` |
| the listing seam's method | `list(): Promise<Array<{ sourceIdentity: string; contentHash: string; content?: string }>>;` | `collect.ts:219`, `:230` |
| the seam's Stack arm | `fn({ list: async () => listSourceDocuments(db, stack.stackId) })` | `packages/wiki/src/dimensions/wiki/page-source-seam.ts:150`, `:160-161` |
| the filter that hides the mark | `where stack_id = ${stackId} and retracted_at is null` | `packages/wiki/src/dimensions/wiki/source-documents-store.ts:457`, `:466` |
| a three-state read that ALREADY exists | `sourceRetractionState(db, stackId, source): Promise<SourceRetractionState>`, returning `"ingested" | "retracted" | "absent"` (`:75`) | `source-documents-store.ts:378`, `:386-392` |
| who calls that read today | the `DELETE` handler, to decide refusal versus idempotent answer | `packages/api/src/host/api-retraction.ts:241`, `:243-247` |
| the reversal that must stay | `retracted_at = null` in the re-ingest upsert | `source-documents-store.ts:296` |
| the mark | `markSourceRetracted`, `set retracted_at = now() ... and retracted_at is null` | `source-documents-store.ts:337`, `:346-348` |
| the public surface that must carry it | `server.registerTool("wiki_status"` … `collectStatus(root, { pageScan, sourceDocuments, env })` | `packages/wiki/src/mcp/wiki-read-tools.ts:409`, `:430`, `:434` |
| the key-omission precedent to follow | `warnings?: ReadSurfaceWarning[]` — "ABSENT (key omitted) for a healthy project, so a clean status envelope is byte-identical" | `collect.ts:93`, `:101` |

**The measurement that reframes this slice, stated precisely.** No public read carries a per-identity
state. That is narrower than "no read touches `wiki.source_documents`", and it is the version this tree
supports: the listing seam DOES query that table, through `listSourceDocuments`, and it filters
`retracted_at is null` (`source-documents-store.ts:466`), so a retracted row leaves no trace at all in
the answer; and the one read that can distinguish the three answers — `sourceRetractionState` (`:378`)
— is called only from the retraction write handler (`api-retraction.ts:241`) and from that store's own
tests, never from a read surface. So the state is *queryable* and *unreachable*, which is why the
member is the least change: one unfiltered store read plus one new method on the existing listing
seam, and nothing else.

#### (ii) Acceptance — five readings, one assertion each, plus two structural assertions

Every reading below is established by an assertion through the public surface, the same way the tree
already calls this tool: `callTool(buildServer(root), "wiki_status", { stackId })`
(`packages/api/src/host/api-source-retraction-both-dimensions.test.ts:281`, harness imported at
`:71`). Each assertion names the value it must reject, so reverting the behaviour fails it.

| # | given this payload | the caller must read | the assertion REJECTS |
|---|---|---|---|
| 1 | **member absent** (key omitted — no Stack, file backend, or a record written before the member existed) | UNKNOWN — nothing can be told about any identity | `[]`, `undefined`-coerced-to-empty, or any "never ingested" answer |
| 2 | **member present, the identity not in the array** | never ingested (verified) | UNKNOWN, `retracted`, or `live` |
| 3 | **member present, `state: "live"`** | live | never-ingested, or `retracted` |
| 4 | **member present, `state: "retracted"`** | retracted ("removed") | never-ingested, or live |
| 5 | **after re-ingest of the same identity** | `live` again | any sticky `retracted`, which would pin a one-way door nobody asked for (`source-documents-store.ts:296`) |

Reading 1 is the one that matters most, and it is the reason the member is optional. **"Member
absent" read as "never ingested" is the failure that makes this feature invisible while appearing to
work**, because it reproduces D4's defect one level down: a whole-payload absence (the record's age)
is silently answered as a verified statement about one identity (the graph's content). The five
readings are not three plus two conveniences; they are two different absences, plus two states, plus
the reversal.

**None of the five needs inspection instead of an assertion.** Reading 1 is producible, not
hypothetical: with no Stack configured the seam hands `collectStatus` an absent listing
(`collect.ts:241-243`), so the member must be OMITTED from that payload rather than emitted as an empty
array — and that is an assertion on the returned `WikiStatus`, following the `warnings?` precedent that
already omits a key rather than filling it (`collect.ts:93`, `:101`).

Two further assertions, because without them the member could be implemented wrongly and still pass
all five:

6. **`sources: number` is UNCHANGED across the delete.** Otherwise the member could have been
   implemented by quietly changing what `sources` counts — the same trap in a different disguise, and
   the one the current derivation's comment exists to prevent (`collect.ts:317-322`).
7. **The array's ORDER is asserted against a two-identity fixture**, so a future unsorted read fails
   in the test rather than in a panel. Two identities, chosen so code-unit order and locale order
   differ if the fixture is ever swapped for a locale-sensitive pair.

#### (iii) Must NOT be drawn

On screen this slice draws nothing at all — it adds no pixel. What it forbids is the SHAPE that would
make slice 2's wrong picture computable at the wire level:

- **No scalar that prefilters one population against the other.** No `liveSourceCount`, no
  `retractedCount`, nothing a panel could subtract `sources` from to publish a number nobody computed.
- **No widening of the existing listing.** `listSourceDocuments` keeps its `retracted_at is null`
  filter (`source-documents-store.ts:466`), because that filter IS the retraction mechanism: the
  compile's change detector treats an identity missing from this list as a deleted source
  (`:448-455`), so a retracted source listed here would compile as live forever and the removal would
  do nothing at all.
- **No new route and no new tool.** The state arrives on a payload the panel already reads.

#### The three candidate shapes, cheapest first

- **S1 — DECIDED: one optional member on `WikiStatus` carrying per-identity state `live` |
  `retracted`.** Cost: one unfiltered store read plus one new method on the existing listing seam;
  existing `list()` semantics untouched; no new route, no new tool; it does not change what
  `sources: number` counts. This is the cheapest shape that satisfies D1=A's requirement and the
  "optional member on an existing payload" rule (§1.6, Q1).
- **S2 — REJECTED: a separate list of retracted identities only.** Two lists can disagree, and then
  the panel decides which one is true — a judgement the wire should have made. A design that makes the
  client adjudicate a fact is not cheaper than one that states it.
- **S3 — REJECTED: putting the state on the source-listing read the compile path uses.** More blast
  radius than a status read, for no wire-level gain: the compile path is where a wrong answer silently
  changes what gets compiled, and the panel does not read it.
- **The trap, NOT an option — rejected on RISK, not on cost: widening the existing `list()` to include
  retracted rows.** It is the cheapest diff in the tree and it is forbidden because it is a HIGH-RISK
  change to a live behaviour nobody asked to change: `wiki_status`'s own orphan answer is derived from
  that listing — `collectStatus(root, { pageScan, sourceDocuments, env })`
  (`packages/wiki/src/mcp/wiki-read-tools.ts:430-434`) feeds the freshness snapshot
  (`collect.ts:243-256`), whose classification produces `orphanedPages` (`collect.ts:285`, `:326-327`)
  — and an existing test pins exactly that consequence:
  `expect(after.status.orphanedPages).toContain(ALFA_SLUG)` and
  `expect(after.status.orphanedPages).not.toContain(BETA_SLUG)`
  (`packages/api/src/host/api-source-retraction-both-dimensions.test.ts:367-368`, in the test at
  `:358`). Widening the list would make the deleted source's page stop reading orphaned, which is a
  correct behaviour today.

#### The block, named so a reader can reason about it

- **Measurement owed: none any more.** The shape is decided (S1, above). The remaining gate is the
  unit itself — code, not information.
- **Who owes it:** the Lead, on branch `feat/source-retracted-observable`; the human decided the
  shape, so naming and meaning are settled and the Lead is not waiting on anyone.
- **What unblocks it:** that unit landing on `feat/source-retracted-observable` with the five
  observations proved through the public surface `wiki_status`
  (`callTool(buildServer(root), "wiki_status", ...)`, precedent at
  `packages/api/src/host/api-source-retraction-both-dimensions.test.ts:281`) — retracted reads
  retracted, live reads live, never-ingested reads neither, an omitted member reads unknown, and after
  re-ingest the same identity reads live again (`source-documents-store.ts:296`) — plus `sources`
  unchanged across the delete and the array sorted by code unit.

#### The artifact gap here is DELIBERATE, and must be read as such

`docs/openapi/ingest.openapi.json` is NOT being updated: by the human's decision it stays untouched,
so `sourceDocuments` will be **absent from the published artifact on purpose**. It is a "deliberately
omitted by decision", not an omission a reader should rediscover and file as a defect. That framing
is not politeness — rediscovery-as-defect is precisely how the five-member `JobLintState` became a
stale contract in the first place (§1.6): an artifact nobody maintains accumulates readers who treat
its silence as a finding. The panel types against the TypeScript record (§5, Q1), and that is what
makes the artifact's silence harmless there.

#### The scope rule one level down: no arithmetic across populations

`sourceDocuments.length` need NOT equal `sources`. `sources` counts files on disk (`collect.ts:62`,
`:317-322`); `sourceDocuments` counts stored rows. They coincide on most fixtures and they diverge
**exactly where this feature matters**: a file removed from disk whose row is retracted, or a row
whose file was never written. **No arithmetic across populations, ever.**

The near-equality is what makes this rule necessary rather than obvious: if the relationship is not
stated, the first panel author to see both members computes `sources - retracted` and publishes a
number **nobody computed** — and it will look right on every fixture where the two populations happen
to agree, which is most of them. The member's own doc comment in the code must carry the same
statement, so the rule sits where the implementer is.

### Slice 2 — The four readings of `sourceDocuments`, rendered without reconciling populations

**(iv) Theirs (rendering).**

**(v) Depends on: Slice 1.** A panel cannot render "removed" before the wire can say it.

#### (i) Reads

- `WikiStatus.sourceDocuments?: ReadonlyArray<{ identity: string; state: "live" | "retracted" }>` —
  ours, delivered by Slice 1; the interface it joins is `packages/wiki/src/status/collect.ts:49`.
- `WikiStatus.sources: number` — ours, `collect.ts:62`. Read for display only; see the prohibition
  below.
- `sourceDocuments[].state` must be treated as the closed union it is declared to be. There is no
  third value to handle, and a `default:` branch that invents one is a bug.
- The panel's own mirror of `WikiStatus` — **THEIRS**, and this file does not read that repository.
  Their ingest-job mirror was measured at `web/src/lib/ingest.ts` (`IngestJob:264`,
  `DimensionLintState:578`, `JobLintState:692`, payload entering by cast at `:2298`, recorded as Log
  L5); whether a `WikiStatus` mirror exists there, and at which line, is NOT established here and must
  not be cited as though it were.

#### (ii) Acceptance

| # | given this payload | the panel shows | and must not show |
|---|---|---|---|
| 1 | member absent (key omitted) | *unknown / not assessed* on the source-state surface | *never ingested* for any identity |
| 2 | member present, identity not in the array | *never ingested* | *unknown*, *removed* |
| 3 | member present, `state: "live"` | *live* | *never ingested*, *removed* |
| 4 | member present, `state: "retracted"` | *removed (retracted)* | *never ingested*, *deleted permanently* |
| 5 | after re-ingest of that identity | *live* again | any sticky *removed* |
| 6 | `sources: 2` beside a one-element `sourceDocuments` | both facts, each labelled with its population | any derived "1 removed", any netted "2 sources" |
| 7 | a two-identity array in code-unit ascending order | that order, as given | a `localeCompare` re-sort, whose answer can differ by host |

Reading 1's assertion is the load-bearing one: rendering an omitted member as *never ingested* is the
failure that makes this feature invisible while appearing to work.

#### (iii) Must NOT be drawn

- **No reconciliation.** Never a merged "sources" line, never a badge, ratio or total that nets
  `sources` against `sourceDocuments`. They are two populations and one screen line cannot be both.
- **No *never ingested* on an omitted key.** The whole payload being old is not a statement about one
  identity.
- **No third state glyph** — no "deleted", "purged", "archived" — because the wire's union has two
  values and the third answer is absence, not a word.
- **No "removed forever"**, which would deny the reversal the wire guarantees
  (`source-documents-store.ts:296`).

### Slice 3 — The lint-step labels: three facts, one spelling each

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| `IngestJob.lint?` | `readonly lint?: JobLintSteps | JobLintState;` | `types.ts:1328` |
| `lint.steps?` | `readonly steps?: Readonly<Partial<Record<DimensionName, JobLintStep>>>;` | `types.ts:866` |
| not arrived | `{ readonly status: "pendiente"; readonly startedAt: string }` or `{ readonly status: "running"; readonly startedAt: string }` | `types.ts:840-841` |
| ran | `{ readonly status: "complete"; readonly endedAt: string }` | `types.ts:842` |
| never ran | `{ readonly status: "no-ejecutado"; readonly reason: JobLintSkipReason; readonly detail?: string }` | `types.ts:843-847` |
| the reason union | `export type JobLintSkipReason = "compile-failed" | "dimension-skipped";` | `types.ts:821` |
| no counts by construction | the step carries no counts and no findings | `types.ts:824-830` |
| the rule in one sentence | `"Aún no llegó" is never \`no-ejecutado\`, and never a zero.` | `types.ts:837` |

Their mirror of the enclosing types (`JobLintState:692`, `DimensionLintState:578` in
`web/src/lib/ingest.ts`) is **THEIRS** and not verified here (Log L5).

#### (ii) Acceptance

- Given `steps.kg.status: "pendiente"`, the row reads *pending* and shows **no counts**.
- Given `"running"`, the row reads *running* and shows no counts; both are the one fact "no result
  yet", never a result.
- Given `"complete"`, the row reads *ran*, and any count beside it is drawn from the same dimension's
  `byDimension` entry, not from the step.
- Given `"no-ejecutado"` with `reason: "compile-failed"`, the row reads *not executed — compile
  failed*; with `"dimension-skipped"`, *not executed — dimension skipped*. The two reasons never share
  a label.

#### (iii) Must NOT be drawn

- `pendiente` and `no-ejecutado` spelled alike, which tells a user to wait for something that will
  never happen.
- `no-ejecutado` spelled as *ran* / `complete`, which tells them a linter ran.
- A **zero** anywhere on a `pendiente`, `running` or `no-ejecutado` row (`types.ts:824-830`, `:836-837`).

### Slice 4 — UNKNOWN versus verified clear on the contradictions member

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| `contradictions?` | `readonly contradictions?: JobContradictionState;` | `types.ts:541` |
| the two facts it separates | record age versus this dimension's assessment | `types.ts:532-540` |
| verified clear | `readonly status: "evaluated"` — empty lists here are a verified clear | `types.ts:649`, `:660-662` |
| no judgement | `readonly status: "failed";` with `readonly reason: string;` | `types.ts:663-669` |
| old row | `readonly status?: undefined;` — UNKNOWN, never clear | `types.ts:670-674` |
| absence is record age | | `types.ts:469-485` |
| the named defect | a panel reading only the two empty lists renders the failed case as `sin contradicciones (verificado)` | `lint-findings.ts:328-334` |

#### (ii) Acceptance

- Given `contradictions` absent, the surface reads *unknown / not assessed*.
- Given a PRESENT `{status: "evaluated", questions: [], reported: [], omittedCount: 0,
  omittedQuestions: 0}`, it reads *assessed, and consistent* — a different string.
- Given `{status: "failed", reason}`, it reads *not assessed — <reason>*.

#### (iii) Must NOT be drawn

- A green "no contradictions" shield on an absent or `failed` record.
- Two empty lists rendered as a verdict — the reducer names that exact defect
  (`lint-findings.ts:328-334`).

### Slice 5 — The two omitted counts as two labels

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| `omittedCount` | `readonly omittedCount: number;` — how many the cap dropped from `reported` | `types.ts:617` |
| `omittedQuestions` | `readonly omittedQuestions: number;` | `types.ts:626` |
| never one number | two measurements of two lists | `types.ts:621-626` |
| the producers | a withheld `MEDIUM` still lands in `reported` and increments `omittedQuestions` | `lint-findings.ts:396-407` |
| the cap | `MAX_FINDINGS_PER_DIMENSION` = `1000` | `lint-findings.ts:151` |

#### (ii) Acceptance

- Given `omittedCount: 0` beside `omittedQuestions: 3`, the panel shows *3 more questions withheld*
  and *0 more rows not listed* — two labels.
- Given both non-zero, it shows two counts; the sum never appears.
- Given both zero, it shows no "omitted" line at all rather than a merged `0`.

#### (iii) Must NOT be drawn

- One "N omitted" caption covering both lists.
- A summed total presented as "what was left out".

### Slice 6 — Per-dimension compile truth under a binary half

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| `IngestJob.compile` | member at `types.ts:1315` | `types.ts:301` |
| the status union | `CompileStatus = skipped | busy | queued | running | succeeded | failed` | `types.ts:117-124` |
| the terminal set | `busy`, `skipped`, `succeeded`, `failed` are all terminal | `docs/openapi/ingest.openapi.json:1671` |
| per dimension | `compile.dimensions[k]`: `dimension` (`:204`), `state` (`:206`), `counts?` (`:220`) | `types.ts:202` |
| the dimension's own state | `JobCompileStepState = Omit<CompileDimensionState, "stage"> & { ... }` | `types.ts:171-174` |
| the phase-level fact | `readonly state: "succeeded" | "failed";` | `packages/wiki/src/dimensions/compile-phase.ts:50` |
| the binary derivation, decided | any failed compiled dimension makes the half `failed` (S12.a) | `odd/tasks/kg-compile-phase.md:111` |

The panel's mirror of `IngestJob` (`web/src/lib/ingest.ts:264`) is **THEIRS**, not verified here.

#### (ii) Acceptance

- Given `compile.status: "failed"` with `compile.dimensions.kg.state.status: "succeeded"`, the kg row
  shows its own success beside a failed half — both visible at once.
- Given any payload, no string resembling `partially_failed` / `partial` exists anywhere on the compile
  surface.

#### (iii) Must NOT be drawn

- A failed half that erases, greys out or hides the dimension that succeeded.
- A third aggregate state invented to "explain" a mixed run — the summary that replaces the detail is
  exactly what S12.a forbids.

### Slice 7 — `blocked: false` as report-only, and `unchanged` as not-success

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| `lint.blocked` | `readonly blocked: boolean;` | `types.ts:986` |
| `false` is not a pass | false here does NOT mean this dimension passed the gate — it means it does not participate in it | `types.ts:512-517` |
| who may block | `const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];` | `packages/wiki/src/dimensions/blocking-eligibility.ts:40` |
| a wiki finding never refuses | | `docs/ingest-lint-contract.md:330-337` |
| the ingest union | `IngestStatus = queued | running | succeeded | unchanged | failed` | `types.ts:92-98` |
| `unchanged` is not success | a re-ingest of identical content wrote nothing and journalled nothing | `docs/openapi/ingest.openapi.json:1643` |
| `failed` is overloaded | `ingest.status: failed` is also what an unreadable source settles | `types.ts:979-985` |

#### (ii) Acceptance

- Given a wiki dimension entry with `blocked: false`, the panel reads *report-only* — never a pass, tick
  or shield.
- Given `ingest.status: "unchanged"`, the panel reads *unchanged — nothing was written* and offers no
  success affordance.

#### (iii) Must NOT be drawn

- A green check on `blocked: false`.
- A success tick on `unchanged`; neither terminal state shares a glyph with `succeeded`.

### Slice 8 — The token as a handle, not a door; the two-door component renders only `refused`

**(iv) Theirs (rendering).** **(v) Depends on: none.**

#### (i) Reads

| member | as it appears | cite |
|---|---|---|
| a question's handle | `readonly token?: string;` — the `res_` handle while the block is OPEN | `types.ts:585` |
| handle, not disposition | a token exists while OPEN; an answered `HIGH` stays listed and stays answerable by `findingId` | `types.ts:573-580` |
| no disposition in the vocabulary | the whole contradiction vocabulary is the three arms of `JobContradictionState` plus §1.1's question members | `types.ts:658-674` |
| a refusal's handle, a different site | `readonly tokens: readonly string[];` on `pending` | `packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:67`, `:30-35` |
| today's refusal is the tokenless shape | `pending: null` | `docs/openapi/ingest.openapi.json:2079` |
| what the body instructs a client | handle presence means "answerable by token" versus "not answerable by API" | `docs/openapi/ingest.openapi.json:2112` |
| the async message carries none | the block is recorded as a failed ingest whose message carries no token | `docs/high-threat-resolutions.md:115-117` |
| one refusal class only | `export class KgCompileRefusal extends Error` | `packages/wiki/src/dimensions/kg/compile-refusal.ts:49` |
| the gate is tier-only | `const blocks = (finding: ThreatBearing): boolean => threatOf(finding) === "HIGH";` | `packages/foundation/src/lint-verdict.ts:147`, used at `:200` |
| the doctrine's rule | a finding a ruling cannot fix must never mint a token | `docs/contradiction-false-positives.md:63-65`, `:43-46` |

#### (ii) Acceptance

- Given a question with `token` present, the panel shows the handle **and** the caption *refused — the
  ruling does not resume this run*.
- Given a refusal whose body is `pending: null`, the panel shows the refusal with **no** answer control
  and the caption *not answerable by API*.
- No string anywhere in the panel states or implies "answer this and the run continues". That string
  must not exist.

#### (iii) Must NOT be drawn

- **No ASK arm** — and for the corrected reason: not because there is no token (a `HIGH` question does
  carry a `res_` token, even on a run whose ingest and compile both succeeded), but because there is
  no continuation. An ASK arm renders a promise the wire does not make.
- No disabled-looking action where no handle exists.
- No "answerable" badge captioned as continuation.

The reserved component keeps the shape: two modes, both rendering `refused`, differing only in whether
a handle is shown; the ASK mode stays undrawn until it has a producer.

## Evidence index

Wire vocabulary: `packages/wiki/src/services/ingest/jobs/types.ts:92`, `:117`, `:171`, `:202`, `:204`,
`:206`, `:220`, `:301`, `:393`, `:394`, `:422`, `:424`, `:444`, `:446`, `:461`, `:469`, `:480`, `:512`,
`:532`, `:541`, `:554`, `:556`, `:558`, `:560`, `:566`, `:573`, `:581`, `:583`, `:585`, `:596`, `:613`,
`:615`, `:617`, `:621`, `:649`, `:658`, `:660`, `:663`, `:670`, `:800`, `:808`, `:813`, `:821`, `:824`,
`:830`, `:836`, `:839`, `:840`, `:842`, `:843`, `:857`, `:866`, `:916`, `:918`, `:925`, `:946`, `:955`,
`:977`, `:986`, `:993`, `:1023`, `:1042`, `:1071`, `:1083`, `:1141`, `:1305`, `:1315`, `:1320`,
`:1328`, `:1357`, `:1387`, `:1395`.
Producers: `packages/wiki/src/services/ingest/jobs/lint-findings.ts:151`, `:328`, `:340`, `:396`,
`:402`; `packages/wiki/src/services/ingest/jobs/run.ts:461`;
`packages/wiki/src/services/ingest/jobs/compile-half.ts:150`, `:174`;
`packages/wiki/src/dimensions/compile-phase.ts:43`, `:50`;
`packages/wiki/src/dimensions/outcome.ts:55`;
`packages/wiki/src/dimensions/blocking-eligibility.ts:40`;
`packages/wiki/src/dimensions/kg/compile-refusal.ts:49`;
`packages/wiki/src/dimensions/kg/index.ts:1110`;
`packages/foundation/src/lint-verdict.ts:147`, `:200`;
`packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:30`, `:47`, `:50`, `:59`, `:67`,
`:69`.
Published contract: `docs/openapi/ingest.openapi.json:1641`, `:1643`, `:1671`, `:1824`, `:1829`,
`:1894`, `:1897`, `:1949`, `:2077`, `:2079`, `:2112`.
Prose: `docs/contradiction-false-positives.md:28`, `:34`, `:36`, `:39`, `:43`, `:50`, `:60`, `:63`,
`:68`, `:71`, `:80`, `:96`, `:113`, `:117`, `:131`, `:138`;
`docs/high-threat-resolutions.md:115`, `:117`; `docs/ingest-lint-contract.md:330`;
`odd/tasks/kg-compile-phase.md:111`.

## Log

- **L1 — the assignment, quoted verbatim (from the Lead, this session):** "write the UI plan for
  AgentDocumentor. Create ONE file and commit it. Run NO test, NO vitest, NO gate — a billed lane is
  running on this machine and must not be disturbed." Deliverable: `odd/tasks/agentdocumentor-ui-plan.md`,
  with (1) what the wire offers today, grounded `path:line` from this tree, quoting the type
  declarations; (2) what the panel must DERIVE, never receive, each as a rendering rule with its
  reason; (3) the doctrine from `docs/contradiction-false-positives.md` in UI terms — three
  dispositions and the rule that a finding a ruling cannot fix must never render an action; (4) what
  the two-door refusal will need when it lands, registered and NOT implemented, keeping the arms
  visually distinct without inventing fields; (5) the open questions for the AgentDocumentor Lead,
  answerable from their repository; (6) a recommended slice order, smallest first. Hard rules: every
  wire claim carries `path:line` in this tree, no code/tests/fixtures, and a rendering that needs data
  the wire does not carry becomes an OPEN QUESTION rather than a proposed member.
- **L2 — the gate note, recorded with the commit:** the five control gates were **not run by the
  agent**. The pre-commit hook ran `fallow:ci` and `tsc --noEmit` automatically, because a commit on
  this checkout cannot avoid them and no bypass was used; `typecheck:tests`, `typecheck:kg` and
  `lint` were not run, because this commit changes one Markdown file and no code path. That is
  deliberately less than a code commit receives, and the difference is stated rather than implied.
  No test, no vitest, no `pnpm run` that spawns tests, no branch switch, no push, no merge, no
  `--no-verify`, no baseline edit was performed.
- **L3 — the human's decisions on retraction and on the artifact, quoted verbatim in substance
  (made after this plan was written):** *"deleting a source retracts. KG hard-deletes by cascade; the
  wiki's own source row is marked (`retracted_at`) and the mark is cleared on re-ingest. The tombstone
  stays because it keeps 'removed' distinguishable from 'never ingested'."* And: *"The OpenAPI
  artifact is ignored: `DELETE /stacks/:stackId/sources/:identity` will not be published there. A
  client types against the TypeScript record."* The second decision answers §5 Q1 and is recorded
  both at the head of this file and under Q1 itself. The first names the shape the retracted state
  takes — a mark on the wiki's own row, reversible by design — and this document does not render that
  state yet.
- **L4 — the two operational constraints received afterwards, quoted verbatim in substance:**
  (a) *"no published schema — the observable surface is expressed through the TypeScript record and
  the existing `wiki_status` / `lint_wiki` reporting, never a published schema member and never a new
  endpoint; if the only honest shape needs a new route or tool, that is stop-and-ask."* (b) *"`retracted_at`
  clearing on re-ingest must stay intact
  (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:296`); the mark is reversible by design
  and is not a permanent tombstone; any test of the retracted state must also observe that after
  re-ingest the source reads live again, or it pins a one-way door nobody asked for."* Both constrain
  the retracted-state slice that follows this revision, not this revision itself.
- **L5 — the measurement that closed Q1, received from outside this tree and used as given:** the
  panel's repository has no OpenAPI/Swagger artifact at all (zero matches outside `node_modules`;
  only `docker-compose*.yml` and `ci.yml`), no generated client (`web/package.json` carries only
  `react`, `react-dom`, `react-markdown`, `remark-gfm`; there is no `src/api/generated`), and its
  types are hand-written in `web/src/lib/ingest.ts` — `IngestJob:264`, `DimensionLintState:578`,
  `JobLintState:692` — with the payload entering BY CAST, `(await response.json()) as IngestJob` at
  `:2298`. The decision recorded as L3 therefore forbade nothing that existed: Q1 is written as a
  closure rather than as a question (§5), and its reason is that evidence rather than the decision
  that followed it. Counted here after that measurement, each side read where it lives: our artifact
  declares 5 `JobLintState` members, our record 9 plus the inherited `steps?`, that hand-written
  mirror 9 (§1.6). The same message carried their independent durability reading — a payload written
  before a member existed keeps lacking it, so a member the schema REQUIRES is a claim about rows
  that may not carry it. That reading is theirs and §1.6's second half is attributed to them there;
  the measurement it rests on (our `untieredCount` required at `types.ts:977`, `unstampedCount?`
  already optional at `:1083`, payload never backfilled at `job-store.ts:98-115`) was made here.
- **L6 — the executable-slice revision, its scope, and the two corrections it made to the frame it was
  handed.** Assignment, quoted verbatim in substance: rebuild §6 as a checkable slice list where every
  slice carries five labelled fields (reads with `path:line`, observable acceptance, what must not be
  drawn, ours-wire-or-theirs-rendering, dependency); insert as a bolded standalone statement before
  that list the sentence "Absence from a live list is exactly what never-existing looks like, so a
  retracted list alone reproduces the defect D1=A was chosen to fix"; add the retracted-state slice at
  its dependency point; and write the Phase 4 handover into the document as a final section.
  **The carrier decision arrived during this revision.** Beyond "a decision is owed", the member is
  decided as `readonly sourceDocuments?: ReadonlyArray<{ readonly identity: string; readonly state:
  "live" | "retracted" }>` on `WikiStatus`, with its name reasoned (`sourceDocuments` states the
  POPULATION, not the adjective), its container reasoned (an array, not a map keyed by identity,
  because identity is data the client displays and identities are paths), its order specified (code-unit
  ascending, **never `localeCompare`** — precedent `packages/foundation/src/contradiction-key.ts:30-32`,
  `docs/high-threat-resolutions.md:333`; `compareCodeUnits` there is module-private at `:68` and is NOT
  imported), and its `state` closed at two values. Because the member is optional there are FOUR
  readings, not three: member absent is UNKNOWN (old payload), present-with-identity-absent is verified
  never-ingested, present `live`, present `retracted` — plus the reversal on re-ingest, five assertions
  in all. The revision states out loud that reading "member absent" as "never ingested" is the failure
  that reproduces D4's defect one level down, and records the scope rule **no arithmetic across
  populations** (`sources` counts disk files, `sourceDocuments` counts stored rows, so `sources −
  retracted` is a number nobody computed). It records that the published artifact's silence about this
  member is DELIBERATE, so it is not rediscovered and filed as a defect. **Two corrections to the frame
  this revision was handed, both measured here rather than taken on trust:** (a) the handed claim that
  "no public read queries `wiki.source_documents` at all" is not literally true — the listing seam
  queries it through `listSourceDocuments` and filters `retracted_at is null`
  (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:466`), so the precise and surviving
  negative is that no public read carries a PER-IDENTITY STATE: the one read that can distinguish the
  three answers, `sourceRetractionState` (`:378`), is called only from the retraction write handler
  (`packages/api/src/host/api-retraction.ts:241`) and that store's own tests; (b) the handed citation
  `packages/api/src/host/api-source-retraction-both-dimensions.test.ts:369` points at the closing
  comment of an assertion block, not at the assertion the orphan answer is pinned by — the assertions
  are at `:367` and `:368`, in the test at `:358`. Both are written in §6 at the honest anchor, not as
  silent corrections. Nothing was added anywhere in this document about any cross-repository structural
  fix: it is a two-repository architecture decision belonging to the human, and it does not appear even
  as a rejected option. **No landmine ever existed here** — the topology change removed the path before
  anything walked it, so there is nothing to prove about the code branch and no proof to accept. Case
  A-pre, measured: `git rev-list --count 6d3a8339..feat/source-retracted-observable` = `0`, so the
  branch the retracted slice will land on carries no commits of its own and there is no crossing to
  count. This document must never describe such a defect as handled: "handled" would assert a defect
  was survived. The handover section below is
  written INTO the file and is awaiting delivery; it was not sent, and no delivery is claimed. Gates
  for this revision: all five control gates run and reported in the session that made it; no vitest, no
  test spawn, no baseline edit, no push, and no branch other than `docs/ui-plan-revision` written to.
  Because the handover is the document's final section by assignment, a future Log entry appends at the
  end of THIS `## Log` section rather than at the end of the file.

## Message to the AgentDocumentor Lead

**This is a written handover awaiting delivery. It has not been sent.** It stands alone on purpose: it
should be readable by someone who has never seen this document. The plan's slice list is §6; everything
below is the part that changed under you.

### What changed since you last read this

Two things: one correction, one closure.

**The two-door claim was corrected.** The earlier version of this document said the ASK arm had no
producer, meaning no token. That is wrong as stated. **A `res_` token DOES exist for a `HIGH`
question** — it is minted on the question member itself (`questions[].token`, `types.ts:585`) and it is
present even on a run whose `ingest` and `compile` both report `succeeded`. **What does not exist is a
run that continues from the answer.** A ruling closes a block; it never resumes the run it was asked
about. So the design question the two-door split has to answer is *does the run wait?*, not *is there a
token?* — and the instruction to you is unchanged in the only way that matters for a screen: **do not
draw an ASK arm**, because that arm would promise a continuation nobody can observe.

**Q1 is closed.** Which surface you type against is settled: **the TypeScript record, not the published
OpenAPI artifact.** The artifact is not being extended. It also closed on evidence rather than on
authority — your repository has no published schema and no generated client, so the decision forbade
nothing that existed there.

### The two decisions

**1. Deleting a source RETRACTS it.** The graph side hard-deletes by cascade; the wiki side keeps its
own source row and **marks** it (`retracted_at`), and that mark is **cleared on re-ingest**. The
tombstone stays precisely so that "removed" remains distinguishable from "never ingested" — that
distinction is the whole reason the row is marked rather than deleted.

**2. The published OpenAPI artifact stays untouched, by human decision.** You type against the
TypeScript record. `DELETE /stacks/:stackId/sources/:identity` is **not** published there, and nothing
else is being added to that artifact to carry state for your panel.

### The questions still open on your side

Of Q1-Q8, only Q1 is answered. The rest are yours, and none of them asks you to build anything here:

- **Q2.** Does your panel distinguish an absent `lint` key from a present `lint` with an empty
  `findingsByThreat`? The wire requires that distinction, and a client that defaults a missing key to
  "clean" inverts it.
- **Q3.** Where does your panel currently obtain a token, if anywhere — does it read the job record
  only, or does it also join the pending-resolution listing?
- **Q4.** Is your contradictions view keyed on one dimension or on all of them — do you render
  `lint.byDimension[*].contradictions`, or assume `.kg`?
- **Q5.** Does your panel already render a count when a dimension's `measurement` is absent? Absence is
  UNKNOWN, never `complete` and never clean.
- **Q6.** Does your panel have a slot for the second omitted count, or would one "N omitted" label have
  to merge two distinct measurements on screen?
- **Q7.** Does your panel read `compile.status` alone anywhere? A mixed run reads `failed` while a
  dimension keeps its own success, so a single-status view shows a state the wire does not mean.
- **Q8.** If a disposition member ever lands on the wire, would your panel branch on the field, or keep
  branching on handle presence?

### The one thing to know about the retracted state

**The wire cannot yet say "removed".** The member that carries it is decided —
`sourceDocuments?: ReadonlyArray<{ identity: string; state: "live" | "retracted" }>` on the status
payload — but the code that produces it does not exist yet, so the slice that renders a source's
absence is **blocked on that unit landing, not on a decision that is yours to make or to wait on
blindly**. What unblocks it is that unit shipping with its five readings proved through the public
status surface: retracted reads retracted, live reads live, never-ingested reads neither, an omitted
member reads unknown, and after re-ingest the same identity reads live again. The block is named where
it sits, in §6, together with what unblocks it. The other slices in §6 depend on nothing and can
proceed now.

One consequence worth carrying into your data model before the member lands: `sources` counts files on
disk and `sourceDocuments` counts stored rows, so **their lengths need not agree** and no screen line
may compute across them. The divergence shows up exactly where this feature matters.
