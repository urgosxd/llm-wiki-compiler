# node-pass-cull

Branch `fix/node-pass-cull`, base `main` = `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. Scope: P3 (delete the `node-node` family) and P4 (skip `node-ontology` for definition-less / generated-placeholder classes) in `packages/llmwiki-kg`, zero billed calls.

## Specs

S1 — Manager assignment, verbatim:

> ## P3 — delete the `node-node` family
>
> Measured: `nodeNodeCandidates` (`packages/llmwiki-kg/ts/src/core/contradiction/node-candidates.ts:300-318`) pairs only nodes of the SAME `type` → same predicate, both positive/asserted, no `objectId` → **it can never contradict**; it costs C(n,2) `decide()` calls and is a false-positive vector. The diagnosis is on branch `fix/semantic-contradiction-gaps` @ `97d8d778` in `odd/tasks/semantic-contradiction-gaps.md` — read it first (it names the lines and the spec id).
>
> Do: remove the `node-node` family (its candidate function, its rule string, the surrounding dead code and any now-unreachable branch), remove/adjust the tests that pin it, and update the spec `node-contradiction-engine` (S3 is reversed) with the reason **and the lines that prove it**. `node-ontology` verdicts still persist — do not touch that.

S2 — Manager assignment, verbatim:

> ## P4 — skip `node-ontology` for definition-less / generated-placeholder classes
>
> Filter in `node-candidates.ts:329-349`: a class with no definition or a generated placeholder name must not produce `node-ontology` candidates. This REVERSES `L7` of the same spec; update `L7` and say why. The diagnosis warns that **3 fixtures pin bare-name counts** — adjust them, and explain for each why the count changes.

S3 — Manager assignment, verbatim:

> ## Tests, spec, deliverable
>
> - RED before each change, GREEN after: run the relevant suites and report file/test counts and exit codes.
> - Update the specs (S3, L7) with the reason and the code lines.
> - Repository limits: files < 400 lines, functions < 40, tests < 40 each, no `any`, no wall-clock assertions.
> - Conventional commits, `Risk: item N (reason)` (reversing a recorded human decision is a risk to name).
> - Report: the diff (`--stat` + hunks), RED/GREEN output, suites with counts, the spec changes, `git status --short` of the primary empty at `917d5ff7`, branch head, FAILED/SKIPPED/UNPROVEN.
>
> Leave open findings untouched (applySchema console.warn; migration_open_kg_classification.sql out of SCHEMA_FILES; stale intermediate constraint blocks) — mention them only if trivially affected.

S4 — Manager assignment, verbatim:

> ## Hard rules
>
> - **Do NOT touch the primary checkout of `llm-wiki-compiler`** (must stay dirty=no, untracked=0 at `917d5ff7`; four CERTIFIED records depend on it). Do not touch the core `test-wiki-agent`, `pairs/llmwiki-agentdoc`, or `AgentDocumentor`.
> - No push, no merge, no rebase, no force, no `--no-verify`, no `HUSKY=0`. `pnpm run lint` / `typecheck:tests` are red at base — pre-existing, never absorbed; never touch either baseline.
> - No vendor calls at all for this half.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S3 | gentle-ai-worker | done | d687511a3ec0c145d608b45e5d1035601ac4ae68 |
| T2 | S2, S3 | gentle-ai-worker | done | e1b3ae5a2b0f7c152cbdfab136afdb63397def32 |

## Log

L1 — Manager assignment, verbatim:

> Project assignment for branch fix/node-pass-cull:
>
> The owner approved the engine package. YOUR HALF is P3 + P4 — the node pass, code only, **zero billed calls**. Base `main` = `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. Work in this linked worktree only.
>
> ## Hard rules
>
> - **Do NOT touch the primary checkout of `llm-wiki-compiler`** (must stay dirty=no, untracked=0 at `917d5ff7`; four CERTIFIED records depend on it). Do not touch the core `test-wiki-agent`, `pairs/llmwiki-agentdoc`, or `AgentDocumentor`.
> - No push, no merge, no rebase, no force, no `--no-verify`, no `HUSKY=0`. `pnpm run lint` / `typecheck:tests` are red at base — pre-existing, never absorbed; never touch either baseline.
> - No vendor calls at all for this half.
>
> ## P3 — delete the `node-node` family
>
> Measured: `nodeNodeCandidates` (`packages/llmwiki-kg/ts/src/core/contradiction/node-candidates.ts:300-318`) pairs only nodes of the SAME `type` → same predicate, both positive/asserted, no `objectId` → **it can never contradict**; it costs C(n,2) `decide()` calls and is a false-positive vector. The diagnosis is on branch `fix/semantic-contradiction-gaps` @ `97d8d778` in `odd/tasks/semantic-contradiction-gaps.md` — read it first (it names the lines and the spec id).
>
> Do: remove the `node-node` family (its candidate function, its rule string, the surrounding dead code and any now-unreachable branch), remove/adjust the tests that pin it, and update the spec `node-contradiction-engine` (S3 is reversed) with the reason **and the lines that prove it**. `node-ontology` verdicts still persist — do not touch that.
>
> ## P4 — skip `node-ontology` for definition-less / generated-placeholder classes
>
> Filter in `node-candidates.ts:329-349`: a class with no definition or a generated placeholder name must not produce `node-ontology` candidates. This REVERSES `L7` of the same spec; update `L7` and say why. The diagnosis warns that **3 fixtures pin bare-name counts** — adjust them, and explain for each why the count changes.
>
> ## Tests, spec, deliverable
>
> - RED before each change, GREEN after: run the relevant suites and report file/test counts and exit codes.
> - Update the specs (S3, L7) with the reason and the code lines.
> - Repository limits: files < 400 lines, functions < 40, tests < 40 each, no `any`, no wall-clock assertions.
> - Conventional commits, `Risk: item N (reason)` (reversing a recorded human decision is a risk to name).
> - Report: the diff (`--stat` + hunks), RED/GREEN output, suites with counts, the spec changes, `git status --short` of the primary empty at `917d5ff7`, branch head, FAILED/SKIPPED/UNPROVEN.
>
> Leave open findings untouched (applySchema console.warn; migration_open_kg_classification.sql out of SCHEMA_FILES; stale intermediate constraint blocks) — mention them only if trivially affected.

L2 — Worker (T1, S1, S3): T1 closes with the `node-node` family and its `kg.semantic-node-conflict` rule id deleted in this work unit. Slice boundary: P3 only; T2 (P4) remains pending. Convention: skill_resolution none (no project skill applies). RED (before source changes, from the pre-existing uncommitted test edit in `node-candidates.test.ts`): 1 file, 2 failed | 4 passed, exit 1 — both same-class node assertions saw the old `node-node` candidates. GREEN (after implementation): focused vitest command — 30 files, 159 tests passed, exit 0; additional covering suites after the Lead-approved out-of-surface edits (rule-threat-census, flow-surface-contradictions, flow-surface parity/HTTP direction) — 4 files, 23 tests passed, exit 0; `corepack pnpm run typecheck:kg` — 783 files, 0 diagnostics, exit 0; `corepack pnpm run lint` exits 1 on the pre-existing baseline list and reports no violation in any changed file. Documentation/spec edits have no RED leg. Lead-approved expansions: `rule-threat-census.test.ts` count 3 -> 2 and comment; stale-prose cleanup in `mcp/contradictions.ts` and the `CONTRADICTION_SURFACE` evidence string in `mcp/flow-surface-out-of-flow.ts` (not pinned by any test or doc). Risk: item 3 (removes the node-node candidate family and its kg.semantic-node-conflict rule id from the engine contract/registry; reverses recorded human decision S3; historical stored rows stay readable). Commit: pending close-out.

L3 — Worker (T2, S2, S3): T2 closes with the P4 filter in `core/contradiction/node-candidates.ts` (`hasDeclaredDefinition` at `:292-295`, applied in `nodeOntologyCandidates` at `:320`): a node's class produces a `node-ontology` candidate only when its declaration's definition is non-blank and not prefixed by `UNDEFINED_TYPE_MARKER`. The marker literal and its comment moved to the pure `core/catalog/types.ts:171` and `core/catalog/stack-catalog.ts:57` re-exports it (`export { UNDEFINED_TYPE_MARKER } from "./types.js"`), so there is no import cycle and `stack-catalog.test.ts` stays green. `ontologyClaimOf` keeps its blank-definition fallback and its JSDoc now states the selector never emits a candidate for it. Slice boundary: P4 only (T1's node-node removal untouched). Convention: skill_resolution none (no project skill applies). RED before implementation: focused vitest over `node-candidates.test.ts`, `pair-cap-both-passes.test.ts`, `pair-cap-per-pass-boundary.test.ts` — 1 file failed | 2 passed (3), 3 tests failed | 14 passed (17), exit 1; the three new skip cases (bare-name definition-less, generated placeholder, blank after trim) each received a candidate instead of `[]`. GREEN after implementation (the exact vitest command in the T2 verification contract): 78 files passed | 1 skipped (79), 412 tests passed | 1 skipped (413), exit 0; `corepack pnpm run typecheck:kg` — 783 files checked, 0 diagnostics, exit 0; `corepack pnpm run lint` exits 1 on the pre-existing baseline list and reports no violation in any changed file (two intermediate new violations in `node-candidates.test.ts` and `contradiction-verdict-claims.test.ts` were fixed before the final lint run). Additional covering suites: `committed-graph-assessment.test.ts` + `contradiction-wiki-path-configured.test.ts` — 2 files, 8 tests passed, exit 0; `packages/api/src/host/{api-kg-engine-high,ingest-kg-compile-corpus}.test.ts` — 2 files, 5 tests passed, exit 0; focused `node-candidates` / pair-cap / probe / stack-catalog — 5 files, 27 tests passed, exit 0. Why each pinned count changes: (1) `node-candidates.test.ts` — its bare `validateOntology({entityTypes:["Policy","Document"]})` produced 2 `node-ontology` candidates for `TWO_POLICIES` and 1 for `RETENTION` under L7's fallback; P4 makes that bare-name vocabulary yield 0, so the positive cases now use `DEFINED_VOCABULARY` (still 2 and 1) and three explicit cases assert 0 for bare-name, placeholder and blank, while the no-vocabulary 0 case stays. (2) `pair-cap-both-passes.test.ts` — T1 left 3 candidates for three Policy nodes and 20 for twenty (from 6/210 pre-T1), all from the bare-name `ONTOLOGY`; P4 would turn those to 0 and make the cap suite vacuous, so the class now carries a real definition and the counts stay 3/20 (cap-1 and default assertions stay meaningful). (3) `pair-cap-per-pass-boundary.test.ts` — same bare-name 20 -> 0 risk; a defined class keeps `NODE_CANDIDATES` 20, `EDGE_CANDIDATES` 6, cap 3 and `MAX_CALLS` 26 so the per-pass 3+3=6 boundary still bites. `engine-graph-pair-probe.test.ts` uses the default catalog where `Policy` is defined: its 3 `node-ontology` figures are unchanged (3 tests passed). Sweep: the compile/MCP suites (`mcp/contradictions.test.ts`, `compile-contradiction-*`, `type-mismatch-rule.test.ts`, `contradiction-quarantine.test.ts`, `compile-ontology-degrade.test.ts`) use either the default catalog (defined `Policy`) or undeclared classes, so their node counts are unchanged; definition-less fallbacks now yield zero node candidates on `core/lint/committed-graph-assessment.ts:281` (`request.classVocabulary ?? defaultOntology()`) and `packages/wiki/src/dimensions/kg/index.ts:551`, and generated placeholders are skipped on the compile path (`routes/ingest/compile-chunks.ts:439`), all recorded in `odd/tasks/node-contradiction-engine.md` L7 correction; S3 also corrected the old `nodeNodeCandidates` span to `:300-316` and replaced the imprecise L10 sentence with observed counts (base 14 -> head 13 exported `KG_*_RULE` constants; 6 axes + 8 absences -> 6 axes + 7 absences; semantic 3 -> 2; L10's 11 measured at `c43288b7`). Advisories fixed: `mcp/contradiction-verdict-claims.test.ts:242` stores `kg.semantic-node-conflict` for historical `node-node` rows; `compile-contradiction-nodes.test.ts` stale test name and header bullet now say undeclared classes; `rule-threat-census.test.ts` comment no longer double-counts deterministic ids; also fixed `engine-graph-live.e2e.ts`'s stale "six" node-probe figure to three and `docs/kg-mcp.md`'s pre-spend skip list. Risk: item 3 (reverses recorded human decision L7 of node-contradiction-engine: node-ontology candidates are no longer produced for definition-less or generated-placeholder classes, changing yields on committed-graph-assessment/defaultOntology and wiki job paths; node-ontology verdict persistence unchanged). Commit: pending close-out.

L4 — Close-out (parent, after ship): feature node-pass-cull closed. T1 commit `d687511a3ec0c145d608b45e5d1035601ac4ae68` (33 files, 365+/376-) and T2 commit `e1b3ae5a2b0f7c152cbdfab136afdb63397def32` (15 files, 177+/65-). Independent verification verdicts: T1 S1/S3 covered; T2 S2/S3 covered, no blockers. T1 slice boundary recorded: 741 authored changed lines in one commit, above the ~400-line slice target, not split per Manager. Spec reversals recorded in `odd/tasks/node-contradiction-engine.md`: S3 (node-node family removed with proving lines) and L7 (definition-less/generated-placeholder classes skip node-ontology with reason, code lines and call paths). Evidence: T1 RED 1 file/2 failed | 4 passed, exit 1; T1 GREEN 34 files/182 tests, exit 0; typecheck:kg exit 0. T2 RED 1 file failed | 2 passed, 3 failed | 14 passed, exit 1; T2 GREEN 78 files passed | 1 skipped, 412 tests passed | 1 skipped, exit 0; typecheck:kg exit 0. `corepack pnpm run lint` exits 1 only on the 10 pre-existing baseline violations in untouched files, with no violation in changed files; baselines intact; primary checkout clean at `917d5ff7`. FAILED: none. SKIPPED: 1 pre-existing skipped test in the T2 suite run (not related to this change). UNPROVEN: none in-scope (the opt-in vendor e2e `engine-graph-live.e2e.ts` is comment-only and not collected by default). Risk: none (docs-only close-out; no code, test or config change).
