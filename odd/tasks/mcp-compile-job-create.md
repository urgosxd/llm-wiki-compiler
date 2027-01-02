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
| T1 | S1 | gentle-ai-worker | done | `065200cee0755e1e3fd930709b257ae779381cbb` | item 3 (seam extraction on shared job acceptance path used by HTTP `POST /api/compile/jobs`) |
| T2 | S2-S10 | gentle-ai-worker | pending | pending close-out | item 3 (adds a WRITE wiki MCP tool `compile_job_create` and port wiring in host/stdio/union factories) |
| T3 | S11-S13 | gentle-ai-verify | pending | — | none (verification only) |
| T4 | S14 | gentle-ai-worker | pending | — | none (close-out docs only) |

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
