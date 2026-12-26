# recompile-all-kg

**Branch:** `feat/recompile-all-kg` · **Base:** `main` @ `abc9c53f937ea1385d2936617b067e22d64ffe93` · **Unit:** complete «Recompilar» (USER-CHOSEN OPTION A) — `POST /stacks/:stackId/compile-kg` + PUT «Actualizar fuente» class II assessment.

## Specs

S1. Verbatim, backend contract 1:

**1) NEW `POST /stacks/:stackId/compile-kg`** (KG service, `packages/llmwiki-kg/ts/src/routes/...`) — synchronous. Runs the KG compile phase (same path as `POST /stacks/:stackId/documents/:doc_id/compile`: `extractGraphFromChunks` + verdict/write + `assessCommittedContradictions` + classify + write, with lint inside the compile) **for EVERY live document of the stack (not superseded, not forgotten), sequentially, reusing the existing code**; no body; no content-type required.
- **200** `{stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}`.
- **409** `{error:{code:'busy',message:'another compile is in progress'}}` if the stack (or document) compile lock is taken; **400 invalid_request** (malformed stackId); **404 unknown_stack/stack_inactive**; **503 stack_lookup_failed**; **missing generation provider -> 503 provider_unavailable (NOT 500)**; **500 internal_error** only unexpected. **Origin policy/auth: same as the document compile route** (BFF calls server-to-server with literal Host). If one document fails, continue with the others and mark it `failed` with `error`.

S2. Verbatim, backend contract 2:

**2) PUT «Actualizar fuente» class II**: after the reconciliation, run **assessment + classification of the affected document** (so findings appear without an extra call). Add an **additive** field to the 200 response: `assessment:{status:'succeeded'|'failed', findingsCreated?:n, error?:string}` — if it fails, the PUT still returns 200 and reports it; the unchanged 200 no-op does NOT run assessment.

S3. Verbatim, required tests:

## Required tests (deterministic, public interface)
success path (2+ docs compiled, totals right); **stack with no documents** (200, totals 0); **lock busy -> 409 busy**; **no provider -> 503 provider_unavailable**; **one doc fails and the others continue**; **real `findingsCreated` with the engine** (a contradiction across two docs actually produces a finding; not a stub number); 400 malformed stackId, 404 unknown/inactive stack; origin policy same as doc compile; PUT class II: assessment runs and reports `assessment` (succeeded/failed), same-hash no-op does not run it, refusal paths unchanged.

S4. Verbatim, docs / ODD:

## Docs / ODD
- Feature doc `odd/tasks/<slug>.md` (e.g. `recompile-all-kg.md`): header, `## Specs` numbered `S#` quoting the contract verbatim, `## Tasks`, `## Pair` with the full agreed contract (backend + consumer + UI), `## Log` with L1 = this request verbatim. Census: if a route-registration census/pin test lists routes (e.g. served-prose-citations naming sources or similar — check), register the new route file mechanically as its own message instructs. Update docs (ingest-api-contract / kg-mcp / openapi if hand-maintained) describing the new route and the PUT `assessment` field.
- Never touch ratchet baselines; never `--no-verify`/`HUSKY=0`; no generic graph mutation (`addNode`/`addEdge`/... forbidden); `graph_events` append-only; no direct CRUD on `ontology_*`; if `fallow` flags pre-existing duplication report it (do not refresh baselines blindly).

S5. Verbatim, gates + suite + verifier:

## Gates + full suite
`tsc --noEmit`, `typecheck:tests` (2 known base entries), `typecheck:kg`, `typecheck:foundation`, `lint` (9 base max-lines), `FALLOW_BASE=abc9c53f fallow:ci`, `fallow:kg`, `build`. **FULL SUITE** detached vs base **abc9c53f (Test Files 1455 passed | 4 skipped (1459); Tests 10566 passed | 5 skipped (10571); 0 failed)** — capture the turbo exit code to a file, retain run dir + path, no concurrent vitest. Also an **independent verifier pass** on the new endpoint + PUT change (contract Risk item 3).
- Report: branch + HEAD sha, `git log --oneline abc9c53f..HEAD`, `git diff --stat`, clean?, exact contract as implemented (file:line), RED→GREEN counts, gates with exits/counts, full suite counts + run dir + turbo exit, FAILED/SKIPPED/UNPROVEN, Risk.

## Pair

Full agreed contract as supplied with this assignment (backend + consumer + UI). Verbatim backend contract:

- **Provider (this repository, `llm-wiki-compiler`):** `POST /stacks/:stackId/compile-kg` and the class-II PUT `assessment` field exactly as quoted in S1 and S2.
- **Consumer (BFF):** calls `POST /stacks/:stackId/compile-kg` server-to-server with literal `Host` (origin policy/auth same as the document compile route); consumes the additive `assessment` field on the PUT «Actualizar fuente» 200 response.
- **UI:** the «Recompilar» action completed as USER-CHOSEN OPTION A (whole-stack KG recompile), and «Actualizar fuente» showing assessment findings without an extra call.

Gap notice: the full consumer/UI contract text beyond the sentences above was not included in this assignment; recorded in L2.

## Tasks

- T1 (S1, S3, S4) Route: gentle-ai-worker → gentle-ai-verify. `POST /stacks/:stackId/compile-kg`: new route file + registration, shared non-blocking compile lock (stack + per-document, wired into the document compile route), KG-local stack liveness lookup (`unknown_stack`/`stack_inactive`/`stack_lookup_failed`), live-document listing (not superseded, not forgotten), sequential compile of every live document reusing `compileChunks`/existing compile phase, contract DTO/errors/envelope, provider-missing 503, per-document failure continuation, real-engine cross-document `findingsCreated` test, origin policy/auth parity, route census registration (`KG_OUT_OF_FLOW_ROUTE_GROUPS`), docs (`docs/ingest-api-contract.md`, `docs/ingest-lint-contract.md`, `docs/openapi/ingest.openapi.json`). Status: done. Risk: item 3 (new public API route contract). Commit: pending close-out.
- T2 (S2, S3, S4) Route: gentle-ai-worker → gentle-ai-verify. Class-II PUT «Actualizar fuente»: after reconciliation run assessment + classification of the affected document; additive optional `assessment:{status, findingsCreated?, error?}` on 200 (failure still 200); same-hash no-op skips assessment and omits the field; refusal paths unchanged; tests; docs. Commit: pending close-out.
- T3 (S5) Route: gentle-ai-verify. Independent verifier pass over the new endpoint + PUT change (contract Risk item 3) on committed SHAs, all static gates, build, and the full suite vs base abc9c53f with turbo exit code captured to a file and run dir + path retained; read-only, no concurrent vitest. Commit: verdict + verified head.
- T4 (S4) Route: gentle-ai-worker → ship. Feature-document close-out: fill every `Commit:` with the real SHA confirmed by `git log`, record verifier verdict, gates, full-suite counts and final commit in `## Log`. Commit: this commit.

## Log

### L1 — user/Manager assignment, verbatim

```text
Project assignment for branch feat/recompile-all-kg:

Implement USER-CHOSEN OPTION A — complete «Recompilar» in `llm-wiki-compiler`. Base: `main` @ `abc9c53f937ea1385d2936617b067e22d64ffe93`. Own branch/worktree, **no push**, do not touch other branches/checkouts, **do not touch test-wiki-agent**. **Adopt the Chief's contract below** (if a concrete technical problem appears, STOP on that point and propose a change instead of silently deviating).

## BACKEND contract
**1) NEW `POST /stacks/:stackId/compile-kg`** (KG service, `packages/llmwiki-kg/ts/src/routes/...`) — synchronous. Runs the KG compile phase (same path as `POST /stacks/:stackId/documents/:doc_id/compile`: `extractGraphFromChunks` + verdict/write + `assessCommittedContradictions` + classify + write, with lint inside the compile) **for EVERY live document of the stack (not superseded, not forgotten), sequentially, reusing the existing code**; no body; no content-type required.
- **200** `{stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}`.
- **409** `{error:{code:'busy',message:'another compile is in progress'}}` if the stack (or document) compile lock is taken; **400 invalid_request** (malformed stackId); **404 unknown_stack/stack_inactive**; **503 stack_lookup_failed**; **missing generation provider -> 503 provider_unavailable (NOT 500)**; **500 internal_error** only unexpected. **Origin policy/auth: same as the document compile route** (BFF calls server-to-server with literal Host). If one document fails, continue with the others and mark it `failed` with `error`.
**2) PUT «Actualizar fuente» class II**: after the reconciliation, run **assessment + classification of the affected document** (so findings appear without an extra call). Add an **additive** field to the 200 response: `assessment:{status:'succeeded'|'failed', findingsCreated?:n, error?:string}` — if it fails, the PUT still returns 200 and reports it; the unchanged 200 no-op does NOT run assessment.

## Required tests (deterministic, public interface)
success path (2+ docs compiled, totals right); **stack with no documents** (200, totals 0); **lock busy -> 409 busy**; **no provider -> 503 provider_unavailable**; **one doc fails and the others continue**; **real `findingsCreated` with the engine** (a contradiction across two docs actually produces a finding; not a stub number); 400 malformed stackId, 404 unknown/inactive stack; origin policy same as doc compile; PUT class II: assessment runs and reports `assessment` (succeeded/failed), same-hash no-op does not run it, refusal paths unchanged.

## Docs / ODD
- Feature doc `odd/tasks/<slug>.md` (e.g. `recompile-all-kg.md`): header, `## Specs` numbered `S#` quoting the contract verbatim, `## Tasks`, `## Pair` with the full agreed contract (backend + consumer + UI), `## Log` with L1 = this request verbatim. Census: if a route-registration census/pin test lists routes (e.g. served-prose-citations naming sources or similar — check), register the new route file mechanically as its own message instructs. Update docs (ingest-api-contract / kg-mcp / openapi if hand-maintained) describing the new route and the PUT `assessment` field.
- Never touch ratchet baselines; never `--no-verify`/`HUSKY=0`; no generic graph mutation (`addNode`/`addEdge`/... forbidden); `graph_events` append-only; no direct CRUD on `ontology_*`; if `fallow` flags pre-existing duplication report it (do not refresh baselines blindly).

## Gates + full suite
`tsc --noEmit`, `typecheck:tests` (2 known base entries), `typecheck:kg`, `typecheck:foundation`, `lint` (9 base max-lines), `FALLOW_BASE=abc9c53f fallow:ci`, `fallow:kg`, `build`. **FULL SUITE** detached vs base **abc9c53f (Test Files 1455 passed | 4 skipped (1459); Tests 10566 passed | 5 skipped (10571); 0 failed)** — capture the turbo exit code to a file, retain run dir + path, no concurrent vitest. Also an **independent verifier pass** on the new endpoint + PUT change (contract Risk item 3).
- Report: branch + HEAD sha, `git log --oneline abc9c53f..HEAD`, `git diff --stat`, clean?, exact contract as implemented (file:line), RED→GREEN counts, gates with exits/counts, full suite counts + run dir + turbo exit, FAILED/SKIPPED/UNPROVEN, Risk.

Manager supervises project scope and assignment boundaries; you own technical
decisions and orchestration of execution. Herdsman automatically hands every completed
direct-work response to the Manager role while this assignment remains active. If no Manager is available,
the handoff remains pending until a Manager can receive it. After successfully
delegating or continuing managed Agent work, the herd run owns that handoff
until it settles; summarize outcome, validation, and important unresolved
points in your response.

Undelivered project handoffs survive Manager absence. Once delivered, they
are not automatically replayed to later Managers. Settlement is nonterminal; do not infer project closure from runtime state.
```

### L2 — convention gate and Lead decisions

- Feature document created before the first source write: `odd/tasks/recompile-all-kg.md`.
- Convention gate (`gentle-ai-engineer` `convert-route-conventions`):
  - Skills: `/home/urgosxd/.pi/agent/skills/local-docs/SKILL.md` mandatory for docs edits; `/home/urgosxd/.pi/agent/skills/engineering-architecture/SKILL.md` for the new lock/route-pattern design.
  - Canonical KG envelope is `{detail}` (plus additive `code` on the PUT). **Contract precedence (## Specs > project conventions)**: `POST /stacks/:stackId/compile-kg` answers the contract envelope `{error:{code,message}}` with the contract codes exactly (`busy`, `invalid_request`, `unknown_stack`, `stack_inactive`, `stack_lookup_failed`, `provider_unavailable`, `internal_error`); malformed stackId is 400 `invalid_request` on this route (siblings keep 422). Existing routes' envelopes are untouched. Reported as a convention divergence for the Manager, not silently resolved.
  - No compile lock/busy mechanism exists in the repo (engineer grep). New non-blocking PostgreSQL advisory lock module, session-scoped so it spans the provider calls without holding a transaction: compile-kg takes the stack lock plus each live document's lock (all released in `finally`); the document compile route takes its document lock; a taken lock yields 409 `busy` with the contract body. Superseded/forgotten live filter is written new (`forgotten_at is null` and `superseded_at is null`).
  - Route census: `packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts` (`KG_OUT_OF_FLOW_ROUTE_GROUPS`), because `flow-surface.ts` is at its 399-code-line cap and the 12-operation population is pinned; `flow-surface-http-direction.test.ts` checks the registration.
  - Docs records to update: `docs/ingest-api-contract.md`, `docs/ingest-lint-contract.md`, `docs/openapi/ingest.openapi.json` (hand-maintained, `x-internal: true`). `packages/llmwiki-kg/ts/oracle/contracts/openapi.json` is the Python oracle contract — do NOT add the route there. `docs/kg-mcp.md` is the MCP surface; no MCP tool is added by this feature.
  - Real-engine contradiction test convention: production `contradictionRuntime` door with only the socket stubbed (`installFetchStub`/`setToolResponse`/`uninstallFetchStub`), fixtures from `core/contradiction/contradiction-test-fixtures.ts`, read back via `readContradictionFindings`, two documents compiled sequentially through the route under test.
  - Gap: the full consumer/UI side of the `## Pair` contract was not supplied beyond the assignment sentences; recorded verbatim as received and flagged.

### L3 — T1 implemented and verified (focused proof)

- Closed T1 (S1, S3, S4) in this work unit; slice boundary: the whole-stack route + shared lock + census + docs; PUT class-II assessment (T2) untouched.
- Implemented: `POST /stacks/:stackId/compile-kg` (`routes/ingest/compile-kg.ts`, DTO `compile-kg-models.ts`, envelope `compile-error-envelope.ts`), shared per-document compile phase (`compile-document-core.ts`, reused by `compile.ts` and `compile-kg.ts`), new non-blocking session-scoped PostgreSQL advisory lock module (`core/compile-lock.ts`) taking the Stack key plus every live document's key (all released in `finally`) and the same per-document key wired into the document compile route, KG-local Stack liveness/live-document lookup (`unknown_stack`/`stack_inactive`/`stack_lookup_failed`), provider-missing `503 provider_unavailable` through `missingProviderEnv`/`providerConfigRefusal`, per-document failure continuation, route census registration in `KG_OUT_OF_FLOW_ROUTE_GROUPS`, and docs (`docs/ingest-api-contract.md`, `docs/ingest-lint-contract.md`, `docs/openapi/ingest.openapi.json`).
- RED: 4 new suites failed first on the missing lock module (0 tests collected); after the lock module existed, 17 failed | 1 passed because the route was not registered (404) and the document compile route had no lock. GREEN: focused run of the 4 new suites + `compile-route.test.ts` + the two flow-surface parity suites: 7 files, 42 tests passed, 0 failed. `tsc --noEmit` exit 0; `typecheck:kg` exit 0 (886 files, 0 diagnostics). ESLint on all new/changed files: 0 problems.
- Convention: skills loaded before work: `local-docs` (read `docs/AGENTS.md` and `docs/README.md` before any docs edit) and `engineering-architecture` (module-boundary/ports-adapter reading of the new lock + route pattern). L2 decisions applied: contract `{error:{code,message}}` envelope on the new route with `400 invalid_request` for malformed stackId, the new advisory-lock design (stack + per-document, all-or-none, `finally` release, document route wired), out-of-flow route census in `KG_OUT_OF_FLOW_ROUTE_GROUPS`, and the three docs records (no MCP surface or oracle contract touched).
- Coverage against the Specs: S1, S3, S4 satisfied by the route, locks, census, tests and docs above; S2 (PUT class-II assessment) is outside this task and remains T2.
- Verifier-fix pass on T1 (same work unit, no new L#):
  - B1 fixed: reworded the `compile-document-core.ts` `@throws` JSDoc so the file no longer mentions the verdict token (`lint-verdict.test.ts` pin untouched and green).
  - B2 fixed: classified the two new sources in `core/health/served-prose-citations.test.ts`'s accounting — `routes/ingest/compile-kg.ts` as a READER (`superseded_at is null` live filter) and `routes/ingest/compile-kg-fixtures.ts` as a test fixture helper that names the designation via a dynamic `sql.identifier(column)` and matches no write rule; `EXPECTED_DESIGNATION_WRITERS` unchanged, census green (16 tests).
  - F1 fixed: `docs/ingest-api-contract.md` §6.2 documents the document compile route's new `409 {error:{code:"busy",message:"another compile is in progress"}}`, `docs/openapi/ingest.openapi.json`'s compile `409` description carries the busy shape, and the moved anchors were re-pointed (router.ts auth 190, compile.ts lock 509-523, `sendPlanOrRefusal` 415-447, withheld 576-579, dry-run 330/388/426, 200 581; ingest-lint-contract compile.ts 214/497 + lock note; openapi x-source/anchor for sibling routes and compile).
  - F3 fixed: new `routes/ingest/generation-provider.ts` narrows the pre-flight refusal to the extraction/generation provider only (the route never embeds); the embeddings-only control compiles 200, and the missing-generation case still answers `503 provider_unavailable`. Other routes unchanged.
  - F4 fixed: `core/compile-lock.ts` `defaultCompileLock` dials `configuredDatabaseUrl()` and throws when no database is configured instead of falling back to `DEFAULT_DATABASE_URL` (follows `database-url.ts`'s compilation-lock rule).
  - Probe tests added: runnerless `500 internal_error`; cross-site origin/auth parity now asserts the exact `invalid_request` envelope and the document route's matching body plus cross-site `401` body parity; HIGH-band engine answer → failed entry with withheld sentence, `findingsCreated >= 1`, persisted finding; identical-`ingested_at` ordering by `(ingested_at, id)` with id order opposite insertion order; superseded/forgotten live filter proven while their document locks are held and after the run (acquirable immediately).
  - Known limitation recorded (F2, out of T1 scope): `compile-kg` does not enforce the extraction-request cap (no `413` in this route's contract; enforcement stays on the per-document compile route); documented in `docs/ingest-api-contract.md` §6.4.
  - Fix-pass RED→GREEN: before fixes, the two census suites failed 3 tests (`lint-verdict.test.ts` 1, `served-prose-citations.test.ts` 2). After fixes: `vitest run` over the four compile-kg suites + `compile-route.test.ts` + both census tests = 7 files, 56 tests passed, 0 failed; flow-surface parity + openapi-ingest = 11 files, 66 tests passed, 0 failed; `tsc --noEmit` exit 0; `typecheck:kg` exit 0 (887 files, 0 diagnostics); ESLint on all changed files exit 0. New probe tests were added together with the fixes and passed in this run (no separate pre-fix RED was observed for them). T1 row remains `Status: done` / `Commit: pending close-out`.
