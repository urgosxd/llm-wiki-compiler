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
`6d3a8339` (`feat/source-retracted-observable`), the tree they were read in.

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

## 6. Recommended slice order for the AgentDocumentor side, smallest first

1. **The lint-step labels: three facts, one spelling each.** Pins one glyph per fact and forbids the
   fourth spelling (`types.ts:830-847`).
2. **UNKNOWN versus verified clear on the contradictions member.** Pins the two strings and the
   `status`-absent arm as a third state, so no empty list is ever rendered as a verdict
   (`types.ts:469-476`, `lint-findings.ts:328-334`).
3. **The two omitted counts as two labels.** Pins that `omittedQuestions` and `omittedCount` never
   merge into one number (`types.ts:621-626`).
4. **Per-dimension compile truth under a binary half.** Pins that `compile.status: failed` never
   erases the dimension that succeeded, and that no partial state exists
   (`odd/tasks/kg-compile-phase.md:111`).
5. **`blocked: false` as report-only, and `unchanged` as not-success.** Pins the two glyphs most
   likely to be reused wrongly (`types.ts:512-517`, `docs/openapi/ingest.openapi.json:1643`).
6. **The token as a handle, not a door — plus the reserved two-door component rendering only
   `refused` today.** Pins that no panel surface offers an answer whose only outcome is another
   refusal (`types.ts:573-580`, `docs/contradiction-false-positives.md:63-65`), and leaves the ASK
   mode undrawn until it has a producer.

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
