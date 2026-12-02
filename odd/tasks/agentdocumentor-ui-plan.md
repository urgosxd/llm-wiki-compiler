# The AgentDocumentor panel for an ingest job: what the wire carries, what the panel derives, and what it must not draw

Audience: the AgentDocumentor Lead and whoever writes the rendering there. This file is a **plan and
nothing else**: no code, no tests, no fixtures, and nothing implemented in this repository by it.
Every claim about the wire carries a `path:line` citation into this tree at `main @ 3ea33547`; a claim
without one is not a claim this file makes. Where a rendering needs data the wire does not carry, that
becomes an open question in §5, never a proposal to add a wire member.

Status of the doctrine in §3 and the door in §4: recorded in `docs/contradiction-false-positives.md`
and **not implemented** — `docs/contradiction-false-positives.md:68` (`Not implemented in the
claim-force slice`) and `:131` (`The next slice (registered, NOT sized)`).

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

### 1.6 The surface the wire does NOT offer: the published OpenAPI lags

A client typed against `docs/openapi/ingest.openapi.json` cannot see most of §1.1-§1.2.
`JobLintState` is documented there with exactly five required members —
`verdict`, `findingsByThreat`, `findingCount`, `untieredCount`, `blocked`
(`docs/openapi/ingest.openapi.json:1824`, required list at `:1829-1835`) — and `IngestJob.lint`
points at that schema (`docs/openapi/ingest.openapi.json:1949-1953`). `byDimension`,
`findingsByDimension`, `lintRuns`, `steps` and `contradictions` are absent from the artifact, while
present on the TypeScript record (`types.ts:1023`, `:1071`, `:1141`, `:866`, `:541`).

The artifact is also not a source of truth for where members live: its own `x-source` pointers do
not resolve in this tree — `docs/openapi/ingest.openapi.json:1897` names
`packages/wiki/src/services/ingest/jobs/types.ts:321` for `IngestJob`, which is declared at
`types.ts:1305`. Read the TypeScript record, not the pointer. Whether the artifact gap matters to
this panel is an open question, not a plan decision (§5, Q1).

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

**So: today every `HIGH` is an ABORT-style refusal, and the ASK arm has no producer.** Nothing in
the record states a disposition — the whole vocabulary a contradiction carries is the three arms of
`JobContradictionState` (`types.ts:658-674`) plus the question members in §1.1 — and the run a
question belongs to does not continue from the answer: on the async job path the block is recorded
as a failed ingest whose message carries no token at all
(`docs/high-threat-resolutions.md:115-117`), and on the sync path the token-bearing body is emitted
only for a holdable cause, which no cause reaches today
(`docs/openapi/ingest.openapi.json:2079`). **The panel must therefore not draw an ASK arm, and must
not draw a refusal that looks like it could be answered into continuing.** Inventing that visual is
inventing the producer.

**How to keep the two doors visually distinct once they exist, without inventing a field now.** The
panel reserves the shape, not the data:

- **Where it reads the door from, when the door exists:** the finding's own shape and remedy, never a
  tier table (`:50-58`) — i.e. the panel branches on what the wire says about *that finding*, and the
  wire does not yet say it.
- **What is available today to distinguish outcomes without lying:** a refusal that carries a
  handle (`pending.tokens[]`, `packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:67`,
  or `questions[].token`, `types.ts:585`) versus a refusal with none
  (`docs/openapi/ingest.openapi.json:2079`, `pending: null`). That difference is *handle presence*, and
  the panel may render it as "answerable by token" versus "not answerable by API" — which is what the
  sync refusal body already instructs a client to do
  (`docs/openapi/ingest.openapi.json:2112`).
- **What that difference is NOT:** the disposition. A token today answers a block whose run has
  already ended — the compile is withheld and answered later
  (`compile-block-refusal.ts:30-37`), the ingest is rolled back and re-driven — so
  "answerable" must never be captioned "answer this and the run continues".
- **The reserved slot:** one component with two modes, both rendering `refused`, differing only in
  whether a handle is shown, and a caption that today reads *refused; a ruling does not resume this
  run*. When the two-door slice lands, the ASK mode gains its question body and its continuation
  promise — and the ABORT mode keeps its tokenless shape. Nothing in the panel's data model changes
  if the disposition arrives as a member; nothing breaks if it arrives as an existing handle
  convention, because the panel already branches on handles.

## 5. Open questions for the AgentDocumentor Lead

Each is answerable from that repository, and none asks for anything to be built here.

1. **Which surface does the panel type against — the published OpenAPI artifact or the TypeScript
   record?** `docs/openapi/ingest.openapi.json:1824-1835` documents five `JobLintState` members and
   omits `byDimension`, `findingsByDimension`, `lintRuns`, `steps` and `contradictions`, all of which
   the record carries (`types.ts:541`, `:1023`, `:1071`, `:1141`, `:866`). If the client is
   artifact-typed, §1.1-§1.2 are unreachable to it without a contract change on this side — which is
   a decision for this repository, not a gap for that one to work around silently.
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
