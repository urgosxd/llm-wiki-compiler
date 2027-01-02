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
| T2 | S8 | gentle-ai-worker | done | pending close-out | none (design doc only) |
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

L6 (T2 — S8 Phase 2 design proposal; **DESIGN ONLY, NOT IMPLEMENTED**: no source, docs, config, test or generated artifact changed; this entry is the whole deliverable and closes T2). Slice boundary: documentation-only proposal in the ODD feature document; T1's S1-S7 work and T3-T4 untouched. All code citations were re-derived on this tree at `cfcbc7c8`; the brief's `acceptAsyncCompile` line `:184` is corrected to `packages/api/src/host/compile-jobs/api-compile-jobs.ts:204` (`:184` is the `createCompileJob` call inside `acceptUnderLock`, `:176-190`).

**Problem.** Chat/MCP-initiated compiles today leave no durable compile-job row. `compile_wiki` (`packages/wiki/src/mcp/tools.ts:116`) and `POST /api/compile` (`packages/api/src/host/api.ts:918` dispatch, `handleCompile` `:519`) run the synchronous wiki-only compile (`compileAndReport`, `packages/wiki/src/compiler/index.ts:351`), and `compile_kg` (`packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts:83-86`) runs the KG-only compile through the exported route handlers (`packages/llmwiki-kg/ts/src/mcp/compile-kg.ts:113`). The only way to create a compile job is `POST /api/compile/jobs` (`packages/api/src/host/compile-jobs/compile-job-routes.ts:118`, `:234`), through `acceptAsyncCompile` (`api-compile-jobs.ts:204`). Phase 1-B added only the read tools (`compile_job_status`/`compile_jobs_list`, `packages/wiki/src/mcp/compile-job-tools.ts:51,80`). There is no MCP job-creation tool, and the async-accept precedent on HTTP (`{"async": true}` on `POST /api/ingest`, `acceptAsyncIngest` `packages/api/src/host/api.ts:219`) has no MCP counterpart either.

**Current facts that constrain both options.**
- Job model is a single fixed shape: `CompileStepName = "wiki" | "kg" | "lintKg" | "lintCorpus" | "prose"` (`packages/wiki/src/services/compile-jobs/types.ts:25`), `queuedCompileSteps` always seeds all five (`:76`), `CompileJobView.kind` is the constant `"compile"` and `source` the constant `"recompile"` (`packages/wiki/src/services/compile-jobs/view.ts:24,27,30`), and `CompileJobAccepted` (`view.ts:49`) is built by `compileJobAcceptedOf` (`:114`).
- Store: `wiki.compile_job` has no `kind`/`source`/`document_id`/step-subset columns (`view.ts` header: constants and tenant identity, not columns); `createCompileJob` (`packages/wiki/src/services/compile-jobs/store.ts:156`) already accepts `steps`/`mode` via `CreateCompileJobInput` (`types.ts:105`); `parseStoredCompileJob` accepts any steps array; the reaper settles the first in-flight step generically (`packages/wiki/src/services/compile-jobs/reaper.ts`); no delete or retry route exists.
- Runner: `STEP_NAMES` is fixed to the five names in order (`packages/api/src/host/compile-jobs/compile-job-runner.ts:56`), `defaultSteps` (`:126`) wires all five, status mapping `compileJobStatusOf` (`:119`) treats `skipped` as `partial`, and the `prose` step runs scope `all` (cost bounded by `LLMWIKI_CONTRADICTION_MAX_PAIRS`, default 200 pairs; `docs/ingest-api-contract.md` §5.11).
- Locks differ: the job holds the KG stack compile lock `kg:compile:stack:<stackId>` (`packages/llmwiki-kg/ts/src/core/compile-lock.ts` `stackCompileLockKey`, taken at `api-compile-jobs.ts:215`), while `compileAndReport` holds the wiki mutation lock (`acquireMutationLock(root, "ordinary", …)`, `packages/wiki/src/compiler/index.ts:411`). The two systems do not exclude each other today; a job's wiki step racing a sync compile gets `busy: true` → step `busy` → job `failed`.
- MCP topology: `@repo/wiki` cannot import `packages/api` (topology/lint edge), and the compile-job runner lives in `packages/api` (`packages/api/src/host/compile-jobs/compile-job-wiring.ts:29,47`). The union server is built in `packages/api/src/main.ts:369-380` (host `/mcp`) and `:446-462` (stdio `serve`) through `createUnionMcpServer` (`packages/api/src/host/mcp-union.ts:137`) and `ServerOptions` (`packages/wiki/src/mcp/server.ts:45`), whose `dimensionsPort` is the existing injection precedent. Stdio `serve` wires no compile-job deps today.
- OpenAPI: `docs/openapi/ingest.openapi.json` models `compileWiki` (`:195`, operationId `:200`, `x-source` `api.ts:918`) and the three compile-job operations (`createCompileJob` `:399`, `listCompileJobs` `:473`, `getCompileJob` `:544`); `packages/api/src/parity/openapi-ingest/` fails on any `x-source`/`x-source-anchor` drift, and `docs/ingest-api-contract.md` §5.2 / §5.11 are the prose contract.

### Option C1 — additive MCP tool that creates the existing recompile-all job

**Seam extraction (`packages/api/src/host/compile-jobs/api-compile-jobs.ts`).** Split `acceptAsyncCompile` (`:204`) into a response-free acceptor and a thin HTTP adapter:

```text
type CompileJobAcceptOutcome =
  | { kind: "accepted"; accepted: CompileJobAccepted }
  | { kind: "refused"; status: 409 | 503; code: "busy" | "jobs_unavailable"; message: string }

acceptCompileJob(input: { root; stackId; mode? }, deps: CompileJobAcceptDeps): Promise<CompileJobAcceptOutcome>
```

The acceptor keeps the exact order and invariants of today's function: 503 `jobs_unavailable` (`COMPILE_JOBS_UNAVAILABLE_MESSAGE`, `:211`) before the lock when `deps.db` or `deps.runCompileJob` is absent; `lock.tryAcquire` (`:215`) → 409 `busy` (`BUSY_MESSAGE`, `:217`) with NO job row; otherwise `acceptUnderLock` (`:176-190`) calls `createCompileJob` (`store.ts:156`), projects via `compileJobViewOf` (`view.ts:85`) and `compileJobAcceptedOf` (`view.ts:114`) and returns `{ kind: "accepted", accepted }` (the 202-style `CompileJobAccepted` carrying `jobId`), launching `launchDetached` (`:152`) after the outcome is returned; a throw still releases the lock and propagates. `acceptAsyncCompile(request, deps)` keeps its signature and becomes the adapter that writes `writeJson(res, 202, outcome.accepted)` / `writeJsonError(res, outcome.status, outcome.code, outcome.message)` — HTTP status, body and headers byte-identical, with no `ServerResponse` reachable from the acceptor. `CompileJobAcceptRequest` (`:79`) drops `res` into the adapter-only type. New tests in `packages/api/src/host/compile-jobs/api-compile-jobs.test.ts`; `compile-job-routes*.test.ts` rerun untouched as PRESERVE proof; the OpenAPI anchors cite `compile-job-routes.ts` only (`:243,248,37,179`), but the prose citations `api-compile-jobs.ts:204/211/217` in `docs/ingest-api-contract.md` §5.11 must be re-anchored if lines move.

**Proposed tool.** Name `compile_job_create` (alternate `compile_job_start`), a wiki MCP tool in `packages/wiki/src/mcp/compile-job-tools.ts` registered from `registerCompileJobTools` (`:44`), sibling to the Phase 1-B readers. Inputs mirror `POST /api/compile/jobs` exactly: `{ stackId (required, STACK_ID_SCHEMA), mode? (COMPILE_MODES enum, `changed` default) }` — no `documentId`, no step selection, no `dryRun`. Output on acceptance: the route's `CompileJobAccepted` body unchanged, `{jobId, kind:"compile", stackId, status:"queued", mode, createdAt, steps}` (bare route body, the `compile_kg` convention; `docs/mcp-payload-pins.md` "The `compile_kg` payload and refusal contract"), so `compile_job_status`/`compile_jobs_list` immediately observe the row. Stack scoping and refusals follow existing tool conventions: required `stackId` as the ONLY source of tenant (never `AKS_STACK_ID` fallback), resolved through `withRequestEnv`/`withTenantDatabase` (`packages/wiki/src/mcp/tenant-db.ts`) so a malformed id is an `errorResult` naming the field and an unknown Stack answers `No Stack '<id>' exists.` via `refusalResult`; guard order mirrors the route (unwired → Stack → mode → lock, nothing written on refusal). Domain refusals are the route tokens as JSON payloads with `isError` unset, `{outcome:"refused", reason, message}` (`reason` ∈ `busy`, `jobs_unavailable`, plus `unknown_stack`/`stack_inactive`/`stack_lookup_failed` if settled through the route prologue), matching `compile_kg`'s refusal mapping; a mode outside the enum is refused by the SDK Zod enum (`-32602`, like `compile_wiki`) rather than a route call.

**Wiring.** Add an optional compile-job acceptor port to `ServerOptions` (`packages/wiki/src/mcp/server.ts:45`), implemented in `packages/api` on top of `compileJobRouteDepsFor` (`compile-job-wiring.ts:47`) and `acceptCompileJob`. `createUnionMcpServer` (`mcp-union.ts:137`) forwards it; `packages/api/src/main.ts:369-380` (host `/mcp`) passes the same deps the HTTP route uses (so the job holds the shared lock/runner and shows up identically); `runServe` (`main.ts:446-462`) builds it from the environment when a database is configured and omits it otherwise. The tool is always registered (static `tools/list` invariant); an unwired deployment answers the `jobs_unavailable` refusal, exactly as the HTTP route answers 503 when unwired.

**Contract/DTO/pin changes.** Union 39 → 40 (wiki 19 → 20): `packages/wiki/src/mcp/tool-names.ts:39-58`; `test/mcp/union-inventory.ts` (`EXPECTED_UNION_TOOLS`); `README.md:54,81`; `docs/guides/mcp-agent-integration.mdx:95,100-102` (counts + tools-table row); `docs/kg-mcp.md` union section (39→40, wiki 19→20, prose list); `test/mcp-server.test.ts:87,93-95`; `test/mcp/tools-list-requires-stack.test.ts:52-56`; `test/mcp/advertised-tools-are-registered.test.ts:192-205`; `test/mcp/no-graph-inventory.test.ts`; `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES` + counts); `test/mcp/docker-images-check-union-record.test.ts:73,77`; `test/mcp/mcp-auth-policy.test.ts`, `test/mcp/one-image-both-mcp-surfaces.test.ts`, `test/mcp/stdio-self-served-kg.test.ts`; `packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts` literal union count if it pins the heading; `packages/wiki/src/mcp/flow-surface.ts` — add the tool to the `compile` op's `mcp.tools` (`:384-393`) rather than `outOfFlow` (`:552-580`), since it performs a compile (flow-surface-parity then derives presence). `docs/mcp-payload-pins.md`: new section for the `compile_job_create` payload/refusal contract; no existing pinned body changes (`compile_wiki`, `compile_kg`, `replace_document` sections untouched). OpenAPI: NO change. Tests: surface test (exact `tools/list` entry, description, required `stackId`, `mode` enum), handler test (accepted body exact every key, row persisted and readable through both read tools, `mode` forwarded/defaulted), refusal tests (`409 busy` while the lock is held answers the refused payload and creates NO row; `503`/unwired port answers `jobs_unavailable`; unknown Stack; argument errors), boundary test proving the Phase 1-B tools still never write; plus the seam tests in `api-compile-jobs.test.ts`.

**AgentDocumentor impact.** `MCP_STACK_TOOLS` gains one name (`compile_job_create`); the chat guide and any UI mentioning the compile-job tools must describe that chat can now start a whole-Stack recompile and poll it with the two existing readers; the existing "Recompilar" UI already consumes `POST /api/compile/jobs` (`odd/tasks/recompile-all-kg.md` pair note), so the tool reuses the same job model and UI polling path with no BFF change.

**Cost / risk / benefit.** Cost ~250-450 authored lines (seam split, port, tool, tests, pins/docs). Risk item 3 (additive MCP surface + touched shared acceptor used by the HTTP route); risk is contained because HTTP bytes stay identical and the job model is unchanged. Benefit: chat/MCP-initiated recompiles become visible durable jobs in the same model the UI already renders, and the Phase 1-B read tools become actionable.

### Option C2 — an `async` parameter on `compile_wiki` / `compile_kg` / `POST /api/compile`

**Semantic gap (explicit).** The compile job is not a generic compile record: `kind` is fixed `"compile"`, `source` fixed `"recompile"` (`view.ts:24,27`), steps are fixed to the five names in order (`types.ts:25`, `runner.ts:56`), and the run always executes all five — wiki compile, KG whole-stack compile, KG lint, corpus lint, and prose assessment over the whole Stack (scope `all`, up to the 200-pair cost ceiling, `docs/ingest-api-contract.md` §5.11). The three requested surfaces are narrower and different: `compile_wiki` / `POST /api/compile` is wiki-only (no KG, no lint, no prose) and takes the wiki mutation lock; `compile_kg({stackId})` is KG-only whole-stack under the KG stack lock; `compile_kg({documentId})` is one document and `dryRun` is a read-only plan that writes nothing and must never become a job. Therefore `async` on these tools has only two honest options, both costly:
- **(a) Map to the existing recompile-all job.** Semantically dishonest: a caller asking to compile the wiki would trigger KG extraction, both lints and prose assessment (extra provider and JEV spend), and the acceptance lock would change from the wiki mutation lock to the KG stack lock, so a concurrent sync compile is not excluded at acceptance and the job later fails in its wiki step (`busy`). Rejected.
- **(b) Extend the job model to record what ran (kind/source/step subset, and documentId for single-doc).** Cost inventory:
  - *types* (`packages/wiki/src/services/compile-jobs/types.ts`): introduce a per-kind step plan (subset of `CompileStepName`), a `CompileJob` discriminant (or make the steps array the source of truth with validation), and `queuedCompileSteps(subset)`; `CreateCompileJobInput` (`:105`) already accepts `steps` but nothing validates subset or order.
  - *store/migration*: `wiki.compile_job` has no kind/source/document columns; a step subset can ride in the `steps` jsonb, but single-document jobs need a new column + migration in `packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql` and `parseStoredCompileJob` validation; the reaper (`reaper.ts`) and `compileJobStatusOf` (`runner.ts:119`, which maps `skipped` to `partial`) need subset-aware rules, and status reasons must not claim steps that never ran.
  - *view* (`view.ts`): widen `COMPILE_JOB_KIND`/`COMPILE_JOB_SOURCE` (`:24,27`) and `CompileJobView`/`CompileJobAccepted` (`:30,49`) plus both projectors (`:85,:114`); every exact pin on those shapes must carry the new keys with real values (Phase 1-B `test/mcp/compile-job-tools*.test.ts`, the HTTP route suites, the OpenAPI schemas).
  - *runner* (`packages/api/src/host/compile-jobs/compile-job-runner.ts`): replace fixed `STEP_NAMES` (`:56`) with a plan map, make `defaultSteps` (`:126`) subset-aware, and give subset jobs their own status rule; per-step deadlines (`docs/ingest-api-contract.md` §5.11) and the prose scope rule stay per-step.
  - *HTTP*: `POST /api/compile?async=true` (the route reads no body today, `api.ts:524-528`) needs a 202 branch, an accepted shape for the subset job, a `busy` token that no longer collides with the mutation-lock `busy`, and OpenAPI changes to `compileWiki` (`docs/openapi/ingest.openapi.json:195-271`: new parameter, 202 response, `x-source` anchors) plus `docs/ingest-api-contract.md` §5.2/§5.11 and `packages/api/src/parity/openapi-ingest/` pins. `compile_kg`'s async strengthens the KG routes too (`POST /stacks/:stackId/compile-kg` and `/documents/:doc_id/compile`, `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts` and `compile.ts:762`), which are a separate Express surface with its own OpenAPI/oracle documentation.
  - *MCP*: `compile_wiki` (`tools.ts:116`) gains an `async` boolean and a split response contract (200 `CompileResult` vs 202-style accepted), breaking the pinned argument and payload contract in `docs/mcp-payload-pins.md` "The `compile_wiki` payload and mode contract" and the schema/description pins in `test/mcp/compile-wiki-mode.test.ts`; `compile_kg` (`compile-kg-tools.ts:83-86`) gains `async` on both branches and a fourth response family, breaking the pinned contract in `docs/mcp-payload-pins.md` "The `compile_kg` payload and refusal contract" and its parity/mode/probe/mapping/refusal suites. Both tools still need C1's acceptor port, because `@repo/wiki` cannot import the runner and `@repo/kg` reaches jobs only through its route handlers.
  - *union counts*: unchanged 39 (a parameter adds no name); new tool-name pins only if a separate async tool is introduced, which is C1 again.
  - *tests*: every pin listed above plus new runner subset tests (wiki-only job runs only `wiki`; status mapping; reaper; deadlines) and MCP/HTTP parity for the new 202 shapes.

**AgentDocumentor impact.** `MCP_STACK_TOOLS` unchanged for a pure parameter, but the chat guide and any UI calling `compile_wiki`/`compile_kg` must branch on result-vs-accepted and explain which steps a job actually ran; a second job-creation route with different subsets must be rendered by the existing "Recompilar" UI contract.

**Cost / risk / benefit.** Highest cost of the two; Risk item 3 (wire/DTO change on two published MCP tools and two HTTP operations) and item 1 if single-doc jobs need a migration; benefit is only that "compile wiki" stays wiki-only while being tracked. Not justified without demonstrated demand for per-tool async jobs.

### Recommendation (including the C2 recommendation)

**Recommended: Option C1 first; do NOT pursue C2 now.** C1 delivers the requested outcome — chat/MCP-initiated compiles become visible jobs — by reusing the exact job model, runner, lock, 202 body and UI polling path that already exist, with additive changes and bounded pins (one tool name, union 39→40, no OpenAPI, no migration, HTTP bytes unchanged). C2 as specified either lies about what ran (maps a wiki-only compile onto a five-step recompile-all job with provider and prose cost) or requires generalizing `kind`/`source`/step subset/single-document storage, which spreads across types, store, view, runner, reaper, OpenAPI, both MCP tools and AgentDocumentor, and would break every existing whole-payload pin — a new feature in its own right. **If C2 is ever revisited:** do it as its own S#-first feature doc after C1 lands the acceptor port, and model the subset explicitly (a kind/plan on `CompileJobView`/`CompileJobAccepted`, a runner plan map, subset-aware status and reaper, then `async` parameters on the tools/route only once the DTO can state what ran); never map `compile_wiki`/`compile_kg` `async` onto the recompile-all job. Sequencing: C1's seam (`acceptCompileJob` without `ServerResponse`) and port are reusable by C2, so C1 is a prerequisite either way.