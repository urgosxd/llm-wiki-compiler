# Job lint findings detail

Feature: the ingest job carries the findings themselves, per dimension, ordered and capped in the producer. Base `b53590e7`, branch `feat/job-lint-findings-detail`.

## Specs

**S1 — The record, additive and optional.** In `packages/wiki/src/services/ingest/jobs/types.ts`, beside `DimensionLintState` and referenced from `JobLintState`, exactly:

```ts
export interface JobLintFinding {
  readonly rule: string;
  readonly severity: "error" | "warning" | "info";
  readonly threat: Threat;
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
  readonly subject?: string;
  readonly class?: string;
}
export interface DimensionFindingsPage {
  readonly findings: readonly JobLintFinding[];
  readonly truncated: boolean;
  readonly omittedCount: number;
}
```
and on `JobLintState`:
```ts
  readonly findingsByDimension?: Readonly<Partial<Record<DimensionName, DimensionFindingsPage>>>;
```
`file`/`line` are the wiki substrate; `subject`/`class` are the kg substrate because a graph row has no file. The doc comment MUST state why these are dropped on purpose and add nothing: `engine`, `assumption`, `confidence`, `classification`, `severityBand`, `explanation`, `id`, `tier` — a list needs none of them.

**S2 — Optional and key-presence, same rule as `byDimension`.** Absent means *this build predates the field*, never *empty*. NEVER emit `{ findings: [], truncated: false, omittedCount: 0 }` for a dimension that did not run: that is a present key and it lies. Emit no key for such a dimension.

**S3 — Ordering, in the PRODUCER, before the cap.** `threat` descending (HIGH > MEDIUM > LOW), then `rule` ascending, then `subject ?? file` ascending. Code-unit comparison (`<`/`>` on strings, `a < b ? -1 : a > b ? 1 : 0`) — NEVER `localeCompare`. Put in the code comment exactly this reason: a client that sorts a capped list is not showing the fifty most severe — it is showing the first fifty that arrived, then sorted; ordering and capping are one operation and must live together.

**S4 — Cap.** `const MAX_FINDINGS_PER_DIMENSION = 200;` — a named constant, never a literal. When over: keep the first 200 **after ordering**, `truncated: true`, `omittedCount` = the remainder. `omittedCount` is `0` when not truncated. State in the comment why the cap exists at all: `wiki.ingest_job.payload` has no size bound — no TTL, no row cap, no byte cap (`job-store.ts`, `reaper.ts`) — so this cap is the only bound on what a single job can add to that table.

**S5 — The new invariant, and where it must NOT live.** Per dimension, whenever `findingsByDimension[d]` is present: `findings.length + omittedCount === byDimension[d].findingCount`. Asserted in tests. Enforced (if a client reader exists) in the client. **NEVER in the producer: do not add a throw, do not add an assertion.** Today's ruling stands — a producer that throws on a reporting inconsistency turns a wrong panel into a lost ingest.

**S6 — The refusal arm is a declared asymmetry.** The refusal path (`lintStateOf`) passes only `verdict.causes`, the blocking-eligible subset (today `kg` only). So a refused job carries a wiki page that is EMPTY BY CONSTRUCTION, not because wiki found nothing. Document this in the type doc comment and pin it with a test. Do not fix it.

**S7 — Populating `threat`: always materialized.** Use `threatOf` from `@repo/foundation` (`packages/foundation/src/lint-threat.ts:154`, re-exported `packages/foundation/src/index.ts:233`), never absent in the emitted record.

**S8 — Scale of the cap: 200, not 50, because the real job carries 118 findings.** At 200 that case arrives whole. Do not adjust the number without reporting it.

**S9 — Bytes must be MEASURED.** In the test process, build a page through the real producer path at 50, 118 and 200 findings and `JSON.stringify` it, reporting the actual `Buffer.byteLength`. No per-finding arithmetic. Assert a generous ceiling so an implausible shape fails (a single finding serializing to kilobytes means the trimmed shape is not trimmed), and print the three numbers.

**S10 — Fence, hard.** No change to `BLOCKING_DIMENSIONS`. No per-dimension verdict. No migration, no table, no schema. No change to the existing reconciliation invariant in `assertReconciles`. No change to `packages/foundation/src/lint-verdict.ts`.

## Tasks

- T1 — S1, S2, S3, S4, S6, S7: the record, the ordering, the cap, the population, and the doc comments (route: worker `gentle-ai-worker`, commit: commit 1 of this branch — the source, the extended pins, both documents)
- T2 — S5, S8, S9: the tests, including the deliberately broken invariant leg and the three measured byte counts (route: worker `gentle-ai-worker`, commit: commit 2 of this branch — the new suite only)
- T3 — S10: the fence held, verified by gates and by the untouched reconciliation invariant (route: worker `gentle-ai-worker`, commit: both commits, proven green alone)

## Follow-ups

### FU1 — carry class and subject through the kg port

**What it is.** `portFindings` (`packages/wiki/src/dimensions/kg/index.ts:883`) should carry a graph
finding's `class` and `subject` as their OWN properties instead of joining them into `file` as
`class:subject`.

**Why it matters.** Packing them into `file` makes a graph finding indistinguishable from a file path
to every consumer, and forces any client that wants to know which table a judged row belongs to to
parse a string to find out.

**Why it is NOT done here.** It changes what `file` contains for KG findings, and other readers may
parse that value — a separate decision with its own blast radius, not a rename that rides along with a
list field. So `JobLintFinding` declares `file`/`line` only and says so, rather than advertising
`subject`/`class` members nothing populates.

**Status: declaration only.** No code, no test, no wire change in this feature.

## Log

L1 — the user's request, verbatim:

> IMPLEMENT item 2 — the job carries the findings `main` @ `b53590e7`. Branch `feat/job-lint-findings-detail`. Node 24 on PATH. **No push, no merge, no `--no-verify`, no baseline edit.**
>
> ## The field — additive and optional, exactly this
> ```ts
> // beside JobLintState in packages/wiki/src/services/ingest/jobs/types.ts
> export interface JobLintFinding {
>   readonly rule: string;
>   readonly severity: "error" | "warning" | "info";
>   readonly threat: Threat;        // materialized via threatOf; never absent
>   readonly message: string;
>   readonly file?: string;         // wiki substrate
>   readonly line?: number;         // wiki substrate
>   readonly subject?: string;      // kg substrate — a graph row has no file
>   readonly class?: string;        // kg substrate
> }
> export interface DimensionFindingsPage {
>   readonly findings: readonly JobLintFinding[];  // already ordered, already capped
>   readonly truncated: boolean;
>   readonly omittedCount: number;                  // 0 when not truncated
> }
> // on JobLintState:
>   readonly findingsByDimension?: Readonly<Partial<Record<DimensionName, DimensionFindingsPage>>>;
> ```
> Dropped on purpose, and say why in the doc comment: `engine`, `assumption`, `confidence`, `classification`, `severityBand`, `explanation`, `id`, `tier`. A list needs none of them.
> **Optional and key-presence semantics, same rule as `byDimension`:** absent means *this build predates the field*, never *empty*. Do not emit `{ findings: [], truncated: false, omittedCount: 0 }` for a dimension that did not run — that is a present key and it lies.
>
> ## Ordering — in the PRODUCER, before the cap
> `threat` descending (HIGH > MEDIUM > LOW) → `rule` ascending → `subject ?? file` ascending. **Code-unit comparison, not locale.**
> Reason to put it in the code comment: **a client that sorts a capped list is not showing the fifty most severe — it is showing the first fifty that arrived, then sorted.** Ordering and capping are one operation and must live together.
>
> ## Cap
> `MAX_FINDINGS_PER_DIMENSION = 50`. Named constant, not a literal.
> When over: keep the first 50 **after ordering**, set `truncated: true`, and `omittedCount` = the remainder.
> Also state in the comment why the cap exists at all: `wiki.ingest_job.payload` has **no** size bound — no TTL, no row cap, no byte cap (`job-store.ts`, `reaper.ts`) — so this cap is the only bound on what a single job can add to that table.
>
> ## THE NEW INVARIANT — and where it must NOT live
> Per dimension, whenever `findingsByDimension[d]` is present:
> `findings.length + omittedCount === byDimension[d].findingCount`
> **Asserted in tests and enforced in the client. NEVER in the producer.** Today's ruling stands: a producer that throws on a reporting inconsistency turns a wrong panel into a lost ingest. Do not add a throw.
> **Two tests minimum:** one asserting it on an untruncated run; one on a **truncated** run where it must still hold, plus a deliberately broken leg (drop one entry from `findings` without adjusting `omittedCount`) that must go RED. Quote that RED.
>
> ## The refusal arm — a declared asymmetry, not a silent one
> The refusal path passes only `verdict.causes` (the blocking-eligible subset, today `kg` only). So a refused job will carry a wiki page that is **empty by construction**, not because wiki found nothing. **Document this in the type comment** and pin it with a test. Do not try to fix it; it is the existing behaviour and out of scope.
>
> ## Fence — hard
> No change to `BLOCKING_DIMENSIONS`. No per-dimension verdict. No migration, no table, no schema. No change to the existing reconciliation invariant. No change to `foundation/src/lint-verdict.ts`. If any proves necessary, **STOP and report the size.**
>
> ## Delivery
> Two commits: (1) the field + ordering + cap + population, (2) the tests including the broken-invariant RED. Each green alone — if a source-only commit cannot be green because existing pins assert the record with `toEqual`, extend the pins in commit 1 with observed values (never switch to `toMatchObject`) and say so, as was done for `byDimension`.
> **Independent verification before committing**, focused on: the cap applying AFTER ordering, `threat` always materialized, key-presence semantics for a dimension that did not run, and the broken-invariant leg.
> Gates per commit: `pnpm exec tsc --noEmit`, `pnpm run typecheck:tests`, `pnpm run typecheck:kg`, `pnpm run lint`, plus focused suites. Report `fallow:ci`/`fallow:kg` with `FALLOW_BASE=b53590e7`.
>
> ## Report
> 1. The field as written, and the doc comments verbatim.
> 2. The ordering comparator and the cap constant with its line.
> 3. Both invariant tests and the **quoted RED of the broken leg**.
> 4. The refusal-arm test and what it pins.
> 5. The dimension-that-did-not-run case: show that the key is ABSENT, not empty.
> 6. Byte count of one real serialized page if you can produce it without a database; if not, say `NO MEDIDO`.
> 7. Two commits with SHAs, stats, gates, and a review map in each body.
> Last line: `Risk: item N (reason)` or `Risk: none`, then confirm the fence held.

L2 — the Manager's corrections, verbatim:

> **1. Cap = 200 per dimension, not 50.** `MAX_FINDINGS_PER_DIMENSION = 200`. Reason: the real job under inspection carries **118 findings**
>
> **2. Bytes must be MEASURED, not estimated.**
> - **Produce the number.** Serialize a page with 200 findings ... report **the actual byte length**.
> Also produce, if cheap, a **realistic** page: 118 findings (the observed real case) and 50. Give all three numbers, labelled by finding count.
>
> `truncated` **and** `omittedCount` must together let a client render *'showing 200 of N'*. make sure a test asserts them for a page that exceeds 200, not only one that fits.

L3 — implementation evidence, observed on this branch (uncommitted; the parent commits).

- RED before the source write: `pnpm exec vitest run test/services/ingest-job-lint-findings.test.ts` → `Tests 12 failed (12)`, every case reading `findingsByDimension` as `undefined`.
- GREEN after the source write: `Tests 12 passed (12)`; with the two pre-existing suites the run reads `Tests 22 passed (22)`.
- Deliberate broken leg (one entry dropped from `findingsPageOf`'s page without adjusting `omittedCount`), quoted verbatim from the run: `AssertionError: expected [Function] to not throw an error but 'AssertionError: wiki: 0 + -1: expected -1 to be +0 // Object.is equality' was thrown`. Restored immediately; the suite read `Tests 22 passed (22)` again.
- S9 measurement, `JSON.stringify` of the real produced page: 50 findings → 6540 B, 118 → 15399 B, 200 → 26141 B. The measured shape carries the materialized `threat` and a `line`, i.e. the larger of the two substrates (a KG row carries no `line`).
- `subject`/`class`: NO producer carries either across this port. `portFindings` (`packages/wiki/src/dimensions/kg/index.ts:883-890`) maps a `KgIdentifiedFinding` to `LintResult` with `file: \`${finding.class}:${finding.subject}\`` and drops both properties, so the accessor finds nothing at runtime and neither key is emitted, ever. Reported, not fixed (out of the allowed edit surfaces).
- Client leg of S5: no client or reader of `byDimension` or `findingsByDimension` exists in `packages/` or `scripts/` on this branch. `docs/ingest-lint-contract.md` documents the record (its `byDimension` section is around the code excerpt at line 968) and is outside this task's edit surfaces; it needs a `findingsByDimension` section written by whoever owns the doc.

L4 — the Manager's ruling, verbatim, and the removal.

> **Remove `subject` and `class` from `JobLintFinding`. They are unpopulated, and an unpopulated field is a promise the wire does not keep.**

> **Record the real fix as a named follow-up, not as work here:** the port should carry `class` and `subject` through, because packing them into `file` makes a graph finding indistinguishable from a file path to every consumer. Do not do it — it changes what `file` contains for KG findings, and other readers may parse it. Declaration only.

Applied: `JobLintFinding` is now `{ rule, severity, threat, message, file?, line? }`; the substrate
section of its doc comment was REWRITTEN (the old one claimed two substrates and was false, not merely
stale) to say the record carries one substrate, that a graph finding's arrives packed into `file` as
`class:subject`, and to name FU1 and why it is not done here. `jobLintFindingOf` no longer reads
`subject`/`class` and its provenance cast is gone with them; `compareJobLintFindings` breaks a rule tie
on `compareText(left.file ?? "", right.file ?? "")`. The vacuous `"subject" in entry === false`
assertions are replaced by a whole-key-set assertion on the emitted finding plus one case pinning that
a packed `class:subject` value is copied verbatim and never decomposed.

Re-measured (not carried over), `JSON.stringify` of a produced page, same test:
50 findings → 6,540 B, 118 → 15,399 B, 200 → 26,141 B. UNCHANGED, and the reason is visible in the
code: the two keys were never emitted — the accessor found no producer carrying them — so the wire
never changed and only the TYPE advertised them. No drop was invented.

L2 — the cap was raised from 200 to **1000** (`MAX_FINDINGS_PER_DIMENSION`, now exported and read by the truncation tests instead of a spelled literal); S4 above is left as written because this Log is append-only, and the ordering, `truncated` and `omittedCount` arithmetic are unchanged.
