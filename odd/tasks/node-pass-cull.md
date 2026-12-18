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
| T1 | S1, S3 | gentle-ai-worker | done | pending close-out |
| T2 | S2, S3 | gentle-ai-worker | pending | pending close-out |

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
