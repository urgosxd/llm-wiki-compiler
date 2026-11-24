# feat: MCP <-> HTTP contract parity for `get_entities`

Branch `feat/mcp-http-contract-parity`, base `8a7ebe89`. Closes the `get_entities` schema divergence between the HTTP route params and the MCP tool `inputSchema`, and replaces the test that seals the divergence with one that asserts agreement.

Status: in progress.

## Specs

S1 — One transport, or none. The HTTP route params schema and the MCP tool inputSchema for the same operation must agree, or the difference must be DECLARED in code beside the operation with its reason: "a route that legitimately excludes a field must SAY so beside the operation, because an undeclared absence and a declared exclusion are indistinguishable to a test."

S2 — The sealing test must assert agreement instead of divergence, and must be PROVEN to bite: "the new assertion must fail if the bounds are removed from either side." Today's seal, quoted verbatim from the assignment — a strict equality that forbids the fix:

```ts
expect(schemas[2]?.properties?.["limit"]).toEqual({ type: "integer", description: "Maximum entities to return (default 100, max 1000)", default: 100 });
```

Reported at `mcp-tools.test.ts:108-112` by a prior recon; re-verified line-by-line at head as T1. "A test that forbids the fix is worse than no test."

S3 — Parity pin DERIVED FROM THE REGISTRATIONS, not from a list: "enumerate operations from the route/MCP registrations and assert the two schema surfaces agree, so a future field added to one side is caught without anyone remembering to update a list. If that is infeasible, say why and pin the four keys explicitly." An infeasibility claim must name the exact module/export that blocks it, not assert difficulty.

S4 — The description string "max 1000" must not coexist with an absent `maximum`: "Text that states a limit nothing enforces is the class we spent today deleting."

S5 — The four bound keys that must agree between transports: `min_confidence.minimum`, `min_confidence.maximum`, `limit.minimum`, `limit.maximum`. Reported HTTP shapes to re-verify, not to assume: `routes/aks/query-params.ts:106-107` — `pydanticFloat({ ge: 0, le: 1 })`, `pydanticInt({ ge: 1, le: 1000 })`; reported MCP absence: `mcp/tools.ts:357-367` — `limit`'s description says "max 1000" with no `maximum`.

S6 — Two further reported divergences must each be VERIFIED OR REFUTED, never silently fixed and never silently dropped: MCP `required: ["stackId"]` (`tools.ts:372`) vs HTTP nullable (`query-params.ts:103`); and `classification_state` being HTTP-only (`:108`).

S7 — Out of scope, verbatim from the assignment: "Any tier change, the contradiction engine, health axes, `deriveFindingId`, any rule's `message` or `class`." Documentation is consult-only; known-false docs stay untouched. `eslint-baseline.json` stays untouched. Keep the names `lint_kg` and `lint_wiki`. "Do not widen a guard count to make a run green. Two are live: `ALLOWED_VERDICT_READERS` = 3 and a `DATABASE_URL` direct-reader allow-list = 4; reuse `packages/api/src/graph-dsn-harness.ts` rather than writing a DSN literal."

S8 — Gate of record, alone-ish on a host with three concurrent units: ```bash
PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//
``` with `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. Base population at `8a7ebe89` is 1112 passed files / 8012 passed tests, and a population accounting table is mandatory. `test/module-graph-crawl.test.ts` fails a wall-clock assertion (`CRAWL_BUDGET_MS = 30_000` at :109) under 4-worker contention: it is a known false-red, so if it is the ONLY failure re-run that file alone and say so. `pnpm run lint` is RED at base in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, not ours. `pnpm exec tsc --noEmit` does NOT type-check `packages/llmwiki-kg`; use `typecheck:kg` and `typecheck:tests` (or `gates:static`). `vendor-contract.test.ts` SKIPS without `TYPESAFE_API_KEY` and is UNVERIFIED, not passed. Nothing committed after the gate, and NO uncommitted file in the worktree.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S2, S5, S6 — verify every recon claim at head, read-only: the four bound keys on both sides, the sealing assertion and how `schemas` is obtained, `stackId` required-vs-nullable, `classification_state`, and whether registration-derived enumeration is feasible (name the module a parity test would import, or the exact blocker). | read-only recon, no edits | — |
| T2 | S2 — rewrite the sealing assertion to assert agreement (RED first, observed, then GREEN only after T3). | gentle-ai-worker | C1 = 5b0374f2 |
| T3 | S1, S4, S5, S6 — close the divergence in the MCP schema, or declare the exclusion beside the operation; never leave "max 1000" beside an absent `maximum`. | gentle-ai-worker | C1 = 5b0374f2 |
| T4 | S3 — the parity pin: registration-derived if feasible, else the four keys pinned explicitly with the recorded reason. Must bite in both directions. | gentle-ai-worker | C1 = 5b0374f2 |
| T5 | S8 — static gates then the gate of record, population accounting, clean tree. | gentle-ai-verify | pending |

## Log

### L1 — original request (verbatim)

Create `odd/tasks/mcp-http-contract-parity.md` per ODD before the first source write, then close the `get_entities` divergence between HTTP and MCP. Gate alone, hand off.

`main` = `8a7ebe89`. **A test currently pins a defect as correct behaviour.** That is the target.

## The defect, measured by a prior recon — RE-VERIFY every line at head

**`get_entities` diverges on four bound keys between the two transports:**
- `min_confidence.minimum`, `min_confidence.maximum`, `limit.minimum`, `limit.maximum`.
- **HTTP has them**: `routes/aks/query-params.ts:106-107` — `pydanticFloat({ ge: 0, le: 1 })`, `pydanticInt({ ge: 1, le: 1000 })`.
- **MCP declares neither**: `mcp/tools.ts:357-367` — `limit`'s description says "max 1000" **with no `maximum`**.

**And the divergence is SEALED by a strict equality** at `mcp-tools.test.ts:108-112`:
```ts
expect(schemas[2]?.properties?.["limit"]).toEqual({ type: "integer", description: "Maximum entities to return (default 100, max 1000)", default: 100 });
```
**So adding the HTTP bounds to the MCP schema FAILS the test.** A test that forbids the fix is worse than no test.

**Two further divergences were reported and must each be verified or refuted:** MCP `required: ["stackId"]` (`tools.ts:372`) vs HTTP nullable (`query-params.ts:103`); and `classification_state` being HTTP-only (`:108`).

## IN SCOPE

1. **Make the two schemas agree, or declare in code beside the operation why one must differ.** **"One transport, or none"**: a route that legitimately excludes a field must SAY so beside the operation, because an undeclared absence and a declared exclusion are indistinguishable to a test.
2. **Fix the sealing test so it asserts agreement instead of divergence** — and **prove it bites**: the new assertion must fail if the bounds are removed from either side.
3. **A parity pin derived from the registrations, not from a list**: enumerate operations from the route/MCP registrations and assert the two schema surfaces agree, so a future field added to one side is caught without anyone remembering to update a list. **If that is infeasible, say why and pin the four keys explicitly.**
4. **The description string "max 1000" must not coexist with an absent `maximum`.** Text that states a limit nothing enforces is the class we spent today deleting.

## OUT OF SCOPE
- **Any tier change, the contradiction engine, health axes, `deriveFindingId`, any rule's `message` or `class`.**
- **Documentation.** Consult-only. Known-false and untouched: `docs/openapi/ingest.openapi.json:47,:821,:908,:1348,:2066,:1137`, `docs/kg-mcp.md:267,:328,:592`, `docs/high-threat-resolutions.md:13`, `docs/ingest-api-contract.md:1339,:1398`.
- **`eslint-baseline.json`.**
- **Keep the names `lint_kg` and `lint_wiki`.**
- **Do not widen a guard count to make a run green.** Two are live: `ALLOWED_VERDICT_READERS` = 3 and a `DATABASE_URL` direct-reader allow-list = 4; reuse `packages/api/src/graph-dsn-harness.ts` rather than writing a DSN literal.
## Gate rules — parallel units are running, read this twice

**Three other units are working concurrently on the same host.** Two consequences you must handle, not discover:

1. **`test/module-graph-crawl.test.ts` has a wall-clock assertion (`CRAWL_BUDGET_MS = 30_000` at `:109`) that inflates 4.1–4.4× under 4-worker contention.** **It is a known false-red under load.** **If it is the ONLY failure in your gate run, re-run that one file alone before reporting red, and say you did.** **Do not report a code failure you have not isolated.** Do not fix it — a separate unit owns that.
2. **Do not touch files outside your surface.** If a change seems to require one, stop and report instead.

**Gate of record, alone-ish on the host**: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. **Base is 1112 passed files / 8012 passed tests at `8a7ebe89`.** **Population accounting table is mandatory**: attribute every file and every test that appears or disappears.
**Nothing committed after the gate. Leave NO uncommitted file in the worktree — a dirty tree blocks integration; evidence belongs in your handoff.**
**If your first gate run is RED, report the red before the green.**
**`pnpm run lint` is RED at base** in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, absent from the baseline. **Not yours: do not fix, do not baseline, name it.**
**`pnpm exec tsc --noEmit` does NOT type-check `packages/llmwiki-kg`** — root `tsconfig.json` includes only `packages/wiki`, `packages/api`, `packages/foundation` and excludes `**/*.test.ts`. **Use `typecheck:kg` and `typecheck:tests` (or `gates:static`) and say which you ran.**
**`vendor-contract.test.ts` will SKIP without `TYPESAFE_API_KEY`. UNVERIFIED, not passed.**
**`Risk` line mandatory.**
**Nine workers have fabricated evidence in this session.** Read both ends of every claim.
**Push and merge are not yours.**

### L2 — Divergences measured at head (recon, read-only, nothing elided):

- Four bound keys diverged: HTTP `pydanticFloat({ ge: 0, le: 1 })` and `pydanticInt({ ge: 1, le: 1000 })` at packages/llmwiki-kg/ts/src/routes/aks/query-params.ts:106-107, MCP with no `minimum`/`maximum` at packages/llmwiki-kg/ts/src/mcp/tools.ts:357-362.
- classification_state: HTTP-only (query-params.ts:108). CONFIRMED. A first recon pass wrongly reported it present in MCP; the complete enumeration showed MCP properties are exactly domain, stackId, type, min_confidence, limit, accepted_only.
- stackId: MCP `required: ["stackId"]` vs HTTP `.nullable().default(null)`. CONFIRMED, and legitimate: checkedStackArgs (mcp/handlers.ts:206-220) returns MISSING_STACK_ERROR before building a request, while the HTTP surface genuinely accepts null.
- The sealing test pinned BOTH limit and min_confidence by strict equality (mcp-tools.test.ts:108-112 and its sibling), so both forbade the fix. The assignment named only limit.

**L3 — S3 feasibility decision:** registration-derived enumeration of both transports is infeasible, for three measured reasons: no route->schema registry exists (routes/aks.ts:62-70 names no query schema; handlers call `readQuery(req, ENTITIES_QUERY_KEYS)`); MCP tool entries encode no HTTP path; and the HTTP bounds are imperative `ge`/`le` comparisons in packages/llmwiki-kg/ts/src/pydantic/primitives.ts:102-108,129-135, not introspectable zod constraints, with no zod->JSON-Schema export in this workspace. Fallback per the assignment: derive the HTTP KEY surface from the registration (`EntitiesQuery.shape` cross-checked against `ENTITIES_QUERY_KEYS`) and pin the four bound keys explicitly. Selection of record: `EntitiesQuery.shape`.

**L4 — Verification (independent, gentle-ai-verify, real reverts not proxies):** removing maximum:1000 or minimum:0 from the MCP side, and le:1000 or ge:0 from the HTTP side, each fails the focused suite for the right assertion (4/4), with the tree restored to byte-identical hashes after each probe. Focused suite 11 passed / 0 failed after the pin was tightened. typecheck:kg and typecheck:tests exit 0 with no regression.

### L5 — Known limits, stated rather than papered over:

- A field added to BOTH surfaces with DIFFERENT bounds still passes the pin; only the four named keys have their bound values pinned. Closing that needs the HTTP validator to expose bounds as schema metadata, which it structurally does not.
- The parity pin lives in one file with a baselined max-lines-per-function on its describe wrapper; that occurrence count must stay at exactly one or pnpm run lint turns red.
- pnpm run lint is RED at base in packages/api/src/host/api-resolutions.test.ts and test/services/preview-readonly.test.ts, byte-identical to base and absent from the baseline. Not touched, not baselined, not ours.
- vendor-contract.test.ts SKIPS without TYPESAFE_API_KEY: UNVERIFIED, not passed.

L6 — Gate of record, run 2 (independent verifier, committed tree 0ad7fc19): RED. `pnpm run fallow:kg` exit 1 with a change-caused finding on the parity-pin callback (41 lines, cyclomatic 10, CRAP 31.6 over the 30.0 threshold); fixed in this commit by splitting the callback into named helpers, not by suppression. The suite itself reported 1 failed | 1111 passed | 5 skipped (1117 files), 1 failed | 8015 passed | 12 skipped (8028 tests), the single failure being `packages/api/src/main.test.ts` "a second boot against the database the first boot served" timing out at 30000ms under loadavg 32.88 with three concurrent units live; isolated, that file passes 13/13 in 28s, so it is load-induced and NOT pre-cleared by the assignment, which only pre-cleared `test/module-graph-crawl.test.ts`. Files reconcile exactly against base (1117 collected either side, one moved from passed to failed); tests do not: 8028 collected against an arithmetic 8027, one test unattributed, closable only by running the same gate at 8a7ebe89. `packages/llmwiki-kg/ts/src/core/jev/vendor-contract.test.ts` skipped with TYPESAFE_API_KEY absent: UNVERIFIED, not passed.

L7 — History correction. A rebase onto main 2df5cbd8 ran and completed before the integration owner's correction arrived; the rebase is accepted and not reverted. The three commits were reparented onto 2df5cbd8. Content is identical, only identity changed, and these are now the reachable SHAs: bounds enforcement 5b0374f2 (was 85edd158), this feature document 0ad7fc19 (was 4848be04), parity-pin split 5d7eb7b6 (was a5c775a2). The earlier citations in this document are corrected accordingly.
