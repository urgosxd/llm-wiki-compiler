# KG stackId required — investigated and refuted (no production change)

Status: **refuted, no production change**. A blank `stackId` cannot reach `resolveStack` / `resolveStackAuthority` through any path a client can touch, and the one path that does reach it programmatically is already refused and already pinned by a test. Nothing in `src/` or `packages/` was modified.

## Specs

**S1.** The human's rule, verbatim: "there is no default StackId, there must not be one, and it must be passed via param." A blank value is therefore not a passed value and must be refused.

**S2.** No new error strings. Any refusal must reuse the existing refusals byte-identically; no default and no `AKS_STACK_ID` read.

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2 | Determine whether a blank `stackId` can reach `resolveStack` / `resolveStackAuthority`, and fix only a genuinely reachable path | **refuted** — no reachable client path; no production change | none (this record is the only artifact) |

## Log

### L1 — the Manager's brief, verbatim

Recovery of your paused assignment. Original task stands in full; summary so you can start immediately.

**Rule (human, verbatim): there is no default StackId, there must not be one, and it must be passed via param.** A blank value is therefore not a passed value and must be refused. Today `""` passes `if (stackId === null && !hasDomain)` at `packages/llmwiki-kg/ts/src/core/stack_resolver.ts:228` and reaches the query.

Do: treat empty and whitespace-only as absent **for the presence check only** — never pass a trimmed value onward, never normalise a real id — so the existing refusal path is taken. Carry the same rule through the MCP layer (`mcp/handlers.ts`, where `MISSING_STACK_ERROR` = `"Error: 'stackId' must be provided."` lives, `:58` returned `:209,268`) and any HTTP query-param parse that admits `""` (`routes/aks/query-params.ts:103-141` is the reported cluster). Verify the real location before editing: my line references in this area have been wrong repeatedly.

Hard constraints: **no new error strings** — reuse the existing refusals byte-identically; **no default and no `AKS_STACK_ID` read**; do not touch `mcp/tools.ts` schemas or descriptions, `BLOCKING_DIMENSIONS`, DDL or migrations, `eslint-baseline.json`, `vitest.config.ts`, `docs/`, `test/mcp/union-inventory.ts`; and **do not write a "known defect" test** pinning the old tolerated behaviour.

Test-first, RED observed: blank `stackId` refused through the public interface; plus a valid named stack and a domain-slug call still working. **Differential mandatory** — those valid paths must be byte-identical to base `019823fc`, compared in a `mktemp -d` on stdout, stderr and exit code.

Tracking: `odd/tasks/kg-stack-id-required.md` before the first source write, `## Specs` quoting S1 (the rule) and S2 (no new strings), `## Log` L1 = this instruction verbatim, and record the commit against its task.

Verify: your new tests, colocated suites of every file you touch (name any touched module with no test), `typecheck:kg`, `typecheck:tests`, `tsc --noEmit`, `fallow:kg`, `lint` (stays red at exactly `host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`). No full suite. Host guard: 1-min loadavg > 8 → bounded 60s sleeps.

Report: commit SHA, files, lines, the RED observation quoted, exit codes, differential result, the exact error a client now gets for `""`, what `"   "` does, and `Risk: item 3`.

Confirm first: `git rev-parse HEAD` = `019823fcc6caab47ac62c0f5f4e29c34eaee9282`, `git status --porcelain` empty.

### L2 — refutation, approved as written

L2 — REFUTED: "" does not reach stack_resolver.ts:228 from any client path; query-params.ts:103 and mcp/handlers.ts:206/209 refuse it first. Programmatic-only, already refused, pinned by stack-authority.test.ts:175. No production change.

**The Manager's defect claim was wrong**, and is recorded as wrong so nobody re-opens this unit from a stale line in a chat transcript: the brief above asserts that `""` passes `if (stackId === null && !hasDomain)` at `core/stack_resolver.ts:228` and reaches the query. From every client-facing interface it does not; that assertion is false for the client surface the brief was about.

The findings below are the reason this unit was worth running, and are preserved because they are the answer:

1. **Client paths already refuse blank, each with its own pre-existing message.** HTTP `?stackId=` → `422` `Input should be a valid UUID, invalid length: found 0`. HTTP `?stackId=%20%20` → `422` ``Input should be a valid UUID, invalid character: found ` ` at 0`` (that message contains backticks; they are written here inside a double-backtick span on purpose). `routes/aks/query-params.ts:103` declares `stackId: pydanticUuid().nullable().default(null)`, and while `readQueryValue` (`:36-41`) does keep `""` as `""`, the schema never yields it — only `undefined` maps to `null`. MCP refuses earlier still, at `mcp/handlers.ts:206` (presence) and `:209` (malformed), before any authority call.
2. **The only reachable path is a direct programmatic call**: `core-index.ts:375 → core/stack-authority.ts:101 → core/stack_resolver.ts:228 → :240-245`, which issues `where id = ''`. No in-repo caller supplies a blank value — every caller of the authority entry is fed a `pydanticUuid`-validated value — and `core/stack-authority.test.ts:175` (`it("does not treat a blank stack id as an absent one", ...)`) already pins that path's outcome as `"rejected"`. That is precisely why **fixing `:228` would have invalidated the very test the Manager ordered kept**: the test asserts blank is *not* normalised to absent. "No change" is therefore the correct outcome, not a lazy one.
