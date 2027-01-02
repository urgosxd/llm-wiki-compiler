# Feature: mcp-compile-job-tools

Branch: `feat/mcp-compile-job-tools-r3` · Base: `main` @ `64c2ac0dd0339c96d27d642106fddb77b8ba23eb`
Scope: Phase 1-B read-only MCP compile-job tools + Phase 2 design proposal.

## Specs

**S1. Tool names and sibling module** (verbatim from the brief):

```text
1. Add two **wiki MCP** tools, exact names **`compile_jobs_list`** and **`compile_job_status`** (AgentDocumentor will add them to `MCP_STACK_TOOLS`), in a sibling module of `packages/wiki/src/mcp/job-tools.ts` (e.g. `compile-job-tools.ts`), mirroring the shape/registration of `registerJobTools`.
```

**S2. Inputs/outputs matching the real compile-job contract** (verbatim from the brief):

```text
   - Inputs mirror the ingest tools (`ingest_jobs_list`/`ingest_job_status`) but **must match the real compile-job contract**: read `packages/api/src/host/compile-jobs/compile-job-routes.ts:171` (`handleCompileJobList`), `:195` (`handleCompileJobRead`), `store.ts` (`listCompileJobs` cap 50, `readCompileJob`), and `packages/wiki/src/services/compile-jobs/view.ts:30-57` (`CompileJobView`, `CompileJobAccepted`). Typical: `compile_jobs_list({stackId, status?})` → `{jobs: CompileJobView[]}`; `compile_job_status({stackId, jobId})` → `CompileJobView` (or the same refusal shape the HTTP path gives for 404 — document exactly what you choose, consistent with existing tool conventions).
```

**S3. Full CompileJobView output incl. statusReason and stalledSince** (verbatim from the brief):

```text
   - Outputs carry the full `CompileJobView` including `statusReason` and `stalledSince` when present (do NOT drop optional fields); fields: `{id, kind:"compile", stackId, source:"recompile", status, mode, createdAt, updatedAt, steps, dimensions, lint, statusReason?, stalledSince?}`.
```

**S4. Read-only, no delete, no create** (verbatim from the brief):

```text
   - **Read-only, no delete, no create** — no mutation, no job creation in this phase.
```

**S5. Registration + union 37 → 39** (verbatim from the brief):

```text
2. Register: `packages/wiki/src/mcp/tool-names.ts:39-57` and a call in `packages/wiki/src/mcp/tools.ts:52-64` (precedent `registerJobTools` at `:61`). Union goes **37 → 39** (`test/mcp/union-inventory.ts:41-111`, `packages/wiki/src/mcp/union.ts:53,66-68`).
```

**S6. Pins/docs/tests to update, no OpenAPI change, payload-pins condition** (verbatim from the brief):

```text
3. Update every pin/doc/test the branch invalidates: `test/mcp/union-inventory.ts`, `test/mcp/advertised-tools-are-registered.test.ts:192-205`, `test/mcp-server.test.ts:87,93`, `test/mcp/tools-list-requires-stack.test.ts:52-66`, count-deriving tests (verify each: `mcp-auth-policy.test.ts:209,255`, `stdio-self-served-kg.test.ts:231`, `one-image-both-mcp-surfaces.test.ts:68`, `docker-images-check-union-record.test.ts:73,77`), docs `README.md:54,81`, `docs/guides/mcp-agent-integration.mdx:95,100,108`, `docs/kg-mcp.md:72-84`, `docs/ingest-api-contract.md:486-488`, plus any flow-surface / mcp-http doc or test the grep surfaces. **No OpenAPI change** (MCP tools are not in OpenAPI). `docs/mcp-payload-pins.md` only if a pinned payload actually changes (it pins `compile_kg` and `replace_document` bodies only).
```

**S7. TDD and limits** (verbatim from the brief):

```text
4. TDD: RED per rule, then GREEN; tests assert exact tool list/descriptions, inputs/outputs, read-only behavior (no mutation of store), and `statusReason`/`stalledSince` pass-through. Keep the 40-line test / 400-line file limits.
```

**S8. Phase 2 design-only proposal** (verbatim from the brief):

```text
## Phase 2 — DESIGN ONLY (do NOT implement; put it in the ODD doc + report)
Proposal for making chat/MCP-initiated compiles create a visible job:
- Option C1: additive MCP tool(s) that create the **existing recompile-all job** (`createCompileJob`/`acceptAsyncCompile` at `packages/api/src/host/compile-jobs/api-compile-jobs.ts:184`, extracting a seam without `ServerResponse` that returns `CompileJobAccepted` 202-style with `jobId`);
- Option C2: an `async` param on `compile_wiki`/`compile_kg`/`POST /api/compile` where the job model allows it — noting the semantic gap (job = whole-stack recompile-all 5 steps `wiki|kg|lintKg|lintCorpus|prose` vs wiki-only / kg-only / single-doc compiles) and what extending `kind`/`source`/step subset would cost;
- For each: contract/DTO/pin changes (`docs/mcp-payload-pins.md`, union counts, OpenAPI if HTTP changes), tests to update, impact on AgentDocumentor (chat guide / UI consuming the tools) and **your C2 recommendation** with cost/risk/benefit.
```

**S9. Required gates and base-drift proof** (verbatim from the brief):

```text
- `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `fallow:ci` (with explicit `FALLOW_BASE=64c2ac0dd0339c96d27d642106fddb77b8ba23eb`), `fallow:kg`, `build`; `typecheck:tests` and `lint` are known exit-1 drifts on base — prove base-identical on a pristine copy of `64c2ac0dd0339c96d27d642106fddb77b8ba23eb` if they still fail, or report clean if fixed.
```

**S10. Full-suite gate of record and parity counts** (verbatim from the brief):

```text
- Full suite gate of record: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`; parity vs base `64c2ac0dd0339c96d27d642106fddb77b8ba23eb` = **1562 files/4 skipped · 11270 tests/5 skipped · 0 failed**. Assert the population and counts from its own summary, read `1 successful`.
```

**S11. Independent verifier and Risk item 3** (verbatim from the brief):

```text
- Independent verifier (`gentle-ai-verify` or the role available): surface MCP/DTO is **Risk item 3**; the change is additive read-only, but the verifier must confirm nothing existing changed (no DTO/OpenAPI/pin regression, no non-additive tool behavior).
```

**S12. Final report contents** (verbatim from the brief):

```text
- Report: branch, HEAD SHA, diff stat, commits, RED→GREEN evidence, gate outputs, suite counts, FAILED/SKIPPED/UNPROVEN, `Risk: item 3 (...)` or `Risk: none`, and the Phase 2 proposal separately.
```

## Tasks

| ID | Specs | Route | Status | Commit | Risk |
| --- | --- | --- | --- | --- | --- |
| T1 | S1-S7 | gentle-ai-worker | done | pending close-out | item 3 (adds MCP tool surface; additive read-only) |
| T2 | S8 | gentle-ai-worker | pending | pending close-out | none (design doc only) |
| T3 | S9-S12 | gentle-ai-verify | pending | pending close-out (verification-only: verdict + verified head) | none |
| T4 | S12 | gentle-ai-worker | pending | pending close-out | none (close-out docs only) |

## Log

L1 (Manager assignment on branch `feat/mcp-compile-job-tools-r3`, base `64c2ac0dd0339c96d27d642106fddb77b8ba23eb`, verbatim):

```
# Assignment — feat/mcp-compile-job-tools-r3 (Phase 1-B) + Phase 2 design proposal

Repo `llm-wiki-compiler`. Base `main` @ `64c2ac0dd0339c96d27d642106fddb77b8ba23eb`. Branch `feat/mcp-compile-job-tools-r3` (two earlier sessions for the same work never started; nothing exists to cherry-pick). Own worktree. **NO PUSH.** ODD feature document `odd/tasks/mcp-compile-job-tools.md` (S# verbatim from this brief, Tasks with route+commit, Log L1 = this authorization verbatim). Commit work units (~400 lines) with Conventional Commits; tests and docs with the behavior.

## Phase 1-B — MCP read-only compile-job tools (IMPLEMENT, authorized)
1. Add two **wiki MCP** tools, exact names **`compile_jobs_list`** and **`compile_job_status`** (AgentDocumentor will add them to `MCP_STACK_TOOLS`), in a sibling module of `packages/wiki/src/mcp/job-tools.ts` (e.g. `compile-job-tools.ts`), mirroring the shape/registration of `registerJobTools`.
   - Inputs mirror the ingest tools (`ingest_jobs_list`/`ingest_job_status`) but **must match the real compile-job contract**: read `packages/api/src/host/compile-jobs/compile-job-routes.ts:171` (`handleCompileJobList`), `:195` (`handleCompileJobRead`), `store.ts` (`listCompileJobs` cap 50, `readCompileJob`), and `packages/wiki/src/services/compile-jobs/view.ts:30-57` (`CompileJobView`, `CompileJobAccepted`). Typical: `compile_jobs_list({stackId, status?})` → `{jobs: CompileJobView[]}`; `compile_job_status({stackId, jobId})` → `CompileJobView` (or the same refusal shape the HTTP path gives for 404 — document exactly what you choose, consistent with existing tool conventions).
   - Outputs carry the full `CompileJobView` including `statusReason` and `stalledSince` when present (do NOT drop optional fields); fields: `{id, kind:"compile", stackId, source:"recompile", status, mode, createdAt, updatedAt, steps, dimensions, lint, statusReason?, stalledSince?}`.
   - **Read-only, no delete, no create** — no mutation, no job creation in this phase.
2. Register: `packages/wiki/src/mcp/tool-names.ts:39-57` and a call in `packages/wiki/src/mcp/tools.ts:52-64` (precedent `registerJobTools` at `:61`). Union goes **37 → 39** (`test/mcp/union-inventory.ts:41-111`, `packages/wiki/src/mcp/union.ts:53,66-68`).
3. Update every pin/doc/test the branch invalidates: `test/mcp/union-inventory.ts`, `test/mcp/advertised-tools-are-registered.test.ts:192-205`, `test/mcp-server.test.ts:87,93`, `test/mcp/tools-list-requires-stack.test.ts:52-66`, count-deriving tests (verify each: `mcp-auth-policy.test.ts:209,255`, `stdio-self-served-kg.test.ts:231`, `one-image-both-mcp-surfaces.test.ts:68`, `docker-images-check-union-record.test.ts:73,77`), docs `README.md:54,81`, `docs/guides/mcp-agent-integration.mdx:95,100,108`, `docs/kg-mcp.md:72-84`, `docs/ingest-api-contract.md:486-488`, plus any flow-surface / mcp-http doc or test the grep surfaces. **No OpenAPI change** (MCP tools are not in OpenAPI). `docs/mcp-payload-pins.md` only if a pinned payload actually changes (it pins `compile_kg` and `replace_document` bodies only).
4. TDD: RED per rule, then GREEN; tests assert exact tool list/descriptions, inputs/outputs, read-only behavior (no mutation of store), and `statusReason`/`stalledSince` pass-through. Keep the 40-line test / 400-line file limits.

## Phase 2 — DESIGN ONLY (do NOT implement; put it in the ODD doc + report)
Proposal for making chat/MCP-initiated compiles create a visible job:
- Option C1: additive MCP tool(s) that create the **existing recompile-all job** (`createCompileJob`/`acceptAsyncCompile` at `packages/api/src/host/compile-jobs/api-compile-jobs.ts:184`, extracting a seam without `ServerResponse` that returns `CompileJobAccepted` 202-style with `jobId`);
- Option C2: an `async` param on `compile_wiki`/`compile_kg`/`POST /api/compile` where the job model allows it — noting the semantic gap (job = whole-stack recompile-all 5 steps `wiki|kg|lintKg|lintCorpus|prose` vs wiki-only / kg-only / single-doc compiles) and what extending `kind`/`source`/step subset would cost;
- For each: contract/DTO/pin changes (`docs/mcp-payload-pins.md`, union counts, OpenAPI if HTTP changes), tests to update, impact on AgentDocumentor (chat guide / UI consuming the tools) and **your C2 recommendation** with cost/risk/benefit.

## Gates + verification (required before reporting)
- `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `fallow:ci` (with explicit `FALLOW_BASE=64c2ac0dd0339c96d27d642106fddb77b8ba23eb`), `fallow:kg`, `build`; `typecheck:tests` and `lint` are known exit-1 drifts on base — prove base-identical on a pristine copy of `64c2ac0dd0339c96d27d642106fddb77b8ba23eb` if they still fail, or report clean if fixed.
- Full suite gate of record: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`; parity vs base `64c2ac0dd0339c96d27d642106fddb77b8ba23eb` = **1562 files/4 skipped · 11270 tests/5 skipped · 0 failed**. Assert the population and counts from its own summary, read `1 successful`.
- Independent verifier (`gentle-ai-verify` or the role available): surface MCP/DTO is **Risk item 3**; the change is additive read-only, but the verifier must confirm nothing existing changed (no DTO/OpenAPI/pin regression, no non-additive tool behavior).
- Report: branch, HEAD SHA, diff stat, commits, RED→GREEN evidence, gate outputs, suite counts, FAILED/SKIPPED/UNPROVEN, `Risk: item 3 (...)` or `Risk: none`, and the Phase 2 proposal separately.
```

L2 (T1 implementation unit close-out — slice boundary: S1-S7 only, the additive read-only compile-job MCP tools plus their registration, tests, pins and docs; S8 Phase 2 design and T2-T4 untouched):

T1 closes S1-S7 as one work unit. Evidence: RED — `corepack pnpm exec vitest run test/mcp/compile-job-tools-surface.test.ts test/mcp/compile-job-tools.test.ts` failed 9/9 tests (tools unregistered: surface `tools/list` entries absent and handler calls `Cannot read properties of undefined (reading 'handler')`) before `packages/wiki/src/mcp/compile-job-tools.ts` existed; GREEN — the same command passed 2 files/9 tests after implementation. Affected focused suites passed: 10 files/95 tests (new surface + handler suites, tools-list-requires-stack, union-inventory-matches-registries, advertised-tools-are-registered, stack-argument-required-refusal, docker-images-check-union-record, flow-surface-parity, KG supersede-document-probes-surface, mcp-server) and 5 dist-spawning files/19 tests (mcp-auth-policy, one-image-both-mcp-surfaces, stdio-self-served-kg, no-graph-inventory, mcp-http). ESLint house rules on the new files are clean; verifier-owned gates remain for T3.

Convention: skills loaded `/home/urgosxd/.pi/agent/skills/llm-wiki-mcp/SKILL.md` and `/home/urgosxd/.pi/agent/skills/local-docs/SKILL.md` (plus `docs/AGENTS.md` and `docs/README.md` before docs edits). Resolved decisions: `compile_jobs_list` takes `{stackId}` only — no `status?` and no `limit`, because `GET /api/compile/jobs` reads no query parameter and `listCompileJobs` silently clamps to its fixed cap of 50, which the tool description states; the listing payload is exactly `{ jobs }` (matching `handleCompileJobList`, not `{ jobs, count }`); the `compile_job_status` missing-job refusal is `errorResult("No compile job '<jobId>' for this Stack.")` — `isError: true`, plain text, no structured code (matching `ingest_job_status` and llm-wiki-mcp §4); both tools project through `compileJobViewOf` so `statusReason`/`stalledSince` pass through as the HTTP route does; read-only scope uses only `listCompileJobs` and `readCompileJob`, with no create, delete or `acceptAsyncCompile` path. Path correction: `packages/wiki/src/mcp/union.ts` does not exist; the real module is `packages/llmwiki-kg/ts/src/mcp/union.ts`, whose `KG_UNION_TOOLS` derives from the registries, so no `union.ts` edit was needed. Legacy KG doc pin reconciled: `packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts` literal `"37 tools"` → `"39 tools"` where `docs/kg-mcp.md`'s union heading and counts moved 37→39 (wiki 17→19), per root `AGENTS.md` (a surviving legacy pin, not precedent). Also updated: `WIKI_MCP_TOOL_NAMES` (+2 alphabetical, stale seventeen comment), `flow-surface.ts` outOfFlow (both tools), `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES` + 39 counts), `test/mcp/union-inventory.ts`, tools-list/stack-argument/mcp-server pins, `README.md`, `docs/guides/mcp-agent-integration.mdx`, `docs/kg-mcp.md`, `docs/kg-mcp-stdio-entrypoint.md`, and `docs/ingest-api-contract.md` citations re-anchored off shifting line numbers. No OpenAPI change; no `docs/mcp-payload-pins.md` change. No commit made (`Commit: pending close-out`).

L3 (T1 follow-up, same work unit — verifier returned NO BLOCKER with durable probe regressions to include in this ship commit): added `test/mcp/compile-job-tools-boundaries.test.ts` verbatim from the verifier's probes with 3 cases: exact plain-text refusal for empty and malformed `jobId` (`S2`), exact `CompileJobView` key set including `stalledSince`/`statusReason` (`S3`), and byte-identical stored row plus no created job after both tools (`S4`). Observed GREEN: `corepack pnpm exec vitest run test/mcp/compile-job-tools-surface.test.ts test/mcp/compile-job-tools.test.ts test/mcp/compile-job-tools-boundaries.test.ts` → 3 files / 12 tests passed; eslint on the implementation, tests, `flow-surface.ts` and `tool-names.ts` → exit 0. A1 citation drift fixed: `packages/wiki/src/mcp/flow-surface.ts` `tool-names.ts` citations updated to current lines (`ingest_source` :46→:48, `compile_wiki` :40→:42, `lint_wiki` :47→:49); `docs/ingest-lint-contract.md` `lint_wiki` name citations re-anchored to stable `WIKI_MCP_TOOL_NAMES` symbols instead of shifting lines (both occurrences). `corepack pnpm run typecheck:tests` exited 1 with only the known base drift (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`); no diagnostic names the new test or any file touched here. T1 remains done with `Commit: pending close-out`; no commit made.

L4 (T1 pre-commit gate fix — same work unit, no commit made): the first ship commit stopped at `.husky/pre-commit` because `FALLOW_BASE=64c2ac0dd0339c96d27d642106fddb77b8ba23eb corepack pnpm run fallow:ci` exited 1 with 3 clone groups and 1 complexity finding introduced since base. Refactor resolved all 4 while preserving every schema, description, error text and behavior: new `packages/wiki/src/mcp/job-tool-read.ts` owns the shared tenanted job-read plumbing (`jobStatusOptions`, `readJobToolResult`, `listJobToolResult`), used by both `compile-job-tools.ts` and `job-tools.ts`; `job-tools.ts` was split into per-tool registration helpers as a behavior-preserving extraction; `test/mcp/compile-job-tools.test.ts` now reuses `useIngestJobSurface` from `test/fixtures/ingest-job-rows.ts` without changing any assertion; `test/fixtures/mcp-test-env.ts` exports `ListedTool` and `withListedToolsAt`, used by `test/mcp/compile-job-tools-surface.test.ts`, whose schema test reads shapes through branch-free helpers to clear the complexity finding. Checks: `FALLOW_BASE=64c2ac0dd0339c96d27d642106fddb77b8ba23eb corepack pnpm run fallow:ci` → exit 0 (0 dead-code, 0 complexity, 0 duplication introduced; vacuous-base warning because HEAD equals base); focused 3 compile-job test files → 3 files/12 tests passed; affected job-tools plus focused batch → 10 files/95 tests passed; dist-spawning batch → 5 files/19 tests passed; eslint on the changed source/test files → exit 0; `FALLOW_BASE=64c2ac0dd0339c96d27d642106fddb77b8ba23eb corepack pnpm run fallow:kg` → exit 0 (0 introduced). T1 remains done with `Commit: pending close-out`.

L5 (T1 lint baseline follow-up — same work unit, no commit made): after the L4 split of `packages/wiki/src/mcp/job-tools.ts`, `corepack pnpm run lint` exited 1 reporting, beside the pre-existing base drift, `packages/wiki/src/mcp/job-tools.ts max-lines-per-function: violations decreased from 1 to 0; drop the allowance with pnpm run lint:update`. Ran the sanctioned `corepack pnpm run lint:update` → exit 1 (the known KG/page-removal excesses remain unrecorded and the tool refuses to add keys); its only written change was reduction-only: one deleted `eslint-baseline.json` key (`packages/wiki/src/mcp/job-tools.ts max-lines-per-function`), 1 deletion, 0 additions, 0 count increases. Re-running `corepack pnpm run lint` → exit 1 with only the nine pre-existing base-drift findings remaining and no job-tools-decrease line. T1 remains done with `Commit: pending close-out`.