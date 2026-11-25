# kg-medium-tier-pins

Feature: pin the two unasserted MEDIUM tiers by value through the real derivation path, so a change to the severity->threat table reddens them. Branch `test/kg-medium-tier-pins`. Base commit `377432a6e98cf18eeb97e511c8534b24ce422682`.

## Specs

**S1 — Pin the two MEDIUM tiers by value.** `threat === "MEDIUM"` is asserted for `kg.relationship-domain-range` and `kg.relationship-unattributed-result` through the real derivation path, naming the rule id. The tier is asserted by VALUE, never inferred from `severity`, and never through a table re-implemented inside the test. `kg.type-undeclared` gains the same tier assertion in the same commit, without altering its existing severity expectation, so all three `warning`-derived MEDIUM rules are pinned by tier.

**S2 — Four documented falsehoods corrected in prose.** `docs/kg-mcp.md:266`, `docs/kg-mcp.md:304`, `docs/high-threat-resolutions.md:387-388` and `docs/openapi/ingest.openapi.json:1348` are corrected in place: `kg.relationship-cycle` declares `HIGH` literally, it is reached via `lintKgStack`, it makes the verdict `review`, and that surfaces as HTTP 409 on the ingest path. Each replacement states MORE than it removed. No content pins: documentation stays consult-only, and no test, gate or CI check may fail on documentation drift.

**S3 — No production code change.** Only `*.test.ts` files under `packages/llmwiki-kg/ts/src/core/rdf/` and `packages/llmwiki-kg/ts/src/core/lint/`, plus the prose of S2 and this document.

## Tasks

- **T1** — S1. Tier assertions for `kg.relationship-domain-range`, `kg.relationship-unattributed-result` (in `core/rdf/validate.test.ts`) and `kg.type-undeclared` (in `core/lint/type-consistency.test.ts`), plus the mutation observation that reddens all three. Commit 1.
- **T2** — S2. The four prose sites corrected, OpenAPI structure byte-identical, no content pin added. Commit 2.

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
