# Feature: mcp-compile-job-create

Branch: `feat/mcp-compile-job-create-r3` · Base: `main` @ `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63`
Scope: Phase 2-C1 — `ServerResponse`-free `acceptCompileJob` seam + additive wiki MCP write tool `compile_job_create` (recompile-all job creation).

## Specs

**S1. Seam — `acceptCompileJob` without `ServerResponse`** (verbatim from the brief):

```text
Extract from `acceptAsyncCompile` (`packages/api/src/host/compile-jobs/api-compile-jobs.ts`) a `ServerResponse`-free seam named **`acceptCompileJob`** that performs the full acceptance (create job row + busy/lock check + detached runner launch) and returns either the **`CompileJobAccepted`** value (`packages/wiki/src/services/compile-jobs/view.ts`: `jobId`, `kind`, `stackId`, `status:"queued"`, `mode`, `createdAt`, `steps`) or a structured refusal carrying the reason/message the HTTP handler maps today (`busy` 409, unavailable/503 `jobs_unavailable`, etc. — read the real branches and keep all of them).
**HTTP `POST /api/compile/jobs` must stay byte-identical**: same status codes (202 accepted, 409 busy, 503, etc.), same JSON body, same headers. Write/keep HTTP parity tests proving status+body for the success path and every refusal path; the route handler just maps the seam result to the response.
```

**S2. Exact tool name** (verbatim from the brief):

```text
- Exact name **`compile_job_create`** (AgentDocumentor will add it to `MCP_WRITE_TOOLS` and its chat guide — keep the name; report if it must change).
```

**S3. Input and output** (verbatim from the brief):

```text
- Input: `stackId` **required** + `mode` optional `changed|all` with default **`changed`** (same as the endpoint); invalid enum → the `compile_kg`-style refusal/error idiom (mirror `compile-kg-tools.ts`). Output: the **`CompileJobAccepted`** body (no envelope), like `compile_kg` returns the HTTP body.
```

**S4. Refusals** (verbatim from the brief):

```text
- Refusals: `{outcome:"refused", reason, message}` in the `compile_kg` style, carrying the seam's reasons (`busy`, unavailable, invalid input, unknown stack if the seam produces it).
```

**S5. Injection** (verbatim from the brief):

```text
- Injection: a **new port on `ServerOptions`** wired in the union/host factory **and** the stdio factory (follow how `replace_document`/`compile_kg` ports are injected and how the KG MCP is spliced into the wiki MCP registry; tool is a *wiki MCP* tool unless registration makes another placement correct, but the union name must be visible to AgentDocumentor).
```

**S6. Description** (verbatim from the brief):

```text
- **Description**: state that it creates the stack's **recompile-all job** (steps wiki→kg→lintKg→lintCorpus→prose), that the job becomes visible in the UI jobs panel and is queried with `compile_jobs_list`/`compile_job_status`, and that it must NOT be used for wiki-only/kg-only/single-doc compiles (those stay synchronous via `compile_wiki`/`compile_kg`).
```

**S7. Registration and union count** (verbatim from the brief):

```text
- Register: `packages/wiki/src/mcp/tool-names.ts` (+ MCP write/read classification wherever the repo declares which tools mutate — e.g. MCP_WRITE_TOOLS mirror), `packages/wiki/src/mcp/tools.ts`, union inventory; **union 39 → 40**.
```

**S8. No OpenAPI/migration/schema change** (verbatim from the brief):

```text
- No new OpenAPI (endpoint already documented), no migration, no schema change; HTTP bytes unchanged.
```

**S9. Pins / docs / tests** (verbatim from the brief):

```text
Update everything the branch invalidates: `test/mcp/union-inventory.ts`, `test/mcp/advertised-tools-are-registered.test.ts`, `test/mcp-server.test.ts` (tool count/list), `test/mcp/tools-list-requires-stack.test.ts`, any mcp-auth-policy / stdio-self-served-kg / one-image-both-mcp-surfaces / docker-images-check-union-record expectations and count-derivers, docs `README.md`, `docs/guides/mcp-agent-integration.mdx`, `docs/kg-mcp.md`, `docs/ingest-api-contract.md`, plus any `MCP_WRITE_TOOLS`-related in-repo classification test/list and `docs/mcp-payload-pins.md` if a pinned payload applies (it pins `compile_kg` and `replace_document` only — confirm). Behavior change → matching docs update in the same change.
```

**S10. TDD** (verbatim from the brief):

```text
RED per rule (tests per requested rule: accepted body shape, mode default/explicit/invalid, required stackId, busy refusal, unavailable refusal, detached launch call, no synchronous compile inside the tool call), then GREEN. Each test asserts observable effects (exact outputs, refusal shapes, and that rejected input leaves the job store unchanged). 40-line test / 400-line file / 40-line function limits.
```

**S11. Required gates** (verbatim from the brief):

```text
- `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:ci`, `FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:kg`, `build`; `typecheck:tests` and `lint` are known exit-1 drifts on base — prove base-identical on a pristine copy of `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63` if they still fail, or report clean if fixed.
```

**S12. Full suite gate of record** (verbatim from the brief):

```text
- Full suite gate of record: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`; parity vs base `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63` = **1565 files/4 skipped · 11284 tests/5 skipped · 0 failed** (assert population/counts from the summary, read `1 successful`).
```

**S13. Independent verifier and Risk item 3** (verbatim from the brief):

```text
- Independent verifier (`gentle-ai-verify` or available role): **Risk item 3** — new MCP surface (a WRITE tool) + seam extraction on the job acceptance path; verify HTTP bytes identical, no DTO/OpenAPI/pin regression, existing 19 wiki / 21 KG tool entries unchanged except the new one, refusal paths covered.
```

**S14. Report** (verbatim from the brief):

```text
- Report: branch, HEAD SHA, diff stat, commits, RED→GREEN evidence, gate outputs, suite counts, FAILED/SKIPPED/UNPROVEN, `Risk: item 3 (...)`.
```

## Tasks

| ID | Specs | Route | Status | Commit | Risk |
| --- | --- | --- | --- | --- | --- |
| T1 | S1 | gentle-ai-worker | done | `065200cee0755e1e3fd930709b257ae779381cbb` (bootstrap doc `9c7c430ae201523f79b6bd12cf1eade994e023f1`) | item 3 (seam extraction on shared job acceptance path used by HTTP `POST /api/compile/jobs`) |
| T2 | S2-S10 | gentle-ai-worker | done | `4f995af71975db89416df4f457327113341db1af` (follow-up fix `3ad911a4049ad8d8ad4703bf4352618d4f569594`) | item 3 (adds a WRITE wiki MCP tool `compile_job_create` and port wiring in host/stdio/union factories) |
| T3 | S11-S13 | gentle-ai-verify | done | NO BLOCKER; verified head `3ad911a4049ad8d8ad4703bf4352618d4f569594` | none (verification only) |
| T4 | S14 | gentle-ai-worker | done | this commit | none (close-out docs only) |

## Log

L1 (Manager assignment on branch `feat/mcp-compile-job-create-r3`, base `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63`, verbatim):

```text
# Assignment — feat/mcp-compile-job-create-r3 (Phase 2-C1, authorized; continuation of a crashed Lead)

Repo `llm-wiki-compiler`. Base `main` @ `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63`. Branch `feat/mcp-compile-job-create-r3`, own worktree. **NO PUSH.** ODD feature document `odd/tasks/mcp-compile-job-create.md` (S# verbatim from this brief, Tasks with route+commit, Log L1 = this authorization verbatim). Read `odd/tasks/mcp-compile-job-tools.md` (esp. its Phase 2 L6 design and S1–S12 conventions) before designing. Commit work units (~400 lines) with Conventional Commits; tests and docs with the behavior.

## State you inherit
A previous Lead on branch `feat/mcp-compile-job-create-r2` (sibling worktree `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-mcp-compile-job-create-r2`, still on disk) committed **`3b81a318deec2c4c2d21e169f7443f2878644829`** — `refactor(compile-jobs): extract acceptCompileJob acceptance seam` (4 files, +569/−28) — and then crashed (model failure). 
1. Inspect that commit (`git show 3b81a318 --stat`), verify it is correct against the contract below (fix it if wrong), and **cherry-pick it** onto your branch (`git cherry-pick 3b81a318`) as your starting point.
2. Also check whether that worktree has uncommitted changes worth salvaging (`git -C /home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-mcp-compile-job-create-r2 status --porcelain`); if so, read and reuse only what is correct.
3. Then complete everything below.

## 1. Seam — `acceptCompileJob` without `ServerResponse` (verify/complete the cherry-picked work)
Extract from `acceptAsyncCompile` (`packages/api/src/host/compile-jobs/api-compile-jobs.ts`) a `ServerResponse`-free seam named **`acceptCompileJob`** that performs the full acceptance (create job row + busy/lock check + detached runner launch) and returns either the **`CompileJobAccepted`** value (`packages/wiki/src/services/compile-jobs/view.ts`: `jobId`, `kind`, `stackId`, `status:"queued"`, `mode`, `createdAt`, `steps`) or a structured refusal carrying the reason/message the HTTP handler maps today (`busy` 409, unavailable/503 `jobs_unavailable`, etc. — read the real branches and keep all of them).
**HTTP `POST /api/compile/jobs` must stay byte-identical**: same status codes (202 accepted, 409 busy, 503, etc.), same JSON body, same headers. Write/keep HTTP parity tests proving status+body for the success path and every refusal path; the route handler just maps the seam result to the response.

## 2. Wiki MCP tool `compile_job_create` (additive)
- Exact name **`compile_job_create`** (AgentDocumentor will add it to `MCP_WRITE_TOOLS` and its chat guide — keep the name; report if it must change).
- Input: `stackId` **required** + `mode` optional `changed|all` with default **`changed`** (same as the endpoint); invalid enum → the `compile_kg`-style refusal/error idiom (mirror `compile-kg-tools.ts`). Output: the **`CompileJobAccepted`** body (no envelope), like `compile_kg` returns the HTTP body.
- Refusals: `{outcome:"refused", reason, message}` in the `compile_kg` style, carrying the seam's reasons (`busy`, unavailable, invalid input, unknown stack if the seam produces it).
- Injection: a **new port on `ServerOptions`** wired in the union/host factory **and** the stdio factory (follow how `replace_document`/`compile_kg` ports are injected and how the KG MCP is spliced into the wiki MCP registry; tool is a *wiki MCP* tool unless registration makes another placement correct, but the union name must be visible to AgentDocumentor).
- **Description**: state that it creates the stack's **recompile-all job** (steps wiki→kg→lintKg→lintCorpus→prose), that the job becomes visible in the UI jobs panel and is queried with `compile_jobs_list`/`compile_job_status`, and that it must NOT be used for wiki-only/kg-only/single-doc compiles (those stay synchronous via `compile_wiki`/`compile_kg`).
- Register: `packages/wiki/src/mcp/tool-names.ts` (+ MCP write/read classification wherever the repo declares which tools mutate — e.g. MCP_WRITE_TOOLS mirror), `packages/wiki/src/mcp/tools.ts`, union inventory; **union 39 → 40**.
- No new OpenAPI (endpoint already documented), no migration, no schema change; HTTP bytes unchanged.

## 3. Pins / docs / tests
Update everything the branch invalidates: `test/mcp/union-inventory.ts`, `test/mcp/advertised-tools-are-registered.test.ts`, `test/mcp-server.test.ts` (tool count/list), `test/mcp/tools-list-requires-stack.test.ts`, any mcp-auth-policy / stdio-self-served-kg / one-image-both-mcp-surfaces / docker-images-check-union-record expectations and count-derivers, docs `README.md`, `docs/guides/mcp-agent-integration.mdx`, `docs/kg-mcp.md`, `docs/ingest-api-contract.md`, plus any `MCP_WRITE_TOOLS`-related in-repo classification test/list and `docs/mcp-payload-pins.md` if a pinned payload applies (it pins `compile_kg` and `replace_document` only — confirm). Behavior change → matching docs update in the same change.

## 4. TDD
RED per rule (tests per requested rule: accepted body shape, mode default/explicit/invalid, required stackId, busy refusal, unavailable refusal, detached launch call, no synchronous compile inside the tool call), then GREEN. Each test asserts observable effects (exact outputs, refusal shapes, and that rejected input leaves the job store unchanged). 40-line test / 400-line file / 40-line function limits.

## Gates + verification (required before reporting)
- `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:ci`, `FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:kg`, `build`; `typecheck:tests` and `lint` are known exit-1 drifts on base — prove base-identical on a pristine copy of `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63` if they still fail, or report clean if fixed.
- Full suite gate of record: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`; parity vs base `f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63` = **1565 files/4 skipped · 11284 tests/5 skipped · 0 failed** (assert population/counts from the summary, read `1 successful`).
- Independent verifier (`gentle-ai-verify` or available role): **Risk item 3** — new MCP surface (a WRITE tool) + seam extraction on the job acceptance path; verify HTTP bytes identical, no DTO/OpenAPI/pin regression, existing 19 wiki / 21 KG tool entries unchanged except the new one, refusal paths covered.
- Report: branch, HEAD SHA, diff stat, commits, RED→GREEN evidence, gate outputs, suite counts, FAILED/SKIPPED/UNPROVEN, `Risk: item 3 (...)`.
```

L2 (T1 bootstrap doc slice, no source changes): cherry-picked 3b81a318deec2c4c2d21e169f7443f2878644829 as 065200cee0755e1e3fd930709b257ae779381cbb (S1 seam, 4 files +569/-28); read-only git inspection confirmed the seam returns CompileJobAcceptOutcome (accepted CompileJobAccepted | refused busy 409 / jobs_unavailable 503), keeps acceptAsyncCompile as the HTTP adapter, and adds seam + HTTP parity tests. Rewrote the inherited r2 feature document to the r3 contract (branch, verbatim S1-S14, L1); the sibling r2 worktree holds uncommitted T2 work still to be salvaged and verified in the next slice.

L3 (T2 close-out — additive wiki MCP write tool `compile_job_create` + host port wiring + pins/docs; slice boundary: S2-S10 only, T1 seam untouched, T3 verification and T4 close-out untouched; no commit made, `Commit: pending close-out`).

RED (observed in this worktree at HEAD `9c7c430a` before any implementation): added the four new test files plus the test-pin edits, then ran `corepack pnpm exec vitest run test/mcp/compile-job-create-surface.test.ts test/mcp/compile-job-create.test.ts test/mcp/compile-job-create-store.test.ts packages/api/src/host/compile-jobs/compile-job-mcp-port.test.ts packages/api/src/host/compile-jobs/api-compile-jobs.test.ts packages/api/src/host/compile-jobs/api-compile-jobs-seam.test.ts` → 4 failed | 2 passed (6 files); 10 failed | 13 passed (23 tests): surface tests failed with `undefined` description / `compile_job_create` not listed, handler tests with `Cannot read properties of undefined (reading 'handler')`, store tests failed on the unregistered tool, and the port test failed on the absent `compile-job-mcp-port.js`; the two pre-existing seam suites passed unchanged. GREEN: the same command after implementation → 6 passed (6 files) / 31 passed (31 tests), including all 8 new port tests over the real Postgres harness and both existing seam suites.

Implementation: `packages/wiki/src/services/compile-jobs/messages.ts` now owns `COMPILE_JOBS_UNAVAILABLE_MESSAGE` and `api-compile-jobs.ts` imports and re-exports it (HTTP bytes and existing imports unchanged); `compile-job-tools.ts` declares `CompileJobCreatePort` structurally (no `@repo/api` import from wiki), registers `compile_job_create` statically with `stackId` required and `mode: z.enum(COMPILE_MODES).optional()`, guard order unwired/absent port → `withRequestEnv` Stack refusal → host port; the accepted body is the bare `CompileJobAccepted` via `jsonResult`, and domain refusals are `jsonResult({outcome:"refused", reason, message})` with `isError` unset. `compile-job-mcp-port.ts` adapts `acceptCompileJob` to the port and builds deps from `compileJobRouteDepsFor(env, queue)`. `ServerOptions.compileJobCreate` is forwarded by `createWikiMcpServer`/`registerWikiTools`; `main.ts` `runHost` hoists ONE `createIngestJobMirrorQueue()` and passes it to both `startHost({ jobMirrorQueue })` and the MCP port (fixing the r2 salvage's duplicate queue), while `runServe` builds its own private-queue port; `createUnionMcpServer` needed no signature change. `WIKI_MCP_TOOL_NAMES` gains `compile_job_create` (20 wiki names), union 39→40, and `flow-surface.ts` places `compile_job_create` under the `compile` op's `mcp.tools` (not outOfFlow), with re-anchored `tool-names.ts` line citations. Pins/docs updated: `test/mcp/union-inventory.ts`, `test/fixtures/mcp-test-env.ts`, `test/mcp-server.test.ts`, `test/mcp/tools-list-requires-stack.test.ts`, `test/mcp/stack-argument-required-refusal.test.ts`, `test/mcp/stdio-self-served-kg.test.ts`, `test/mcp/mcp-auth-policy.test.ts`, `packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts` (`39 tools`→`40 tools`), `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES` now includes `compile_job_create` plus counts 39→40/19→20; the r2 salvage had missed the array entry), `README.md`, `docs/guides/mcp-agent-integration.mdx`, `docs/kg-mcp.md`, `docs/kg-mcp-stdio-entrypoint.md`, `docs/ingest-api-contract.md` (re-anchored `main.ts` and `api-compile-jobs.ts` citations at write time plus the MCP twin paragraph), and a new `compile_job_create` section in `docs/mcp-payload-pins.md` with the existing `compile_kg`/`replace_document` sections untouched. No OpenAPI JSON, no migration, no DTO/schema change, `compile-job-routes.ts` untouched; existing 19 wiki / 21 KG tool entries unchanged and `test/mcp/compile-job-tools*.test.ts` untouched.

Validation: `corepack pnpm exec tsc --noEmit` exit 0 (no output). Focused batch #2 (`compile-job-tools-surface`, `compile-job-tools`, `compile-job-tools-boundaries`, `union-inventory-matches-registries`, `tools-list-requires-stack`, `advertised-tools-are-registered`, `stack-argument-required-refusal`, `mcp-server`, plus the requested `test/mcp/flow-surface-parity.test.ts`) → 8 files/75 tests passed; `test/mcp/flow-surface-parity.test.ts` does not exist in this repository, and the real suite at `packages/api/src/parity/flow-surface-parity.test.ts` ran green (15 tests, counted in the command #3 run below). Command #3 (`packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts`, `test/artifact/docker-images-check-union-record.test.ts`, with `packages/api/src/parity/flow-surface-parity.test.ts`) → 3 files/24 tests passed without a separate build. Extra focused checks: compile-job route suites (`compile-job-routes`, `-read`, `-runtime`) 3 files/16 tests passed; dist-spawning union suites (`one-image-both-mcp-surfaces`, `mcp-auth-policy`, `stdio-self-served-kg`, `no-graph-inventory`, `mcp-http`) 5 files/19 tests passed against the rebuilt `dist/api.js`; direct eslint on the changed TS files reports only the two baseline-tracked pre-existing `max-lines-per-function` entries (`packages/api/src/host/mcp-http.test.ts` 1, `packages/wiki/src/mcp/tools.ts` 1), no new violations; `bash -n .github/scripts/docker-images-check.sh` exit 0. Not run: repo-wide `typecheck:foundation`/`typecheck:kg`/fallow/build/full suite (outside this T2 verification contract; no commit made).

Convention: skills loaded `/home/urgosxd/.pi/agent/skills/llm-wiki-mcp/SKILL.md`, `/home/urgosxd/.pi/agent/skills/engineering-architecture/SKILL.md`, `/home/urgosxd/.pi/agent/skills/local-docs/SKILL.md` (plus `AGENTS.md`, `docs/AGENTS.md`, `docs/README.md`). Resolved decisions: invalid `mode` is SDK Zod validation (`-32602`, `compile_wiki` idiom) rather than a `compile_kg`-style refused payload; domain refusals cross the seam as `{outcome:"refused", reason, message}` and are returned through wiki `jsonResult` with `isError` unset; `COMPILE_JOBS_UNAVAILABLE_MESSAGE` moved to `packages/wiki/src/services/compile-jobs/messages.ts` and is re-exported from `api-compile-jobs.ts`; there is NO in-repo `MCP_WRITE_TOOLS` classification list (AgentDocumentor owns it, out of repo — not invented here); `compile_job_create` is placed in the `compile` flow op's `mcp.tools` (not `outOfFlow`); `runHost` shares one mirror queue between `startHost({ jobMirrorQueue })` and the MCP port while `runServe` uses a private queue. Risks: `test/mcp/compile-job-create-store.test.ts` follows the repo's existing DB-backed early-return convention (`if (!stack.harness.reachable) return`) for its three cases, while the port suite fails loudly via `assertDatabase`; docs line citations were re-derived at this worktree's current lines.

L4 (T2 follow-up fix slice for the T3 verifier blocker — S10/S11; slice boundary: `test/mcp/compile-job-create-store.test.ts` only, T2 stays done, no commit made, `Commit: pending close-out`). Blocker: independent verification at HEAD `4f995af7` returned one new `typecheck:tests` diagnostic absent at base `f63b3ec4` — `test/mcp/compile-job-create-store.test.ts:118:21 TS2345`, `textOf(result)` receiving the SDK `callTool` result union whose task-augmented variant carries `toolResult: unknown` and no `content`. Observed RED before the edit: `corepack pnpm run typecheck:tests` → exit 1, `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`, `test/mcp/compile-job-create-store.test.ts: 1 diagnostics exceeds baseline 0`, `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`. Fix: type-only import `CallToolResult` from `@modelcontextprotocol/sdk/types.js` and narrow at the call site with `textOf(result as CallToolResult)` — the same cast the repo already uses for SDK `callTool` results in `test/mcp-stdio.test.ts` and `test/mcp/kg-mcp-e2e/kg-mcp-child.ts`; every existing assertion and behavior preserved, no other file touched, no baseline entry added. Observed GREEN after the edit: `corepack pnpm run typecheck:tests` → exit 1 with ONLY the two known base-drift lines (`packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0` and `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`), the `compile-job-create-store.test.ts` diagnostic gone. Validation: `corepack pnpm exec vitest run test/mcp/compile-job-create-store.test.ts test/mcp/compile-job-create.test.ts test/mcp/compile-job-create-surface.test.ts` → 3 files / 10 tests passed (DB harness reachable, store suite ran its 3 cases without early return); `corepack pnpm exec tsc --noEmit` → exit 0; `corepack pnpm exec eslint test/mcp/compile-job-create-store.test.ts` → exit 0.

L5 (T3 verification close-out + T4 final docs-only close-out; no push/PR/merge): independent verification at 4f995af7 returned Risk item 3 NO BLOCKER (S1-S10, S12-S13 MET) with one S11 blocker: new typecheck:tests diagnostic at test/mcp/compile-job-create-store.test.ts:118 (SDK callTool result union). Follow-up fix 3ad911a4 narrows the result with CallToolResult, preserves all assertions, appends L4; verified: focused create suites 3 files/10 tests pass, tsc --noEmit exit 0, typecheck:tests exit 1 with ONLY the two known base-drift lines (packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0; test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline), base-identical to the pristine f63b3ec4 copy; eslint on the file exit 0. Gates at verified head: tsc --noEmit exit 0; typecheck:foundation exit 0; typecheck:kg exit 0 (985 files checked; 0 diagnostics baselined; no regression); FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:ci exit 0 (0 dead-code, 0 complexity, 0 duplication introduced); FALLOW_BASE=f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63 fallow:kg exit 0; build exit 0; lint exit 1 at HEAD and base with byte-identical 9 pre-existing findings (12 lines, diff empty; no new lint drift). Focused test batch at 4f995af7: 24 files/141 tests passed live pgvector:pg16. Full suite gate of record at 3ad911a4: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` exit 0, turbo "1 successful, 1 total" (14m19.508s), Test Files 1570 passed | 4 skipped (1574), Tests 11312 passed | 5 skipped (11317), 0 failed, live pgvector:pg16 schema replayed; parity vs base f63b3ec44 = 1565 files/4 skipped, 11284 tests/5 skipped + 5 new files (24 tests) + 3 HTTP parity cases + 1 stack-argument it.each row = +28 tests, skipped 4 files/5 tests base-identical. Risk item 3 independent probes: HTTP POST /api/compile/jobs normalized-identical status + headers + raw JSON body base vs HEAD across 202 accepted / 409 busy / 503 jobs_unavailable / 403 / 400 malformed / 409 unnamed / 200 list (compile-job-routes.ts untouched); no DTO/OpenAPI regression (docs/openapi/ingest.openapi.json, view.ts, types.ts, store.ts untouched; docs/mcp-payload-pins.md existing 18 `##` sections byte-identical, only new compile_job_create section added); tools/list base vs HEAD: wiki 19->20, union 39->40, KG 21->21, added only compile_job_create, all pre-existing entries deep-equal (names/descriptions/inputSchema); refusal paths verified: unknown stack exact No Stack '<id>' exists. isError:true with 0 port calls and 0 rows, missing stackId and invalid mode via real InMemoryTransport SDK client (-32602) with 0 port calls, malformed stackId exact refusal, busy via real port with held lock -> exact {outcome:"refused",reason:"busy",message:"another compile is in progress"} isError unset and 0 rows, no-port unavailable -> jobs_unavailable refusal with store unchanged, no synchronous compile (runner held blocked while tool call answers and lock releases only after runner ends). No in-repo MCP_WRITE_TOOLS list exists (AgentDocumentor-side external list; tool name/args unchanged: compile_job_create, stackId required, mode? changed|all default changed). Advisories (not blockers): seam launches detached runner before the HTTP adapter writes 202 (HTTP bytes unchanged); runHost MCP port omits reportMirrorFailure onError used by route deps (error-reporting-only); compile-job-create-store.test.ts keeps repo DB-test early-return convention when DB unreachable (full suite database live). FAILED: none; SKIPPED: full-suite 4 files/5 tests base-identical plus two known base-identical exit-1 drift gates (typecheck:tests, lint); UNPROVEN: none. T3/S11-S13 MET; T4 closes the feature in this final docs-only commit (Risk: none; no push/PR/merge). Observed at HEAD `3ad911a4049ad8d8ad4703bf4352618d4f569594` before this docs-only close-out: `git log --oneline f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63..HEAD` → `3ad911a4 test(mcp): narrow compile_job_create refusal result type`, `4f995af7 feat(mcp): add compile_job_create wiki MCP write tool`, `9c7c430a docs(odd): rewrite mcp-compile-job-create feature doc for r3`, `065200ce refactor(compile-jobs): extract acceptCompileJob acceptance seam`; `git diff --stat f63b3ec4460befd3f9bcbdc9a11cccd3e5c52a63..HEAD` → 33 files changed, 1603 insertions(+), 129 deletions(-).
