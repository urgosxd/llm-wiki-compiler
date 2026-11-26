# fallow-kg-debt

Pay down the `fallow:kg` debt introduced by today's units, so a PR from `main` (7f72e976f191e6ac7cb38102f46d1497a7426016) is not red on the blocking `build-and-test` job. Baseline for the delta: `80bd132a`. Production edits are limited to four one-liners; everything else is test-fixture extraction.

## Specs

S1. `CONTRADICTION_ENGINE_UNCONFIGURED` (`packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts:149`) is fixed by USING it: "routes/ingest/models.ts:102 writes the bare literal \"engine-unconfigured\" while :13 already imports types from that module - import the constant instead of duplicating the string. That is the better fix and it removes a second source of truth." The bare literal is measured at `models.ts:103` (element 0 of the tuple declared at `:102`), and the constant carries the same value character for character.

S2. `assessSemanticContradictions` (`semantic-contradiction.ts:185`): "drop the export". Its declared projection `assessCommittedContradictions` is the consumed surface — measured at `:304` (not `:216-229`, which is `detectSemanticContradictions`), imported by `routes/ingest/compile-chunks.ts:112` and used at `:397`.

S3. `CONTRADICTION_REASONS` (`models.ts:102`): "drop the export" (consumed at `:177` via z.enum).

S4. `CONTRADICTION_ASSESSMENTS` (`models.ts:117`): "drop the export" (consumed at `:158`).

S5. "If any of these turns out to be reachable from a test or another module, STOP and report - do not delete a live export to satisfy a counter." Measured before editing: all four are UNREFERENCED OUTSIDE OWN MODULE; `assessSemanticContradictions` has only same-file uses `:229` and `:309`, `CONTRADICTION_REASONS` only `:177`, `CONTRADICTION_ASSESSMENTS` only `:158`, and no barrel re-export reaches either module.

S6. Part 2, the 22 clone groups: "Extract into those homes. Two shapes (G26, G37) are ESM import blocks - not collapsible, leave them and say so in the report." Existing homes: `routes/ingest-harness.ts:375 createTestApp()`, `routes/ingest/compile-verdict-refusal-fixtures.ts:143 buildApp()`, `core/extraction-harness.ts:405-412`. "storedChunks has NO shared home - it is the one genuinely new helper the S4 shape needs; put it where the other ingest test fixtures live."

S7. The safe-refactor rule: "1. Count before and after. For every test file you touch, record the it/test count and the assertion count before, and prove both are IDENTICAL after. A refactor that reduces assertions is a regression wearing a diff. 2. Prove the extracted helper is still load-bearing. For at least two of the shapes, break the extracted helper (or a shared fixture) and show the dependent tests FAIL. If they still pass, the extraction made them vacuous."

S8. "Do not touch production behaviour. The only production edits allowed are the 4 one-liners in Part 1. No tier change, no schema, no engine change, no route logic."

S9. Acceptance: "The non-vacuous gate must go to exit 0: run the KG form against --changed-since 80bd132a (confirm the flag in the tool's help, do not guess) and show exit 0 with the finding counts. If any group CANNOT be brought to zero - for instance the 11 re-flagged old-boilerplate groups that line movement makes look introduced - do NOT declare victory: stop, report which ones, and say what the gate actually counts and why they are unavoidable. A red gate I understand is worth more than a green gate I achieved by excluding things."

S10. Also run `pnpm run build`, `pnpm run gates:static` (each labelled block), `pnpm run lint` (exit 0, triple 554/393/420), and the focused tests for every file touched. "Do NOT run the full suite - the end-of-feature certification is mine to run once, and it will cover this."

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1 | one-line value import at `models.ts:13`, bare literal replaced by the constant | done, uncommitted |
| T2 | S2 | drop export on `assessSemanticContradictions` | done, uncommitted |
| T3 | S3 | drop export on `CONTRADICTION_REASONS` | done, uncommitted |
| T4 | S4 | drop export on `CONTRADICTION_ASSESSMENTS` | done, uncommitted |
| T5 | S6, S7 | extract the 8 clone shapes into the existing homes; storedChunks finds a home; G26/G37 left in place and reported | done, uncommitted — all four new contradiction suites (`compile-contradiction-assessment`, `-response`, `-verdict`, `contradiction-gate-combinations`): provider env → `core/extraction-provider-env.ts`, app builder → `compile-verdict-refusal-fixtures.buildApp`, `storedChunks` → `ingest-harness.ts`, guard → `core/extraction-provider-env.test.ts`; counts identical across every touched file, residual assertion bodies named in L9 |
| T6 | S7 | two mutation proofs | done, uncommitted — both extracted helpers proven load-bearing by breaking them and observing the dependent suites fail |
| T7 | S9, S10 | non-vacuous fallow:kg, build, gates:static, lint, focused tests | done, uncommitted — gate, build, gates:static, lint and focused tests all exit 0; lint triple corrected in L7 |

## Log

L1 (Manager request, operative text verbatim): "Pay down the fallow:kg debt that today's units introduced, so that a pull request from main is not red on the blocking build-and-test job." Part 1 - the 4 dead exports: 4 one-line edits in 2 files, zero deletions. Part 2 - the 22 clone groups: 8 shapes, 7 fix-sites, 6 homes already exist. Rule: count it/assertion before and after; two mutation proofs; do not touch production behaviour. Acceptance: exit 0 with finding counts, or stop and report the unavoidable groups.

L2 (correction, measured): the worktree is /home/urgosxd/.herdr/worktrees/llm-wiki-compiler/fix-fallow-kg-debt, not .herdsman; branch fix/fallow-kg-debt, HEAD 7f72e976f191e6ac7cb38102f46d1497a7426016.

L3 (correction, measured): assessCommittedContradictions is declared at semantic-contradiction.ts:304; :216-229 is detectSemanticContradictions. The bare "engine-unconfigured" literal is models.ts:103.

L4 (decision, reachability gate): all four Part-1 symbols measured UNREFERENCED OUTSIDE OWN MODULE, so S5's stop condition does not fire. CONTRADICTION_ENGINE_UNCONFIGURED keeps its export because S1 makes it cross-module; the other three lose it.

L5 (authorization): the Manager extended S8 from four to five one-liners; `export` dropped from `SemanticContradictionOutcome` (semantic-contradiction.ts:159). Dead-code section now exits 0 with dead_code_introduced: 0.

L6 (measurement correction): fallow 2.82.0 reports duplication_introduced: 33, not 22, and emits no clone-group ids in any output format, so the earlier id table is unverifiable. A whole-block audit against 80bd132a shows 200 of 259 instance blocks byte-identical at base; the 54 genuinely new blocks sit in four files absent at base. Bucket split measured as 1 PREEXISTING / 18 PARTIAL / 14 NEW.

L7 (correction, measured): the Manager approved `corepack pnpm run lint:update` as the only sanctioned writer of eslint-baseline.json; it dropped exactly one key (`packages/llmwiki-kg/ts/src/routes/reclassify/reclassify.test.ts max-lines`) because reclassify.test.ts shrank 539->530 when its provider preamble moved out. The closing ratchet triple is therefore 553/393/419, NOT the 554/393/420 named in S10; a legitimate reduction cannot preserve the old figure.

L8 (discovery, measured, decisive): the duplicate-clone section of `fallow:kg` is INFORMATIONAL and never gated this branch. `duplicates.threshold` resolves to 0.0 = no limit; adding up to 28 introduced clone groups left the audit at exit 0, one new dead export flipped it to exit 1, and reverting the five one-liners reproduced exit 1 with duplication held constant. The blocking build-and-test job at 80bd132a was red because of the four introduced dead exports, not the 33 clone groups. The clone work below was real debt reduction (292->266 clone groups, 8573->7806 duplicated lines), not a gate fix.

L9 (measurement correction): `duplication_introduced` moved 33 -> 16 -> 25 across units that each REDUCED real duplication, because removing a shape re-anchors the family beneath it (each file's ESM header became contiguous once its preamble went). 12 of the 25 remaining groups are that re-anchored import header whose only non-base lines are the shared-module import and the vitest import that lost `vi`; 9 are assertion-bearing bodies inside the four suites that did not exist at base; 1 is genuinely new content (the `differing` assertion block in graph-cycles-tier.test.ts + verdict-gate.test.ts); 3 are re-flagged inherited shapes. Nothing was added to dupes-baseline.json or .fallowrc.json.
