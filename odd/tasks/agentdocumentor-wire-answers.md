# The wire answers the panel author asked for

Companion to `odd/tasks/agentdocumentor-ui-plan.md`. That document is the plan; this one answers the specific questions it defers, and every claim here is derived from our own source, not from the plan's prose.

**No production code, test, gate or wire change accompanies this document.** It is analysis for a reader on the other side of the boundary.

## Sides, provenance, and what "verified" means here

| side | what was read | reproducible? |
| --- | --- | --- |
| ours | `packages/wiki/src/...` at `6d3a8339`, working tree clean | yes |
| theirs | `d68b6e0:web/src/lib/ingest.ts` — the committed blob | yes |

Their working tree is **dirty** relative to `d68b6e0`: `git status` shows `web/src/lib/ingest.ts`, `web/src/lib/ingest.test.ts` and `web/src/components/ingest-lint-view.test.tsx` modified, and `git diff --stat` also counts `web/src/components/IngestJobView.tsx`. **Nothing in this document certifies their uncommitted state.** The uncommitted diff does not touch the two interfaces — its lowest hunk is `@@ -1156` — so the interface anchors below are stable at `d68b6e0`.

**This document is frozen.** No further change lands here; any further change lands from `main`. The commit that last touched this file is the record of its final state:

> `git log -1 --format='%h %ad %s' -- odd/tasks/agentdocumentor-wire-answers.md`

No sha is written into this sentence, because a commit cannot name itself and a literal sha would be falsified by the next rebase. The locator is the command, not a number — the same reason the `unstampedCount` cutover was listed by predicate while its hash did not yet exist; 1.3 now names it: `92cffbfc`.

**Why this freeze is a stop on amending and not a preference:** a document that moves during its own verification cannot be picked. So "state the gap instead of fixing it" is not a concession — **it is the only behaviour that keeps the artifact pickable.** Gaps declared can be removed later, from `main`; a moving target cannot be removed at all.

Four disciplines this document holds itself to:

1. **"Verified" is always a claim about a NAMED SURFACE** — our wire, or their reading. A sentence that omits which one loses the count.
2. **Absence has tiers, and this document stops at the second one**: *declaration* (a type says a member is optional) → *settled record observed* (a test observed the member on a settled record) → *stored payload read back*. A read-back of `wiki.ingest_job.payload` was **not performed**. The only jsonb round-trip assertion in our tree, `test/services/ingest-job-status-old-shape.test.ts:34-46`, is a record with no `lint` member at all. **"Settled record observed" must not be read as "the payload was inspected".**
3. **A claim about their repository that reaches us by relay is unverified by construction**, because neither we nor our verifiers can read it independently of what we are told. Such a claim carries **two fields, and a reporter field alone is not enough**:

   > *reported by `<who>`, about revision `<Y>`, not verified by us* — **and where `Y` cannot be named, the claim is not placeable at all.**

   Both errors in this session's crash discussion were **the right file at the wrong revision**: one read `IngestJobView.tsx:942` from a revision that was not HEAD and presented it as head, the other attributed a commit while reading a working tree. `who` would have caught **neither**; `Y` would have caught **both**.

   **First worked example, and it is not a story about who was right**: the claim "closed by `d68b6e0`" was *true, unverified when made* (a relay); it was *contradicted from a stale revision* (`71a1e54`, presented as HEAD); and it was *settled by reading the file at two named revisions* — their working tree and `d68b6e0` — with the owner's own commit list agreeing, and confirmed at their HEAD `3e5639c`. Both wrong statements in that exchange were **the right file at the wrong revision**, so `who` would have caught **neither** and `Y` would have caught **both**.

   **Why this is the useful example and not merely a cautionary one: a claim that is true but unsupported is more dangerous than a false one.** A false claim eventually meets evidence that contradicts it; a true-but-unsupported claim passes every review that asks only whether the answer is right, and it can be cited and built upon without ever acquiring a basis. The only thing that exposed this one was **naming a revision**. So the lesson is not "check the answers" — a careful reader would have had nothing to be careful about — it is **basis-tracking**: record what a claim rests on, because a right answer carries no evidence in itself.
4. **Citations have three states, and only one of them convicts the process.** A cross-project review found **twelve `path:line` citations that never resolved to anything** — two on blank lines, two on neighbouring comments, one on another test's closing brace, one inside a `try` — in a file **byte-identical** to the revision audited. They had not drifted: **they were invalid as written**, propagated from a verifier's report into a document with no check that they resolved — *a datum that travels hand to hand, gaining authority without gaining verification.*

   - **resolves** at the revision where it is read — the claim holds there;
   - **resolved elsewhere, now stale** — **recoverable**: a maintenance problem;
   - **never resolved** — **unrecoverable**: an **origin** problem, and **only this one convicts the process**.

   **Where this document's own anchors stand — counted in three numbers, never one.** An earlier pass swept 177 references without separating their kinds; **that single figure is superseded here**, because a bare `:NNN` resolved by a header and a `path:line` read against a revision are not the same evidence, and a total that adds them is a lie of aggregation.

   - **Resolved mechanically: 121** — `path:line` citations read against a named revision (ours at `6d3a8339` in a clean working tree, `docs/` included; theirs against the `d68b6e0` blob). **9 were born wrong as first written and were corrected**; **22** corrected-and-new anchors were re-checked with **0** wrong.
   - **Resolvable only by inference: 223** — bare `:NNN` references whose subject comes from the section header or table column that names their base. Their base is that header; **no check resolved them.** Inference from a header can support prose; it **cannot be counted as verification and is not cited as evidence in the handoff**.
   - **Inherited from the plan, therefore resolved somewhere else: 0** — every anchor here was derived from code; the plan was not read to produce any. Inheritance is not a defect; *presenting it as verification* would be.
   - **Not independently resolved by us: 4** — supplied by the panel side: the revision `3e5639c`, and the line claims `:1094`, `:1101` and `71a1e54:942`.
   - **Unresolvable: 0.**

   **The headline is 121, mechanically resolved.** Not 344: "344 anchors verified" would restate these same facts as a lie of aggregation.

   **And what "resolved" means here, in one clause: the line carries the construct, member or literal claimed** — not "the line exists and is in range". That clause is the cross-project finding in one sentence, and it is also this document's own first pass: of the 177 anchors read, **nine** were wrong as first written, and every one of those nine satisfied existence and range while naming something other than the thing it claimed.

---

# D1 — producer-side soundness, member by member

The question is not "do our two declarations match". It is: **for a row written before a member existed, which side is unsound?** A member typed optional and read as UNKNOWN is correct defensive typing, not drift. The panel side's own criterion is applied throughout: real divergence is (a) a member one side declares and the other does not read, (b) a different type, or (c) our optional member that they guarantee present.

| # | member | ours @ `6d3a8339` | theirs @ `d68b6e0` | verdict |
| --- | --- | --- | --- | --- |
| 1 | `verdict` | required, `LintDecision` — `verdict` on `JobLintState`, with its `LintDecision` imported by name in the same file | required, `LintDecision` — `:694`, their union `:334` | AGREE (name, optionality). Arms are **not** compared: ours is imported from `@repo/foundation`, theirs is declared locally |
| 2 | `findingsByThreat` | required, `Readonly<Partial<Record<Threat, number>>>` — `findingsByThreat` on `JobLintState`, same file | required, same type — `:702` | AGREE |
| 3 | `findingCount` | required, `number` — `findingCount` on `JobLintState`, same file | required, `number` — `:704` | AGREE |
| 4 | `untieredCount` | **REQUIRED**, `number` — `untieredCount` on `JobLintState` in `packages/wiki/src/services/ingest/jobs/types.ts` | optional, `number` — `:720` | **DISAGREE, and the unsound side is OURS** — see 1.2 |
| 5 | `blocked` | required, `boolean` — `blocked` on `JobLintState`, same file | required, `boolean` — `:722` | AGREE |
| 6 | `byDimension` | optional, `Readonly<Partial<Record<DimensionName, DimensionLintState>>>` — `byDimension` on `JobLintState`, same file | optional, same outer type — `:730` | AGREE at this level; the nested record differs — see 1.2 |
| 7 | `findingsByDimension` | optional, element `DimensionFindingsPage` — `findingsByDimension` on `JobLintState`, same file | optional, element `DimensionFindingsPage` — `:739` | **AGREE**, including the page: `findings` / `truncated` / `omittedCount` on `DimensionFindingsPage`, same file, and `:396-400` |
| 8 | `unstampedCount` | optional, `number` — `unstampedCount` on `JobLintState`, same file | optional, `number` — `:746` | AGREE in the type; the ambiguity is in our **producer** — see 1.3 |
| 9 | `lintRuns` | optional, `readonly LintRun[]` — `lintRuns` on `JobLintState` and `LintRun`, both same file | optional, `readonly LintRun[]` — `:753`, `LintRun` `:650-669` | AGREE — their type is a **superset** (see 1.7) |
| 10 | `steps` | optional, via the `JobLintSteps` base — `steps` on `JobLintSteps` in `packages/wiki/src/services/ingest/jobs/types.ts`, with `JobLintState extends JobLintSteps` in the same file | **no member named `steps` exists anywhere in the file** | **THEY CANNOT DECLARE IT** — criterion (a) |

**Re-verification at `6593b1dc`: thirteen stale line numbers in this table, twenty-four across the whole document — and no claim changed.** Counted mechanically rather than estimated: this document carried thirty-five distinct `types.ts` coordinates, eleven of them still resolve at `6593b1dc`, and the other twenty-four do not. Of those twenty-four, **twenty-three were correct at `6d3a8339`** and moved because the file grew above them, not because a claim was wrong. The twenty-fourth is the artifact's own `x-source` pointer, recorded as corrected in §1.2 — not a coordinate this document leans on — and it was **wrong rather than stale**: at `6d3a8339` it held a member of a different interface (`reported` on `JobContradictionLists`), not the declaration it claimed. So the anchors below are restated by CONSTRUCT — a `path:line` into a living file is a coordinate with an expiry date, not an anchor.

The five this document leans on hardest, re-measured at `6593b1dc` in this checkout: `JobLintState` at `types.ts:979`; `untieredCount` on `JobLintState` at `types.ts:1040`; `steps` on `JobLintSteps` at `types.ts:929`; `omittedQuestions` on `JobContradictionLists` at `types.ts:663`; `IngestJob` at `types.ts:1373`. **`IngestJob` is measured here only to fix where it lives — it was never cited by line in this document**, so that construct had nothing to re-anchor, and this document names it rather than pointing at it.

**No member joined or left a set, and no member's optionality changed.** This table was **re-verified, not re-derived**: the numbers moved because the file grew above them, and nothing else moved with them.

**The rest of the our-side column was re-read at `6593b1dc` too, and its numbers were dropped rather than re-stamped**: `verdict`, `findingsByThreat`, `findingCount` and `blocked` are still required on `JobLintState`, `byDimension`, `findingsByDimension`, `unstampedCount` and `lintRuns` are still optional there, and `DimensionFindingsPage` still carries `findings` / `truncated` / `omittedCount`. A re-stamped number would be correct only until the next edit lands above it, so it is not written — and that is the whole reason the our-side column now reads by construct.

**The scope of that re-verification, so it is not read for more than it is:** it covers OUR side only — `packages/wiki/src/services/ingest/jobs/types.ts` at `6593b1dc`, read here. Their `d68b6e0` blob belongs to another repository that is not present in this checkout, so their-side anchors stand exactly as the audit recorded them and were **not** re-measured.

**A number survives below only in two stamped places, and never as an anchor.** In this note it is a measurement quoted at `6593b1dc`; in the evidence index it is a `6d3a8339` reading, kept as history. **Outside those two places the body carries no `types.ts` coordinate** — it names the construct and the file, because a construct survives the file growing and a line does not — **and the `run.ts` sites are anchored the same way, with no `run.ts` coordinate left anywhere in this document.** Both halves are measured predicates, not style: `grep -c 'types\.ts:[0-9]'` over the file excluding this note and the evidence index returns `0`, and `grep -c 'run\.ts:[0-9]'` over the whole file returns `0`. **This document does still carry coordinates into other files and into test files** — the audit's readings, kept as recorded; this pass did not re-measure them.

## The two questions the nine-member list implies

**Is every member they declare actually present on our record?** Yes — all nine map to a member we declare and a value we produce. They declare nothing we do not produce.

**Is every member we declare present in their mirror?** No. Three absences, each a criterion-(a) divergence:

| our member | where we declare it | in their mirror |
| --- | --- | --- |
| `steps?` | `steps` on `JobLintSteps` in `packages/wiki/src/services/ingest/jobs/types.ts` | absent — `grep 'steps'` over `d68b6e0:web/src/lib/ingest.ts` returns **zero** matches |
| `omittedQuestions` | `omittedQuestions` on `JobContradictionLists` in `packages/wiki/src/services/ingest/jobs/types.ts` | absent — their `DimensionContradictionsReading` (`:545-566`) carries `questions`, `reported`, `omittedCount` and never `omittedQuestions` |
| per-dimension `untieredCount` | `untieredCount` on `DimensionLintState` in `packages/wiki/src/services/ingest/jobs/types.ts` | absent — their `DimensionLintState` (`:578-614`) has no such member |

Under our own key-presence rules, absence is UNKNOWN and not a default. So "they omit it" and "it is clean" are different states, and the mirror forces them into treating every absent member as UNKNOWN — which is the correct choice, and is exactly what their reader does. The exception is `unstampedCount`, where **our producer** creates a third meaning (1.3).

## 1.1 The certification is about our wire, and only our wire

Because their mirror has **no `steps` and no `omittedQuestions`, certifying those two certifies our wire only — their build cannot read them.** Nothing in D2 says anything about their ability to render those members; it says what our record carries and what our tests prove about it.

## 1.2 The finding about us: `untieredCount` is required while our old rows are not — **DECIDED (Option A)**

`untieredCount` on `JobLintState` in `packages/wiki/src/services/ingest/jobs/types.ts` declares `readonly untieredCount: number;` — **required** — while a row written before 2026-11-30 cannot carry it. The member was introduced by `456d832a` (2026-11-30). Our own comment says so, and so does the artifact: `docs/openapi/ingest.openapi.json:1882` states *"REQUIRED on records written from now on, and a reader of an OLDER row must treat it as UNKNOWN rather than 0. `wiki.ingest_job.payload` is never deleted and reads are typed access with no runtime schema, so a record written before this member existed carries no `untieredCount` at all while this document declares it present."*

So **our type cannot describe our own stored payload**, and `docs/openapi/ingest.openapi.json` requires it too: its `"required"` array at `:1829-1835` lists exactly five members — `verdict`, `findingsByThreat`, `findingCount`, **`untieredCount`** (`:1833`), `blocked`. Their `?` is correct defensive typing, not drift.

**DECIDED: Option A.** The producer already emits the member unconditionally, so the declaration becomes optional and absence means historical absence only. The condition for choosing it was that *a substitute is the whole defect, and optionality would launder it* — and that condition is met **by measurement, not by judgement**. Every site that touches the identifier in production, across `packages/wiki/src`, `packages/api/src`, `src`, `scripts`, `packages/llmwiki-kg/ts` and `packages/foundation`, excluding tests:

| site | what it does | class |
| --- | --- | --- |
| `packages/wiki/src/services/ingest/jobs/lint-findings.ts:79,83,88` | the fold itself: local accumulator, returned unconditionally at `:88` | **not a record read** — never faces absence |
| the `findingsByThreatOf(findings)` destructure in `packages/wiki/src/services/ingest/jobs/run.ts` | destructures `findingsByThreatOf(findings)` into `{counts, untieredCount}` | **unreachable for historical rows** — the value comes from a same-process fold (`lint-findings.ts:77-88`), never from storage |
| the `untieredCount` write into the per-dimension state, same file | writes it into the per-dimension state | write, not a read |
| the `findingsByThreatOf(stamped)` destructure, same file | destructures `findingsByThreatOf(stamped)` | **unreachable for historical rows** — same fold, same reason |
| the `untieredCount` write into the job lint state, same file | writes it into the job lint state | write, not a read |

**Cost, measured**: **0 production sites read `untieredCount` from a record; 0 sites need a substitute, so optionality launders nothing.** The only consumers of a stored record's value are tests (`test/services/ingest-job-untiered-findings.test.ts:78-82,115,124,148-152`; `packages/api/src/host/ingest-job-kg-polarity.test.ts:331`; `packages/api/src/host/ingest-kg-compile-corpus.test.ts:344`), and they read records they build. This is a measurement over the directories named above, not a proof of absence of a site outside them.

**Consequence**: `untieredCount` becomes **optional in the declaration** while the producer **keeps emitting it always**, so absence means historical absence only.

**The two members of one record must be documented in one grammatical form** — two members of one record described with different scopes is how the next reader gets one of them wrong:

- **`unstampedCount`** — optional on read, always present on write since `92cffbfc`. Absence before `92cffbfc` is ambiguous between "not yet computed" and "measured zero and withheld"; after `92cffbfc` it means historical absence only.
- **`untieredCount`** — optional on read, always present on write since its introduction (`456d832a`, 2026-11-30). **It has no ambiguous window**, because the producer never withheld it — so absence means historical absence only, at every row boundary.

The declaration comment to rewrite when A lands is the block above `untieredCount` on `JobLintState` in `packages/wiki/src/services/ingest/jobs/types.ts`, and it must carry that second sentence. **That is a production change and belongs to whoever implements A, not to this document.**

Three further notes:

- **Artifact consequence, recorded deliberately**: after A, `docs/openapi/ingest.openapi.json` requires (`:1833`) a member our own type calls optional. That is intentional and is written down here, and it is one more reason that artifact was decided non-contractual.
- **The artifact's `x-source` anchor was stale, and it is corrected** (`432d4b31`): it pointed at a line a growing file had already moved past, for `readonly untieredCount: number;`, while the declaration is the `untieredCount` member of `JobLintState` in `packages/wiki/src/services/ingest/jobs/types.ts`. The artifact now points at that member construct-first, with `x-source-anchor` naming `readonly untieredCount: number;` — so the artifact and this document agree again on that pointer. Documentation drift inside our own artifact, fixed independently of A, and **that pointer only**: the artifact's `JobLintState` / `JobLintSteps` schema defect is neither touched nor excused by this fix, and it stays out of scope here.
- **Plain optionality would still not be enough.** We are loosening the **reader's** guarantee, not the **writer's**: the comment must say *optional on read, always present on write since X*, or the next author treats absence as normal at write time and drops the emission in a refactor — the `unstampedCount` defect over again.

## 1.3 `unstampedCount`: one live meaning, a named window, and the cutover that closed it

At `6d3a8339` the aggregator in `packages/wiki/src/services/ingest/jobs/run.ts` withheld the member when it was zero:

```ts
...(unstampedCount === 0 ? {} : { unstampedCount }),
```

**Measured at `6593b1dc`: that arithmetic is gone from the tree.** `92cffbfc` ("fix(lint): always emit unstampedCount") replaced it with an unconditional write, so the aggregator emits `unstampedCount` on every record it assembles, `0` included — and the four settled-record assertions this paragraph used to cite now assert the opposite, `expect(lint).toHaveProperty("unstampedCount", 0)`, at `test/services/ingest-job-lint-by-dimension.test.ts` `:211`, `:270`, `:403` and `:472`. **So every statement below in this section that describes a withheld zero describes rows written before `92cffbfc`, not the producer at `6593b1dc`** — and the placeholder this section used to carry is filled with `92cffbfc` at its insertion point. A settled record carrying `unstampedCount: 1` is now an ordinary shape rather than an unobserved one: the suite builds exactly that at `test/services/ingest-job-lint-by-dimension.test.ts:169`.

So on our wire, at `6593b1dc`, an absent `unstampedCount` has **one live meaning and one historical reading**:

1. a row written before 2026-11-29 (introduced in `aa6fc0b4`) — permanent, UNKNOWN. **LIVE.**
2. a settled record written by a build before `92cffbfc` whose measured value was **0** — a measurement, withheld. **HISTORICAL**: no record written at or after `92cffbfc` can carry it.

Absence therefore means **written before `92cffbfc`** — either before the member existed at all, or inside the withheld window — and, on a record this build writes, nothing else. **The fix landed as `92cffbfc`**, and it emits the member unconditionally; the type stays optional, so optionality keeps meaning *historical absence* for rows written before the cutover, and nothing else. **The window, and it is permanent for rows inside it:**

> absence before `92cffbfc` is ambiguous between "not yet computed" and "measured zero and withheld"; after `92cffbfc` it means historical absence only.

**Nothing may state "any record written after 2026-11-29 carries it."** Records written between `aa6fc0b4` and the cutover that measured zero omit the key and are, after the fix, indistinguishable from genuinely historical rows. Only records written **at or after the cutover** carry it unconditionally.

**Cutover insertion point — filled:** `92cffbfc` ("fix(lint): always emit unstampedCount") is the commit, and it now stands in every place this section had a cutover placeholder — the rule above, 1.2's comment rule and the defects register — because it is the commit that made the emission unconditional. **That single edit was the only change this section needed.**

Consequence to state out loud: **making the member required would make every pre-cutover row unsound** — the same class of defect as the one being fixed, pointed the other way, and precisely the tidy-up someone performs in six months without knowing the window existed.

## 1.4 Skip reasons, position by position

**Cardinality is not the finding.** The finding is *a field whose set of emit-able values is not a subset of the consumer's accepted set*, and no row of counts can establish it — only a field-by-field mapping can. A trap sits on top of that: `DimensionSkipReason` is a type name on **both** sides while governing **different positions**, so a sentence comparing "our four" with "their three" may be comparing our field to their other field. **The shared name is the reason to distrust the name.**

| # | position | ours — field, type, EMITTED set | theirs — field, type, ACCEPTED set | emitted ⊆ accepted? | guaranteed or observed |
| --- | --- | --- | --- | --- | --- |
| A | a lint step's reason | `lint.steps[k].reason`, type `JobLintSkipReason` in `packages/wiki/src/services/ingest/jobs/types.ts` — `compile-failed`, `dimension-skipped` (2) | **no counterpart**: their mirror declares no `steps` member anywhere | **not expressible** — their type neither accepts nor rejects it | neither |
| B | a per-dimension lint's skip reason | `lint.byDimension[k].skippedReason`, type `DimensionSkipReason` — `skippedReason` on `DimensionLintState` in `packages/wiki/src/services/ingest/jobs/types.ts`, the union declared in `packages/wiki/src/dimensions/outcome.ts` — `not-in-route`, `disabled`, `declined`, `not-attempted` (4) | `byDimension[k].skippedReason`, type `DimensionLintSkipReason` (`:591`, declared `:420`) — `disabled`, `declined`, `not-attempted` (3) | **NO by type; the fourth value is unreachable on this route** — see §1.8 | **measured on this route at `6593b1dc`; no type guarantees it** |
| C | a whole dimension's skip reason | our job's `dimensions[]` element is `DimensionOutcome` — the `dimensions?` member of `IngestJob` in `packages/wiki/src/services/ingest/jobs/types.ts`, the type itself declared in `packages/wiki/src/dimensions/outcome.ts`; **its skip field and value set were not read**, so they are **not established here** | their `dimensions[]` element: `{ name, status: "skipped", reason: DimensionSkipReason }` (`:262`), four values incl. `not-in-route` (`:411`) | **not established** | not claimed |

**Position B is the one that read as a finding, and measurement retired it: it is a TYPE-WIDTH tolerance, not drift.** An earlier pass scored it DRIFT because our union has four values and theirs three. Their comment above `DimensionLintSkipReason` (`:413-419`) states:

> *"Three values, not four: `DimensionSkipReason` also carries `not-in-route`, which is the producer's answer about a whole dimension in `dimensions[]`. The lint's own reason has no such value, so the two types stay apart instead of one being stretched to cover both."*

**The lint's own reason does carry that value IN ITS TYPE — and that is the whole of it, because on this route the value cannot be produced.** `skippedReason` on `DimensionLintState` in `packages/wiki/src/services/ingest/jobs/types.ts` is typed with the four-value union, and the comment on that member names the value explicitly: "`skippedReason` means the dimension did not run (`DimensionSkipReason`: `not-in-route`, …)". So their sentence is false about our TYPE and true about our WIRE at that position — which is the distinction the verdict turns on, and the reason the verdict was overstated.

**Why the fourth value cannot arrive on the ingest route — measured at `6593b1dc`, not argued:**

| what | construct | measured at `6593b1dc` |
| --- | --- | --- |
| where `not-in-route` is produced | `describeOne` in `packages/wiki/src/dimensions/report.ts`, for any known dimension the caller's route does not name | `report.ts:108` |
| the route the ingest jobs compose | `INGEST_DIMENSIONS` in `packages/wiki/src/services/ingest/service.ts` — `["wiki", "kg"]` | `service.ts:135` |
| the dimensions a report can name at all | `KNOWN_DIMENSIONS` in `packages/wiki/src/dimensions/activation.ts` — `["wiki", "kg"]` | `activation.ts:128` |

**The two arrays are equal in content** — the same two elements, in the same order, both typed `readonly DimensionName[]` over a closed `DimensionName`. Every known dimension is therefore always in the route, the `!input.route.includes(name)` branch can never fire on an ingest job, and a per-dimension lint state there can only carry the three values their union already holds. `DimensionLintState`'s own comment on `byDimension` states this from the producer's side in as many words: only `disabled`, `not-attempted` and `declined` can arrive there.

**The fourth value is not dead, only absent from this one route.** Another surface composes a narrower route: `compileReportOf` in `packages/api/src/host/compile-report.ts` passes `COMPILE_ROUTE` — `["wiki"]` at `6593b1dc` — so `kg` arrives there as `not-in-route`, which that function's own doc comment states.

**The verdict, corrected: TOLERANCE (type width), not DRIFT.** Their union is narrower than our type, and it rejects nothing this route can emit — so nothing is in disagreement on this surface. **The principle, stated so it is reusable: a shared vocabulary wider than one route's wire is not drift on that route.** Drift is a value we can EMIT at a position falling outside the union that position's consumer declares; a value the route cannot produce is width, and width costs a consumer nothing.

**What the tolerance rests on is a fact about two lists, and no test enforces it.** `INGEST_DIMENSIONS` and `KNOWN_DIMENSIONS` are two independent literal arrays in two packages; nothing asserts they are equal, and `DimensionName` is a closed union, so a third dimension added to the union and to `KNOWN_DIMENSIONS` alone would make the fourth value reachable here. This verdict is measured, not guaranteed — and that is the lifting condition recorded for it in the defects register.

**And the rendering is safe even if it did arrive — measured, not assumed:** `not-in-route` in `skippedReason` renders *"No se ejecutó: el payload da una razón que esta compilación no conoce (not-in-route)"*. No throw, no silent default, no mislabel, no `undefined` — `?? ingestText("lintDimensionUnknownReason")` (`IngestJobView.tsx:1986`, `:1941` at `d68b6e0`) already declares the ignorance truthfully. That is a second line of defence now, not the disposition of a reachable value.

**The gap that remains is the unenforced one.** No compiler and no test stops `INGEST_DIMENSIONS` and `KNOWN_DIMENSIONS` from diverging, and if they did, the acceptance of the fourth value would still be a runtime fallback string rather than a type. That is a note, not an alarm: nothing on this route can reach it today.

**Position A is a different kind of gap**: their mirror cannot express it at all (D1 #10), so it is neither aligned nor misaligned — it is absent. And **position C is not claimed**: the correspondence between our `dimensions[]` element and theirs was not established, and it is not inferred from the shared type name.

Direction for each of these positions — `TOLERANCE`, `DRIFT`, `NO COUNTERPART` or `CANNOT BE ESTABLISHED` — is stated position by position in §1.8.

## 1.5 What agrees — and this is not an alarm

`findingsByDimension` matches exactly (optional both sides, same outer type, same three page members). So do `verdict`, `findingsByThreat`, `findingCount`, `blocked`, `byDimension`'s outer type, `unstampedCount`'s optionality and `lintRuns`'s optionality.

The `measurement` member carries **the same three arms under different names**: ours `DimensionMeasurement` in `packages/wiki/src/services/ingest/jobs/types.ts` and theirs `DimensionMeasurementRecord` (`:438-445`), both `complete` | `not-run` | `not-measured {reason, detail?}`. **A shared shape under two names is cheap to align; a missing member is not.** Ours is stricter on the `not-measured` payload (`detail` required, `reason` a two-value union) where theirs takes `reason: string` and `detail?: string`.

## 1.6 The contradictions record is a DERIVATION, not a divergence

Their `DimensionContradictionsReading` uses discriminator **`kind`** with **five** arms (`:545-566`) where our `JobContradictionState` — in `packages/wiki/src/services/ingest/jobs/types.ts` — uses **`status`** with **three**. **This is not a mismatch and must not be read as one.** Theirs is a derivation from our record that adds `absent` and `unreadable` — **two arms that are not wire states at all**. They are encoding "I could not read this" and "this was not there", which is what a reader needs and what the wire deliberately does not carry. The two extra arms are the substance, and they are correct.

## 1.7 `lintRuns`: their type is a superset, which is the safe direction

Ours `LintRun` in `packages/wiki/src/services/ingest/jobs/types.ts` requires `endedAt: string` and `durationMs: number` and types `dimension`, `scope` and `outcome` as unions. Theirs (`:650-669`) makes the first two optional and the three fields bare `string`. Every value we emit satisfies their type; nothing they accept is rejected by ours. Tolerance, not drift.

## 1.8 Direction, position by position: TOLERANCE or DRIFT

Direction cannot be inferred from shape, and the two directions need **opposite responses**: **a consumer accepting a superset is TOLERANCE and needs no work at all; a consumer requiring a member we do not emit — or rejecting a value we do emit — is DRIFT and needs a decision.** Where the evidence does not settle it, the verdict says so rather than reassuring.

**Every `types.ts` anchor in this table is `packages/wiki/src/services/ingest/jobs/types.ts`**, and each is stated by construct — the member and the type that declares it — never by a line.

| position | whose set is wider | direction | what it needs |
| --- | --- | --- | --- |
| `verdict` / `LintDecision` | ours is imported from `@repo/foundation` into `packages/wiki/src/services/ingest/jobs/types.ts`; their arms are `:334`. Our arms were **not read** | **CANNOT BE ESTABLISHED** | read our `LintDecision` arms before anyone claims parity |
| `findingsByThreat`, `findingCount`, `blocked` | equal on both sides | **ALIGNED** | nothing |
| `untieredCount` (job level) | ours required (`untieredCount` on `JobLintState`, same file), theirs optional (`:720`); we always emit (measured) | **TOLERANCE** — their type accepts everything we emit | nothing on their side. Our own defect is the old-row one (§1.2), a different question from this direction |
| `untieredCount` (per dimension) | we declare it (`untieredCount` on `DimensionLintState`, same file); their `DimensionLintState` does not | **TOLERANCE on the wire — and UNREAD by them** | no compatibility work; the figure cannot be shown until they declare it |
| `steps` | we declare it (`steps` on `JobLintSteps`, same file); their mirror has no such member at all | **NO COUNTERPART** | nothing required of them tonight; D2's certification simply does not reach them |
| `omittedQuestions` | we declare it (`omittedQuestions` on `JobContradictionLists`, same file); absent there | **TOLERANCE on the wire — and UNREAD by them** | as above: no compatibility work, no capability until declared |
| `byDimension` (outer) | equal outer type on both sides | **ALIGNED**; the nested record is the rows above | nothing |
| `findingsByDimension` and its page | equal: optional both, same outer type, same three page members | **ALIGNED** | nothing |
| `lintRuns` / `LintRun` | **their element type is a superset of ours** (`endedAt?`, `durationMs?`, and `dimension`/`scope`/`outcome` as bare `string`) | **TOLERANCE** | nothing |
| `measurement` | same three arms; theirs is looser on the `not-measured` payload (`reason: string`, `detail?: string`) | **TOLERANCE** | nothing — the type-name difference is cosmetic |
| the contradictions record | their `kind` derivation **adds** `absent` and `unreadable` and rejects nothing we emit | **TOLERANCE**, plus a normalisation step because the discriminator differs (`status` vs `kind`) | their reader maps; no wire change |
| per-dimension `skippedReason` | **our TYPE is a superset of their accepted set**: `not-in-route` is in our union and outside theirs (`:591`), but it is unreachable on the ingest route because `KNOWN_DIMENSIONS` equals `INGEST_DIMENSIONS` (measured at `6593b1dc`, §1.4) | **TOLERANCE (type width)** | nothing. Shared vocabulary wider than one route's wire is not drift on that route, and the value is reachable through `compileReportOf` instead |
| a dimension outcome's skip reason | our `DimensionOutcome` declaration was never read | **CANNOT BE ESTABLISHED** | read it; do not infer it from the shared type name |

**Of the thirteen positions above: seven are TOLERANCE, three ALIGNED, none DRIFT, one NO COUNTERPART, two CANNOT BE ESTABLISHED.** No position needs a decision tonight: the one that read as DRIFT was a type wider than the wire at that position, which is tolerance even where the two shapes disagree on paper.

---

# D2 — what is actually CERTIFIED about `lint.steps` and `omittedQuestions`

**Scope: this certification is a claim about OUR record. It is not a claim that your type can express these members** — your mirror has no `steps` and no `omittedQuestions` (1.1).

## `lint.steps[k]`

Our step is a union over four arms (`JobLintStep` in `packages/wiki/src/services/ingest/jobs/types.ts`); the skip reason is `"compile-failed" | "dimension-skipped"` (`JobLintSkipReason`, same file). Produced through the reporter: `pendiente` at `dimension-lint.ts:45`, `running` at `:53`, `complete` at `:59` — three arms — while `no-ejecutado` is written by the same file's `skipped()` at `:63-64`, with the reason chosen at two call sites in `packages/wiki/src/services/ingest/jobs/run.ts`: one passing `compile-failed`, the other `dimension-skipped`. **Three arms in the producer, the fourth assembled at those two call sites** — which matters because it is the producer of the very states this section certifies.

| arm | pinned? | by what |
| --- | --- | --- |
| `complete` | **PINNED** | `test/services/ingest-job-per-dimension-steps.test.ts:192-193` (`toBe("complete")` for `kg` and `wiki`); `test/services/ingest-job-dimensions.test.ts:551` via `:165-166`; `:419-420`; `test/host/ingest-job-lint-payload.test.ts:171-172` |
| `no-ejecutado` + `compile-failed` | **PINNED** | `test/services/ingest-job-kg-compile-failed.test.ts:60` (`toEqual({status:"no-ejecutado", reason:"compile-failed", detail:REFUSAL})`); `test/services/ingest-job-per-dimension-steps.test.ts:240-241` |
| `no-ejecutado` + `dimension-skipped` | **PINNED** | `test/services/ingest-job-dimensions.test.ts:569` whole-record `toEqual`, arm at `:220` |
| `pendiente` | **UNPINNED** | the nearest test admits all three of `pendiente`/`running`/`complete`: `test/services/ingest-job-per-dimension-steps.test.ts:78` `NOT_ARRIVED`, asserted with `toContain` at `:171` |
| `running` | **UNPINNED** | no test asserts a lint step status equal to `"running"`; the only `"running"` in that area is an *ingest* status (`ingest-job-dimensions.test.ts:303`) |

**Sizing the two gaps, so they are decidable rather than a complaint:**

- `pendiente`: **one test** in `test/services/ingest-job-per-dimension-steps.test.ts` — the harness already observes the record at the trigger instant, so the existing `toContain` at `:171` becomes an exact `toBe`.
- `running`: needs a **harness hook first** — `test/fixtures/ingest-job-run.ts` must expose an observation inside the reporter's `running()` call; the current harness snapshots only after the commit. Then one assertion in the same suite.

**A not-executed lint is never rendered as a zero — how strong is that claim? Plainly: no single assertion proves it.** The evidence is a ledger, not a guarantee:

- `test/services/ingest-job-kg-compile-failed.test.ts:65-66` proves the **step object** carries no count member at all (`Object.keys(step).sort()` is exactly `detail`/`reason`/`status`, and `"findingCount" in step` is false) — but it never looks at `lint.byDimension` or `lint.findingCount`, the actual count homes.
- `test/services/ingest-job-dimensions.test.ts:569` is a whole-record equality where a `no-ejecutado` step sits beside `byDimension: {}` and `findingsByDimension: {}` (`:214-215`) — uncoupled from any `0` bucket, and on the `dimension-skipped` route only.
- `test/services/ingest-job-per-dimension-steps.test.ts:177-185` proves a **live** pending step carries no counts.

No test rejects a record that carries a `no-ejecutado` step **together with** a `0` bucket. And note the trap this exposes: on that settled record the empty maps are indistinguishable from "searched, nothing found" **except by the step's `status`**. Empty is not clean; the step is the only witness.

## `omittedQuestions` and `omittedCount`

Ours: `JobContradictionLists` in `packages/wiki/src/services/ingest/jobs/types.ts`, with `omittedCount: number` — *"How many the cap dropped from `reported`; `0` when it dropped none"* — and `omittedQuestions: number` beside it at the same scope. Cap is `MAX_FINDINGS_PER_DIMENSION = 1000` (`lint-findings.ts:151`).

| claim | pinned? | by what |
| --- | --- | --- |
| HIGH is uncapped | **PINNED** | `test/services/ingest-job-contradictions.test.ts:168`: 1040 HIGH (cap 1000, surplus 40) → `questions` has length 1040 (`:179`) with 1040 distinct tokens (`:180-182`), and `omittedCount` is 0 (`:183`) |
| MEDIUM is capped, surplus counted | **PINNED** | `test/services/ingest-job-contradictions.test.ts:188`: 1040 MEDIUM → `questions` length 1000 (`:197`), `omittedQuestions` 40 (`:200`), `reported` length 1000 (`:203`), `omittedCount` 40 (`:204`). Second pin at `:238-243` |
| the two numbers are never the same number | **UNPINNED** | the only test asserting both asserts them **equal**, 40 and 40 (`:200`, `:204`) — a single shared counter satisfies it. `omittedQuestions` is never asserted in the HIGH case |

**Numbers, exactly**: `omittedCount` is 40 in every assertion (`:204`, `:243`) and 0 in the HIGH case (`:183`); 1040 is the *batch size*, never the omitted count. 80 appears nowhere.

**Sizing**: one test in `test/services/ingest-job-contradictions.test.ts`, but it needs a **mixed-tier fixture** — both caps share `MAX_FINDINGS_PER_DIMENSION`, so a homogeneous batch can never make the two numbers differ. The helpers already in that file (`assessed()` `:61-66`, `kindOf()` `:233-235`) make it achievable without a new suite.

---

# D3 — "foreground" against `compile.dimensions[k].state`

The path is real and the word is derivable:

`dimensions` on `CompileDimensionState` → element `JobCompileDimension` → its member **`state`** → `JobCompileStepState` → `status: CompileStatus` → six literals: `skipped`, `busy`, `queued`, `running`, `succeeded`, `failed` — every one of them in `packages/wiki/src/services/ingest/jobs/types.ts`.

**So `foreground` can be grounded, and this is its mapping — derived from the literals, not invented:**

| idea the panel needs | our state | why this and not another |
| --- | --- | --- |
| currently being worked on | **`running`** (`:121`) | the only literal that asserts work is in progress |
| scheduled, not started | `queued` (`:120`) | it will run; it is not running. Drawing it as foreground overstates progress |
| finished **with a result** | `succeeded` (`:122`), `failed` (`:123`) | terminal, and a measurement exists |
| finished **without ever running** | `skipped` (`:118`), `busy` (`:119`) | terminal *and* non-result |

**Which states must NOT get a "foreground" rendering, and why:**

- **`skipped` and `busy`** — terminal but never ran. Rendering them as in-progress shows work that will never happen; rendering them as results invents a measurement. They are the states where "it is not doing anything" and "it will never do anything" coincide, and a panel that draws them as either in-progress or as a result is wrong twice.
- **`succeeded` and `failed`** — results. Not in-flight.
- **`queued`** — not foreground. It is the one state most easily mistaken for it.

**The rule that keeps them apart: a state that is not a result must never be rendered as one.** `running` and `queued` are not results. `skipped` and `busy` are not results either, even though they are final.

**Two vocabularies, not one — this is the trap.** The wire carries two different per-dimension progress languages:

| surface | sequence | terminal |
| --- | --- | --- |
| compile: `compile.dimensions[k].state.status` | `queued` → `running` → | `succeeded`, `failed`, `skipped`, `busy` |
| lint: `lint.steps[k].status` | `pendiente` → `running` → | `complete`, `no-ejecutado` |

`pendiente` is a **lint** word and never appears on `compile.dimensions[k].state`. A settled record (`registry.ts:76-82`) has **no foreground dimension at all**.

---

# D4 — when is the record final, and what may a reader treat as settled

## How a reader tells settled from in-flight

`packages/wiki/src/services/ingest/jobs/registry.ts:76-82`:

```ts
export function isSettled(job: IngestJob): boolean {
  if (!SETTLED_INGEST.has(job.ingest.status)) return false;
  return job.compile.status === "skipped"
    || job.compile.status === "succeeded"
    || job.compile.status === "failed"
    || job.compile.status === "busy";
}
```

with `SETTLED_INGEST` (`:61`) = `["succeeded", "unchanged", "failed"]`. **Two members decide it**, not one: `ingest.status` and `compile.status`.

## What is written at settle

The settle path assembles the lint state and writes it whole: `settledLintOf` in `packages/wiki/src/services/ingest/jobs/run.ts` — its returned shapes are `{ lint: { steps } }` and `{ lint: { ...lint, steps } }` — and the settle call is `settleIngestFromResult(...)`, in the same file.

**Can a count arrive late?** On a settled record written by this build, no — and the distinction that matters is *when the reader looks*:

- **Before settle** the record is readable (that is why `pendiente` and `running` exist in the wire at all), and a count can legitimately be absent. The window is **from the record's creation until the settle**, and what fills it is **the settle itself**, which replaces the entire `lint` member. Evidence for the window: `test/services/ingest-job-per-dimension-steps.test.ts:177-185` shows a live pending step carries no `byDimension` counts.
- **After settle** every count is present for records written by this build: `findingCount`, `untieredCount` and `blocked` on `JobLintState` in `packages/wiki/src/services/ingest/jobs/types.ts` are required and written in the settle, and `byDimension` / `findingsByDimension` / `steps` / `lintRuns` are optional-but-always-written by this path. **The exception is `unstampedCount`, which rows written before `92cffbfc` could withhold at a measured zero (1.3).**
- No code was found that writes these members *after* the settle call. That is a **search result across the directories named in 1.2, not a proof of absence.**

**What a panel may read as settled:** the verdict, the totals that are present, the per-dimension map, the step map, and the pages — read through the presence rules below. Nothing else.

## `pendiente` is not a settled state

`pendiente` is written when a dimension's lint is *triggered* (`dimension-lint.ts:44`) and is replaced by `complete` or `no-ejecutado`. A record carrying `pendiente` is by definition still moving.

## `omittedCount: 0` under `no-ejecutado` is not "nothing was found"

`omittedCount` is a **page** figure: how many rows the cap dropped from `reported` (`JobContradictionLists.omittedCount` in `packages/wiki/src/services/ingest/jobs/types.ts`, "*`0` when it dropped none*"). On a dimension that never ran there is no page at all — the settled record for the file-authority route carries `byDimension: {}` and `findingsByDimension: {}` beside a `no-ejecutado` step (`test/services/ingest-job-dimensions.test.ts:214-215`, asserted whole at `:569`). A `0` read there as "nothing was found" is exactly the substitution this document forbids: the cap dropped nothing because **nothing was searched**.

## The three reasons a count can be absent, and only one is answerable from the type

1. **Old row** — written before the member existed. Permanent. Means **UNKNOWN**. For `untieredCount`: before 2026-11-30 (`456d832a`). For `unstampedCount`: before 2026-11-29 (`aa6fc0b4`).
2. **Not yet computed** — temporary; bounded by settle; filled by the settle.
3. **A writer that withheld a measured zero** — builds before `92cffbfc` did this for `unstampedCount`; on rows they wrote, absence means **0**, not UNKNOWN. The producer at `6593b1dc` emits it unconditionally.

Arms 2 and 3 arrive as the same `undefined` and demand opposite renderings, and **the type does not distinguish them**. That is the honest answer: optionality alone cannot tell you which arm you are in. What distinguishes them is *when the record was written* relative to the cutover (1.3), which is why the cutover must be named.

---

# Scope discipline — do not arithmeticize across scopes

| member | scope | where |
| --- | --- | --- |
| `findingCount` | **job-level total** | `findingCount` on `JobLintState` |
| `untieredCount` | **job-level aggregate** — `untieredCount` on `JobLintState` — and, separately, **per-dimension** — `untieredCount` on `DimensionLintState` | two members, one name |
| `unstampedCount` | **job-level aggregate** | `unstampedCount` on `JobLintState` |
| `byDimension[k]` | **per-dimension record** | `byDimension` on `JobLintState` |
| `findingsByDimension[k]` | **per-dimension page** | `findingsByDimension` on `JobLintState` |
| `DimensionFindingsPage.omittedCount` | **per-page** | `omittedCount` on `DimensionFindingsPage` |
| `JobContradictionLists.omittedCount` | **per-contradiction-list** | `omittedCount` on `JobContradictionLists` |
| `JobContradictionLists.omittedQuestions` | **per-contradiction-list**, the MEDIUM cap only | `omittedQuestions` on `JobContradictionLists` |

**Every anchor in the table above is in `packages/wiki/src/services/ingest/jobs/types.ts`**, and each names the member beside the interface that declares it — the pair is the anchor, because this table exists precisely to stop `omittedCount` on a findings page and `omittedCount` on a contradiction list from being read as one member.

Two consequences, both load-bearing:

- **`omittedCount` names two different members in two different scopes** — one on a findings page, one on a contradiction list. They are not comparable and must not be summed.
- **The job-level aggregate is never to be recomposed from the dimensions.** Our own comment on the aggregate says it plainly: each dimension reports its own untiered count, and adding the dimensions up would answer a number the wire never published — and would make the aggregate's own invariant unfalsifiable. **A reader may not arithmeticize across these scopes**: two numbers from different scopes are not comparable, not subtractable and not a sum. The one invariant that does hold is stated with its members: `Σ findingsByThreat.values + untieredCount === findingCount` **within a single record's own scope** — stated in the declaration comment on `untieredCount` for the per-dimension record and in the declaration comment on `findingCount` for the job level, both in `packages/wiki/src/services/ingest/jobs/types.ts` (verified at `6593b1dc` by reading the two comment blocks: the per-dimension statement sits above the `untieredCount` member, the job-level one above `findingCount`).

---

# The absent-key rule, and the failure it prevents

**The asymmetry:** a present `0` is a **MEASUREMENT**. An absent member is **NOT-COMPUTABLE**, and a total missing an addend is **not computable at all**. **Substituting a value for an absent member is the bug — and it is a bug in a total exactly as it is in a bucket.**

This is not abstract. Their panel crashed: `job.lint` present with `findingCount > 0` and `findingsByThreat` absent produced `TypeError … reading 'HIGH'`, and the whole panel went blank — which reads as "nothing to show" rather than "this record is unreadable". Fail-visible converted into an empty screen.

**The trigger is removed; the reason it mattered is not.** Their commit `d68b6e0` ("read the lint through its guard, and name the subject the sentence is about") removed the *trigger* on the producer side. What it caused was a consumer reading a bucket map that our own rules say may lawfully be absent.

**In the revision named by them, as audited from this checkout, that consumer is guarded — and the guard is precisely the guarded read.** The displayed state is taken from `readJobLint(job.lint)` and used only when `aggregate.kind === "reported"` (`web/src/components/IngestJobView.tsx:952-958` in their working tree, identical at `d68b6e0`), with the rule written directly above it (`:939-951`): *"THE COUNTS COME FROM THE GUARDED READING, NEVER OFF THE RAW KEY."* The bucket index at `:1017` then filters on `!== undefined`, so an absent bucket reaches nothing.

**Two limits on that statement, both real.** Their working tree is dirty and was edited during this session — two reads of the same file returned different line numbers — so "fixed" is a claim about the revision audited, not a standing guarantee. And a guard that is present is not a guard that is required: **our rule makes the trigger a legal payload**, so a producer that always emits cannot make an unguarded consumer safe. **Only the guarded read does that**, and it does it whether or not we stop emitting.

That our key-presence doctrine is what makes such a guard expressible is the corroboration worth recording: their `readJobLint` returns `{kind: "absent"}` versus `{kind: "unreadable"}` versus `{kind: "reported"}`, which is D4 applied to the reading layer — the same distinction this document draws between "not measured" and "measured zero". **Their reading is corroboration; their rendering is theirs to assert and verify. An optional type is not evidence of handling.**

**How the claim was resolved, and what discharged it.** The report that `:942` was a live raw read was *the right file at the wrong revision*: in **`71a1e54`** that line was live code — `const state = display === "clean" || display === "reported" ? job.lint : undefined` — and **`d68b6e0` replaced it**. At the revision the owner settles it on, their HEAD **`3e5639c`**: `:952` is `const aggregate = readJobLint(job.lint)` and is the **only entry point**; `:1094` and `:1101` guard the other two surfaces; the remaining raw occurrences are **comments**, or pass a findings **page** as `unknown` to `readPage`/`readFindings`, which is not a count. **`:942` is comment text** inside the block that opens at `:939`. Our audit reached the same reading independently, at their working tree **and** at `d68b6e0` — **two named revisions, not one** — which is why it was right while the rebuttal was wrong, and the owner's own commit list agrees that `d68b6e0` is the commit that "reads the lint through its guard".

**And recorded honestly: the original claim was true and unevidenced.** "Closed by `d68b6e0`" turned out to be correct — but it was asserted from a relay, not from a reading. That is exactly the state the two-field label exists to make visible: a **right answer with no evidence**, which is not the same thing as a verified one.

**The durable half, stated as its own fact and not as a caveat: a guard present is not a guard required.** The crash is closed; **the reason it mattered is not.** Our rule makes the trigger a **legal payload**, so a producer that always emits cannot make an unguarded consumer safe — only the guarded read does that, whether or not we stop emitting. **What this section records is a failure a rule prevented**, not a live defect and not a curiosity, and the closure is not the lesson.

---

# The circularity rule — a closing total is not a verified identity

The identity the reconciliation checks is

> `A + U = T`, where `A = Σ byDimension.findingCount`, `U = unstampedCount`, `T = findingCount`.

**It is the claim under test, never a premise.**

The failure mode is one line long: a reader derives `U = 0` **from** that identity — because the total then closes — and reports the identity as verified. The verdict is then **circular**: `ok` becomes an assumption dressed as a measurement.

**Absence of an addend yields NOT COMPUTABLE even when the total happens to close**, because closing is precisely what was to be shown.

This is not a style preference, and the reason is structural: their own reconciliation already has a branch for `A < T`, and that branch concedes exactly this point — that substituting a value for an unknown `U` is illegitimate. **A rule that concedes the principle in one branch and violates it in another is indefensible rather than debatable.**

**Named and rejected**: the tempting alternative is to assert the identity and always derive `U = T − A`. It is attractive — `U` becomes computable everywhere and the incomplete case never fires. Its flaw is the same circularity in a different costume: the derivation assumes the identity holds, which is the thing in question. It is recorded with its reason so that it is not re-proposed as a simplification in six weeks.

---

# Defects register, each with its own lifting condition

A deferred defect without a lifting condition is a freeze in reverse: a provisional rendering with nothing saying when it stops being provisional.

| # | defect | whose | lifts when | what changes in the rendering |
| --- | --- | --- | --- | --- |
| 1 | `untieredCount` required on `JobLintState` (`packages/wiki/src/services/ingest/jobs/types.ts`) while pre-2026-11-30 rows lack it; the artifact requires it too (`:1833`) | **ours** | **DECIDED (Option A)**: the declaration becomes optional with the writer-side comment "optional on read, always present on write since `456d832a`"; the production edit is a separate unit | nothing rendered; absence becomes expressible and must render as UNKNOWN, never 0 |
| 2 | `unstampedCount` withheld at a measured zero, on records written before `92cffbfc` | **ours** | the dispatched unit **landed as `92cffbfc`** and emits it unconditionally; **the cutover is named `92cffbfc` in this document**, which is what this row asked for | absence stops meaning two things from the cutover on; inside the window it stays ambiguous, and both arrive as `undefined` |
| 3 | an unguarded consumer of a possibly-absent bucket map blanked the panel (`TypeError … reading 'HIGH'`) — **a failure our key-presence rule prevented, not a live defect** | **theirs** — the failure is a consumer's, and our rule makes such a payload legal | **closed**: the state comes from `readJobLint` (`IngestJobView.tsx:952-958`, identical at `d68b6e0`), with the rule stated at `:939-951` | nothing rendered. **Durable half: a guard present is not a guard required** — the trigger is a legal payload, so only the guarded read closes it, whether or not we stop emitting |
| 4 | **WITHDRAWN — reclassified as TOLERANCE (type width), not a defect.** It was registered as "our `byDimension[k].skippedReason` emits `not-in-route`, a value outside their accepted `DimensionLintSkipReason`" (`:591`, three values). Measured: the value is unreachable on the ingest route, because `INGEST_DIMENSIONS` equals `KNOWN_DIMENSIONS` (§1.4), so nothing can be emitted at that position that their union rejects | **nobody's** — a wider shared vocabulary is not a defect on a route that cannot reach the extra value | **never, while the two lists stay equal** — the condition, not a date: if `INGEST_DIMENSIONS` and `KNOWN_DIMENSIONS` stop being equal, the fourth value becomes reachable at that position and this reopens as DRIFT for whoever widened the route | none. The runtime fallback at `IngestJobView.tsx:1986` stays correct and is no longer load-bearing; the value itself is still reachable through `compileReportOf` in `packages/api/src/host/compile-report.ts` |
| 5 | their mirror has no `steps` and no `omittedQuestions` | **theirs** | their types declare them | those two surfaces cannot be drawn at all until then — D2's certification does not reach them |

---

# The forgone option we should stop re-discovering: `payloadVersion`

Every optional-member decision in this session has been a **local workaround for one missing mechanism: we cannot tell a stored record's shape version.** `untieredCount` and `unstampedCount` are two instances of that one gap, not two independent fixes.

A `payloadVersion` marker on the record would make absence **decidable instead of interpreted** — "this row predates the member" would be a fact rather than an inference from a date and a commit. It is not part of this change: it is bigger, it re-reads every consumer, and it needs its own plan. It is registered here so the next optional member is not solved the same way a third time without anyone noticing the pattern.

---

# Evidence index

The index and the body disagree in **both directions**: it carries supporting anchors the body never cites, and until a later pass it omitted anchors the body did cite. **It is therefore not a summary of the document's anchors but a second list maintained alongside them**, and it should be read that way rather than trusted as an index.

**Our wire** (`6d3a8339`, clean tree; all paths under `packages/wiki/src/` unless stated). **Outside the re-verification note above, this list is the only place in the document where coordinates survive, and every one of them is a `6d3a8339` reading kept as history** — the body prose names constructs and files instead, and nothing in this list was re-measured at `6593b1dc`.

- `services/ingest/jobs/types.ts:89` the `LintDecision` import (`verdict`'s arms are external, D1 #1)
- `services/ingest/jobs/types.ts:117-123` `CompileStatus` · `:138-143` `CompileStage` · `:171-174` `JobCompileStepState` · `:202-221` `JobCompileDimension` (`state` at `:206`) · `:300-350` `CompileDimensionState` (`status` at `:301`) · `:349` `dimensions` · `:1347` `DimensionOutcome` (job's `dimensions[]` element, §1.4 position C)
- `:392-542` `DimensionLintState` (`findingCount` `:393`, `findingsByThreat` `:394`, `untieredCount` `:422`, `:437` the `skippedReason` comment naming `not-in-route`, `measurement` `:510`, `blocked` `:517`, `skippedReason` `:518`, `contradictions` `:541`)
- `JobContradictionLists` (`omittedCount`, `omittedQuestions`) · `JobContradictionState`
- `DimensionFindingsPage` · `DimensionMeasurement` · `JobLintSkipReason` · `JobLintStep` · `JobLintSteps` (`steps`, optional there)
- `JobLintState` (`verdict`, `findingsByThreat`, the job-level invariant stated in the comment on `findingCount`, `findingCount`, the `untieredCount` declaration comment, `untieredCount`, `blocked`, `byDimension`, `findingsByDimension`, `unstampedCount`, `lintRuns`) — declared `extends JobLintSteps`
- the per-dimension invariant, stated in the comment on `untieredCount`
- `:1209-1228` `LintRun` · `dimensions/outcome.ts:55` `DimensionSkipReason` · `:69` `DimensionNotMeasuredReason` · `:78-83` `DimensionNotMeasured`
- `services/ingest/jobs/dimension-lint.ts:44-64` step producers · `services/ingest/jobs/run.ts`: the two `findingsByThreatOf` count destructures and the writes they feed, `settledLintOf` and its two returned shapes, the `settleIngestFromResult` call, the `unstampedCount` withholding (at `6d3a8339`; unconditional since `92cffbfc`), and the two `dimensionLint.skipped` call sites
- `services/ingest/jobs/lint-findings.ts:77-88` `findingsByThreatOf` · `:151` `MAX_FINDINGS_PER_DIMENSION` · `services/ingest/jobs/registry.ts:61` `SETTLED_INGEST`, `:76-82` `isSettled`
- `docs/openapi/ingest.openapi.json:1829-1835` required array (`untieredCount` at `:1833`) · `:1874-1885` member descriptions · `:1882` the old-row rule · `:1883-1884` the `x-source` pointer, **corrected at `432d4b31`**: it cites `untieredCount` on `JobLintState` with `x-source-anchor` `readonly untieredCount: number;`, where it previously pointed at a line that no longer held the declaration

**Our tests** (repo-relative)

- `test/services/ingest-job-per-dimension-steps.test.ts:78`, `:160`, `:169-171`, `:177-185`, `:189-193`, `:219`, `:240-241`
- `test/services/ingest-job-kg-compile-failed.test.ts:44`, `:60`, `:65-66`, `:67`
- `test/services/ingest-job-dimensions.test.ts:114`, `:165-166`, `:170`, `:214-215`, `:220`, `:303`, `:411`, `:419-420`, `:513`, `:539`, `:544`, `:551`, `:557`, `:569`, `:575`, `:595`
- `test/services/ingest-job-contradictions.test.ts:61-66`, `:153`, `:160`, `:162`, `:168-183`, `:188-204`, `:233-235`, `:288`, `:307`
- `test/services/ingest-job-untiered-findings.test.ts:78-82`, `:115`, `:124`, `:144-152`
- `test/services/ingest-job-lint-by-dimension.test.ts:178`, `:210`, `:248-257`, `:261`, `:269`, `:345-362`, `:397`, `:402`, `:452`, `:471`, `:521`
- `test/host/ingest-job-lint-payload.test.ts:171-172`, `:202` · `test/services/ingest-job-status-old-shape.test.ts:34-46`, `:68-77`, `:88`
- `packages/api/src/host/ingest-job-kg-polarity.test.ts:331` · `packages/api/src/host/ingest-kg-compile-corpus.test.ts:344`
- harness: `test/fixtures/ingest-job-run.ts` · opt-in, not collected by any default selector: `test/vendor/ingest-corpus.vendor-e2e.ts:615`, `:667`, `:726-730`

**Their files** (`d68b6e0:web/src/lib/ingest.ts` unless stated)

- `:262` their `dimensions[]` element `{ name, status: "skipped", reason: DimensionSkipReason }` · `:264` `IngestJob` (`lint?`) · `:334` `LintDecision` · `:394-401` `DimensionFindingsPage` · `:411` `DimensionSkipReason` (four values, includes `not-in-route`) · `:413-419` their comment asserting the lint reason has no `not-in-route` · `:420` `DimensionLintSkipReason` · `:438-445` `DimensionMeasurementRecord`
- `:545-566` `DimensionContradictionsReading` · `:578-614` `DimensionLintState` · `:650-669` `LintRun` · `:692-754` `JobLintState` (`untieredCount` `:720`, `byDimension` `:730`, `findingsByDimension` `:739`, `unstampedCount` `:746`, `lintRuns` `:753`) · `:869-920` `readJobLint` · `:2298` the `as IngestJob` cast (**no decoder** anywhere in the file)
- `web/src/components/IngestJobView.tsx:952-958` the guarded reading (`aggregate.kind === "reported"`) and `:939-951` the rule above it, `:1017` the `!== undefined` bucket filter, `:1024`, `:1154`, `:1339`, `:296`, `:1986` (`?? ingestText("lintDimensionUnknownReason")`), `:1941` at `d68b6e0` (same fallback) — **their working tree**, dirty relative to `d68b6e0`

**Claim limits, stated once more**: no jsonb read-back of `wiki.ingest_job.payload` was performed; their uncommitted working tree was not certified; and the absence of a post-settle write is a search result across the directories named in 1.2, not a proof.

**Coverage of this document's own discipline claims.** Three claims arrived after the first audit passes. They are listed here, by section rather than by line, so that a reader checking coverage is not told the document is complete while they are invisible to it — and so that this list cannot go stale the way a line-numbered one would.

| claim | where it stands |
| --- | --- |
| the relay label's **revision** field, and the basis-tracking rationale for it | discipline item 3 |
| the three-state taxonomy of citations — resolves / resolved-elsewhere-and-stale / never resolved | discipline item 4, its bullet list |
| the per-class anchor-state statement with three counts, and the clause defining "resolved" | discipline item 4, the paragraphs after that list |
