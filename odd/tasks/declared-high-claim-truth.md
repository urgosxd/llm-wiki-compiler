# Declared-HIGH claim truth

Prose-only correction of present-tense claims that **no** production rule declares the `HIGH` threat tier. A production KG rule does declare it. No behaviour, assertion, tier, severity or export changes.

## Specs

### The truth, verified in this checkout at `e89d423c`

- `packages/llmwiki-kg/ts/src/core/rdf/rules.ts:104` — `export const KG_RELATIONSHIP_CYCLE_RULE = "kg.relationship-cycle";`
- `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:111` — `export function cycleFinding(type: string, path: readonly string[]): KgFinding {`, whose returned object carries `rule: KG_RELATIONSHIP_CYCLE_RULE` (`:113`) and `threat: "HIGH"` (`:129`).
- `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:132` — `export async function lintKgStack(tx: Database, stackId: string): Promise<KgLintResult> {`, which imports `detectGraphCycles` (`:69`), calls it (`:137`), which maps cycles through `cycleFinding` (`graph-cycles.ts:159`), and spreads `...cycleFindings` into `findings` (`:151`).

Therefore any text asserting that no production (KG) rule declares `HIGH` is FALSE.

S0 — RULE BINDING EVERY REPLACEMENT (S1-S11)
(a) The replacement names `kg.relationship-cycle` in `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` as a production rule that declares `HIGH` today, reached through `lintKgStack`.
(b) It states MORE than it removed: it also carries the invariant that keeps it true if the `HIGH` tier moves — a finding reaches `HIGH` only when a rule writes `threat` explicitly, never by inference from `severity`.
(c) It occupies the same number of lines as the text it replaced.
(d) It changes no assertion, fixture, identifier, export, tier value or severity value. No assertion is weakened, deleted or rewritten. A claim embedded inside an assertion is left in place and reported as carried forward.
(e) A reported line whose text is already true is left ALONE and reported as not-carried, with the reason.

S1 — `packages/llmwiki-kg/ts/src/routes/ingest/compile-lint-after-graph.test.ts`
Claims: `:21` `The reader does not lean on a shipped rule declaring `threat: "HIGH"`, and inventing one to` / `:22` `make the blocking tier reachable is forbidden. So the reader runs the REAL detectors`; `:144-145` `without a production rule that declares `HIGH``; `:378` `Nothing declares `HIGH`,`.
Truth: a production rule does declare it (S0). `:378` is the flat denial.

S2 — `packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts`
Claims: `:48-49` `No production KG rule declares` / `a `HIGH` threat yet (`core/lint/lint-stack.ts` records that), so no fixture can make a real`; `:434` `// production KG rule declares a HIGH threat, so this fixture's decision reads `proceed` in`.
Truth: false (S0). This file contradicts itself: `:240-241` already states the truth — `the one production rule that declares` / ``HIGH` is `kg.relationship-cycle`` — and is the model to follow.

S3 — `packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal.test.ts` (missed by the brief's site list)
Claim: `:25` ``threat: "HIGH"` typed into the literal, because no shipped KG rule emitted the blocking tier and`.
Truth: false (S0).

S4 — `packages/wiki/src/services/ingest/resolution-hold.test.ts`
Claim: `:29` `blocking tier. No production rule emits `HIGH` yet, and this file must not invent one: the`.
Truth: false (S0). What survives: this file still must not invent a wiki rule, and the `HIGH` it reports is still supplied by a `kg` double.

S5 — `packages/wiki/src/mcp/resolutions.test.ts`
Claims: `:24` `No production rule emits a `HIGH` threat yet (S13), so nothing can make the real ingest block. The`; `:83` `/** The blocking finding the injected refusal names (S13: a fixture, because no rule emits HIGH). */`.
Truth: false (S0).

S6 — `packages/wiki/src/dimensions/kg/commit-findings.test.ts`
Claims: `:17` `No production KG rule declares a `HIGH` threat, so inventing one would prove a rule this package`; `:112` `// And it names no blocking class of its own: no production rule declares one (S4).`
Truth: false (S0). What survives: this dimension still must not invent a rule it does not have.

S7 — `packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts`
Claim: `:10` `No production KG rule declares a `HIGH` threat (`lint-stack.ts`), so the blocking class is only`.
Truth: false (S0). What survives: in THIS file the blocking class is still only reachable from a local fixture.

S8 — `packages/api/src/host/api-resolutions.test.ts` (HARD CONSTRAINT)
Claims: `:15` `No production rule emits a `HIGH` threat yet (S13), so nothing can make the real ingest block.`; `:115` `/** The blocking finding the injected refusal names (S13: a fixture, because no rule emits HIGH). */`.
Truth: false (S0). What survives: the block is still INJECTED at the service seam.
CONSTRAINT: this file is 572 lines against a 400-line house limit with a frozen baseline allowance. Its net line count MUST NOT increase: `git diff --stat` must show the same insertion and deletion count for it. Replace the text in place on the SAME line. Never add or remove a line in this file.

S9 — `packages/api/src/host/kg-block-preview-reachability.test.ts`
Claim: `:27-28` `No production rule declares a `HIGH` threat (`packages/llmwiki-kg/ts/src/core/lint/findings.ts`),` / `so a real KG run cannot block today; the fixture supplies the finding instead of pretending a`.
Truth: false on both halves: a rule declares it, and a real KG run CAN block. The fixture is still what this case supplies.

S10 — `packages/api/src/lint-verdict.test.ts` (real path, NOT under `host/`)
Claim: `:40-41` ``dismiss` belongs with the human-review store, which is deferred: with no production rule able to` / `produce `HIGH`, nothing blocks, so nothing needs unblocking. So this unit produces exactly two`.
Truth: the first clause is false (S0). What survives: `dismiss` is still deferred and out of this unit.

S11 — `packages/foundation/src/lint-threat.ts`
Reported claim: `:41-44` `So `HIGH` is stated by a rule, never inferred from a severity: a finding reaches the blocking` / `class only when a rule wrote `threat` explicitly. On the day this module lands nothing new` / `blocks, and the first production producer of `HIGH` is a deliberate, reviewable change rather` / `than a consequence of an existing severity.`
JUDGE IT: this states a design invariant plus a historical "on the day this module lands" framing. It is NOT an assertion that no rule declares `HIGH`. If it does not carry the false claim, leave it untouched and report it as not-carried.
` :116` ``HIGH` therefore stays reachable only by an explicit declaration` is true and unchanged.

OUT OF SCOPE — carried forward, do not edit
`docs/` and `docs/openapi/ingest.openapi.json` also carry the false claim (`docs/high-threat-resolutions.md:13,388`; `docs/kg-mcp.md:267,304,328`; `docs/ingest-api-contract.md:1339,1398`; `docs/openapi/ingest.openapi.json:47,821,908,1348,2066`). The brief forbids `docs/`. Left for the Manager.

## Tasks

- T1 | create this document + commit it alone | S0 | worker (writer) | commit: this commit
- T2 | `packages/llmwiki-kg/ts/src/**` prose | S1-S3 | worker | commit: 110a1850
- T3 | `packages/wiki/src/**` prose | S4-S7 | worker | commit: 49063221
- T4 | `packages/api/src/**`, `packages/foundation/src/lint-threat.ts` prose | S8-S11 + S0 | worker | commit: ad660214
- T5 | commits, one per package, plus recording each SHA here | S0 | worker (committer) | commit: TBD-doc
- T6 | build, lint, `vitest related`, `tsc --noEmit`, `typecheck:tests` | S0-S11 | verify | commit: superseded by T8
- T7 | report to the Manager: sites fixed, sites not-carried, sites the brief missed, out-of-scope doc sites | S0-S11 | lead | n/a
- T8 | re-run the same gates over the corrected prose and record the outcome (L9) | S0-S11 | verify | gate run, no file commit

## Log

L1 — the Manager's assignment, verbatim:

Project assignment for branch fix/declared-high-claim-truth:

AUTHORIZED WRITE UNIT, narrowly scoped. You are correcting falsified claims about threat tiers. This is the same defect class as the slice that landed at `2df5cbd8` — read that commit first (`git show 2df5cbd8 --stat`, then its diff) and follow its standard of proof.

## The facts to establish yourself, not to inherit
- `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129` produces `kg.relationship-cycle` at tier `HIGH`, reached through `lintKgStack` (`core/lint/lint-stack.ts:132`).
- Therefore any text asserting "no production (KG) rule declares `HIGH`" is FALSE.
**Verify both yourself and quote the lines. If either is not true, STOP and report instead of editing.**

## Sites reported to carry the false claim — verify each, do not trust the list
`compile-lint-after-graph.test.ts:21`, `mcp/lint-kg.test.ts:48`, `resolution-hold.test.ts:29`, `mcp/resolutions.test.ts:24`, `commit-findings.test.ts:17` and `:112`, `cross-dimension-lint-order.test.ts:10`, `api/lint-verdict.test.ts:40`, `api-resolutions.test.ts:15`, `kg-block-preview-reachability.test.ts:27`, `lint-threat.ts:43`. Resolve each to its real path, fix the claim in place, and report any site that does not carry it plus any site the list missed.

## Hard constraints
- **Comment/prose text only. Zero behaviour changes. Do not weaken, delete or rewrite an assertion to make it pass.** If a claim is embedded in an assertion, say so and leave it, naming it as carried forward.
- `packages/api/src/host/api-resolutions.test.ts` is 408 lines against a 399 limit with a FROZEN baseline that already lets it through. **Its net line count must not increase**: `git diff --stat` must show `0` insertions net for that file. Replace text in place; never add a line.
- Do not touch `eslint-baseline.json`, `package.json`, `vitest.config.ts`, `docs/`, `db/schema.sql`, or any rule/gate file.
- Every replacement must state MORE than it removed, and must stay true if the HIGH tier moves.

## Tracking (this repo's ODD convention)
Create `odd/tasks/declared-high-claim-truth.md` **before the first source write**: 2-3 line header; `## Specs` with numbered `S#` quoting the false claim verbatim per site and what the truth is; `## Tasks` one line per task (ID, linked `S#`, route, commit); `## Log` last, where L1 is this instruction verbatim. Record each commit against its task.

## Verification
1. `pnpm run build` after edits.
2. `pnpm run lint` — must stay RED at exactly the pre-existing sites and gain nothing new. Report its exit code and say plainly that the authoritative triple is not printed on failure (`scripts/lint-ratchet.ts:387`).
3. `pnpm exec vitest related` over every test file you touched — all must pass, and you must state that you changed no assertion.
4. `pnpm run typecheck:tests` and `pnpm exec tsc --noEmit`.
Do NOT run the full suite; it is 8.5 minutes and belongs to CI. If you believe you need it, say why instead of running it.

## Report
Under 400 tokens: table of site | claim found | replacement | verified-by; the two facts you verified yourself with their lines; every check exit code; anything carried forward; your `Risk:` line. `Risk` will likely be item 6 — prose with no test guarding it — say so rather than claiming none.

L2 — measurement, not inherited. `packages/api/src/host/api-resolutions.test.ts` is 572 lines in this checkout, not 408; tree clean at `e89d423c`. The operative constraint kept is the stricter one: net 0 insertions for that file.
L3 — `packages/api/src/lint-verdict.test.ts` lives at `packages/api/src/lint-verdict.test.ts`, not under `host/`. Corrected in S10.
L4 — feasibility established before editing: `graph-cycles.ts:129` `threat: "HIGH",` inside the object returned by `cycleFinding` (`:111`, rule at `:113` = `"kg.relationship-cycle"` from `rules.ts:104`), reached from `lintKgStack` (`lint-stack.ts:132`) via `detectGraphCycles` (`:137`, mapping at `graph-cycles.ts:159`, spread at `lint-stack.ts:151`). Both facts hold.
L5 — precedent `2df5cbd8` "chore(wiki): pin the classifier path against contradictions and drop the linter overstatement" corrected prose and ADDED a pinning case. This unit corrects prose only: the brief forbids behaviour changes and this repository forbids pre-existing behaviour changes on shared code without a differential check, so no new pin is added; the gap is recorded honestly instead of papered over.

## What to return
- Confirmation the file was created, its `wc -l`, and the commit SHA from `git log -1 --format=%h`.
- `git status --porcelain` showing nothing else changed, and `git show --stat HEAD` showing exactly one file.

L6 — independent verification of the first pass found four defects in it, all fixed in a second pass before any commit: two absolute phrasings lacked a time qualifier and would go stale if the `HIGH` tier moved (`api-resolutions.test.ts:115`, `commit-findings.test.ts:112`); two blocks had dropped load-bearing true facts (`commit-findings.test.ts:17-20` lost the pointer to `dimensions/cross-dimension-lint-order.test.ts`; `resolution-hold.test.ts:25-30` lost "a classifier's findings are wiki-origin and REPORT ONLY"); and two `## Why a blocked ingest is INJECTED at the service seam` headings no longer answered their own question, because the replacement deleted the reason for injecting rather than provoking the block. A heading whose body leaves its question open is the same defect class as the false claim.

L7 — a third pass corrected two surviving sites the first two passes left alone, both the same claim class: `packages/foundation/src/lint-threat.ts:24` read "no shipped rule produces" in the present tense (now a landing-time clause that also names `kg.relationship-cycle` declaring `HIGH` today via `lintKgStack`), and `compile-lint-after-graph.test.ts:21-22` kept its method statement but dropped the stale implicature that the tier is only reachable by inventing a rule. `lint-threat.ts` is the only file whose line count grew (+2), which the Lead permitted explicitly.

L8 — brief premises corrected by measurement, not accepted: (i) the claim that the authoritative violations/files/rule-file-entries triple "is not printed on failure (`scripts/lint-ratchet.ts:387`)" is TRUE but for a different reason — `:371` `if (errors.length) throw new Error(errors.join("\n"))` throws before `:385 console.log(successLine(snapshot))`, the only printer, and `:387` is a blank line; (ii) `packages/api/src/host/api-resolutions.test.ts` has NO frozen baseline allowance — `eslint-baseline.json` has no key for it and the ratchet fails on it at `HEAD` too; (iii) its "408 lines" is ESLint's comment/blank-skipping count against 572 raw lines, which reconciles the figure with `wc -l`.

L9 — lint stays RED with exactly 6 violations in 2 files, byte-identical to a `HEAD` restore of the 10 edited files run through `node scripts/lint-ratchet.ts`: zero gained, zero lost. Two of the six land in an edited file (`api-resolutions.test.ts:562 max-lines`, `:461 max-lines-per-function`) and both are pre-existing.

L10 — a durable scan test over `packages/**` comments rejecting `/no (production|shipped) (KG )?rule (declares|emits|produces)/` was proposed and DECLINED: this repository forbids exactly that shape ("do not add a test, gate or CI check that fails because a document drifted, is uncited, miscited or short of a count... Never re-add a content pin"). The prose therefore stays unguarded, which is the Risk item recorded at close. The underlying facts are already pinned where they belong: `packages/api/src/parity/flow-surface-parity.test.ts:534` asserts exactly one production rule declares `HIGH: kg.relationship-cycle`, and `graph-cycles-tier.test.ts:57` pins the rule's tier.

L11 — commits: `110a1850` (kg), `49063221` (wiki), `ad660214` (api+foundation), plus the doc commit that carries this record. Behaviour change: none. Assertions changed: none.
