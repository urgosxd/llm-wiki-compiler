# KG ingest enforcement

Branch: `feat/kg-ingest-enforcement`

This unit moves the KG ingest commit so the lint verdict is decided before the first write.

## Specs

Quoted from the Manager's assignment for this branch.

### S1 — Move the commit, do not add a check

The verdict must be decided **before the first write**, so refusing leaves the graph untouched. **Adding a refusal after the commit is not enforcement — it is a lie with a good message.** If moving the commit is impossible without restructuring, **stop and report why** rather than shipping a refusal that cannot honour its own claim.

### S2 — Refusing must be provable: nothing written

Pin the rejection by observable effect: after a refused ingest, **every affected table is byte-identical to before**, and the counters the caller sees are unchanged. **Assert against the database, not against the absence of an exception.**

### S3 — The wiki chokepoint is the reference, not the design

`packages/wiki/src/dimensions/coordinator.ts` decides between `prepareEveryDimension` and `commitOrReport`, holds on a `review` verdict, and has an acceptance path. **Read it before designing.** Its hold is durable, its justify commits the held artifact without re-running the model, and its reject names what must change. **Match that shape or state precisely where the KG must differ and why.**

### S4 — A `HIGH` must not dead-end

The KG acceptance store now exists (`kg_finding_acceptances`, Stack-scoped, FORCE RLS, routed through `bindTenant`). **A refused ingest must leave the human a way to justify and proceed, and re-running must then ingest that document.** If the resolution path cannot reach a refused ingest, say so plainly and refuse to ship the block — **a gate with no escape is worse than no gate.**

### S5 — Do not regress the honest refusal

`A10` refuses when no acyclicity is declared; that refusal must survive. `Risk: none` is not available to this unit; state which items hold.

### S6 — Environment and gate

Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. **One gate run at a time — no other full-suite run active on this host**; parallel runs share reused container labels and one reaps the other's container. Gate of record on the handed-off head: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, **commit nothing after the gate**. Base `0894af2e` = **1076 files / 7864 tests**; account for every delta per test file with its count and state which half is git-verified.

Allowed edit surfaces — enforced and non-negotiable
`packages/llmwiki-kg/ts/src/routes/ingest/**`, `packages/llmwiki-kg/ts/src/dimensions/kg/**`, and `test/**` for new tests. **Do NOT touch `packages/api/**`, `packages/*/src/mcp/**`, `scripts/apply-schemas.sh`, or the wiki ingest routes** — a parallel unit owns those. If your work needs a change there, report it as a required follow-up with its `path:line` and stop; do not reach.

This is `item 4` (transactional concurrency) and `item 1` (stored data) territory. **Say which apply and why, and if you cannot prove S2, do not merge the block.**

## Tasks

The decomposition was frozen after reconnaissance; T5 is blocked on an authorization decision recorded in L4.

- [ ] T1 — decide the lint verdict on a read-only transaction before `compile-chunks.ts:266` and refuse on `review` having written nothing; the gate must be stubbable through a dependency seam mirroring the existing `decisions?` seam at `router.ts:93` — S#: S1 — route: worker, test-first — commit: pending
- [ ] T2 — prove the refusal by database effect: `stackFingerprint` unchanged across the refusal and the caller-visible counters unchanged, copying the precedent at `compile-spend-fingerprint.test.ts:206-230` — S#: S2 — route: worker, test-first — commit: pending
- [ ] T3 — make the refusal actionable and keep the escape reachable: the refusal names findingId/rule/remediation, and the pre-write gate filters `loadAcceptedFindingIds` (`core/lint/finding-acceptances.ts:258-276`) so a recorded acceptance lets the re-run ingest the document — S#: S3, S4 — route: worker, test-first — commit: pending
- [ ] T4 — assert the A10 no-acyclicity refusal still reports exactly as before; no edit to `cycle-axis.ts` — S#: S5 — route: worker, regression assertion — commit: pending
- [ ] T5 — authorized: replace the absence-pin at `packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts:193-219` with "a `review` verdict refuses before the first write", under three conditions recorded in L5 — S1 — route: worker, authorized out-of-surface
- [ ] T6 — run the gate of record on the handed-off head and account for every test-count delta against base `0894af2e` (1076 files / 7864 tests) — S#: S6 — route: verify — commit: pending

## Risks and preconditions

This unit is item 1 (stored data) and item 4 (transactional concurrency); `Risk: none` is not available.

### Precondition P1 — BLOCKING ON THE CONTRADICTION ENGINE, not a follow-up

`accept_finding` refuses to accept a `kg.orphan-entity` finding whose subject matches other than exactly one row (`subject_ambiguous`, `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:580`, the `if (named !== 1) return ambiguousRefusal(...)` line; builder at `:458`, `reason: SUBJECT_AMBIGUOUS` at `:467`). For that finding class the escape from a refusal does not close at all: the human cannot write the acceptance.

Today this is unreachable in production only because NO production KG rule emits `HIGH` (`core/lint/lint-stack.ts:95-98`). The gate is therefore safe to ship on exactly that condition and no other: `subject_ambiguous` must be closed before any production `HIGH` lands, and the first production `HIGH` producer must not be a rule whose acceptance `accept_finding` refuses.

This is stated as a precondition rather than a follow-up because an orphan-entity is plausibly the first real `HIGH` this system will ever emit. If that lands while this hole is open, the block becomes a dead end overnight, and nothing would connect the two units. A follow-up is something a future session might read; a precondition is something that stops the next unit.

### Tier scope — only `HIGH` blocks, and this gate is INERT today

Product decision from the human, verbatim: "el flujo solo debe ser para cuando es high tier, para medium tier es por mcp". Only the `HIGH` tier blocks and enters the resolution flow. `MEDIUM` is consumed over MCP and must never block; this unit builds no `MEDIUM` reading surface, which belongs to the parity unit.

`lintVerdict` (`packages/foundation/src/lint-verdict.ts:116`) reviews only when a finding's threat is `HIGH`, so the tier restriction holds by construction. It is also pinned by observable effect, not by reading that function: a graph whose only findings are `MEDIUM` ingests successfully and writes its rows. A gate that blocked `MEDIUM` would be the worst possible regression here, because with zero production `HIGH` rules it would block everything.

Say the consequence plainly, because a reader must not be left with the opposite impression: with no production `HIGH` rule, `MEDIUM` is what every finding is today. The enforcement this unit ships is therefore unexercised in production and provable only against a fixture-labelled id. It is correct, and it is inert until a real `HIGH` exists.

### Why the escape terminates

As a consequence of S1 and S2, not as an extra guarantee: the gate lints the graph BEFORE this document is in it, and a refusal writes nothing, so the re-run lints a byte-identical state. Same defect, same content, same `kgf:` id, the acceptance matches, the filtered verdict is `proceed`, and the document ingests.

`deriveFindingId` (`core/lint/finding-id.ts:82-86`) hashes ONLY content — `[stackId, rule, class, subject, message, occurrence]` — never severity, tier, engine, assumption, threat, an index or a timestamp. That is what makes T3's proof non-circular: the fixture supplies a threat label, not an identity.

### Concurrency, stated for a human reader

Under a concurrent ingest the graph can change between a refusal and its re-ingest, so finding content changes and the ids move. The human may then have to justify again — but they are blocked on a genuinely different finding rather than looping, which is correct behaviour. The consequence worth knowing: the escape is only as stable as the pre-write graph.

### Documented limit — homonym ordinals

Two byte-identical findings are separated only by an `occurrence` ordinal (`core/lint/finding-id.ts:42-46`). Accepting one of two homonyms is unambiguous; which id belongs to which homonym is not observable. Upstream limit, not fixed here.

### Scope exclusion — HTTP acceptance surface

KG acceptance is MCP-only today: `lint_kg` → `accept_finding` → `recordAcceptance`, with no HTTP surface. Bringing the flow to both transports belongs to the parity unit. This unit does not forget it; it does not own it.

### Documented limit — the citation pin binds line numbers and token presence, not truth

`packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` is the only thing in this repository that reads `docs/kg-mcp.md`, and what it binds is narrow: a cited range must still be spelled on the page, and the lines it names must still carry the tokens the claim depends on. It does not bind truth. A page can be fully green while stating the opposite of what ships.

This page proved both halves at once. At base `0894af2e` it was cited-consistent — every claim green — and it documented the verdict as "computed and NOT enforced", which is exactly what this unit removed. The two failures the gate found at `b83f9658` were therefore of different severity, and the difference is the point: the moved line numbers (`lint-stack.ts:119` → `:123`, `145-155` → `149-159`) are the pin working as designed, a documented line moved and the suite noticed; the untrue prose is the limit of the pin, because no assertion on this page reads the sentence a citation sits in, and none can.

## Log

### L1

Project assignment for branch feat/kg-ingest-enforcement:

LARGE tracked feature, the riskiest of the day. Create `odd/tasks/kg-ingest-enforcement.md` (header, numbered `## Specs`, `## Tasks`, `## Log` whose `L1` is the human's request verbatim). Do not push, do not merge.

## The gap, as measured
`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:85-91` states it explicitly: the verdict is **computed and not enforced**, because `routes/ingest/compile-chunks.ts:266` commits through `prepareIngest` **before** classification at `:271-285`, so a refusal at `finishCompile` would leave committed rows behind and lie about graph state. **The refusal was honest. This unit removes the reason for it.**

## S1 — Move the commit, do not add a check
The verdict must be decided **before the first write**, so refusing leaves the graph untouched. **Adding a refusal after the commit is not enforcement — it is a lie with a good message.** If moving the commit is impossible without restructuring, **stop and report why** rather than shipping a refusal that cannot honour its own claim.

### L2

Reconnaissance established that no existing code link connects a KG `HIGH` finding to `kg_finding_acceptances` inside the ingest path: the table is currently read only by `packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:198`, where it filters a lint report, and `lint-kg.ts` lies under `packages/*/src/mcp/**`, which is outside this unit's allowed edit surfaces. Reconnaissance also established the shape of the wiki reference verdict: it opens no transaction before refusing, discards the prepared handles, holds durably, and names remediation as `{findingId, whatIsWrong, whatMustChange}`.

### L3

Reconnaissance evidence, each item with its location.

- The premise holds: `compile-chunks.ts:266` runs `prepareIngest` in its own transaction that COMMITS on return; `:271-285` is a separate `run` for `persistClassification` + `commitWith`. Runner `db.ts:187-191`; contract `db.ts:173-174` (resolve → COMMIT, throw → ROLLBACK). A throw at `:271-285` therefore leaves graph rows committed, as `lint-stack.ts:87-93` states; that comment names this unit: "Moving that earliest commit is its own unit".
- S1 is reachable without restructuring: `lintKgStack(tx, stackId)` (`lint-stack.ts:119`) is pure reads; the verdict is produced at `:144` by `lintVerdict(findings)` (`packages/foundation/src/lint-verdict.ts:116`); `LintVerdict` is `proceed | review(causes) | dismiss`.
- No production KG rule emits `HIGH` (`lint-stack.ts:95-98`), so the blocking tier is fixture-proven only; no production rule will be invented.
- The S2 instrument exists: `stackFingerprint` (`routes/ingest-harness.ts:334`) digests 7 tables including `kg_classification_log` and `stack_documents.audit`; precedent `compile-spend-fingerprint.test.ts:206-230`.
- `compile-route.test.ts` lives inside the allowed surfaces and drives the route in-process via `createIngestRouter(deps)` with injectable `{wrap, apiKey, run, decisions}` (`router.ts:73-99`); `compileWith` and `classification` are NOT injectable.
- `packages/llmwiki-kg/ts/src/dimensions/` does not exist, so the allowed surface `packages/llmwiki-kg/ts/src/dimensions/kg/**` is vacuous and the only usable production surface is `routes/ingest/**`, which is one of the two trees the pin scans.
- S5 is untouched by this plan: A10 is `cycle-axis.ts:122-126` with reason `cycle-axis.ts:52-53`, asserted at `cycle-axis.test.ts:339` and `:352`.
- S3 divergence to state rather than paper over: the wiki holds a prepared artifact durably and commits it later without re-running the model; `kg_finding_acceptances` (`db/schema.sql:698-731`, written by `core/lint/finding-acceptances.ts:101-136`) records finding IDs only, so there is no held artifact to commit and the KG escape is record-acceptance-then-re-ingest, at the cost of re-extraction.

### L4

- Enforcing S1 requires `routes/ingest/compile-chunks.ts` to read the verdict vocabulary that `core/lint/lint-verdict.test.ts:177` forbids by source scan over `INGEST_TREES` (`:165-168`), which includes `packages/llmwiki-kg/ts/src/routes`.
- That test file is outside this unit's allowed edit surfaces, so T5 is blocked pending authorization.
- The gate was NOT relocated into an unscanned directory to keep the scan green, because that would defeat the pin's intent while leaving it green.
- T1-T4 are also effectively blocked, since a slice that wires enforcement leaves that pin red and the gate of record cannot be green without T5.

### L5

Manager authorized the single out-of-surface edit at `packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts:193-219`, and accepted the correction that the allowed surface `packages/llmwiki-kg/ts/src/dimensions/kg/**` was named from memory of where the code lives rather than from `test -d`: that tree does not exist, so the only usable production surface is `routes/ingest/**`, which is itself one of the two trees the pin scans. The collision is structural rather than engineered: it changes the argument from "we could not route around it" to "there is nowhere to route to."

The reasoning the authorization rests on, recorded in the Manager's words because it is the standard this unit is held to: "a pin kept green by routing around it is worse than a red one, because a red pin tells you the contract changed and a green lie tells you nothing." The gate was available in an unscanned directory and was deliberately not put there.

L5 carries the Manager's three conditions on T5's replacement, which T5 must satisfy:
1. It must not narrow the population. The old pin scanned both ingest trees; a replacement asserting ordering in one file would be a weaker pin with a stronger name. The new test must name the files it examined, state that `routes/ingest/compile-chunks.ts` is among them, and assert the ordering in that file; the existential assertion at `:213-215` stays doing its job.
2. The superseded contract stays readable, with one line saying why it no longer holds and which unit moved it. That this repo once pinned "nothing enforces this, honestly" is the evidence the refusal was honest, and deleting it erases the record of a decision.
3. Say which test proves what. A static scan and a behavioural assertion are different classes of evidence and must not be swapped silently: S2's database-byte-identity test carries the proof that nothing was written, and the scan test does not pretend to.

### L6

Manager sustained an objection to L3's S3/S4 divergence and it is not a formality. Because acceptance is keyed on `findingId` and a re-ingest re-runs the model, a second extraction that produces a different claim set produces different finding ids; the acceptance the human just wrote would then not match the finding that reappears, and the document would block again — the human justifies, re-ingests, and is refused by something they already approved.

S4 is therefore NOT satisfied by "a way exists". The escape must be shown to TERMINATE: justify a `HIGH`, re-ingest the same document, and show either that the same finding set recurs and the ingest proceeds, or that it does not. If it does not, this unit says so plainly and does not ship a gate whose escape does not close, rather than describing the failure as "at the cost of re-extraction". T3 carries that obligation and its evidence is required either way.

### L7

Manager accepted the termination argument and directed that it be recorded in those words: it holds because it is a consequence of S1+S2, not an extra guarantee. Manager also directed that the `subject_ambiguous` hole be recorded as a BLOCKING PRECONDITION P1 on the successor unit in this document's own risk section rather than as a follow-up outside this unit's surfaces, because a follow-up may be ignored while a precondition stops the next unit; and that the concurrency consequence be stated where a human will read it, not only in a risk line. Manager named the MCP-only acceptance surface as an exclusion owned by the parity unit.

Implementation order directed: T1/T2 → T3 → T5.

### L8

Manager relayed the human's product decision verbatim — "el flujo solo debe ser para cuando es high tier, para medium tier es por mcp" — and two consequences: verify by observable effect that the gate cannot block on `MEDIUM` (a `MEDIUM`-only graph must ingest AND write its rows), and build no `MEDIUM` reading surface, which belongs to the parity unit. Manager also directed that the document state, in exactly these terms, that with no production `HIGH` rule `MEDIUM` is what every finding is today, so the enforcement is unexercised in production and provable only against a fixture-labelled id: correct, and inert until a real `HIGH` exists.

The P1 citation was corrected from `accept-finding.ts:584-588` (a doc comment) to the live sites `:580`, `:458`, `:467`.

### L9

Gate of record, run on the clean tip `b83f9658` with `turbo run test --filter=//` and `$?` read from the unpiped invocation: `GATE_EXIT=1`, population `Test Files 1 failed | 1073 passed | 5 skipped (1079)` / `Tests 2 failed | 7864 passed | 12 skipped (7878)`. Both failures were in `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts`, and their cause is documentation this unit invalidated: four lines landed in `core/lint/lint-stack.ts` above `:119`, so every citation below them moved.

What the gate could not see is the larger defect. `docs/kg-mcp.md` stated that the verdict "is computed and NOT enforced is the specification, not an omission" — the opposite of what ships after S1 — and no test could catch that, because the citation pin binds line numbers and token presence, not truth. The page was cited-consistent at `0894af2e` while being wrong about the behaviour. The citations now resolve again, and the prose states that the verdict is enforced before the first write, that only a `HIGH` threat refuses while `MEDIUM` is consumed over MCP, and that the enforcement is inert until a real `HIGH` producer exists.

The two-halves rule held, and the halves are not equally proven. File counts are git-verified: 1077 at base to 1080 at `b83f9658`, and the executed population is 1079 because `vitest.config.ts:83` excludes one of the 1080. Test counts are observed only: the base's 7864 was not re-run by this unit, so no per-file test delta is git-verified, only the population the gate printed.

Verifier note: do not copy this worktree with `cp -a`. That copies `.git` as a POINTER, and a `checkout --detach` inside the copy moves THIS worktree's HEAD and index. Copy the tree, not the pointer: `git archive` or a fresh clone, never `cp -a`.

### L10

Manager rejected a net-zero-line-count fix to the `lint-stack.ts` doc block, and the reason is the standard to apply next time: a pin exists to notice that documented lines moved, not to decide how much may be said. Shrinking true text so a cited number stays constant is the quiet form of routing around a pin, and it plants a latent defect that fires on someone else's work — an unrelated future sentence in that comment would land red with two failures that look like that author's bug, which is how a gate teaches people to distrust it and then to disable it. The remedy is to move the numbers, in the page and in the pin's own claim table, with the tokens unchanged.

Recorded as a contrast too, so this is not misread as a rule against the same mitigation everywhere: appending at EOF to avoid disturbing existing lines is legitimate when the content must exist and the lines can be recovered elsewhere; it is not legitimate for shrinking to fit.

The two-row `CLAIMS` edit in `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` — `119` → `123` and `145-155` → `149-159`, tokens unchanged — was a surfaces amendment granted for this unit alone. That file otherwise belongs to the parity unit.

### L11

Four citations on `docs/kg-mcp.md` were verified against the source in this unit and all four had drifted — two by this unit's own +4 lines, two by earlier commits — and none of them was wrong when written.

"None was never-right; all four were exactly correct when written. The page's citations are not sloppy, they are accurate statements that four branches falsified by inserting lines."

"That is an argument for the pin existing, not against the documentation." A citation that was exactly correct when it was written and is false now is a reason to keep the pin, not a reason to distrust the page: the pin is the only thing in this repository that notices a claim expiring, and a page nobody has reason to distrust needs that notice more, not less.

The manager's reading of the day is the general form of the same fact: thirty-one citations were falsified across four branches today by inserting lines, and not one of those citations was wrong when written, so the failure is not careless authors but that a line number is a claim which silently expires when anyone edits above it.

The source carried the same false claim in a worse place. The module header of `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts` held a section titled "Why the result carries a verdict this package does not enforce" and said the verdict was read by nothing on the ingest path — the page's claim, in the register a reader trusts most. It was superseded in the same register as the page: true-then, what moved, superseded. A false heading does more damage than a false paragraph, because the heading is what a reader takes as the file's summary and they stop there.

Nothing was shifted by arithmetic this time. The edits landed at the header block that was `:49-53` and the field comment that was `:146-147`, which is above every citation this branch had, so after the source edits were finished the page's citations and the pin's two `CLAIMS` rows were re-derived once, with `grep -n` against the final 169-line file. Final values: `lintKgStack` `:123` → `:130`; the axes range `:149-159` → `:157-167`; the return literal (`:136-152` shorthand and the `:144-160` key-order claim) → `:151-168`; the `KgLintResult` shape `:76-111` → `:83-118`; the verdict field `:108` → `:115`; the stamping range `:137-143` → `:144-150`. The detectors-issue-`select`s range stayed `:46-47`, above the edited heading, and was verified rather than assumed.

### L12

MEASURED: six comments in files this unit itself created cited `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts` lines that two rounds of additions invalidated — one round in the `verdict` field doc, one in the module header — and four of the six were already stale before the second round. Adding a line to the most-cited file creates work in files the author never opened.

THAT is why the drifted citations were correct when they were written, and it is also the limit of the claim: four of the six were exact at their commit and drifted by insertion, while the two that cited `:85-91` were never exact and their paragraph already occupied `:87-93` when they were typed. The tax is structural, not editorial, and it does not distinguish the two cases: a drifted number and a number that was wrong on arrival look identical in review, and only reading the source tells them apart. A `path:line` claim expires whenever anyone inserts a line above it, and the files carrying the claims are read by nobody who edits the source.

STRUCTURAL FOLLOW-UP, recorded as a measured conclusion rather than as a wish: a stable symbolic anchor beside the code — cited by anchor instead of by line — would break the cycle, because an anchor does not move when lines are inserted above it. `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` is the right instrument for today's reality because it NOTICES the drift, but noticing is remediation, not prevention, and this unit has now paid the tax at L9, at L11 and again in this pass.

Applies wherever "no code changed" is claimed, which is the second thing this pass leaves behind: the proof used here was structural — the file stripped of comments and blank lines, then diffed against its base — because a hunk scan shows what DID change while stripping shows what did NOT, and the second is the actual claim.
