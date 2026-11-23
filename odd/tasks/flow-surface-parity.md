# Flow Surface Parity

Feature branch: `feat/flow-surface-parity`. Base commit `0894af2e` (1076 test files / 7864 tests).

Goal: every operation of the llmwiki flow is reachable over HTTP and over MCP with identical
semantics — ingest, lint (wiki and KG), findings listing, `accept_finding`, pending
resolutions, contradiction cases and their state transitions, graph health, maintenance checks
and page overrides — the linter explicitly included. Legitimate dimension asymmetries are
declared in code, never implied by silent absence.

## Specs

### S0 — the human's requirement (verbatim)
"necesito que ya esté listo para poder probarlo, además de interfaz para api y mcp, además el
linter también vía api, ya que la vía de ingest es api y también vía mcp y lo que le sigue será
por la misma vía, o sea todo el flujo, el usuario podrá hacerlo vía api y también podrá hacerlo
vía mcp"

**Every operation of the flow must be reachable over HTTP and over MCP, with the same semantics.
The linter explicitly included.**

### S1 — Inventory before you build: name the population, do not sample it
Produce a table of every flow operation and its availability on each transport: ingest, lint
(wiki and kg), findings listing, `accept_finding`, pending resolutions
(list/justify/reject), contradiction cases and their state transitions, graph health, maintenance
checks, page overrides. **Derive the population from the code — the exported tool registrations,
the route table, the `KG_*_RULE` / `WIKI_*_RULE` exports — not from a
remembered list.** Four separate reports this week miscounted a population by trusting a constant
instead of counting it; one of those miscounts was a Manager brief.

### S2 — Parity is a test, not a claim
Write a **parity test** that fails when an operation exists on one transport and not the other.
**A route with no MCP twin, or an MCP tool with no route, is a failure unless the exclusion is
declared.** The declaration lives beside the operation in code, not in a document: a named reason
in the same module the operation is registered in.

### S3 — A route that legitimately excludes a dimension must SAY so
The wiki and KG dimensions do not share every operation — the KG enforces nothing at ingest today
and `A10` refuses without a declaration. **Those are legitimate asymmetries and must be
declared as such.** An operation silently absent is indistinguishable from an operation someone
forgot; only a declared exclusion can be told apart from a bug.

### S4 — Same semantics on both transports, including refusals
`accept_finding` returns a JSON refusal with `isError` unset for well-formed requests
and `errorResult` for argument errors. **That distinction must survive the HTTP transport.**
A refusal that becomes an HTTP 500 over the wire, or a request error that becomes a 200, is a
transport that lies. Pin both directions.

### S5 — Fix the schema-registration gap on `main`
`kg_finding_acceptances` — and the other KG tables — have RLS in
`packages/llmwiki-kg/db/schema.sql` but appear in **neither** `SCHEMA_FILES` nor
`REQUIRED_TENANT_TABLES` in `scripts/apply-schemas.sh`, so `apply-schemas.sh --check`
never verifies their policy. Two independent units measured this. **Register them, and make the
check fail when a `stack_id`-keyed table with RLS is absent from the list** — a list that
silently misses a new table is the control that degrades on its own.

Measured absence set (verified by `comm` over extracted sets, not by reading): 6 tables —
`public.kg_evidence` (`schema.sql:588`, stack_id `:590`, RLS `:648`, policy `:653`),
`public.kg_classification_log` (`:619/:621/:650/:656`),
`public.kg_finding_acceptances` (`:698/:699/:727/:731`),
`wiki.activity_log` (`migration_wiki_log.sql:36/37/62`),
`wiki.derived_artifact` (`migration_wiki_derived.sql:29/30/44`),
`wiki.ingest_job` (`migration_wiki_jobs.sql:34/35/67`).
The script's `check_tenant_isolation` iterates `REQUIRED_TENANT_TABLES` only, so an
unlisted table can never fail it — that structural hole is what this spec closes.

### S6 — Ready to be exercised by hand
The human must be able to run the flow end to end and see it work. **Produce a short, runnable
procedure**: which command starts the server, which HTTP calls and which MCP tool calls drive each
step, and what each returns on success and on refusal. **Verify the procedure, do not write it from
the code's shape** — start the thing and call it. If a step cannot be exercised without credentials
you may not hold, say exactly which and why.

### S7 — Environment and gate
Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no
`HUSKY=0`. **One gate run at a time — no other full-suite run active on this host.** Gate of
record on the handed-off head: `turbo run test --filter=//`, `$?` captured numerically from an
unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, and **commit nothing after the gate** —
the gate must sit on the tip. Base `0894af2e` = **1076 files / 7864 tests**; account for every
delta per test file with its count and state which half is git-verified.

### S8 — Edit boundary (non-negotiable)
Allowed: `packages/api/**`, `packages/llmwiki-kg/ts/src/mcp/**`,
`packages/llmwiki-kg/ts/src/routes/**` except `routes/ingest/**`, `packages/wiki/src/mcp/**`,
`packages/wiki/src/routes/**` except its ingest routes, `scripts/apply-schemas.sh`, `test/**`
for new parity tests, and this document.
Forbidden: `packages/llmwiki-kg/ts/src/routes/ingest/**` and
`packages/llmwiki-kg/ts/src/dimensions/kg/**` — a parallel unit owns those. If a change is needed
there, declare the exclusion under S3 and stop; do not reach.

## Tasks

One line per task: ID, linked `S#`, route, commit.

- T0 | S1 | gentle-ai-worker | feature document created.
- T1 | S5, S8 | gentle-ai-worker | `scripts/apply-schemas.sh`: register the 6 missing `stack_id`+RLS tables (`public.kg_evidence`, `public.kg_classification_log`, `public.kg_finding_acceptances`, `wiki.activity_log`, `wiki.derived_artifact`, `wiki.ingest_job`) and add a catalog-derived check that fails on an unregistered tenant table. Verified independently: no blockers.
- T1b | S5 | gentle-ai-worker | harden the check: catch a `stack_id` table with NO RLS (invisible to both halves before), add `LEGACY_TENANT_TABLES_EXEMPT` printed in the FAILURE output with a remedy line, return 0/1 not the offender count, pin the failure path in CI. 26 tests green.
- T2 | S1 | gentle-ai-explore / gentle-ai-verify | inventory derived from code: KG 30 HTTP routes / 6 MCP tools; wiki 19 HTTP routes (12 viewer + 7 mutation) / 16 MCP tools; union MCP surface 21; one `host` listener serves 51 routes + `/mcp`. Corrected three brief premises (`packages/wiki/src/routes/**` does not exist; `WIKI_*_RULE` exports do not exist — 26 kebab-case rule ids from 17 registered rules; page overrides are unimplemented on every transport).
- T3 | S2, S3 | gentle-ai-worker | per-dimension flow-surface register (12 operation ids each) with `tier` (the product's `Threat` + `ALL_TIERS`), `reachableToday` + cited evidence, and present/absent-with-reason per transport; parity test comparing declarations against the real surface both ways. Delivered RED as designed with the gap list.
- T3b | S2, S3, S8 | gentle-ai-worker | relocate the parity suite to `packages/api/src/parity/` (a `test/` file crossed both dimension boundaries), split two oversized bodies, add one re-export of `WIKI_MCP_TOOL_NAMES`, and stop demanding wiki twins of graph-owned operations. `pnpm run lint` green.
- T4 | S0, S4, S2 | gentle-ai-worker | HTTP twins: `POST /api/lint` (the linter over API — S0's explicit ask), `POST /stacks/:stackId/lint`, `POST /stacks/:stackId/findings/:findingId/accept` with the S4 mapping: business refusal -> 200 and the identical JSON, argument error -> 422 `{detail:[…]}`, success -> 200.
- T5 | S2, S3, S8 | gentle-ai-worker | MCP tools `list_findings` (MEDIUM's transport), `kg_maintenance` (`mode`: reclassify | prune | synthesize), `graph_health` (built after measuring that the health report's 16 axis records differ from `lint_kg`'s 9). Union surface 21 -> 24. Parity suite 11/11.
- T6 | S2, S7 | gentle-ai-worker | update `test/mcp/union-inventory.ts` and `no-graph-inventory.test.ts` `GRAPH_ONLY_TOOLS` for the three new tools; re-run the four inventory suites.
- T7 | S6, S7 | gentle-ai-verify | the hand-run procedure, verified by starting the server and calling it, then the single gate of record on the handed-off head.

Blocked, out of this Lead's edit surfaces (declared, not dropped):

- **`classifyThreats` is never supplied in production** — `packages/wiki/src/dimensions/coordinator.ts:777` is `options.classifyThreats?.(input) ?? []` and no production caller sets it, so the wiki threat gate's verdict is `proceed` regardless of any rule. Combined with 0 production `HIGH` emitters (pinned by `packages/api/src/lint-threat-axis.test.ts:222-250`), the HIGH resolution flow is inert for TWO independent reasons. Making it reachable needs `packages/wiki/src/dimensions/coordinator.ts` and `packages/wiki/src/services/ingest/service.ts` — neither is in the allowed edit surfaces, so this is a required unit for another assignment, not a note.
- **`page_override`** — not implemented on any transport; `odd/tasks/page-override-layer.md:5,160` records the store as undelivered. Declared under S3.
- **`contradiction_cases`** — no route and no tool on either dimension; logic lives in `packages/wiki/src/linter/contradiction-key.ts` and `rules.ts:318`. Declared under S3.

## Log

- L1 (human, verbatim): "necesito que ya esté listo para poder probarlo, además de interfaz para api y mcp, además el linter también vía api, ya que la vía de ingest es api y también vía mcp y lo que le sigue será por la misma vía, o sea todo el flujo, el usuario podrá hacerlo vía api y también podrá hacerlo vía mcp"
- L2 (implementation, T1): registered the 6 measured absences — public.kg_evidence, public.kg_classification_log, public.kg_finding_acceptances, wiki.activity_log, wiki.derived_artifact, wiki.ingest_job — in REQUIRED_TENANT_TABLES; new test/schema/tenant-registration-coverage.test.ts was RED first with exactly those 6 ("expected [ Array(6) ] to deeply equal []"), GREEN 2/2 after the registration, and its second case (no entry that no registered file creates) observed 0 phantoms from the start; `--check` now also runs the new additive function `check_unregistered_tenant_tables`, a catalog query (information_schema.columns 'stack_id' + pg_class.relrowsecurity over public/wiki) that names each unregistered tenant table and exits 1, so the list can no longer miss a table silently; `bash -n` clean, `pnpm run lint` no regression, and test/schema-parity-check.test.ts still green so the success message is unchanged; shellcheck is not installed on this host; DB-backed proof is PARTIAL — --check against the running dev container llmwiki-kg-db-1 (via the documented PSQL wrapper, not DATABASE_URL) stops earlier on pre-existing column drift (142 missing columns in 17 tables, 11 missing tables), and the new function probed read-only against that database reported 7 legacy unregistered tenant tables (public.ingest_outbox, wiki.artifact, wiki.artifact_manifest, wiki.artifact_member, wiki.profile, wiki.relation_edges, wiki.template_lock) and exited 1.
- L3 (implementation, T1b): `check_unregistered_tenant_tables` now selects EVERY `public`/`wiki` table with a `stack_id` column regardless of `relrowsecurity` and reports that state in the message, closing the one case that failed both halves at once — a tenant table with NO RLS, absent from `REQUIRED_TENANT_TABLES` (so `check_tenant_isolation` never asks) and filtered out of the catalog query (so the new check never saw it): RED `expected +0 to be 1` on the no-RLS case of the new suite, GREEN after the broadened query; added `LEGACY_TENANT_TABLES_EXEMPT` beside `REQUIRED_TENANT_TABLES`, entries `"<schema.table>|<reason>"`, empty by default, its header stating that an entry is a REVIEWED DECISION and not a fix, with `exempt tenant table (declared): <name>` printed per exemption actually encountered and `stale exemption, no such table: <name>` reported for an entry that matches nothing (reported on stderr, exit code unaffected — a stale entry hides no live table, and failing on bookkeeping is a block an operator can only clear by editing the script); RED `scripts/apply-schemas.sh declares no LEGACY_TENANT_TABLES_EXEMPT=( array` for both exemption cases; the FAILURE path now prints `declared tenant-table exemptions in force:` (or `... in force: none`) with `  <name>  -> <reason>` per entry and then a `remedy:` line naming the two honest options and "Do not disable this check.", because a control with no non-destructive path is not obeyed but bypassed — RED observed by disabling that block (both offender cases fail on the missing block), GREEN after restoring it; the SUCCESS path is unchanged, one `policies: N` line plus `ok: every tenant table enforces row-level security.` and nothing about exemptions unless one was encountered; `return "$missing"` (offender COUNT as exit status, so 256 offenders exited 0) is now 0/1, and the identical pre-existing pattern in `check_tenant_isolation` at `:267` is deliberately left untouched as out of scope; new `test/schema/unregistered-tenant-table-check.test.ts` pins all six cases against per-run databases (the exemption cases run a scratch copy of the runner in `$TMPDIR` whose only difference is that array, with `scripts/schema-parity-check.ts` symlinked in so the column half still runs for real); 4 files / 26 tests green including `test/schema-parity-check.test.ts`, `bash -n` clean, `pnpm run lint` reports 7 ratchet findings ALL in the concurrently edited `test/parity/flow-surface-parity.test.ts` and none in the touched files; fresh-database offender count under the broadened query is 0.
- L3 (implementation, T3): flow registers added beside the registrations for both dimensions (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`, `packages/wiki/src/mcp/flow-surface.ts`) carrying `tier` (product `Threat` + `ALL_TIERS`), `reachableToday` and cited evidence; `test/parity/flow-surface-parity.test.ts` is RED as designed — REAL gaps: `lint:http` (no `/api/lint`, no graph lint route), `finding_accept:http` (no route reaches `recordAcceptance` on either dimension), `findings_list:mcp` (`list_findings`), `graph_health:mcp` (`graph_health`), `maintenance:mcp` (`kg_maintenance`); DECLARED tier exclusions (not gaps, product decision verbatim): `findings_list:http` on both dimensions; S3 not-implemented exclusions: `contradiction_cases`, `page_override`.
- L4 (implementation, T3b): T3 corrected — the parity suite moved to `packages/api/src/parity/flow-surface-parity.test.ts` and the `test/parity/` copy is gone, because a `test/` file is a wiki-side path reaching into KG and into api, the edges `eslint.config.mjs` forbids (reported at `:55,:56,:58,:59,:60`); it now takes `@repo/kg/mcp`, `@repo/kg/server`, `@repo/wiki/mcp` and `@repo/wiki/viewer-snapshot` by package specifier, with ONE re-export line added for the one name no specifier exposed (`packages/wiki/src/mcp/server.ts`: `export { WIKI_MCP_TOOL_NAMES } from "./tool-names.js";`), and the three modules no specifier publishes (`packages/llmwiki-kg/ts/src/http-contract.ts` and both `mcp/flow-surface.ts` registers) by relative path INSIDE the joiner, which is the sanctioned `api → wiki`/`api → kg` edge its sibling suites already use; the two oversized describe bodies were split into one helper per property with the same assertions and the same aggregated failure messages; register fidelity: `finding_accept:http` and `maintenance:mcp` on the wiki register are now DECLARED ABSENT instead of demanding a `wiki` twin of the graph's write, carrying new reasons that name the owning dimension and the real transport (`FINDING_ACCEPT_IS_THE_GRAPHS`: the write is `kg_finding_acceptances` via `accept-finding.ts`, owed by the KG route on the shared listener; rewritten `MAINTENANCE_IS_THE_GRAPH_INDEXERS`: the checks are the indexer's, served by `routes/reclassify/router.ts` and `routes/synthesize/router.ts`), the KG side of both left byte-identical; observed at the end of this run — `pnpm run lint` green ("ESLint ratchet: 2053 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression", exit 0), `tsc --noEmit -p tsconfig.json` exit 0 (that config excludes `**/*.test.ts`, so the relocated suite was also typechecked on its own and clean), and the parity suite RED as designed 3 failed / 8 passed with 8 offenders: `kg:findings_list:mcp` (`list_findings`), `kg:graph_health:mcp` (`graph_health`), `kg:maintenance:mcp` (`kg_maintenance`), `wiki:findings_list:mcp` (`list_findings`), `wiki:graph_health:mcp` (`graph_health`), `kg:lint:http` (`POST /stacks/:stackId/lint`), `kg:finding_accept:http` (`POST /stacks/:stackId/findings/:findingId/accept`), `wiki:lint:http` (`POST /api/lint` answers 404) — `wiki:maintenance:mcp` left the list because it was a false demand, not because parity was fixed.
- L5 (implementation, T5, MCP side): three graph tools added and the registers corrected — `list_findings` (the lint's own finding objects from `lintKgStack` as a bare JSON array, no acceptance filter, no verdict, no axes; `[]` is a successful empty answer), `kg_maintenance` (ONE tool, required `mode` in `reclassify|prune|synthesize`, required `stackId`, forwarding to the routes' own core functions — `reclassifyStack` / `pruneClassificationFailures` / `backfillStack` — with the routes' own refusals: `NOT_CONFIGURED_DETAIL` for a deployment with no classifier, `Stack '<id>' not found` for an id nothing holds; `prune` stays the DRY RUN the route defaults to, and `synthesize` goes through `backfillStack` because that handler IS the operation and `routes/synthesize/` is outside this unit's edit surface) and `graph_health` BUILT rather than declared as a twin, on measurement: `GET /domain/kg/stacks/:stackId/graph/health` answers `measureStackHealth` = SIXTEEN axis records (A1a/A1b/A1c/A2/A3/A4-entities/A4-relationships plus the lint's nine) behind `scope.statement` and NO findings, while `lint_kg` answers the lint's NINE axes beside `findings` and `verdict` — different axis sets and different payload families, so the tool serves `measureStackHealth` verbatim and resolves the Stack first to refuse with the route's 404 sentence instead of reporting an empty healthy Stack; registry 6 → 9 names (union surface 21 → 24; `list_stacks` still yielded to the wiki, no name collides with any wiki tool), which means `test/mcp/union-inventory.ts` (16 wiki + 9 KG − 1 = 24) and `test/mcp/no-graph-inventory.test.ts`'s `GRAPH_ONLY_TOOLS` must gain the three new names and are OUTSIDE this unit's edit surface; registers: KG `findings_list`/`graph_health`/`maintenance` now cite the real transports with `reachableToday: true`, and the wiki register declares `findings_list` and `graph_health` ABSENT naming the graph dimension and its real transport (`list_findings` / `graph_health` on the shared surface, and `/api/health`'s viewer corpus counts as NOT the graph's axis report), so neither is a demand for a wiki twin; tests first and RED observed — `MCP_TOOLS advertises no list_findings` / `advertises no graph_health` and `Unknown tool: list_findings` on the JSON parse (8/8 failing), and 7/7 failing for `kg_maintenance` — then GREEN 16/16 across `packages/llmwiki-kg/ts/src/mcp/{list-findings,graph-health,kg-maintenance}.test.ts`; `packages/api/src/parity/flow-surface-parity.test.ts` 11/11 PASSED (the HTTP half of `lint`/`finding_accept` and `/api/lint` landed in the tree from the parallel unit); `pnpm run lint` "2061 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression", `tsc --noEmit -p tsconfig.json` exit 0 (that config excludes `**/*.test.ts`).
- L5 (implementation, T4): the three HTTP twins landed — `POST /stacks/:stackId/lint` and `POST /stacks/:stackId/findings/:findingId/accept` in `packages/llmwiki-kg/ts/src/routes/stacks.ts` (both registered on the existing router, behind its own `deps.apiKey`, each serving `toolPayload(...)` of the tool it twins: `lintKg` for the report, `acceptFinding` for the write, so neither re-derives a decision), and `POST /api/lint` in `packages/api/src/host/api.ts` calling `lint(root, buildIngestEnv(stackId))` — the same entry point `lint_wiki` calls — with the Stack settled by the existing `namedStackOf`/`stackRefusalFor` prologue; the accept status mapping is refusal→200 (identical body to the tool), argument error (blank `:findingId`)→422 `{detail:[{type:"string_pattern_mismatch",loc:["path","findingId"],msg,input,ctx}]}`, success→200 accepted, and a Stack no row carries→200 refusal (not 404, because the tool answers that well-formed request with a refusal and a 404 would make the transport disagree with its twin); the graph lint keeps the sibling convention for that case instead: 404 `{detail:"Stack <id> not found"}` from `stackRowExists`; RED first — `stacks-flow-http.test.ts` 8/8 and `api-lint.test.ts` 4/4 both failing on `expected 404 to be 200` (route absent), GREEN 12/12 after; PRESERVE 76/76 across `http-contract.test.ts`, the five `stacks-*.test.ts` route suites and `api-endpoints.test.ts`; parity suite 11/11 PASSED (all three declared routes now resolve); `tsc --noEmit -p tsconfig.json` exit 0; `pnpm run lint` reports the ratchet RED only on the concurrent unit's `packages/llmwiki-kg/ts/src/mcp/kg-maintenance.test.ts` (2 `max-lines-per-function`), nothing in the four files this task touched.
