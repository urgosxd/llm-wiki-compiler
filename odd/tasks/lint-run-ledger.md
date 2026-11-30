# lint-run-ledger — per-run audit ledger for ingest lint

Base: `e8e9bfe0` (tip of `feat/wiki-lint-after-compile`). Branch: `feat/lint-run-ledger`.

Goal: record every lint invocation of an ingest as an entry on `JobLintState`, so the fact "which lint ran, when, how many rules it dispatched, how long it took, and how it ended" exists for the first time. Today that fact is not derivable by anyone.

## Specs

**S1 — Optional field, and absence has exactly one meaning.**
`JobLintState` gains `readonly lintRuns?: readonly LintRun[]`: additive, optional. An absent `lintRuns` means **the record predates the field** — never "no lint ran". This is the same key-presence rule as `byDimension` and `measurement`. The doc comment must say why: `wiki.ingest_job.payload` is durable and never deleted, so a missing key is an age marker, and "lint did not run" is expressed only by an empty array or by a dimension's absence from `byDimension`.

**S2 — Shape.**

```ts
readonly lintRuns?: readonly LintRun[];

interface LintRun {
  readonly dimension: DimensionName;
  readonly scope: "page-local" | "corpus" | "threat-classifier";
  readonly rulesRun: number;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
  readonly findings: number;
  readonly outcome: "completed" | "skipped-budget" | "failed";
  readonly reason?: string;
}
```

**S3 — There are exactly three lints in an ingest, and each records itself at its own site.**
1. the threat classifier — the `classifyDocumentThreats` call at `store-dimension.ts:394`, `scope: "threat-classifier"`, `rulesRun: 1`;
2. the KG stack lint — inside the ingest transaction, `scope: "corpus"`;
3. the wiki corpus lint — `afterCommit`, `scope: "corpus"`.

Each seam must be **found on base `e8e9bfe0`**, never assumed from a line number. Up to 3 runs per job; 0 to 3 depending on which dimensions are active. **Do not cap below 3.**
An aggregator that infers "what ran" from counts is **forbidden** — that inference is precisely the fact nobody can derive today.

**S4 — `rulesRun` counts dispatched rule entries.**
For the classifier: `1`. For a corpus lint: the number of rule entries actually dispatched. The doc comment must state what the number means, because "17 entries / 26 ids" is a distinction this repository has already got wrong once: it counts **rule entries dispatched**, not rule ids known.

**S5 — A real clock, or the field is not declared.**
A real clock read at entry and again at exit at each site, plus `durationMs` so no consumer ever subtracts date strings. **If at any site the clock cannot be written honestly, that site reports it and `startedAt` is dropped from the shape entirely.** Do not declare a field that no code path writes: this repository has already shipped two `startedAt` fields nothing ever wrote.

**S6 — `outcome` has three values, and `reason` is required on two.**
`completed` | `skipped-budget` | `failed`. `reason` is present and non-empty for `skipped-budget` and `failed`, and absent for `completed`. Same rule as `measurement`: a run that did not complete must say why, and "did not run" is a different statement from "ran and found nothing".

**S7 — No verdict, no blocking flag on `LintRun`.**
Nothing on `LintRun` gates anything, and no `blockingEligible` or equivalent is added. Eligibility derives from `BLOCKING_DIMENSIONS` and the verdict lives on the job. A second place for it is the defect this field must not create.

**S8 — The reconciliation invariant, and honesty if it cannot hold.**
Per dimension: `Σ lintRuns[d].findings === byDimension[d].findingCount`.

It must be measured on a **real job** before it is declared an invariant. The named risk: `malformed-claim-citation` is emitted by **both** the threat classifier (`store-dimension.ts:394`) and the corpus linter (rule 7), so the same problem can be reported by two runs.
- If it closes on a real job → ship it as an invariant, with its RED test.
- If it does **not** close → state the exact reason in the doc comment and in the test, say which case breaks it, and **do not ship it as an invariant**. An invariant that cannot hold becomes a test somebody disables.
- If it closes **only because nothing deduplicates** while the coordinator folds both arrays, then say it in these words: **the invariant is satisfied and the data is wrong** — the panel double-counts one malformed citation as two, which is exactly the defect class this invariant structurally cannot detect.

**S9 — RED anti-vacuity.**
- Remove the recording at one site → that run disappears from the ledger and the test goes **RED**, quoted.
- Force a budget skip and a failure → `outcome` and `reason` are present and correct, and this leg was **RED before** the handling existed.

**S10 — Fence.**
No `BLOCKING_DIMENSIONS` change, no per-dimension verdict, no migration, no baseline edit, no change to `foundation/src/lint-verdict.ts`, no change to `missing-link.ts`. If any of these proves necessary: **STOP and report the size** instead of widening the change.

**S11 — Delivery.**
Two commits: (1) the type plus the three recording sites, (2) the tests including both RED legs. Each commit is green on its own. Extend any whole-record `toEqual` pin with observed values **in commit 1** — never `toMatchObject` — and say so in the commit body.
Gates per commit: `tsc`, `typecheck:tests`, `typecheck:kg`, `lint`, the focused suites, and both fallow gates at `FALLOW_BASE=426dffd5`. Plus a broad `vitest related` over the whole changed set at the final HEAD, reporting its **file and test population**, not just its exit code.
Review map and authored line count in each commit body.

**S12 — Base.**
Work lands on `e8e9bfe0`, the tip of `feat/wiki-lint-after-compile`, which holds run #3 — the `afterCommit` wiki corpus lint — that does not exist at `426dffd5`. A third commit to that branch, moving `measurement` from the findings page to the state object, is **not chased**: finish on `e8e9bfe0` and say so. Rebasing onto it is the Manager's sequence, not this branch's.

**S13 — Absolute.**
No push, no merge into `main`, no `--no-verify`, no baseline edit, no migration. No `.env` or credential access; do not run `env`, `printenv`, `set`, `export -p`.

## Tasks

| ID | Specs | Route | State |
| --- | --- | --- | --- |
| T1 | S12 | base correction to `e8e9bfe0` + this document | done |
| T2 | S1,S2,S4,S5,S7 | `LintRun` type and optional `lintRuns` on `JobLintState`, doc comments included | done |
| T3 | S3.1,S5,S6 | threat-classifier recording site | done |
| T4 | S3.2,S4 | KG corpus-lint recording site | done |
| T5 | S3.3,S4 | wiki `afterCommit` corpus-lint recording site | done |
| T6 | S11 | extend whole-record `toEqual` pins with observed values | done |
| T7 | S8 | empirical reconciliation measurement on a real job | pending |
| T8 | S8,S9 | reconciliation test + RED leg A (one site removed) + RED leg B (budget skip and failure) | pending |
| T9 | S11 | gates per commit + broad run population at final HEAD | pending |

Commit 1 = T2–T6. Commit 2 = T8–T9.

## Log

L1 — Manager assignment, 2026 (verbatim, key blocks):

> IMPLEMENT `lintRuns`. `main` @ `426dffd5`. Branch `feat/lint-run-ledger`.
> **Optional, and absence means the record predates the field — never "no lint ran".** Same key-presence rule as `byDimension` and `measurement`; write that in the type, citing that `wiki.ingest_job.payload` is durable and never deleted.
> There are exactly **three** lints in an ingest, and each must record **itself at its own site**: the threat classifier — `store-dimension.ts:394`; the KG stack lint — inside the ingest transaction, `scope: "corpus"`; the wiki corpus lint — `afterCommit`, `scope: "corpus"`. **Report each seam you found with `path:line`, and how the record travels from that site to the job record.** An aggregator that infers "what ran" from counts is forbidden.
> **State in the doc comment what the number means**, because "17 entries / 26 ids" is a distinction this repo already got wrong once.
> **If at any site the clock cannot be written honestly, that site reports it and `startedAt` is dropped from the shape entirely.**
> `LintRun` carries **nothing** about gating. Do not add `blockingEligible` or similar.
> **Test it.** If it does not hold for a real reason, **do not weaken it silently**.
> No `.env` or credential access; do not run `env`, `printenv`, `set`, `export -p`.

L2 — Manager correction (verbatim), received after L1 and authoritative over it on base and on S8:

> `feat/lint-run-ledger` was dispatched on `426dffd5`, but **run #3 — the wiki corpus lint at `afterCommit` — does not exist at that commit.** It lives on `feat/wiki-lint-after-compile`, tip `e8e9bfe0` (two commits: `6c137d34`, `e8e9bfe0`), verified with a broad run of 505 files / 2 993 tests green.
> **Do this:** bring your work onto `e8e9bfe0` — `git merge --ff-only e8e9bfe0` if your branch has no commits yet, or rebase onto `e8e9bfe0` if it does. That branch is unpushed and unmerged; base on its tip, do not merge it into `main` yourself.
> Note there is a third commit coming on that branch (moving `measurement` from the findings page to the state object). If it lands while you work, **do not chase it** — finish on `e8e9bfe0` and say so.
> **Test it on a real job before declaring it an invariant.** The concrete risk: `malformed-claim-citation` is emitted by **both** the threat classifier (`store-dimension.ts:394`) and the corpus linter (rule 7). So the same problem can be reported by two runs.
> **And check the direction I care about more:** if both doors report the same finding and the sum still closes because **nothing deduplicates** (the coordinator folds both arrays), then the invariant closing does **not** mean the number is right — it means the panel double-counts one malformed citation as two. **If that is what you find, say it in those words**: the invariant is satisfied and the data is wrong, which is precisely the class of defect it cannot detect.

L3 — Lead note, base `426dffd5` reconnaissance (agent `lint-run-seams`, result ref `result:lint-run-seams#1`), to be re-verified on `e8e9bfe0` and not trusted blindly:
`JobLintState` declared at `packages/wiki/src/services/ingest/jobs/types.ts:379`; `byDimension` built by `byDimensionOf` at `run.ts:707` and assembled by `lintStateFor` at `run.ts:760`; durable job write once per stabilize via `patchIngest`/`withPatch` (`registry.ts:245-274`); no `afterCommit` lint and no `measurement` at this base — both consistent with the base being wrong; corpus `rulesRun` count not exposed in one place; no UI panel enumerating per-dimension runs found, so the observable may be the job read model rather than a display. Every one of these must be re-established on `e8e9bfe0` before it is used.

L4 — Commit-1 implementation, all three seams re-verified on `e8e9bfe0` and the decisions taken:

Seam table as found (line numbers are the post-change ones; every `path:line` was re-read on base before editing):

| # | site | transaction context | how the record travels |
| --- | --- | --- | --- |
| 1 | `packages/wiki/src/dimensions/wiki/store-dimension.ts:468` `classifyDocumentThreats(handle.input)` | INSIDE the coordinator's transaction (`coordinator.ts:521` `db.transaction(async (tx) => …)`, `scope = { tx }` at `:522`, `recordCommit` at `:528`) | row built at `:481` → `CommittedWrite.lintRun` (`dimensions/types.ts`) → `recordCommit` → `DimensionRun.lintRun` → `judgeCompiledState` → `IngestLintObservation.lintRuns` → `IngestOutcome.lint` → `writeToDimensions` → `jobs/run.ts:786` `observedLintStateOf` → `JobLintState.lintRuns` → `registry.patchIngest` → `wiki.ingest_job.payload` |
| 2 | `packages/wiki/src/dimensions/kg/index.ts:1030` `readOwnFindings(options, scope)` | SAME transaction as seam 1 (`readFindingsOnTransaction(scope.tx)` → `readStackFindings` → `lint-stack.ts` `lintKgStack`) | row built at `:1044` on the same `CommittedWrite`, then the same hops as seam 1 |
| 3 | `packages/wiki/src/dimensions/wiki/corpus-lint.ts:217` `settleWithin(lintCorpus(root, env), budgetMs)` inside `lintCorpusAfterCommit`, reached from `store-dimension.ts` `afterCommit` → `postCommitCorpusLint` (`:126`) | AFTER the commit (`coordinator.ts` `runProjections`, `scope = { tx: undefined }`) | row built at `:227` on `AfterCommitLintOutcome.lintRun` → `runProjections` collects `AfterCommitLintOutcome[]` → `IngestOutcome.corpusLint` → `observedLintStateOf` → `JobLintState.lintRuns` |

Decisions implemented:
- **D1**: `CommittedWrite.lintRun` for seams 1 and 2, `AfterCommitLintOutcome.lintRun` for seam 3, `DimensionRun.lintRun` carried by `recordCommit`. Collection is `lintRunsOf(...)` (`jobs/types.ts:799`), a mechanical concatenation that drops absent rows — no inference from counts, `byDimension`, `findingsByThreat` or a dimension list anywhere.
- **D2**: a real clock pair at all three sites; `lintRunOf` (`jobs/types.ts:768`) reads the exit clock itself, so `startedAt`/`endedAt`/`durationMs` are one measurement. No site was dropped.
- **D3**: `rulesRun` is derived at seams 2 and 3 and is `1` at seam 1: seam 2 reads `KG_LINT_RULES_RUN` (`lint-stack.ts:169` = `LINT_DETECTORS.length`, the array the lint dispatches from at `:186`); seam 3 reads `DISPATCHED_RULE_ENTRY_COUNT` (`linter/index.ts:151` = the three registries' `.length` sum). Observed value at seam 3: `rulesRun: 17`.
- **D4**: `lint-timeout` → `skipped-budget`, `lint-failed` → `failed`, both with `reason` = the existing bounded `detail`; `completed` omits the key. Mapping lives in `corpus-lint.ts:281`.
- **D5**: no gating member was added anywhere.

Extra beyond D1–D5, and why: an `IngestBlockedByThreat.lintRuns` arm, so a REFUSED record also carries the runs that preceded the refusal — without it, a refusal record from this build would omit the key and S1's "absent means the record predates the field" would be false for it. Also `DIMENSION_PORT_VERSION` 5 → 6, matching the file's own rule that every additive port change bumps the number; nothing in the tree consumes the value (grep: definition + re-export from `dimensions/index.ts` only).

Both ledger-count reads are guarded (`catch` → `undefined` → no row). Reason: a ledger row is a REPORT and may never be the reason an ingest fails; two existing suites replace `@repo/kg` and `linter/index.js` wholesale, and an unguarded read turned a committed graph and a completed corpus lint into failures. Absence is honest there; a fabricated count is not.

L5 — Manager approval (received during commit 1), authorizing four surfaces that the original edit list omitted. Verbatim on the decision:

> **Approved: option 1 — A + B + C + D are derived surfaces.** They were gaps in my list, not scope changes, and each one is genuinely required by a spec I wrote.

- **A** `packages/wiki/src/dimensions/wiki/corpus-lint.ts` — seam 3 records itself where the lint is invoked and budgeted; writing it from `store-dimension.ts` would be the aggregator-from-elsewhere pattern S3 forbids, and the file already owns the only cycle-safe lazy `import("../../linter/index.js")`.
- **B** `packages/llmwiki-kg/ts/src/core-index.ts` — one value re-export line, so `kg/index.ts` reads D3's derived count from `@repo/kg`. **Ratchet condition:** `KG_LINT_RULES_RUN` had to join an EXISTING `@repo/kg` import declaration, never a new one, because `no-restricted-imports` counts declarations; satisfied — `kg/index.ts` still has the same three declarations and the ratchet reports no new violation.
- **C** `test/services/ingest-job-dimensions.test.ts` — extend the four whole-record `toEqual` pins with the OBSERVED value (`lintRuns: []`, because these suites compose dimension doubles that write no row).
- **D** `test/services/ingest-job-lint-by-dimension.test.ts` — add `lintRuns` to the whole-key-set pin at the refusal case.
- Also required, on the manager's rule: no `toMatchObject`, no weakening of an existing pin, no baseline edit. The port bump stands because nothing consumes the number.
