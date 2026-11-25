# kg-medium-tier-pins

Feature: pin the two unasserted MEDIUM tiers by value through the real derivation path, so a change to the severity->threat table reddens them. Branch `test/kg-medium-tier-pins`. Base commit `377432a6e98cf18eeb97e511c8534b24ce422682`.

## Specs

**S1 — Pin the two MEDIUM tiers by value.** `threat === "MEDIUM"` is asserted for `kg.relationship-domain-range` and `kg.relationship-unattributed-result` through the real derivation path, naming the rule id. The tier is asserted by VALUE, never inferred from `severity`, and never through a table re-implemented inside the test. `kg.type-undeclared` gains the same tier assertion in the same commit, without altering its existing severity expectation, so all three `warning`-derived MEDIUM rules are pinned by tier.

**S2 — Four documented falsehoods corrected in prose.** `docs/kg-mcp.md:266`, `docs/kg-mcp.md:304`, `docs/high-threat-resolutions.md:387-388` and `docs/openapi/ingest.openapi.json:1348` are corrected in place: `kg.relationship-cycle` declares `HIGH` literally, it is reached via `lintKgStack`, it makes the verdict `review`, and that surfaces as HTTP 409 on the ingest path. Each replacement states MORE than it removed. No content pins: documentation stays consult-only, and no test, gate or CI check may fail on documentation drift.

**S3 — No production code change.** Only `*.test.ts` files under `packages/llmwiki-kg/ts/src/core/rdf/` and `packages/llmwiki-kg/ts/src/core/lint/`, plus the prose of S2 and this document.

## Tasks

- **T1** — S1. Tier assertions for `kg.relationship-domain-range`, `kg.relationship-unattributed-result` (in `core/rdf/validate.test.ts`) and `kg.type-undeclared` (in `core/lint/type-consistency.test.ts`), plus the mutation observation that reddens all three. Commit 1. **DONE.**
  - Commit: `b24d9c33a6b651c53a7e05591913dec77aec8626` — `test(kg): pin the derived MEDIUM tier of the three warning rules`, 3 files, `+118/-0` (verified with `git show --stat`).
  - RED (observed in commit 1, reported by its worker): the `warning -> LOW` mutation of the table at `packages/foundation/src/lint-threat.ts:96-98` reddened all three new assertions at once — 3 failed / 23 passed, the three failures being exactly the new ones.
  - GREEN (observed in commit 1): the focused suites `core/rdf` and `core/lint` pass with the assertions un-mutated, reaching the tier through `threatOf` (`packages/foundation/src/lint-threat.ts:124-125`), the same call `routes/ingest/verdict-gate.ts` makes, so no table is copied into a test.
  - PRESERVE (observed in commit 1): `git diff --stat 377432a6 b24d9c33` = `+118/-0`, zero deletions, so no existing assertion was changed.
- **T2** — S2. The four prose sites corrected, OpenAPI structure byte-identical, no content pin added. Commit 2. **DONE** — the four sites are named with the falsehood found and the replacement made in L3; the OpenAPI `paths`/`schemas` structure is proven unchanged, not asserted (L4).

## Log

**L1** — Manager instruction, verbatim:

---
Project assignment for branch test/kg-medium-tier-pins:

AUTHORIZED, two commits, test-and-prose only. main = 377432a6e98cf18eeb97e511c8534b24ce422682.

## Commit 1 - pin the two unasserted MEDIUM tiers, and make the mapping's teeth explicit
Verified by a read-only survey that you should re-check before writing:
- Tier derivation: foundation/src/lint-threat.ts:124-125 finding.threat ?? threatForSeverity(finding.severity), table at :94-98 (info->LOW, warning->MEDIUM, error->MEDIUM). error NEVER yields HIGH; HIGH is literal-only.
- kg.relationship-cycle is the only literal threat: graph-cycles.ts:129 threat: "HIGH".
- Three rules are MEDIUM by deriving from severity: "warning": kg.type-undeclared (type-consistency.ts:206), kg.relationship-domain-range (rdf/rules.ts:79), kg.relationship-unattributed-result (rdf/rules.ts:135).
- NO test asserts the tier for kg.relationship-domain-range or kg.relationship-unattributed-result. The three existing MEDIUM tests do not name a rule; two are aggregates and type-consistency.test.ts:90-101 asserts severity only, so it survives a threatForSeverity change.

Add per-rule tier assertions for those two rules, asserting the TIER by value (threat === "MEDIUM") through the rule's real entry point, not by asserting severity. Then prove the guard has teeth: state precisely which mutation would turn each new assertion RED - the survey says lint-threat.ts:96-98 (warning->LOW) flips all three MEDIUM rules at once. If you can observe that RED cheaply in a scratch copy, do it and quote it; if not, say so and explain why the assertion is still non-vacuous.

Also consider whether the existing type-consistency.test.ts:90-101 should gain a threat assertion. If yes, add it in the same commit and say so; if you think it should stay severity-only, say why rather than silently leaving it.

## Commit 2 - correct four documented falsehoods (prose only)
These claim HIGH is unproduced or that enforcement is inert, and graph-cycles.ts:129 falsifies them:
- docs/kg-mcp.md:304 and :266
- docs/high-threat-resolutions.md:387-388
- docs/openapi/ingest.openapi.json:1348
Correct the claims in place. State the truth precisely: kg.relationship-cycle declares HIGH literally, reached via lintKgStack, and it makes the verdict "review" which surfaces as HTTP 409 on the ingest path. Each replacement must state MORE than it removed.

Constraints on commit 2: do NOT add any test, gate or CI check that fails on documentation drift - this repo forbids content pins on prose, and documentation is consult-only. Do NOT restructure the OpenAPI artifact; its paths and schemas are a contract and must be byte-identical - only description text may change. Verify that by diffing the parsed structure if you can, or by diffing that only description/comment lines moved.

## Hard constraints both commits
- No production code change. If an assertion cannot be written without touching production, STOP and report it as a finding.
- Do not touch eslint-baseline.json, vitest.config.ts, db/schema.sql, mcp/tools.ts schemas, test/mcp/union-inventory.ts, or BLOCKING_DIMENSIONS.
- Do not change any existing assertion to make it pass.

## Verify
The touched test files whole (counts before and after), plus the suites of the rules you pin. Then pnpm run typecheck:tests, pnpm exec tsc --noEmit, pnpm run lint (report the diagnostic list; note that lint may still be RED on the two preview-readonly no-restricted-imports - that is out of scope and must not change), and fallow audit --changed-since 377432a6 (non-vacuous; local fallow:ci compares nothing when main is HEAD). No full suite. Read /proc/loadavg before each batch; if 1-min load is above 8, bounded 60s sleeps.

## Tracking
Create odd/tasks/kg-medium-tier-pins.md before the first write: header; ## Specs with S1 (pin the two MEDIUM tiers by value), S2 (four documented falsehoods corrected in prose, no content pins), S3 (no production change); ## Tasks; ## Log with L1 = this instruction verbatim. Record each commit against its task.

## Report
Under 300 tokens: both commit SHAs with diffstats; the two new assertions quoted; the mutation that would redden them, observed or argued; the four doc sites with the claim found and the replacement; whether you touched type-consistency.test.ts:90-101 and why; each check exit code; anything you stopped on; Risk line.
---

**L2** — Decisions taken in commit 1 (`b24d9c33`), recorded here so the assertions are not read as severity checks in disguise.

- The derivation path used by the new assertions is `threatOf` (`packages/foundation/src/lint-threat.ts:124-125`) — the same call `routes/ingest/verdict-gate.ts` makes when it folds a verdict from findings — so no severity->threat table is copied into a test. A test that re-implemented the table would agree with a wrong table.
- `packages/llmwiki-kg/ts/src/core/lint/type-consistency.test.ts` gained a tier assertion BESIDE its untouched severity expectation, per the Lead's decision, so all three `warning -> MEDIUM` rules are pinned by tier (`kg.type-undeclared`, `kg.relationship-domain-range`, `kg.relationship-unattributed-result`). The severity expectation was not changed to make anything pass; the new line states the threat by value.
- Teeth: mutating `warning -> LOW` in the table (`packages/foundation/src/lint-threat.ts:96-98`) flips all three pinned rules at once, which is what each new assertion is a guard against.

**L3** — The four documented falsehoods of commit 2, each verified against source before it was corrected, with the falsehood quoted and the replacement quoted.

- `docs/kg-mcp.md:266-268`, falsehood: "The enforcement is INERT\nuntil a real `HIGH` producer exists — no production KG rule declares one, so every finding shipped\ntoday is `MEDIUM` and the blocking tier is provable only against a fixture-annotated finding (S11)." Replacement states `kg.relationship-cycle` writing `threat: "HIGH"` literally at `graph-cycles.ts:129`, `threatOf`/`threatForSeverity` (`:124-125`, table `:94-98`) being unable to derive it, `lintKgStack` folding it at `lint-stack.ts:158`, the `review` verdict at `lint-verdict.ts:117`, and the 409 the gate answers (`verdict-gate.ts:385`, `compile.ts:191`).
- `docs/kg-mcp.md:304-306`, falsehood: "**`HIGH` is also unproduced in this dimension today.** No shipped KG rule declares a threat at all, so every finding takes the default its severity implies and the graph cannot reach the blocking tier". Replacement states the one rule that produces it, its literal declaration and `path:line`, the `lintKgStack` read, the `review` decision this tool then serialises, and that every other rule stays `MEDIUM` by derivation.
- `docs/high-threat-resolutions.md:387-390`, falsehood: "the enforcement is INERT until a real `HIGH` producer exists (...): no\nproduction KG rule declares a `HIGH` threat, so every finding shipped today is `MEDIUM`,\nnothing blocks". Replacement states the literal declaration at `graph-cycles.ts:129`, the derivation table, the `lintKgStack` fold, the `review` verdict and the route's 409.
- `docs/openapi/ingest.openapi.json:1348` (the `kgCompilePhaseTwo` description), falsehood: "THE BLOCK IS FIXTURE-ONLY TOO: no shipped KG rule emits a HIGH threat (packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:246-250, and packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:103-107 states the same about the rules), so this refusal is reachable only from an injected finding reader." Replacement states the reachability from `kg.relationship-cycle` (`graph-cycles.ts:129`), why the derivation cannot yield `HIGH`, the `lintKgStack` fold, the `review` verdict and `refuseUnlessClear` as this 409, and keeps the injected finding reader as a test seam rather than the only path.

All four were false; none was left uncorrected. The ground truth used: exactly one production file declares the tier literally (`grep -rn 'threat: "HIGH"' packages --include=*.ts`, production only: `graph-cycles.ts:129`); `threatForSeverity` (`packages/foundation/src/lint-threat.ts:91-99`) maps `info -> LOW` (`:94-95`) and `warning`/`error -> MEDIUM` (`:96-98`), so no severity yields `HIGH`; `threatOf` (`:124-125`) is the only override reader; `lintVerdict` (`packages/foundation/src/lint-verdict.ts:116-118`, filter at `:117`) returns `review` for the first `HIGH`; `refuseUnlessClear` (`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:385`) returns only when the verdict is not `review`, otherwise throws `IngestBlockedByVerdict`, which `packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:563-564` answers as `VERDICT_REFUSED_STATUS = 409` (`compile.ts:191`).

Out of scope by the Manager's four-site naming, left untouched and reported: `docs/high-threat-resolutions.md:9-19` ("No production lint rule emits `HIGH` today", "an explicit `threat` override (no shipped rule declares one)"), its heading at `:361` ("the gate stays inert without a `HIGH` producer") and `:20-22` ("Today only tests reach the block at all"); `docs/kg-mcp.md:327-329` ("no finding in this payload carries `threat` today — no shipped rule declares one"); the remaining sites already enumerated in `odd/tasks/declared-high-claim-truth.md` under "OUT OF SCOPE — carried forward" (`docs/ingest-api-contract.md:1339,1398`; `docs/openapi/ingest.openapi.json:47,821,908,2066`, whose current wording did not reproduce the exact false claim at this base).

**L4** — Checks run for commit 2, honestly reported.

- `/proc/loadavg` read first: `1.22 2.03 1.94`, 1-min load below 8, no sleep.
- OpenAPI structure, proven rather than asserted, with a `node` script kept in `/tmp` (never in the repo): parsed `git show 377432a6:docs/openapi/ingest.openapi.json` and the working-tree file, deep-stripped every `description` key from both, and compared the remainder. Whole document deep-equal: `true`. `paths` with descriptions stripped deep-equal: `true`. `components` byte-equal: `true`. The only changed JSON location in the whole document is `$.paths./stacks/{stackId}/documents/{docId}/compile.post.description`. Both files parse as JSON and both declare `"openapi": "3.1.0"`.
- `corepack pnpm run lint` — exit `1`, with exactly the three diagnostics that already fail on the base and that this prose-only diff cannot touch: `test/services/preview-readonly.test.ts:36` and `:38` `no-restricted-imports` (`@repo/kg/db`, `../../packages/api/src/host/server.js`), and the stale `max-lines-per-function` allowance in `packages/wiki/src/dimensions/wiki/candidate-store.ts` ("violations decreased from 2 to 0; drop the allowance"). No fourth diagnostic appeared, and no diagnostic names a file this commit changed.
- `corepack pnpm exec fallow audit --changed-since 377432a6` — exit `0`, non-vacuous: "Audit scope: 6 changed files vs 377432a6 (b24d9c33..HEAD)", "No issues in 6 changed files". The six are commit 1's two test files plus these four.
- No test, gate, workflow or script was added for documentation: S2's no-content-pin constraint holds, and `git diff --stat 377432a6` shows the four allowed files only (`docs/high-threat-resolutions.md`, `docs/kg-mcp.md`, `docs/openapi/ingest.openapi.json`, `odd/tasks/kg-medium-tier-pins.md`).

**L5** — Independent read-only verification caught one attribution imprecision in commit 2, and it is corrected here rather than in a third commit.

- What was wrong: `docs/kg-mcp.md:317` credited the tier read to `lintKgStack` — "`lintKgStack` reads that field through `threatOf` when it folds the verdict (`lint-stack.ts:158`)". That is one call too shallow. `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158` is `verdict: lintVerdict(findings)` — the CALL SITE — inside `lintKgStack` (`:132`); the read that decides `review` happens inside `lintVerdict`, `packages/foundation/src/lint-verdict.ts:117` (`threatOf(finding) === "HIGH"`), returning `review` with that finding as its cause at `:118`.
- Corrected wording, both hops named: "tool too: `lintKgStack` composes the verdict by calling `lintVerdict` (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158` is the call site, not the read site), and `lintVerdict` is where the tier is read: it filters on `threatOf(finding) === "HIGH"` (`packages/foundation/src/lint-verdict.ts:117`) and returns `review` with that finding as its cause." (`docs/kg-mcp.md:316-320`.)
- The same shallow phrasing appeared at the other two sites and was corrected the same way: `docs/high-threat-resolutions.md:393-397` ("lintKgStack composes the verdict by calling `lintVerdict` (… #kg-lint-result-verdict; the call site is …lint-stack.ts:158), and `lintVerdict` is where the tier is read — it filters on `threatOf(finding) === "HIGH"` (…lint-verdict.ts:117) — so the verdict is `review`") and `docs/openapi/ingest.openapi.json:1348` ("lintKgStack composes the verdict by calling lintVerdict (call site …lint-stack.ts:158), and lintVerdict is where the tier is read — it filters on threatOf(finding) === HIGH (…lint-verdict.ts:117) — so the verdict is review").
- Checks re-run after the correction, and only these: OpenAPI structural proof against `377432a6` with every `description` key deep-stripped — whole document deep-equal `true`, `paths` stripped `true`, `components` byte-equal `true`, the only changed JSON location still `$.paths./stacks/{stackId}/documents/{docId}/compile.post.description`. `corepack pnpm run lint` exit `1` with the same three pre-existing diagnostics (the two `test/services/preview-readonly.test.ts` `no-restricted-imports` and the `packages/wiki/src/dimensions/wiki/candidate-store.ts` stale allowance), none of them in a file this delivery touches. `corepack pnpm exec fallow audit --changed-since 377432a6` exit `0`, non-vacuous, "No issues in 6 changed files".
- The correction was amended into commit 2, so the branch still holds exactly two commits. Lesson kept: in this repository a `path:line` inside an aggregate names the call site, and the mechanism's read belongs to the callee.
