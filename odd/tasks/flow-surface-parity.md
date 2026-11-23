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

## Inventory

Derived from the code, never from a remembered list. Every row is read off the two flow-surface
registers (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`, `packages/wiki/src/mcp/flow-surface.ts`),
which `packages/api/src/parity/flow-surface-parity.test.ts` holds against the real Express stack of
`createApp()` and the real tool registries IN BOTH DIRECTIONS — a declared route or tool that does not
exist fails there, and a real route or tool nobody declared fails too. Twelve operation ids per
dimension, so twenty-four rows. A `none` is never silent: each one names the declaration that owns
it (S3), and the register beside the registration carries the reason and its citation.

| flow operation | HTTP (method + path, or none) | MCP tool, or none | tier | reachable today? |
| --- | --- | --- | --- | --- |
| `kg:ingest` | `POST /stacks/:stackId/documents/:doc_id/ingest` | none — the graph registers no ingest tool (`NO_MCP_INGEST_GATE`) | ALL_TIERS | yes |
| `kg:compile` | `POST /stacks/:stackId/documents/:doc_id/compile` | none — same declaration | ALL_TIERS | yes |
| `kg:lint` | `POST /stacks/:stackId/lint` | `lint_kg` | ALL_TIERS | yes |
| `kg:findings_list` | none — MEDIUM is MCP-only (product decision) | `list_findings` | MEDIUM | yes |
| `kg:finding_accept` | `POST /stacks/:stackId/findings/:findingId/accept` | `accept_finding` | ALL_TIERS | yes |
| `kg:pending_resolution_list` | none — this dimension holds no resolution (`NO_GRAPH_RESOLUTION_STORE`) | none — same declaration | HIGH | no |
| `kg:pending_resolution_justify` | none — same declaration | none — same declaration | HIGH | no |
| `kg:pending_resolution_reject` | none — same declaration | none — same declaration | HIGH | no |
| `kg:contradiction_cases` | none — no case transport on either dimension (`NO_CONTRADICTION_CASE_TRANSPORT`) | none — same declaration | HIGH | no |
| `kg:graph_health` | `GET /domain/kg/stacks/:stackId/graph/health` | `graph_health` | ALL_TIERS | yes |
| `kg:maintenance` | `POST /stacks/:stackId/reclassify`; `POST /stacks/:stackId/classification-log/prune`; `POST /stacks/:stackId/synthesize-descriptions`; `POST /aks/v1/entities/:name/synthesize-description` | `kg_maintenance` (`mode`: `reclassify` \| `prune` \| `synthesize`; prune is the route's DRY RUN, the single-entity synthesis has no tool) | ALL_TIERS | yes |
| `kg:page_override` | none — no override store (`NO_PAGE_OVERRIDE_STORE`) | none — same declaration | HIGH | no |
| `wiki:ingest` | `POST /api/ingest` | `ingest_source` | ALL_TIERS | yes |
| `wiki:compile` | `POST /api/compile` | `compile_wiki` | ALL_TIERS | yes |
| `wiki:lint` | `POST /api/lint` | `lint_wiki` | ALL_TIERS | yes |
| `wiki:findings_list` | none — MEDIUM is MCP-only (product decision) | none — the graph's `list_findings` serves it (`FINDINGS_LIST_IS_THE_GRAPH_DIMENSIONS`) | MEDIUM | yes |
| `wiki:finding_accept` | none — the graph's write (`FINDING_ACCEPT_IS_THE_GRAPHS`) | none — the graph's `accept_finding` (`FINDINGS_ARE_THE_GRAPH_DIMENSIONS`) | ALL_TIERS | yes |
| `wiki:pending_resolution_list` | `GET /api/ingest/resolutions` | `list_pending_resolutions` | HIGH | no |
| `wiki:pending_resolution_justify` | `POST /api/ingest/resolutions/:token/justify` | `resolve_pending_resolution` | HIGH | no |
| `wiki:pending_resolution_reject` | `POST /api/ingest/resolutions/:token/reject` | `resolve_pending_resolution` | HIGH | no |
| `wiki:contradiction_cases` | none — `NO_CONTRADICTION_CASE_TRANSPORT` | none — same declaration | HIGH | no |
| `wiki:graph_health` | none — the axis report is the graph's (`GRAPH_HEALTH_IS_THE_GRAPH_DIMENSIONS`); `/api/health` is the viewer's corpus report, a different question | none — `graph_health` on the shared surface | ALL_TIERS | yes |
| `wiki:maintenance` | none — the checks are the graph indexer's (`MAINTENANCE_IS_THE_GRAPH_INDEXERS`) | none — `kg_maintenance` on the shared surface | ALL_TIERS | yes |
| `wiki:page_override` | none — `NO_PAGE_OVERRIDE_STORE` | none — same declaration | HIGH | no |

`reachable today?` is the register's own `reachableToday`: whether a user can drive the operation
today on ANY transport, with the code that serves it or the thing that is missing cited beside it in
the register. Four operations are `no` on this tree — the three resolution operations and
`contradiction_cases` — and `page_override` on top of those, for the reasons under **Blocked** below.

### Population, counted not assumed

Every figure names the TREE it was counted on, because this feature moved three of them. `base` is
`0894af2e`, `head` is the tip of `feat/flow-surface-parity`, and `<number>` is whichever tree the
clause names — a count without its tree is the defect S1 describes.

- **KG HTTP.** `base` = **30** route patterns: 29 `router.<verb>(` registrations across
  `packages/llmwiki-kg/ts/src/routes/**`, counted by grep per file (`aks.ts` 5, `backfeed/router.ts`
  5, `documents/router.ts` 4, `ingest/router.ts` 2, `pages/router.ts` 2, `stack_graph.ts` 2,
  `synthesize/router.ts` 2, `classification-log/router.ts` 1, `reclassify/router.ts` 1, `stacks.ts`
  5), plus `app.get("/health")` (`packages/llmwiki-kg/ts/src/server.ts:197`). `head` = **32** (+2):
  `POST /stacks/:stackId/lint` and `POST /stacks/:stackId/findings/:findingId/accept`, added by T4
  (`packages/llmwiki-kg/ts/src/routes/stacks.ts:823,824`). The head figure was confirmed by walking
  the real Express stack of `createApp()` (`packages/llmwiki-kg/ts/src/server.ts:306`) recursively and
  counting every `layer.route`; the base figure is the registration count, since the base tree is not
  checked out here.
- **KG MCP.** `base` = **6** tool names in `MCP_TOOLS`; `head` = **9** (+3: `list_findings`,
  `graph_health`, `kg_maintenance`, added by T5), by counting the `name:` of every registry entry
  (`packages/llmwiki-kg/ts/src/mcp/tools.ts:260,294,333,372,393,407,428,442,456`).
- **wiki HTTP.** The viewer's **12** route patterns are unchanged by this feature
  (`REGISTERED_EXACT_PATHS`, 8 entries, plus `REGISTERED_PATH_PREFIXES`, 4 entries —
  `packages/wiki/src/viewer/server.ts:318,342`). The host's mutation mount held **6** branches at
  `base` — `POST /api/ingest` (`packages/api/src/host/api.ts:880`), `POST /api/compile` (`:885`), the
  resolution surface (`packages/api/src/host/api-resolutions.ts:52` list plus `:169`'s justify/reject
  decision branch) and the ingest-job recovery branch (`packages/api/src/host/api.ts:847`, carrying
  DELETE and `POST …/retry` on one branch) — and holds **7** at `head`: T4 added `POST /api/lint`
  (`:586`, claimed through `claimLintRoute`). So `base` = 12 + 6 = **18**, `head` = 12 + 7 = **19**
  (+1). `/api/lint` IS counted in the mutation figure, and it is the only wiki route this feature adds.
- **wiki MCP.** **16** tool names at both trees, `WIKI_MCP_TOOL_NAMES`
  (`packages/wiki/src/mcp/tool-names.ts:39`) — unchanged by this feature, and held against the real
  `tools/list` by `test/mcp/advertised-tools-are-registered.test.ts`.
- **Union MCP surface.** `base` = **21** names (16 wiki + 6 KG − 1 shared); `head` = **24** (+3, the T5
  tools). The subtraction is one because `list_stacks` is registered by both and one implementation
  answers, so the union is 24 and not 25 (`test/mcp/union-inventory.ts:28`).
- **One `host` listener serves all of it plus `/mcp`.** `head` = 32 + 19 = **51** route patterns
  (`base` = 30 + 18 = 48), plus the MCP endpoint (`packages/api/src/host/server.ts`,
  `packages/api/src/host/mcp-http.ts`). The 51 is this sum of the two figures above, not a second
  measurement.

Read with its tree, each figure is arithmetic anyone can redo: this feature added TWO KG routes, ONE
wiki route and THREE KG tools, and no count here moved for any other reason.

### Corrections to the brief

Measured on this tree; each was a premise the brief stated as fact and the code contradicts.

- **`packages/wiki/src/routes/**` does not exist.** `packages/wiki/src` has no `routes` directory
  (`ls` → `No such file or directory`). Wiki HTTP is the viewer's dispatcher
  (`packages/wiki/src/viewer/server.ts`) plus the host's mutation mount
  (`packages/api/src/host/api.ts`), which is why an edit surface naming that path had nothing to
  grant.
- **`WIKI_*_RULE` exports do not exist.** `grep -rn 'WIKI_[A-Z_]*RULE' --include=*.ts packages/`
  returns nothing. The wiki linter registers **17** rules (`{ rule: check… }` entries,
  `packages/wiki/src/linter/index.ts:99-130`) that emit **26** distinct kebab-case rule ids
  (`packages/wiki/src/linter/remediation.ts`) — one check can emit several ids, so neither number
  substitutes for the other and neither is a constant to trust.
- **`page_override` is unimplemented on every transport.** `grep -rn 'page-overrides\|pageOverrides' --include=*.ts packages/`
  (excluding tests) returns nothing, and no `PUT` or `PATCH` route exists anywhere to write one; the
  store is undelivered (`odd/tasks/page-override-layer.md`).
- **KG acceptance was MCP-only at base `0894af2e`.**
  `git grep -n 'recordAcceptance' 0894af2e -- packages/llmwiki-kg/ts/src/routes packages/api/src`
  returns nothing: the only production caller was the tool
  (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:530`). The HTTP twin is what T4 added
  (`packages/llmwiki-kg/ts/src/routes/stacks.ts:824`), so "acceptance already had an HTTP face" was
  never true before this feature.

### Blocked, out of this Lead's edit surfaces

Declared, not dropped: each of these is a required unit for another assignment, and the plan's list
under `## Tasks` records the same three beside the task plan.

- **`classifyThreats` is never supplied in production.** `packages/wiki/src/dimensions/coordinator.ts:777`
  is `options.classifyThreats?.(input) ?? []` and no production caller sets it, so the wiki threat
  gate's verdict is `proceed` regardless of any rule. Combined with **zero production `HIGH`
  emitters** (pinned by `packages/api/src/lint-threat-axis.test.ts:222-250`, and the graph capped at
  `MEDIUM` by `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:95`), the HIGH flow is inert for TWO
  independent reasons: a classifier that would produce the findings, and a rule that would raise the
  threat. Making it reachable needs `packages/wiki/src/dimensions/coordinator.ts` and
  `packages/wiki/src/services/ingest/service.ts`, neither of which is in the allowed edit surfaces
  (S8).
- **`page_override`.** No store and no transport (see **Corrections to the brief**); declared under
  S3.
- **`contradiction_cases`.** No route and no tool on either dimension: the logic lives in
  `packages/wiki/src/linter/contradiction-key.ts` and `packages/wiki/src/linter/rules.ts:318`, the
  rows in `packages/llmwiki-kg/ts/src/core/registry/case-rows.ts`; declared under S3.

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

## Procedure

Verified by running it on `de8accb6`, not derived from the code's shape. Every status, body and
tool count below was observed. Where a step could not be exercised, the section at the end says which
credential is missing instead of what the response would be.

One listener serves everything: the viewer, the graph app under `/domain/kg`, the mutation routes and
MCP at `/mcp`. `node dist/api.js serve` is the same union over stdio.

### 1. Build

```bash
PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm run build
ls -la dist/api.js
```

Observed: `ESM dist/api.js 1.55 MB` and `-rwxr-xr-x … dist/api.js`.

### 2. Database

`docker compose up -d db` **fails as written**: compose interpolates the unused `llmwiki` service,
whose `environment` requires `AKS_STACK_ID`, `PROVIDER_API_KEY` and `OPENAI_BASE_URL` — observed
`error while interpolating services.llmwiki.environment.AKS_STACK_ID`. Supply throwaway placeholders:

```bash
AKS_STACK_ID=placeholder PROVIDER_API_KEY=placeholder OPENAI_BASE_URL=placeholder \
  docker compose up -d db          # pgvector/pgvector:pg16, published on 127.0.0.1:5435
export DATABASE_URL=postgresql://llmwiki:llmwiki@127.0.0.1:5435/llmwiki
# psql is not on every host; the runner takes a wrapper instead:
export PSQL="docker exec -i feat-flow-surface-parity-db-1 psql -U llmwiki -d llmwiki"
./scripts/apply-schemas.sh            # 15 files, ends with `done.`
./scripts/apply-schemas.sh --check
```

`--check` on this fresh database, exit 0: `policies: 36` / `schema parity: 365 declared columns all
present.` / `schema parity: ok` / `ok: every tenant table enforces row-level security.`

### 3. Start the server

```bash
export DATABASE_URL=postgresql://llmwiki:llmwiki@127.0.0.1:5435/llmwiki LLMWIKI_DIMENSIONS=wiki,kg
node dist/api.js host --port 4173
```

Observed stdout, one line: `Host ready at http://127.0.0.1:4173`. Run it with the working directory set
to the project you want linted; `GET /health` answers
`{"status":"ok","service":"aks-reference-server","version":"0.2.0"}`.

### 4. Create the Stack

The boot resolves NO Stack, so every call below names one.

```bash
SID=$(curl -s -X POST http://127.0.0.1:4173/stacks -H 'Content-Type: application/json' \
  -d '{"name":"Flow Parity","domain":"flow-parity"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
```

Success: 201 and the row, `"active":true`. Refusal: `domain` must match `^[a-z0-9-]+$` — otherwise 422
with a `detail` array naming `["body","domain"]`.

### 5. MCP transport (used by every MCP call below)

StreamableHTTP, stateless — no session id, and the reply arrives as one SSE `data:` line:

```bash
mcp() { curl -s -X POST http://127.0.0.1:4173/mcp -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -d "$1" | sed -n 's/^data: //p'; }
mcp '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -c 400
```

Success: 24 tool names — `ingest_source compile_wiki query_wiki search_pages read_page lint_wiki
wiki_status get_context_pack run_eval ingest_job_status ingest_jobs_list ingest_job_delete list_stacks
list_pending_resolutions resolve_pending_resolution export_okf query_stack traverse_stack
get_entities lint_kg accept_finding list_findings graph_health kg_maintenance`.

### 6. ingest

```bash
# HTTP
curl -s -X POST http://127.0.0.1:4173/api/ingest -H 'Content-Type: application/json' \
  -d "{\"source\":\"sources/payments.md\",\"stackId\":\"$SID\"}"
# MCP
mcp '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ingest_source","arguments":{"source":"/abs/path/payments.md","stackId":"'$SID'"}}}'
```

Success, `LLMWIKI_DIMENSIONS=wiki` + `LLMWIKI_PROVIDER=offline`: 200
`{"filename":"payments-800bc42a.md","charCount":142,"truncated":false,"sourceType":"file","writeStatus":"created","compiled":{…},"compileBusy":false}`;
MCP `isError` unset with the same fields minus `compiled`.
Refusal, no Stack named: 409 `{"error":{"code":"stack_unnamed","message":"This request named no Stack, and a database is configured: name one with ?stackId=."}}`.
Empty body: 400 `invalid_request`. **Both dimensions + no embedding credential: 500** with
`LLMWIKI_EMBEDDING_PROVIDER="anthropic" has no kg-dimension equivalent. …`, MCP `isError: true` and the
same sentence.

### 7. lint wiki

```bash
curl -s -X POST "http://127.0.0.1:4173/api/lint?stackId=$SID"
mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"lint_wiki","arguments":{"stackId":"'$SID'"}}}'
```

Success: 200 `{errors,warnings,info,results[],health{scope,axes[],attribution}}` — after one offline
ingest it reported `1 warning, 1 info, 2 results` including
`{"rule":"missing-summary","severity":"warning"}` and `{"rule":"orphan-concept","severity":"info"}`.
MCP returns the same document as text with `isError` unset. Empty wiki: all counts 0 and every axis
`no-verificado` — a valid answer, and no proof that linting works.
Refusal, no Stack: 409 `stack_unnamed`.

### 8. lint kg

```bash
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/lint"
mcp '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"lint_kg","arguments":{"stackId":"'$SID'"}}}'
```

Success: 200 `{"findings":[],"verdict":{"decision":"proceed","causes":[]},"axes":[…9 axes…]}`.
Refusal, unknown Stack: 404 `{"detail":"Stack '<id>' not found"}`. On this head's `de8accb6` the
transports DISAGREED on the case: the same unknown id over MCP answered the empty report above with
`isError` unset, so a Stack nothing holds read as a clean one. `3a7cd87f` fixed the tool side
(`isError: true` with `Stack '<id>' not found`) and this feature's follow-up unit (`L8`) moved this
route's 404 onto the same sentence, quotes included — the two transports now refuse an unknown Stack
in ONE wording (see defect 1 at the end).

### 9. findings listing

```bash
mcp '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"list_findings","arguments":{"stackId":"'$SID'"}}}'
```

Success: `[]` — a bare array, `isError` unset. There is no HTTP twin; `findings_list:http` is a
DECLARED tier exclusion in both registers, so the absence is a decision and not a gap.

### 10. accept a finding

```bash
# refusal: well-formed request, nothing holds the id
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/findings/kgf:00000000-0000-0000-0000-000000000000/accept"
# argument error: a blank id
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/findings/%20/accept"
mcp '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"accept_finding","arguments":{"stackId":"'$SID'","findingId":"kgf:00000000-0000-0000-0000-000000000000"}}}'
```

Refusal: **200** `{"outcome":"refused","findingId":"kgf:00000000-0000-0000-0000-000000000000","rule":null,"reason":"malformed_finding_id:kgf:00000000-0000-0000-0000-000000000000","findingCount":0,"acceptedCount":0,"message":"kgf:00000000-0000-0000-0000-000000000000 is not a finding id: a lint_kg finding carries a \"kgf:\" id and sixteen lowercase hex characters, so nothing was recorded"}`
— identical over MCP with `isError` **unset** (S4). Argument error: 422
`{"detail":[{"type":"string_pattern_mismatch","loc":["path","findingId"],"msg":"String should match pattern '\\S'","input":" ","ctx":{"pattern":"\\S"}}]}`.
An unknown Stack also answers **200** with the refusal body, because the tool does.

### 11. pending resolutions

```bash
curl -s "http://127.0.0.1:4173/api/ingest/resolutions?stackId=$SID"
mcp '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"list_pending_resolutions","arguments":{"stackId":"'$SID'"}}}'
```

Success: 200 `{"pending":[]}` over both transports. Refusal, no `?stackId=`: 400
`{"error":{"code":"invalid_request","message":"a resolution listing requires ?stackId=<stack>"}}`.

### 12. graph health

```bash
curl -s "http://127.0.0.1:4173/domain/kg/stacks/$SID/graph/health"
mcp '{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"graph_health","arguments":{"stackId":"'$SID'"}}}'
```

Success: 200 `{"scope":{"statement":"…"},"axes":[…16 axes…]}` — A1a/A1b/A1c/A2/A3/A4-entities/A4-relationships
plus the lint's nine, and no `findings`. Refusal, unknown Stack: 404
`{"detail":"Stack '<id>' not found"}` (both flow routes quote the id; the Stack lifecycle routes in
the same router still do not).

### 13. maintenance (`kg_maintenance` has one tool for three routes)

```bash
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/reclassify"                             # reclassify
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/classification-log/prune"               # prune, dry run
curl -s -X POST "http://127.0.0.1:4173/stacks/$SID/synthesize-descriptions" -H 'Content-Type: application/json' -d '{}'
mcp '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"kg_maintenance","arguments":{"stackId":"'$SID'","mode":"reclassify"}}}'
```

Success: prune 200 `{"dryRun":true,"retentionDays":30,"cutoff":"…","matchedCount":0,"deletedCount":0}`;
synthesize 200 `{"stack_id":"…","entities_considered":0,"entities_synthesized":0,"entities_skipped":0}`.
Refusal, reclassify with no classifier: **503** `{"detail":"reclassification requires a configured
classifier: set TYPESAFE_API_KEY. Refusing to report a reclassification that decided nothing (S43)."}`,
MCP `isError: true` with that sentence. A bad mode over MCP is
`MCP error -32602: … expected one of "reclassify"|"prune"|"synthesize" at mode`. `synthesize-descriptions`
with no body is 422 `{"detail":[{"type":"missing","loc":["body"],…}]}`.

### 14. the same union over stdio

```bash
export DATABASE_URL=… LLMWIKI_DIMENSIONS=wiki,kg
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node dist/api.js serve
```

Success: one JSON line per request with the SAME 24 tools, and stderr
`[kg] serving the graph tools from http://127.0.0.1:<ephemeral>` (stdout is the protocol channel).
Observed: the process exits ~3s after stdin EOF when only `initialize`/`tools/list`/a wiki tool were
called, but **stays alive after a graph tool call** (`list_findings`, `graph_health`, `kg_maintenance`)
and has to be killed — reported as a finding, not fixed here.

### What a fresh database proves, and what it cannot

Proven: every route and every tool answers, with the right status, refusal shape and `isError`
convention (steps 4-14), and on the wiki dimension ingest really writes a source and a page and the
linter really reports findings on it (step 7).

Not proven by an empty database: `[]` from `list_findings`, `{"pending":[]}` from the resolutions
listing, `findings: []` with `verdict: proceed` from `lint_kg`, and `matchedCount: 0` /
`entities_considered: 0` from maintenance only prove that the read executes. They do NOT prove the
flow PRODUCES findings, resolutions or entities — that needs a populated graph, which needs a real
embedding provider (see below).

### Observed defects (two FIXED, one OPEN)

1. **FIXED in `3a7cd87f` — `lint_kg` and `list_findings` refuse an unknown Stack instead of reporting
   it clean.** Observed before the fix: HTTP answered 404 `{"detail":"Stack <id> not found"}` while
   the tool answered `{"findings":[],"verdict":{"decision":"proceed"}, "axes":[…]}` with `isError`
   unset, so a Stack nothing holds read as a healthy one. The fix resolves the Stack first and
   answers `isError: true` with `Stack '<id>' not found`
   (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts`, `packages/llmwiki-kg/ts/src/mcp/list-findings.ts`),
   pinned by the new cases in `packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts` and
   `packages/llmwiki-kg/ts/src/mcp/list-findings.test.ts`. Every sibling already agreed with its twin
   in the pre-fix run — `graph_health`, `kg_maintenance` synthesize, reclassify (the classifier
   refusal wins on both) and `accept_finding`. The wording followed in the same feature: `/stacks/:stackId/lint`
   answered the id unquoted at `3a7cd87f` and now answers `Stack '<id>' not found`, quotes included
   (`L8`), so route and tool refuse one condition in one sentence — pinned exactly, not by shape, at
   `packages/llmwiki-kg/ts/src/routes/stacks-flow-http.test.ts:204`.
2. **FIXED in `3a7cd87f` — `node dist/api.js serve` exits after stdin EOF, graph tool call or not.**
   Observed before the fix: with only `initialize` / `tools/list` / `lint_wiki` in the stream the
   process exited after ~3 s, but after `list_findings`, `graph_health` or `kg_maintenance` it stayed
   alive past 20 s, was killed, and a 25 s run ended with **rc=124**. The cause was the union teardown
   never closing the graph package's process-wide postgres-js pool, so one pooled socket kept the
   event loop alive. `packages/api/src/host/mcp-union.ts` now drains the requests the session already
   accepted and then calls `closeDatabase()` (`@repo/kg/db`); observed exit ~2 s after stdin EOF,
   pinned by `test/mcp/stdio-database-handle-lifecycle.test.ts`.
3. **OPEN — 12 red citation tests in `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts`.**
   Observed on this tree: `vitest run packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` →
   `Tests 12 failed | 18 passed (30)`. The page under guard is `docs/kg-mcp.md`; its cited ranges land
   in `packages/llmwiki-kg/ts/src/mcp/dispatch.ts`, `tools.ts` and `handlers.ts` — the three modules
   the added tools shifted — and the tokens they claim there are gone (`dispatch.ts:50-53` no longer
   carries `return lintKg(args, dependencies);`, `handlers.ts:302-306` no longer carries
   `interface ResolvedDependencies {`). The fix is to re-read the page and move whichever of the row
   and the number is wrong — and `docs/kg-mcp.md` is OUTSIDE the Lead's edit surfaces (S8), so this
   stays OPEN pending an owner decision. Not fixed here.

### What is not exercisable by hand, and why

- **kg ingest, pages from a real compile, and any kg finding** — needs `EMBEDDING_PROVIDER` =
  `openai`|`gateway` with `OPENAI_API_KEY`/`OPENAI_EMBEDDINGS_API_KEY` (or `GATEWAY_URL` + its key) for
  the KG side, and a chat credential (`PROVIDER_API_KEY`/`ANTHROPIC_API_KEY`) for concept extraction.
  Without them `/api/ingest` is the 500 above; with `LLMWIKI_PROVIDER=offline` ingest succeeds but the
  compile reports `"No concepts extracted from sources/<file>"`, and no `kgf:` id exists, so the
  accept SUCCESS path cannot be reached — only its refusal (200) and argument-error (422) paths.
- **`kg_maintenance` reclassify** — needs `TYPESAFE_API_KEY`; 503 / `isError: true` without it.
- **HIGH resolution hold flow** — cannot be created at all: `packages/wiki/src/dimensions/coordinator.ts:777`
  is `options.classifyThreats?.(input) ?? []` and no production caller supplies it, and there is no
  production `HIGH` emitter. A human driving `list_pending_resolutions` sees `{"pending":[]}` forever,
  however many sources are ingested; `/api/ingest/resolutions/:token/justify` is unreachable because no
  token is ever issued.
- **page overrides** — no route and no tool on either transport. A human sees 404:
  `POST /api/page-overrides` → `{"error":{"code":"not_found","message":"POST /api/page-overrides"}}`.
  Declared under S3; the store itself is undelivered (`odd/tasks/page-override-layer.md`).
- **contradiction cases** — no route and no tool; `GET /stacks/:id/contradictions` → 404
  `{"detail":"Not Found"}` from the graph app. Declared under S3.

## Log

- L1 (human, verbatim): "necesito que ya esté listo para poder probarlo, además de interfaz para api y mcp, además el linter también vía api, ya que la vía de ingest es api y también vía mcp y lo que le sigue será por la misma vía, o sea todo el flujo, el usuario podrá hacerlo vía api y también podrá hacerlo vía mcp"
- L2 (implementation, T1): registered the 6 measured absences — public.kg_evidence, public.kg_classification_log, public.kg_finding_acceptances, wiki.activity_log, wiki.derived_artifact, wiki.ingest_job — in REQUIRED_TENANT_TABLES; new test/schema/tenant-registration-coverage.test.ts was RED first with exactly those 6 ("expected [ Array(6) ] to deeply equal []"), GREEN 2/2 after the registration, and its second case (no entry that no registered file creates) observed 0 phantoms from the start; `--check` now also runs the new additive function `check_unregistered_tenant_tables`, a catalog query (information_schema.columns 'stack_id' + pg_class.relrowsecurity over public/wiki) that names each unregistered tenant table and exits 1, so the list can no longer miss a table silently; `bash -n` clean, `pnpm run lint` no regression, and test/schema-parity-check.test.ts still green so the success message is unchanged; shellcheck is not installed on this host; DB-backed proof is PARTIAL — --check against the running dev container llmwiki-kg-db-1 (via the documented PSQL wrapper, not DATABASE_URL) stops earlier on pre-existing column drift (142 missing columns in 17 tables, 11 missing tables), and the new function probed read-only against that database reported 7 legacy unregistered tenant tables (public.ingest_outbox, wiki.artifact, wiki.artifact_manifest, wiki.artifact_member, wiki.profile, wiki.relation_edges, wiki.template_lock) and exited 1.
- L3 (implementation, T1b): `check_unregistered_tenant_tables` now selects EVERY `public`/`wiki` table with a `stack_id` column regardless of `relrowsecurity` and reports that state in the message, closing the one case that failed both halves at once — a tenant table with NO RLS, absent from `REQUIRED_TENANT_TABLES` (so `check_tenant_isolation` never asks) and filtered out of the catalog query (so the new check never saw it): RED `expected +0 to be 1` on the no-RLS case of the new suite, GREEN after the broadened query; added `LEGACY_TENANT_TABLES_EXEMPT` beside `REQUIRED_TENANT_TABLES`, entries `"<schema.table>|<reason>"`, empty by default, its header stating that an entry is a REVIEWED DECISION and not a fix, with `exempt tenant table (declared): <name>` printed per exemption actually encountered and `stale exemption, no such table: <name>` reported for an entry that matches nothing (reported on stderr, exit code unaffected — a stale entry hides no live table, and failing on bookkeeping is a block an operator can only clear by editing the script); RED `scripts/apply-schemas.sh declares no LEGACY_TENANT_TABLES_EXEMPT=( array` for both exemption cases; the FAILURE path now prints `declared tenant-table exemptions in force:` (or `... in force: none`) with `  <name>  -> <reason>` per entry and then a `remedy:` line naming the two honest options and "Do not disable this check.", because a control with no non-destructive path is not obeyed but bypassed — RED observed by disabling that block (both offender cases fail on the missing block), GREEN after restoring it; the SUCCESS path is unchanged, one `policies: N` line plus `ok: every tenant table enforces row-level security.` and nothing about exemptions unless one was encountered; `return "$missing"` (offender COUNT as exit status, so 256 offenders exited 0) is now 0/1, and the identical pre-existing pattern in `check_tenant_isolation` at `:267` is deliberately left untouched as out of scope; new `test/schema/unregistered-tenant-table-check.test.ts` pins all six cases against per-run databases (the exemption cases run a scratch copy of the runner in `$TMPDIR` whose only difference is that array, with `scripts/schema-parity-check.ts` symlinked in so the column half still runs for real); 4 files / 26 tests green including `test/schema-parity-check.test.ts`, `bash -n` clean, `pnpm run lint` reports 7 ratchet findings ALL in the concurrently edited `test/parity/flow-surface-parity.test.ts` and none in the touched files; fresh-database offender count under the broadened query is 0.
- L3 (implementation, T3): flow registers added beside the registrations for both dimensions (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`, `packages/wiki/src/mcp/flow-surface.ts`) carrying `tier` (product `Threat` + `ALL_TIERS`), `reachableToday` and cited evidence; `test/parity/flow-surface-parity.test.ts` is RED as designed — REAL gaps: `lint:http` (no `/api/lint`, no graph lint route), `finding_accept:http` (no route reaches `recordAcceptance` on either dimension), `findings_list:mcp` (`list_findings`), `graph_health:mcp` (`graph_health`), `maintenance:mcp` (`kg_maintenance`); DECLARED tier exclusions (not gaps, product decision verbatim): `findings_list:http` on both dimensions; S3 not-implemented exclusions: `contradiction_cases`, `page_override`.
- L4 (implementation, T3b): T3 corrected — the parity suite moved to `packages/api/src/parity/flow-surface-parity.test.ts` and the `test/parity/` copy is gone, because a `test/` file is a wiki-side path reaching into KG and into api, the edges `eslint.config.mjs` forbids (reported at `:55,:56,:58,:59,:60`); it now takes `@repo/kg/mcp`, `@repo/kg/server`, `@repo/wiki/mcp` and `@repo/wiki/viewer-snapshot` by package specifier, with ONE re-export line added for the one name no specifier exposed (`packages/wiki/src/mcp/server.ts`: `export { WIKI_MCP_TOOL_NAMES } from "./tool-names.js";`), and the three modules no specifier publishes (`packages/llmwiki-kg/ts/src/http-contract.ts` and both `mcp/flow-surface.ts` registers) by relative path INSIDE the joiner, which is the sanctioned `api → wiki`/`api → kg` edge its sibling suites already use; the two oversized describe bodies were split into one helper per property with the same assertions and the same aggregated failure messages; register fidelity: `finding_accept:http` and `maintenance:mcp` on the wiki register are now DECLARED ABSENT instead of demanding a `wiki` twin of the graph's write, carrying new reasons that name the owning dimension and the real transport (`FINDING_ACCEPT_IS_THE_GRAPHS`: the write is `kg_finding_acceptances` via `accept-finding.ts`, owed by the KG route on the shared listener; rewritten `MAINTENANCE_IS_THE_GRAPH_INDEXERS`: the checks are the indexer's, served by `routes/reclassify/router.ts` and `routes/synthesize/router.ts`), the KG side of both left byte-identical; observed at the end of this run — `pnpm run lint` green ("ESLint ratchet: 2053 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression", exit 0), `tsc --noEmit -p tsconfig.json` exit 0 (that config excludes `**/*.test.ts`, so the relocated suite was also typechecked on its own and clean), and the parity suite RED as designed 3 failed / 8 passed with 8 offenders: `kg:findings_list:mcp` (`list_findings`), `kg:graph_health:mcp` (`graph_health`), `kg:maintenance:mcp` (`kg_maintenance`), `wiki:findings_list:mcp` (`list_findings`), `wiki:graph_health:mcp` (`graph_health`), `kg:lint:http` (`POST /stacks/:stackId/lint`), `kg:finding_accept:http` (`POST /stacks/:stackId/findings/:findingId/accept`), `wiki:lint:http` (`POST /api/lint` answers 404) — `wiki:maintenance:mcp` left the list because it was a false demand, not because parity was fixed.
- L5 (implementation, T5, MCP side): three graph tools added and the registers corrected — `list_findings` (the lint's own finding objects from `lintKgStack` as a bare JSON array, no acceptance filter, no verdict, no axes; `[]` is a successful empty answer), `kg_maintenance` (ONE tool, required `mode` in `reclassify|prune|synthesize`, required `stackId`, forwarding to the routes' own core functions — `reclassifyStack` / `pruneClassificationFailures` / `backfillStack` — with the routes' own refusals: `NOT_CONFIGURED_DETAIL` for a deployment with no classifier, `Stack '<id>' not found` for an id nothing holds; `prune` stays the DRY RUN the route defaults to, and `synthesize` goes through `backfillStack` because that handler IS the operation and `routes/synthesize/` is outside this unit's edit surface) and `graph_health` BUILT rather than declared as a twin, on measurement: `GET /domain/kg/stacks/:stackId/graph/health` answers `measureStackHealth` = SIXTEEN axis records (A1a/A1b/A1c/A2/A3/A4-entities/A4-relationships plus the lint's nine) behind `scope.statement` and NO findings, while `lint_kg` answers the lint's NINE axes beside `findings` and `verdict` — different axis sets and different payload families, so the tool serves `measureStackHealth` verbatim and resolves the Stack first to refuse with the route's 404 sentence instead of reporting an empty healthy Stack; registry 6 → 9 names (union surface 21 → 24; `list_stacks` still yielded to the wiki, no name collides with any wiki tool), which means `test/mcp/union-inventory.ts` (16 wiki + 9 KG − 1 = 24) and `test/mcp/no-graph-inventory.test.ts`'s `GRAPH_ONLY_TOOLS` must gain the three new names and are OUTSIDE this unit's edit surface; registers: KG `findings_list`/`graph_health`/`maintenance` now cite the real transports with `reachableToday: true`, and the wiki register declares `findings_list` and `graph_health` ABSENT naming the graph dimension and its real transport (`list_findings` / `graph_health` on the shared surface, and `/api/health`'s viewer corpus counts as NOT the graph's axis report), so neither is a demand for a wiki twin; tests first and RED observed — `MCP_TOOLS advertises no list_findings` / `advertises no graph_health` and `Unknown tool: list_findings` on the JSON parse (8/8 failing), and 7/7 failing for `kg_maintenance` — then GREEN 16/16 across `packages/llmwiki-kg/ts/src/mcp/{list-findings,graph-health,kg-maintenance}.test.ts`; `packages/api/src/parity/flow-surface-parity.test.ts` 11/11 PASSED (the HTTP half of `lint`/`finding_accept` and `/api/lint` landed in the tree from the parallel unit); `pnpm run lint` "2061 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression", `tsc --noEmit -p tsconfig.json` exit 0 (that config excludes `**/*.test.ts`).
- L5 (implementation, T4): the three HTTP twins landed — `POST /stacks/:stackId/lint` and `POST /stacks/:stackId/findings/:findingId/accept` in `packages/llmwiki-kg/ts/src/routes/stacks.ts` (both registered on the existing router, behind its own `deps.apiKey`, each serving `toolPayload(...)` of the tool it twins: `lintKg` for the report, `acceptFinding` for the write, so neither re-derives a decision), and `POST /api/lint` in `packages/api/src/host/api.ts` calling `lint(root, buildIngestEnv(stackId))` — the same entry point `lint_wiki` calls — with the Stack settled by the existing `namedStackOf`/`stackRefusalFor` prologue; the accept status mapping is refusal→200 (identical body to the tool), argument error (blank `:findingId`)→422 `{detail:[{type:"string_pattern_mismatch",loc:["path","findingId"],msg,input,ctx}]}`, success→200 accepted, and a Stack no row carries→200 refusal (not 404, because the tool answers that well-formed request with a refusal and a 404 would make the transport disagree with its twin); the graph lint keeps the sibling convention for that case instead: 404 `{detail:"Stack <id> not found"}` from `stackRowExists`; RED first — `stacks-flow-http.test.ts` 8/8 and `api-lint.test.ts` 4/4 both failing on `expected 404 to be 200` (route absent), GREEN 12/12 after; PRESERVE 76/76 across `http-contract.test.ts`, the five `stacks-*.test.ts` route suites and `api-endpoints.test.ts`; parity suite 11/11 PASSED (all three declared routes now resolve); `tsc --noEmit -p tsconfig.json` exit 0; `pnpm run lint` reports the ratchet RED only on the concurrent unit's `packages/llmwiki-kg/ts/src/mcp/kg-maintenance.test.ts` (2 `max-lines-per-function`), nothing in the four files this task touched.
- L6 (product decision, Manager relay of the human, verbatim): "el flujo solo debe ser para cuando es high tier, para medium tier es por mcp" — read out: HIGH is the blocking/resolution flow on BOTH transports; MEDIUM is reported over MCP only, is never blocking, and owns no HTTP resolution route. Recorded reading: this sentence describes the blocking GATE and not a filter on acceptance — `accept_finding` applies no threat test (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582`) and is deliberately not tier-gated, which is why `finding_accept` is `ALL_TIERS` and owes both transports on both registers.
- L7 (documentation, T13): corrected the population provenance in `## Inventory` — the `T2` figure of 30 KG HTTP routes was CORRECT on the base tree `0894af2e` (29 `router.<verb>(` registrations — aks 5, backfeed 5, documents 4, ingest 2, pages 2, stack_graph 2, synthesize 2, classification-log 1, reclassify 1, stacks 5 — plus `app.get("/health")` at `packages/llmwiki-kg/ts/src/server.ts:197`), and the two extra routes at head are this feature's own T4 additions (`POST /stacks/:stackId/lint` and `POST /stacks/:stackId/findings/:findingId/accept`, `packages/llmwiki-kg/ts/src/routes/stacks.ts:823,824`), so reading 30 as a miscount was wrong and that accusation is deleted; every figure in the section now states its tree and delta — KG HTTP 30 → 32, KG MCP 6 → 9, wiki HTTP 18 → 19 (T4's `/api/lint` IS counted in the mutation figure: 6 → 7 branches beside the viewer's unchanged 12), wiki MCP 16 → 16, union surface 21 → 24, host total 48 → 51 — and the 51 is the sum of the two HTTP counts, not a second measurement.
- L8 (implementation, T13): unified the refusal sentence — `packages/llmwiki-kg/ts/src/routes/stacks.ts:509` answered 404 `Stack <id> not found` (unquoted) while its MCP twin `lint_kg` answers `Stack '<id>' not found`, so one condition carried two spellings; the route now answers the quoted sentence and the assertion that pins it moved WITH the string in one unit (`packages/llmwiki-kg/ts/src/routes/stacks-flow-http.test.ts:204` and its comment at `:201`, pinned exactly and never relaxed to a shape that would pass both ways), recorded in `16a1123f`; observed: 8 suites / 41 tests green (stacks-flow-http 8, stacks-errors 3, stacks-read 2, stacks-create 4, stacks-update 5, stacks-delete 4, flow-surface-parity 12, flow-surface-http-direction 3) and `pnpm run lint` "2064 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression"; the unquoted sentence still stands in the sibling places that are NOT this route's — `packages/llmwiki-kg/ts/src/routes/stacks.ts:560,706,777`, `packages/llmwiki-kg/ts/src/routes/reclassify/router.ts:143`, `packages/llmwiki-kg/ts/src/routes/documents/list.ts:33`, `packages/llmwiki-kg/ts/src/routes/documents/upload.ts:109` — each pinned by its own test (stacks-read:96,104; stacks-delete:118; stacks-update:132; documents-read:60,67; documents-limits:70,80) and left alone as outside this unit.
- L9 (implementation, T18): `prune` now requires explicit confirmation on BOTH transports, and the HTTP half already did — measured before editing, not assumed: `packages/llmwiki-kg/ts/src/routes/classification-log/router.ts:114` builds `PruneQuery` with `confirm: z.enum(["true","false"]).optional()` (`:121`, an explicit pair because a coerced boolean reads `"false"` as true), `:167` forwards `confirm: query.data.confirm === "true"`, and the storage function's own rule is `request.confirm !== true` → dry run (`packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts:272`), so the route defaults to the dry run, honours `?confirm=true`, and NOTHING under `routes/` changed and its wire default is untouched; the defect was MCP-only — `kg_maintenance` never sent `confirm`, so one operation name meant "report" over MCP and "report or delete" over HTTP; the tool gained an optional `confirm` boolean (`packages/llmwiki-kg/ts/src/mcp/tools.ts:475-484`, `default: false`, absent from `required`), forwarded rather than decided (`kg-maintenance.ts` `pruneMode` passes `confirm` to `pruneClassificationFailures`), read by `prune` alone: `reclassify` and `synthesize` IGNORE it because their HTTP routes read no such flag and a refusal would be a divergence invented on one transport, said so in the tool description, the `mode` description and the `confirm` description, and pinned by a test; a present-but-non-boolean `confirm` is refused by name with `Error: 'confirm' must be a boolean.`, the `accepted_only` precedent (`handlers.ts:70`), checked after the Stack and the mode; tests first with RED observed — `Tests 3 failed | 10 passed (13)` (advertised `confirm` absent; `confirm: true` still `dryRun: true`; non-boolean not refused), the preserve case (no `confirm` → `dryRun: true`, both rows still stored) passing BEFORE and AFTER as it must — then GREEN `13 passed (13)`; store-level assertions, not flags: the confirmed case proves the two matched rows are gone and the recent one survives; doc rewritten from "**`prune` deletes nothing, and `mode` is required.**" (it ran the route's dry run and no argument carried the decision) to "**`prune` is a dry run unless the call confirms it, and `mode` is required.**" plus the same correction in the `accepted_only` table row and in the boot-gate paragraph ("while `prune` only reads" → "only reads unless the call confirms the deletion it reported"); every displaced citation re-pointed in the page AND its CLAIMS row in this commit, each number read off `grep -n`: `tools.ts` 455-477→455-486, 458-476→458-484, 258-478→258-488 (the description rewording kept its own line count, so nothing before the `kg_maintenance` entry moved); `kg-maintenance.ts` 69→86, 78→130, 117-159→169-211, 206-208→258-260, 281-288→340-347; observed 6 suites / 81 tests green and 43 files / 269 tests green, `tsc -p packages/llmwiki-kg/ts/tsconfig.build.json` exit 0, `scripts/fallow-ci.sh` verdict pass, `pnpm run lint` no regression (2064 files scanned, 556 baseline violations), `tsc --noEmit -p tsconfig.json` exit 0; OPEN and OUTSIDE this unit's edit surface: `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:430,446` still declares mode=prune "runs the route's default DRY RUN and never sends `confirm=true`" and "prune (dry run only: the tool never sends confirm)" — both now false and owed by whoever owns that register.
- L10 (implementation, T19): closed the false register statement L9 left open — `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts` declared at `:430` that mode=prune "runs the route's default DRY RUN and never sends `confirm=true`" and at `:446` that maintenance's MCP side is "prune (dry run only: the tool never sends confirm)"; both stopped being true in `e1838820`, and a false declaration is worse than an absent one, so the `evidence` string now reads "prune is a dry run unless the call confirms, forwarding `confirm` to the same pruneClassificationFailures (packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts) the prune route calls, so the deletion is reachable on both transports" and the declaration comment states PARITY instead of the old asymmetry, naming the confirm flag as what made the two sides equal (a tool that could never send it made one operation name mean "report" over MCP and "report or delete" over HTTP) while keeping the one exclusion that still exists — `mode=synthesize` reaches the STACK backfill, never `POST /aks/v1/entities/:name/synthesize-description`; NO `kind`, `route`, `tool` or `tier` value changed (four routes, one tool, `ALL_TIERS`, both sides `present` before and after), a documentation-only change with no runnable RED, verified structurally: `packages/api/src/parity/` + `kg-maintenance.test.ts` + `kg-mcp-citations.test.ts` 4 files / 77 tests passed.
- L11 (documentation, T20): re-grounded the graph register on the ENFORCED ingest verdict after the rebase onto `d49e43a8`, measured rather than assumed — `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:295-296` reads the Stack's verdict with `readBoundVerdict` and throws it through `refuseUnlessClear` BEFORE `extractAndSynthesize` (`:299`) and before the first `prepareIngest` write (`:302`), so YES: a KG ingest refuses on the Stack's lint verdict, and a refusal stores NOTHING — the compile route answers 409 (`packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:186`, catch at `:557`) with the sentence "Nothing was written and no extraction request was sent" (`verdict-gate.ts:279`), and the gate folds the verdict again over the findings no human accepted so an acceptance can escape it; the register's statements the rebase made FALSE are rewritten, not softened — `NO_GRAPH_RESOLUTION_STORE` said "the graph dimension enforces nothing at ingest (core/lint/lint-stack.ts:80-104 records that nothing on the ingest path reads the verdict)" and lint-stack.ts:94-98 now says the opposite ("ENFORCED, and decided BEFORE the first write"), so the reason now states that the block HOLDS nothing (a refusal leaves no record to list, justify or reject) and that its two exits are `accept_finding`, which records a `kg_finding_acceptances` row, or fixing the graph, with the wiki's resolution store named as the other pipeline's; `NO_MCP_INGEST_GATE` said the pipeline was "the indexer's own phase, not a gate with a decision to hand to a client" and now names the compile route's pre-write gate as the reason the refusal has no MCP surface (still a DECLARED exclusion: `absent` on both sides, no value touched); the `compile` evidence now carries the gate; every moved citation re-pointed by `grep -n` on the rebased tree: `lint-stack.ts:95→100` (the `ONLY HIGH REFUSES` MEDIUM cap, header and `NOTHING_IS_HELD_TODAY`), `lint-stack.ts:96→107` (contradiction engine, in BOTH registers), `routes/ingest/router.ts:174→185` and `:178→189` (main inserted 11 lines above them); four PRE-EXISTING drifts the rebase did not cause were also re-pointed in the graph register because a citation is a claim — `mcp/tools.ts:327→393` (`lint_kg`), `:341→407` (`accept_finding`), `routes/stacks.ts:823→827` (`POST /:stackId/lint`) and `:824→828` (accept), `stacks.ts:815-819→819-823` (Stack lifecycle), `server.ts:199→197` (`/health`); NO declaration value changed (a diff grep for `kind:`, `tier:`, `tool:`, `path:` and `reachableToday` returns zero added or removed lines); the wiki register took the ONE edit its surface allows (the `lint-stack.ts:96→107` re-point) and its own stale citations were left for the owner and reported instead: `packages/api/src/host/api.ts:818→880` (`/api/ingest`), `:823→885` (`/api/compile`), `:569→586` (`/api/lint` branch), `mcp/tools.ts:341→407` (x2), `routes/stacks.ts:824→828` (x2); documentation-only prose, so no runnable RED exists and the parity suites are the structural check; observed: `packages/api/src/parity/` + `packages/llmwiki-kg/ts/src/mcp/` 9 files / 114 tests passed, `tsc -p packages/llmwiki-kg/ts/tsconfig.build.json` exit 0, `pnpm run lint` "2068 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression", `tsc --noEmit -p tsconfig.json` exit 0, `bash scripts/fallow-ci.sh` "verdict pass; 0 dead-code, 0 complexity, 0 duplication introduced since main".
