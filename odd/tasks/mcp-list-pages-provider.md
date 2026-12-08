# mcp-list-pages-provider

Add `list_pages` to the MCP tool set, additively: one new name on the wiki side, the live union goes 30 → 31, and no existing tool name, schema or REST route changes.
Branch `feat/mcp-list-pages`, base `c625254a040bed584c59fe8de57bf7e422b09ecf`. Status 2026-12-04: C3 closed without blocking (wiki side only); T1 done, T2-T5 open.

## Specs

**S1 — C3 first, and it can veto the write.** Reconnaissance precedes any edit. The 30 tool names are extracted verbatim from the foreign contract (`/home/urgosxd/Desktop/ofk/test-wiki-agent/contracts/mcp-tools.json`, read-only, the single authorized read) and from the two in-repo registries, and (a)(b)(c) are answered with `archivo:línea` citations. If `list_pages` would have to enter BOTH registries the work STOPS before the first write, because that changes the set diff.

**S2 — additive `list_pages` over the existing capacity.** The tool sits on `listPages` (`packages/wiki/src/pages/list.ts:287`) and its page-source seams (`options.pageSource`, `:292-294`), so rows and disk both answer. NO new REST route; no existing route created, modified, moved or renamed.

**S3 — registration where C3(a) says it belongs.** `WIKI_MCP_TOOL_NAMES` (`packages/wiki/src/mcp/tool-names.ts`) plus the matching `registerTool` site — a new module `packages/wiki/src/mcp/pages-tools.ts` exposing `registerPageTools(server, root)`, reached by ONE call added to `registerWikiReadTools` (`packages/wiki/src/mcp/wiki-read-tools.ts:61-68`). `packages/wiki/src/mcp/tools.ts` is NOT edited, because `bbbcce6e` on `test/ingest-read-concurrency` already edits it, and the fixture `test/fixtures/mcp-test-env.ts:206` calls `registerWikiTools`, which reaches `registerWikiReadTools`, so production and fixture inventories stay identical either way. The kg registry and the union take nothing, because C3 places the name on the wiki side only. The bound decision, attributed to el recon del environment (read-only, mismo sha `c625254a`, `/home/urgosxd/recon-mcp-list-pages/REPORT-mcp-list-pages-provider.md`): WIKI SIDE — `packages/api/src/host/server.ts:629` claims `/mcp` → `handleMcpHttp` (`:768-774`) → the factory (`packages/api/src/main.ts:364-382`) → `createUnionMcpServer` (`packages/api/src/host/mcp-union.ts:135-142`), so a wiki-registered tool is reachable on `/mcp` WITH and WITHOUT `--no-graph` (`mcp-union.ts:136`) and inherits the API-key admission applied before any method (`packages/api/src/host/mcp-http.ts:241-243`, `admitApiKey` `:191-197`, `MCP_HTTP_PATH` `:92`). The standalone graph server (`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:131-132`) is a different server and is not behind `/mcp`.

**S4 — the obligatory `case`, and whether it applies here.** Verbatim, the `default` of `packages/llmwiki-kg/ts/src/mcp/dispatch.ts:88-89` returns ``textResult(`Unknown tool: ${name}`)`` — a NON-error result — so a tool without a `case` is a silent failure with plausible text, not a throw. For a WIKI-registered tool no such `case` exists to add and none applies: `packages/wiki/src/mcp/server.ts:71` builds the server and every wiki tool is bound at its own `registerTool(name, schema, handler)` site passing its handler directly (sites in L2), and `grep -rn "Unknown tool" --include=*.ts packages/` matches only `dispatch.ts:40,89` plus the two KG tests. Adding a `case` there would be dead code; the obligation transfers to a test that fails when the registration goes missing (S7).

**S5 — the `inputSchema` is pinned by this feature.** Nobody else freezes it: the consumer does not mirror schemas (it fetches them live and forwards them), so this feature's advertised-schema test is the only guarantee. Required `stackId` (`STACK_ID_SCHEMA`) plus optional `limit`, `cursor`, `includeBody`, `includeArchived`, `includeOrphaned`. No `annotations`, `readOnlyHint` or `idempotent` is invented: el recon del environment (read-only, mismo sha `c625254a`, `/home/urgosxd/recon-mcp-list-pages/REPORT-mcp-list-pages-provider.md`) reports that those keys exist nowhere in this repository (`grep` exits 1, zero hits), so read-only-ness is prose plus behaviour and the real call is what proves it.

**S6 — expected delta: EXACTLY +1 name, 30 → 31 on the live surface.** If the count moves by any other amount, STOP and report. Never "fix" the contract to make it fit.

**S7 — acceptance evidence, non-negotiable.** ONE REAL `list_pages` call through MCP returning real pages, verified against a page that really exists in an own test corpus ("did not throw" is NOT evidence; "the name appears in `tools/list`" is NOT evidence), plus a test that fails when the wiring or handler is missing so the silent failure cannot return. Environment: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`, `corepack pnpm install --frozen-lockfile`, `corepack pnpm run build`, own `pgvector/pgvector:pg16` container with unique name and port, `LLMWIKI_TEST_DATABASE_URL`/`PER_RUN_ADMIN_URL` pointed at it; the exit code of every step is recorded.

**S8 — local gate before declaring done.** `corepack pnpm exec tsc --noEmit`, `pnpm run typecheck:tests`, `pnpm run lint`, and the suites that assert counts: `test/mcp/union-inventory-matches-registries.test.ts`, the suites that consume `test/mcp/union-inventory.ts` (`test/mcp/one-image-both-mcp-surfaces.test.ts`, `test/mcp/mcp-auth-policy.test.ts`), `test/mcp/advertised-tools-are-registered.test.ts`, `packages/api/src/parity/flow-surface-parity.test.ts`. Each command with its exit code; every failed, skipped or pending check reported.

**S9 — durable report committed early.** This document, first small commit, before the implementation finishes: a Lead cancelled mid-pass already cost a full pass, and the durable medium is git on the branch.

**S10 — prohibited.** Touching `test-wiki-agent` or `AgentDocumentor` beyond the one authorized read; editing or reverting the four dirty paths of the primary checkout (`AGENTS.md`, `docs/AGENTS.md`, `docs/CLAUDE.md`, `docs/README.md`); changing the name, schema or behaviour of ANY existing tool; product documentation; unrelated fixes (report them instead); reading `.env`/`.ssh`/`*.key`; touching `aks`/production databases or the shared container on 5434; saying "ready to merge".

## Tasks

| ID | Specs | Route | Risk | Status | Commit |
| --- | --- | --- | --- | --- | --- |
| T1 | S1, S9 | gentle-ai-worker (doc) | none | done — this document, the C3 reconnaissance and the task plan (152 lines, doc only) | 9db7e1d4 |
| T2 | S2, S3, S4, S5 | gentle-ai-worker | item 3 (the published MCP tool contract another repository freezes gains a name; additive only, 30 → 31, no existing name/schema/route change) | done — `list_pages` registered on the wiki side; its suite is now EIGHT protocol-level cases green after `744a4886` (not seven — see L4, plus the row-path and schema-bound probes committed there) | bf0dde48 |
| T3 | S6, S7, S8 | Lead (runs the gate and the real call itself) | none | done — the gate and the real call ran against `bf0dde48`; the evidence captured outside the worktree is committed in the commit named here | 55040e5d |
| T4 | S7 evidence / independent review | gentle-ai-verify | none | done — independent verifier verdict: no blockers, 11/11 PASS, S1–S10 met | 744a4886 |
| T5 | close-out: record SHAs and evidence, docs-only commit | gentle-ai-worker (doc) | none | done — the SHAs, the L6 counter census and the L7 close-out recorded in this docs-only commit | this commit |
| T6 | S6, S8 | gentle-ai-worker + Lead | none | done — the tenth counter: `UNION_TOOL_NAMES` 30 → 31; the Docker-free artifact test that Fase 4 failed is green (4 files, 22 tests) | 0cce07c5 |

## Log

### L1 — the original assignment, verbatim

```
# FASE 3a — provider: agregar `list_pages` al tool set MCP. RUN_ID `mcp-list-pages-provider`.

Repo: /home/urgosxd/Desktop/ofk/llm-wiki-compiler · branch `feat/mcp-list-pages` · base `c625254a040bed584c59fe8de57bf7e422b09ecf` (el worktree que te dio el harness ya nace ahí). SIN push, SIN merge, SIN PR.

## ORDEN OBLIGATORIO: primero C3, después escribir
### Paso 1 — C3 (lectura, sin escribir nada)
**Autorización de lectura de UN archivo de otro repo, y sólo ése**: `/home/urgosxd/Desktop/ofk/test-wiki-agent/contracts/mcp-tools.json`. Read-only: no lo edites, no commitees ahí, no escribas nada en `test-wiki-agent` ni en `AgentDocumentor`. Citá su contenido como ajeno.
Extraé **los 30 nombres de tool verbatim** que ese contrato congela, y después extraé, con `archivo:línea`:
- registro **kg**: `packages/llmwiki-kg/ts/src/mcp/tools.ts:315-565` → `MCP_TOOLS` (10 + 5 `CONTRADICTION_TOOLS` = 15)
- registro **wiki**: `registerTool` sitios + `WIKI_MCP_TOOL_NAMES` (`packages/wiki/src/mcp/tool-names.ts`) → 16
Y respondé, con cita del código que lo decide:
**(a)** ¿Cuál de los dos produce los 30 del contrato? ¿Un servidor MCP único, o una **unión** de kg y wiki? Si es unión, ¿bajo qué prefijo/nombres?
**(b)** 15 + 16 = 31 y el contrato dice 30. **Mostrá la diferencia exacta**: nombre compartido, registro que no se publica, o tool cedido de un lado al otro. Hipótesis a confirmar o refutar con `archivo:línea`: `packages/llmwiki-kg/ts/src/mcp/union.ts:96-112` **cede `list_stacks` del grafo al wiki**, de modo que la unión publica 16 wiki + 14 grafo = 30. Calculá el diff de conjuntos en las dos direcciones (contrato − registros y registros − contrato) y pegá el resultado crudo.
**(c)** ¿`list_pages` **colisiona** con un nombre existente del otro lado? El consumer filtra por nombre desnudo (`AgentDocumentor` `server/src/pi/tenant-runtime.ts:229-230`), así que un nombre duplicado entre dos servidores es una ambigüedad que su grant list no puede expresar. Decilo con el diff de conjuntos en la mano.
**Si el tool tiene que entrar en los DOS registros, PARÁ y reportá antes de escribir una línea**: cambia el diff.

### Paso 2 — implementación (sólo si C3 no bloquea)
Alcance exacto, ADDITIVE:
1. `list_pages` sobre la capacidad existente: `packages/wiki/src/pages/list.ts:287 listPages` y sus seams de page-source. **NINGUNA ruta REST nueva, ninguna ruta existente modificada ni movida.**
2. Registro: donde corresponda según C3(a) — `WIKI_MCP_TOOL_NAMES` + el sitio `registerTool` correspondiente. Si C3 dice que además hace falta en el registro kg o en la unión, hacelo y explicá por qué.
3. **`case` obligatorio en el dispatch** que corresponda: el `default` de `packages/llmwiki-kg/ts/src/mcp/dispatch.ts:88` devuelve `textResult("Unknown tool: ")`, un resultado **NO-error**. Un tool sin `case` es fallo silencioso con texto plausible, no un throw.
4. **`inputSchema` lo pineás vos**: nadie más lo congela. El consumer NO espeja schemas (los pide en vivo y los reenvía), así que tu test es la única garantía.
5. Delta esperado: **EXACTAMENTE +1 nombre, 30 → 31 en la superficie viva**. Si el conteo se mueve en otra cantidad, **PARÁ y reportá**. Nada de "cambiar el contrato para que cuadre".

### EVIDENCIA DE ACEPTACIÓN (no negociable)
- **Una LLAMADA REAL a `list_pages`** a través de MCP que devuelva páginas reales, con el contenido verificado contra una página que exista de verdad en un corpus de prueba propio. **"No lanzó excepción" NO es evidencia. "El nombre aparece en tools/list" NO es evidencia.**
- Test que falle si falta el `case` (para que el fallo silencioso no pueda volver).
- Para correrlo: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"` (Node 24; 22 da EBADENGINE), `corepack pnpm install --frozen-lockfile`, `corepack pnpm run build` (necesario: las suites spawnean `dist/api.js`), contenedor **propio** `pgvector/pgvector:pg16` con nombre y puerto únicos, `LLMWIKI_TEST_DATABASE_URL`/`PER_RUN_ADMIN_URL` apuntándole. Contá exit code de cada paso.

### GATE LOCAL mínimo antes de decir que terminaste
`corepack pnpm exec tsc --noEmit` · `pnpm run typecheck:tests` · `pnpm run lint` · las suites que afirman conteos: `test/mcp/mcp-tools.test.ts`, la que consume `test/mcp/union-inventory.ts`, `packages/api/src/parity/flow-surface-parity.test.ts`. Reportá **cada comando con su exit code** y **cada check fallido, salteado o pendiente**, sin adornos.

### INFORME DURABLE — COMMITEADO TEMPRANO
Escribí el informe en `odd/tasks/mcp-list-pages-provider.md` **y commitealo ANTES de terminar la implementación** (primer commit, chico), con: C3(a)(b)(c) con citas, el plan, y los logs crudos de C3. Después seguí commiteando por unidad. Un Lead cancelado a mitad ya nos costó un pase completo: el medio durable es git en tu rama.
Commits en `feat/mcp-list-pages`. **Cero push. Cero merge.**

### PROHIBIDO
- Tocar `test-wiki-agent` o `AgentDocumentor` (sólo la lectura autorizada de ESE archivo).
- Editar/revertir/"limpiar" las cuatro rutas sucias del checkout primario (`AGENTS.md`, `docs/AGENTS.md`, `docs/CLAUDE.md`, `docs/README.md`): no están en tu worktree y no te incumben.
- Cambiar nombre, schema o comportamiento de cualquier tool existente. Escribir documentación de producto. Arreglar defectos no relacionados (reportalos).
- Leer `.env`/`.ssh`/`*.key`. Tocar bases `aks`/producción o el contenedor compartido de 5434.
- Decir "ready to merge". El environment Manager certifica el par.

### ENTREGA
Mensaje final con: **C3(a)(b)(c)**; el/los **SHA de commit**; el **conteo vivo antes/después** (tu lista de tools publicados, antes y después); el **output crudo del test de llamada real**; el **diff completo** (`git show --stat` + el diff); y cada check con su exit code. Arrancá por C3: si bloquea, paramé ahí y sólo reportá eso.
```

### L2 — C3 evidence, and the answers (a)(b)(c)

**C3(a) — the 30 come from the UNION server, not from either registry alone.** `packages/api/src/host/mcp-union.ts:135-142`: `createUnionMcpServer` calls `createWikiMcpServer(options)` (`:136`, from `@repo/wiki/mcp`, import at `:94`) and then `registerKgToolsOn(server, …)` (`:140`, from `@repo/kg/mcp`, import at `:93`); both transports start from it (`:268` `serveUnion`, and `packages/api/src/main.ts:370,376`). It DELEGATES rather than copies: the wiki side registers its own tools through `createWikiMcpServer` (`packages/wiki/src/mcp/server.ts:71`) → `registerWikiTools`, and the graph side crosses as a registration seam (`packages/llmwiki-kg/ts/src/mcp/union.ts:94-109`) that converts each `MCP_TOOLS` entry's own `inputSchema` with `fromJSONSchema` (`:103`) and dispatches every call through the same kg `callTool` (`:106`). Names are BARE — no prefix on either side.

**C3(b) — the difference is one name declared by both registries, and the graph yields it.** kg registry: `packages/llmwiki-kg/ts/src/mcp/tools.ts` `MCP_TOOLS` — 10 entries at lines 315-553 (`query_stack` :316, `traverse_stack` :350, `get_entities` :389, `list_stacks` :436, `lint_kg` :457, `accept_finding` :471, `list_findings` :492, `graph_health` :506, `kg_maintenance` :520, `list_link_candidates` :553) plus the spliced `...CONTRADICTION_TOOLS` (:556) from `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts:134-197`, 5 entries (`list_contradictions` :136, `list_contradiction_verdicts` :145, `resolve_contradiction` :154, `list_contradiction_blocks` :179, `resolve_contradiction_block` :197) = 15. wiki registry: `packages/wiki/src/mcp/tool-names.ts` `WIKI_MCP_TOOL_NAMES` — 16 names: compile_wiki, export_okf, get_context_pack, ingest_job_delete, ingest_job_status, ingest_jobs_list, ingest_source, lint_wiki, list_pending_resolutions, list_stacks, query_wiki, read_page, resolve_pending_resolution, run_eval, search_pages, wiki_status; their `registerTool` sites: `packages/wiki/src/mcp/wiki-read-tools.ts:71,169,325,373,440,551`, `packages/wiki/src/mcp/job-tools.ts:64,95,132`, `packages/wiki/src/mcp/okf-tools.ts:77`, `packages/wiki/src/mcp/tools.ts:70,114,141`, `packages/wiki/src/mcp/stack-tools.ts:81`, `packages/wiki/src/mcp/resolution-tools.ts:161,187`. The foreign contract (`/home/urgosxd/Desktop/ofk/test-wiki-agent/contracts/mcp-tools.json`, `toolCount: 30`, 30 entries) names, in file order: accept_finding, compile_wiki, export_okf, get_context_pack, get_entities, graph_health, ingest_job_delete, ingest_job_status, ingest_jobs_list, ingest_source, kg_maintenance, lint_kg, lint_wiki, list_contradiction_blocks, list_contradiction_verdicts, list_contradictions, list_findings, list_link_candidates, list_pending_resolutions, list_stacks, query_stack, query_wiki, read_page, resolve_contradiction, resolve_contradiction_block, resolve_pending_resolution, run_eval, search_pages, traverse_stack, wiki_status. Set diff, universe = the union, raw computed output:

```
wiki 16 kg 15 kg_union 14 union 30 contract 30
dual-registered names (wiki & kg): ['list_stacks']
CONTRACT - UNION      = []
UNION    - CONTRACT   = []
list_stacks stays published by wiki? True
```

So 15 + 16 = 31 because `list_stacks` is declared by BOTH registries, and production states which one answers: `packages/llmwiki-kg/ts/src/mcp/union.ts:65` `UNION_YIELDS_TO_WIKI = "list_stacks"` with `KG_UNION_TOOLS` filtering it out (`union.ts:74-76`), applied by `registerKgToolsOn` at `:98`. The hypothesis is CONFIRMED: the union publishes 16 wiki + 14 graph = 30. Independent confirmation that the WIKI implementation is the one the contract froze: the contract's `list_stacks` `limit` description reads "How many Stacks to return (default 50, max 200)." and its `stackId` description ends "Required in practice: this deployment reads no Stack from its environment, so a call that omits this argument is refused — pass stackId." — that is `packages/wiki/src/mcp/stack-tools.ts:96,101-105`, while the graph's own entry says "this endpoint has no bound Stack, so omitting it marks no entry current" (`packages/llmwiki-kg/ts/src/mcp/tools.ts:438,449`).

**C3(c) — `list_pages` collides with nothing.** `grep -rn "list_pages" --include=*.ts --include=*.md --include=*.json .` (node_modules excluded) returns ZERO matches in this repository, and `list_pages` is absent from the contract's 30 and from both registries. Set-diff consequence, verbatim:

```
contract - union = []          (before)
union - contract = []          (before)
after adding list_pages to the wiki registry:
  wiki 17 + kg_union 14 = 31 ; union - contract = ['list_pages'] ; contract - union = []
  wiki & kg intersection stays exactly ['list_stacks']
```

Because the consumer filters by bare name (`AgentDocumentor` `server/src/pi/tenant-runtime.ts:229-230` — reported by the Manager, not read by this Lead), the only ambiguity risk is a name declared on BOTH sides; adding `list_pages` on the wiki side alone keeps the intersection at the single existing `list_stacks`, so the delta is exactly +1 and the grant list can express the new name unambiguously. Decision: wiki side ONLY; the kg registry and the union need no change, so C3 does NOT block.

**The Manager's warning 1, answered as its (ii) branch: no dispatch `case` applies to a wiki-registered tool.** `packages/wiki/src/mcp/server.ts:71` builds the wiki server and every wiki tool is bound at a `registerTool(name, schema, handler)` site (list above), each passing its handler directly; there is no name→handler `switch` on the wiki side and no other producer of an "unknown tool" envelope: `grep -rn "Unknown tool" --include=*.ts packages/` matches only `packages/llmwiki-kg/ts/src/mcp/dispatch.ts:40,89` and the two KG tests (`packages/llmwiki-kg/ts/src/mcp-transport.test.ts:111`, `packages/llmwiki-kg/ts/src/mcp-calls.test.ts:40,43`). Therefore a wiki-registered `list_pages` reaches no dispatch `case`; S4's obligation does not apply to it, and the guard that keeps its wiring from silently going missing is `test/mcp/advertised-tools-are-registered.test.ts` (compares `WIKI_MCP_TOOL_NAMES` against the real `tools/list` in both directions).

**Environment recon, attributed to el recon del environment** (read-only, mismo sha `c625254a`, `/home/urgosxd/recon-mcp-list-pages/REPORT-mcp-list-pages-provider.md`), not to this feature's author. **Bound decision — WIKI SIDE:** `packages/api/src/host/server.ts:629` claims `/mcp` → `handleMcpHttp` (`:768-774`) → factory `packages/api/src/main.ts:364-382` → `createUnionMcpServer` (`packages/api/src/host/mcp-union.ts:135-142`), so a wiki-registered tool is reachable on `/mcp` WITH and WITHOUT `--no-graph` (`mcp-union.ts:136`) and inherits the API-key admission applied before every method (`packages/api/src/host/mcp-http.ts:241-243`, `admitApiKey` `:191-197`, `MCP_HTTP_PATH` `:92`); the standalone graph server (`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:131-132`) is a different server and is not behind `/mcp`. **Count census — exactly two counts move:** `packages/wiki/src/mcp/tool-names.ts` `WIKI_MCP_TOOL_NAMES` 16 → 17, and `test/mcp/union-inventory.ts:32-81` 30 → 31 literals; everything else is derived, since `test/mcp/union-inventory-matches-registries.test.ts:206-212` and `packages/api/src/parity/flow-surface-parity.test.ts:367-380` read the registries and are not hand-edited, and `grep toolCount` over this repository has 0 hits — the `30` lives only in the foreign environment contract. **Two traps honoured in T2:** (i) `annotations`, `readOnlyHint` and `idempotent` do not exist anywhere in this repository (`grep` exits 1, zero hits), so no annotation is invented and the real call is what proves read-only-ness; (ii) `bbbcce6e` on branch `test/ingest-read-concurrency` already edits `packages/wiki/src/mcp/tools.ts`, so that file changes as little as possible (one wiring line in `registerWikiTools`). **`listPages` does not receive `stackId`** (`packages/wiki/src/pages/list.ts:287-305`): the caller resolves the Stack through the seams, exactly as `wiki_status` does (`packages/wiki/src/mcp/wiki-read-tools.ts:551` handler → `withRequestEnv` → `withPageScan`), so the tool's `stackId` is resolved by the tool and never read inside `listPages`. **The `case` in `packages/llmwiki-kg/ts/src/mcp/dispatch.ts` does NOT apply:** the wiki side binds its handler at each `registerTool` site, there is no name→handler switch there, and adding a `case` would be dead code.

**The Manager's environment datum, attributed to the environment log and not to this Lead:** the environment contract log says, literally, `mcp: http://127.0.0.1:4783/mcp framing=text/event-stream server=llmwiki tools=30` — one live server named `llmwiki`, 30 tools, which is what C3(a)'s answer is consistent with.

**Plan for T2 (implementation unit).** New `packages/wiki/src/mcp/pages-tools.ts` exposing `registerPageTools(server, root)` registering `list_pages`, wired from `registerWikiReadTools` (`packages/wiki/src/mcp/wiki-read-tools.ts:61-68`), leaving `packages/wiki/src/mcp/tools.ts` untouched; `listPages(root, { ...options, pageSource })` inside `withPageSource(env, …)` / `withRequestEnv(stackId, …)` so rows and disk both answer; `inputSchema` = required `stackId` (`STACK_ID_SCHEMA`) + optional `limit`, `cursor`, `includeBody`, `includeArchived`, `includeOrphaned`; `WIKI_MCP_TOOL_NAMES` gains the name; `packages/wiki/src/mcp/flow-surface.ts` `outOfFlow` gains an entry (the parity suite asserts every registered wiki tool is either a flow tool or declared out of flow — `packages/api/src/parity/flow-surface-parity.test.ts:371-375`); `test/mcp/union-inventory.ts` `EXPECTED_UNION_TOOLS` gains the name (30 → 31) and its doc text is corrected; tests: wiki-side live `tools/list` + a real `callTool("list_pages", {stackId})` returning a page that exists in a fixture corpus + the advertised-schema pin, and a spawned `dist/api.js` stdio case proving the union advertises 31 and the real call answers.

### L3 — censo de sitios de edición, verificado por lectura del Lead

**Block A — the SIX required edit sites, each with the citation read.**

- **site 1 (registro)** — `packages/wiki/src/mcp/wiki-read-tools.ts:61-68`: the `registerWikiReadTools` wiring call; the tool body lives in the new `packages/wiki/src/mcp/pages-tools.ts`.
- **site 2 (declaración)** — `packages/wiki/src/mcp/tool-names.ts:39-56`: `WIKI_MCP_TOOL_NAMES`, 16 → 17; its prose at `:18` ("importing it at all fifteen `registerTool(` call sites") becomes sixteen and moves in the same edit.
- **site 3 (paridad)** — `packages/wiki/src/mcp/flow-surface.ts:531`: `outOfFlow: frozenTools([...])` gains one entry with a reason; required by `packages/api/src/parity/flow-surface-parity.test.ts:367-379`, whose `:372` pushes every `outOfFlow` name and whose `:373-375` reports `"<dimension>:mcp tool \"<tool>\" is neither a flow tool nor declared out of flow"`.
- **site 4 (snapshot)** — `test/mcp/union-inventory.ts:32-81`: `EXPECTED_UNION_TOOLS`, 30 → 31 literals, plus its prose at `:18-20` ("the 16 wiki tools … fifteen KG tools … the union is 30 names and not 31").
- **site 5 (literal que el relay NO nombró)** — `test/mcp-server.test.ts:87-110`: `it("registers all 16 expected tools")` compares `Object.keys(getRegisteredTools(server)).sort()` from the shared fixture against a SIXTEEN-name literal ending in `"wiki_status"`; a seventeenth registered tool fails it, so both the title and the array move. This is REQUIRED, not derived.
- **site 6 (literal que el relay NO nombró)** — `test/mcp/tools-list-requires-stack.test.ts:52-65`: `STACK_SCOPED_TOOLS` (eleven names, array at `:53-65`, doc line at `:52`) plus its doc line "The eleven tools that must carry a REQUIRED Stack: the whole Stack-scoped surface". Adding `list_pages` here is not what makes a suite fail (`:139-149` passes because the tool declares `required: ["stackId"]`, and `:170-173` passes because the name is not `list_stacks`), but the list claims to be the whole Stack-scoped surface, so it gains the name and the word twelve.

**Block B — the sites that are NOT edited, each with the reason.**

- `packages/api/src/parity/flow-surface-parity.test.ts:195` (`wiki: [...WIKI_MCP_TOOL_NAMES]`), `test/mcp/union-inventory-matches-registries.test.ts:202`, `test/mcp/import-okf-retired.test.ts:54`, `test/mcp/no-graph-inventory.test.ts:79-81` are DERIVED from `WIKI_MCP_TOOL_NAMES` / `EXPECTED_UNION_TOOLS` and must not be hand-edited; if a count moves there, the registry edit was wrong.
- `test/mcp/stack-argument-required-refusal.test.ts:84-96` `MISSING_STACK_CALLS` is a per-tool table with no completeness assertion (`it.each` at `:189`, the counter case at `:228`), so the new tool is not required there; the required-`stackId` contract is pinned at site 6 and by the SDK's own schema validation.
- `packages/wiki/src/mcp/server.ts:20` ("The same 14 tools have to be reachable two ways" — the line read at `:13`) and `packages/wiki/src/mcp/tools.ts:56-62` (its doc line at `:50` reads "Register all 12 wiki tools") are PRE-EXISTING drift (the wiki registers 16 today); they are reported, not fixed, because the brief forbids unrelated fixes.
- The `instructions` payload (`packages/wiki/src/mcp/server.ts:73-80`): NOT touched. It is server-identity guidance about the compiler flow, not an inventory, and `test/mcp/advertised-tools-are-registered.test.ts:54-74` only pins that the eleven `NAMED_BY_INSTRUCTIONS` stay named and that no phantom snake_case token appears (`PHANTOM_TOOL_NAMES`, `:54-59`); no rule requires a newly added tool to appear there. The decision is deliberate, and the guard would not fail either way.

**The captured BEFORE set, Lead-run evidence, verbatim output:**

```
base=http://127.0.0.1:41281
server=llmwiki version=1.4.0-dev.20260919
count=30
```

and `comm -3 <(sort before.txt) <(sort contract30.txt)` printed NOTHING (exit 0) over 30+30 lines, i.e. the local live `/mcp` name set is byte-identical to the foreign contract's 30 names before this change; the AFTER set and the required symmetric-difference check belong to T2/T3.

### L4 — T2 evidence: the tool, its pinned schema, a real call, and the one seam fact that decided the handler

**What landed.** New `packages/wiki/src/mcp/pages-tools.ts` (158 lines, every function under 40) exposing `registerPageTools(server, root)`, reached by ONE call added to `registerWikiReadTools` (`packages/wiki/src/mcp/wiki-read-tools.ts:69`); `WIKI_MCP_TOOL_NAMES` gains `list_pages` (`packages/wiki/src/mcp/tool-names.ts:48`) and its prose at `:18` moves to seventeen `registerTool(` call sites (measured: 16 before this change, 17 after — the document's "fifteen → sixteen" assumed 15 sites, so the word follows the measurement, not the estimate); `packages/wiki/src/mcp/flow-surface.ts:569` declares the tool out of the flow; the three literals move: `test/mcp/union-inventory.ts` 30 → 31 with its prose, `test/mcp-server.test.ts:87` title and literal 16 → 17, `test/mcp/tools-list-requires-stack.test.ts:52` "eleven" → "twelve" plus the name. `packages/wiki/src/mcp/tools.ts`, `packages/wiki/src/mcp/server.ts`, `packages/llmwiki-kg/**` and every route file are untouched (`git diff --stat` lists only the six files above plus the two new ones).

**The seam fact T2's own test exposed, and the handler line it forced.** `withRequestEnv` carries the caller's Stack id into the request environment (`packages/wiki/src/mcp/tenant-db.ts:182`), and the seam settles a NAMED id as the ROW backend BEFORE it looks at whether a database is configured (`packages/wiki/src/dimensions/stack-authority.ts:136-138`), after which `withResolvedBackend` opens a handle on the resolved DSN (`packages/wiki/src/dimensions/wiki/page-backend-resolution.ts:108-114`). So the prescribed body — `withRequestEnv` → `withPageSource` with no authority — made EVERY `list_pages` call read rows, and with `AKS_DATABASE_URL` blanked it dialed the vendored default and answered `connect ECONNREFUSED 127.0.0.1:5432` (observed raw, probe run). S2's "rows and disk BOTH answer" was therefore not reachable through the tool, and the prescribed disk-corpus acceptance case was impossible. The fix is three lines inside the new module and nowhere else: `pageSourceAuthority(env)` (`pages-tools.ts:156-158`) names `{ kind: "file", reason: NO_DATABASE_CONFIGURED }` when `isDatabaseConfigured(env)` is false, so a deployment with no database answers from disk while a deployment WITH one still leaves the seam as the only decider and resolves the named Stack to its rows. This is narrower than the handoff's "exactly as `wiki_status` does" and is justified by the Specs, which are authoritative: S2 requires both backends to answer. Reported, not fixed: on a no-database deployment `read_page` and `wiki_status` take the same row settlement and fail on the same default DSN — a pre-existing defect of those tools, outside T2's edit surfaces.

**No `case` anywhere, and why the obligation is a real call instead** (S4, unchanged by T2): the wiki server binds each handler at its own `registerTool` site (`packages/wiki/src/mcp/server.ts:76-79` → `registerWikiTools`), no name→handler switch exists on that side, and `grep -rn "Unknown tool" --include=*.ts packages/` still matches only `packages/llmwiki-kg/ts/src/mcp/dispatch.ts:40,89` and the two KG tests. The guard that fails when the registration is dismantled is `test/mcp/advertised-tools-are-registered.test.ts:192-205` (equality against the live `tools/list` in BOTH directions), which is green.

**Test-first, observed.** RED, before `pages-tools.ts` existed (`corepack pnpm exec vitest run test/mcp/list-pages-tool.test.ts`, exit 1): `Test Files 1 failed (1)` / `Tests 7 failed (7)`, and the cases failed on the real thing rather than on a compile error — `Expected: "stackId"` vs `Received: "MCP error -32602: Tool list_pages not found"`, and `list_pages must answer with structuredContent.result: expected undefined to be defined`. A second RED was observed after the first implementation attempt, on the corpus cases, with the seam fact above: the answer text was `connect ECONNREFUSED 127.0.0.1:5432`. GREEN after the file authority plus one case-insensitive fix to my own description assertion: `✓ test/mcp/list-pages-tool.test.ts (7 tests)` / `Tests 7 passed (7)`, exit 0. The seven cases: advertised exactly once; the advertised `inputSchema` PINNED (`required` equals `["stackId"]`, `properties` exactly `{cursor, includeArchived, includeBody, includeOrphaned, limit, stackId}`); the description says read-only and that bodies are opt-in; a call with NO `stackId` refused by the SDK naming `stackId`; and three corpus cases over a scratch `wiki/concepts/retrieval-augmented-compile.md` with `AKS_DATABASE_URL` blanked and restored — the row's title/summary with NO `body` key, the text block parsing to the same payload as `structuredContent.result`, and `includeBody: true` returning the body byte for byte (asserted against the file's own bytes).

**Gate, each command with its exit code.** `corepack pnpm exec vitest run test/mcp/list-pages-tool.test.ts` → 0 (7 passed). `corepack pnpm exec vitest run test/mcp/advertised-tools-are-registered.test.ts test/mcp/union-inventory-matches-registries.test.ts test/mcp/tools-list-requires-stack.test.ts test/mcp/import-okf-retired.test.ts test/mcp-server.test.ts` → 0 (5 files, 49 passed). `corepack pnpm exec tsc --noEmit` → 0. `corepack pnpm run lint` → 0 (2429 files scanned, 550 baseline violations, no regression). `corepack pnpm run typecheck:tests` → **1**, and the failure is NOT this change's: `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`, whose live diagnostic is `web-error-redaction.test.ts(50,49): error TS2322: Type '{ "content-type"?: undefined; } | { "content-type": string; }' is not assignable to type 'HeadersInit | undefined'`. That file and the whole `packages/wiki/src/ingest/` tree are byte-identical to base (`git diff c625254a --stat -- packages/wiki/src/ingest/` prints nothing) and its only imports are jsdom/readability/turndown plus two ingest-local modules, so the diagnostic is pre-existing at `c625254a` in this environment. It is left failing rather than re-baselined: a baseline is an acceptance decision and `test-typecheck-baseline.json` is outside T2's edit surfaces.

### L5 — the committed evidence: both name sets, the symmetric difference, and the real call

This section is the evidence itself, not a summary of it: the two live `/mcp` name sets, the set the foreign environment contract freezes, the three comparisons over them, and the raw `tools/call` answer. The three name blocks are the captured bytes, so every comparison below can be re-derived from this document alone, without reading any temporary directory — which is exactly the point, since `/tmp` is volatile and already cost this feature one re-run.

**1. The exact command that captured both sets.** Run from the project root the host serves, with `dist` built from the HEAD under test (`c625254a` before, `bf0dde48` after):

```text
# before: HEAD at c625254a (dist built from it)  |  after: HEAD at bf0dde48 (dist rebuilt)
node dist/api.js host --port 0        # NO --no-graph; cwd = the project root the host serves
# env for the child: AKS_DATABASE_URL=""  AKS_STACK_ID=""
# then over streamable HTTP: POST <base>/mcp  {"jsonrpc":"2.0","id":1,"method":"initialize", ...}
#                            POST <base>/mcp  {"jsonrpc":"2.0","id":2,"method":"tools/list"}
# both captures printed: server=llmwiki version=1.4.0-dev.20260919, count=30 (before) / count=31 (after)
```

**2. the live /mcp name set BEFORE (30)**

```text
accept_finding
compile_wiki
export_okf
get_context_pack
get_entities
graph_health
ingest_job_delete
ingest_job_status
ingest_jobs_list
ingest_source
kg_maintenance
lint_kg
lint_wiki
list_contradiction_blocks
list_contradiction_verdicts
list_contradictions
list_findings
list_link_candidates
list_pending_resolutions
list_stacks
query_stack
query_wiki
read_page
resolve_contradiction
resolve_contradiction_block
resolve_pending_resolution
run_eval
search_pages
traverse_stack
wiki_status
```

**3. the live /mcp name set AFTER (31)**

```text
accept_finding
compile_wiki
export_okf
get_context_pack
get_entities
graph_health
ingest_job_delete
ingest_job_status
ingest_jobs_list
ingest_source
kg_maintenance
lint_kg
lint_wiki
list_contradiction_blocks
list_contradiction_verdicts
list_contradictions
list_findings
list_link_candidates
list_pages
list_pending_resolutions
list_stacks
query_stack
query_wiki
read_page
resolve_contradiction
resolve_contradiction_block
resolve_pending_resolution
run_eval
search_pages
traverse_stack
wiki_status
```

**4. the 30 names the environment contract freezes (read-only, foreign)**

```text
accept_finding
compile_wiki
export_okf
get_context_pack
get_entities
graph_health
ingest_job_delete
ingest_job_status
ingest_jobs_list
ingest_source
kg_maintenance
lint_kg
lint_wiki
list_contradiction_blocks
list_contradiction_verdicts
list_contradictions
list_findings
list_link_candidates
list_pending_resolutions
list_stacks
query_stack
query_wiki
read_page
resolve_contradiction
resolve_contradiction_block
resolve_pending_resolution
run_eval
search_pages
traverse_stack
wiki_status
```

**5. The three comparisons, each with its exact command and its raw output.**

```text
comm -3 <(sort <before>) <(sort <contract30>)     # -> no output, exit 0 (identical before the change)
comm -3 <(sort <before>) <(sort <after>)          # -> a single added line: list_pages
wc -l <before> <contract30> <after>               # -> 30 / 30 / 31
```

Run against the captures of blocks 2-4 (`before.txt`, `contract30.txt`, `after.txt`), raw:

```text
$ comm -3 <(sort before.txt) <(sort contract30.txt)
$ echo $?
0
$ comm -3 <(sort before.txt) <(sort after.txt)
	list_pages
$ echo $?
0
$ wc -l before.txt contract30.txt after.txt
  30 before.txt
  30 contract30.txt
  31 after.txt
  91 total
```

**The symmetric difference is exactly `{list_pages}`: nothing removed, nothing renamed.** The first `comm` printed zero lines and exited 0, so the local live set and the foreign contract's frozen 30 are identical before the change. The second `comm` printed exactly one line, tab-prefixed — present only in the second input, `after` — and that line is `list_pages`; no line came back in the other alignment, so no name that existed before disappeared and none was renamed. `wc -l` reads 30 / 30 / 31, i.e. the live surface moved by exactly +1, which is S6.

**6. The real call.** The `tools/call` request sent over streamable HTTP to the live `/mcp` (`POST <base>/mcp`, `Accept: application/json, text/event-stream`), verbatim:

```json
{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"list_pages","arguments":{"limit":10,"stackId":"11111111-1111-4111-8111-111111111111"}}}
```

The full JSON answer that came back over that live `/mcp`, verbatim — the `result` object of the response, with the payload also carried as its text block (30 lines inside `content[0].text`):

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\n  \"pages\": [\n    {\n      \"slug\": \"retrieval\",\n      \"pageDirectory\": \"concepts\",\n      \"title\": \"Retrieval Augmented Compile\",\n      \"summary\": \"The compiler reads retrieved sources before it writes pages.\",\n      \"tags\": [\n        \"retrieval\",\n        \"compile\"\n      ],\n      \"links\": [\n        \"citation-anchors\"\n      ],\n      \"orphaned\": false,\n      \"archived\": false\n    }\n  ]\n}"
    }
  ],
  "structuredContent": {
    "result": {
      "pages": [
        {
          "slug": "retrieval",
          "pageDirectory": "concepts",
          "title": "Retrieval Augmented Compile",
          "summary": "The compiler reads retrieved sources before it writes pages.",
          "tags": [
            "retrieval",
            "compile"
          ],
          "links": [
            "citation-anchors"
          ],
          "orphaned": false,
          "archived": false
        }
      ]
    }
  }
}
```

The corpus file it was checked against, in the served root at `wiki/concepts/retrieval.md`, verbatim:

```markdown
---
title: Retrieval Augmented Compile
summary: The compiler reads retrieved sources before it writes pages.
tags: [retrieval, compile]
---

# Retrieval Augmented Compile

The compile step retrieves source windows first.

See [[citation-anchors]] for the anchor rules.
```

The payload matches that file field by field and adds nothing it cannot see: `slug: "retrieval"` from the filename, `pageDirectory: "concepts"` from its directory, `title: "Retrieval Augmented Compile"`, `summary: "The compiler reads retrieved sources before it writes pages."`, `tags: ["retrieval","compile"]` and `links: ["citation-anchors"]` from the frontmatter and the wiki link, `orphaned: false`, `archived: false`, and NO `body` key — the body is opt-in through `includeBody`, and the same suite asserts the opt-in body against this file's own bytes.

**7. Slice boundary.** The whole feature implementation is ONE work unit: commit `bf0dde48` (9 files, +450/-6 against `9db7e1d4`, with its tests and this document inside it), and every commit after it is a documentation close-out of this same file — no further code slicing is owed. The ~400-line review budget was therefore exceeded by a single reviewable unit, which the Manager ordered committed as such rather than split into artificial slices.

### L6 — the counter census (derived from the diff plus greps, not from memory)

**(a) The recipe that produced the list.** Run from the repository root at `HEAD` (four commands, in this order):

```
git diff -U0 c625254a..HEAD -- . ':(exclude)odd' | grep -E '^[-+][^-+]' \
  | grep -inE 'tool|name|union|stack-scoped|[0-9]+' | grep -E '[0-9]'
git grep -nE 'all [0-9]+ (expected )?tools|[0-9]+ (expected )?tools|[0-9]+-name|[0-9]+ (wiki|KG|graph|union) tools' -- ':!docs' ':!odd'
git grep -n "toHaveLength(15)\|GRAPH_ONLY_TOOLS\|toHaveLength(EXPECTED" -- test packages
git grep -nE '"(compile_wiki|query_stack|read_page)"' -- ':!docs' ':!odd' ':!CHANGELOG.md'
```

The first command reads the diff itself and keeps only added/removed lines that carry a digit and a counter-ish word; the other three sweep the tree for the shapes a counter takes here — prose (“all N expected tools”, “N-name”, “N wiki/KG/graph/union tools”), assertions (`toHaveLength`) and the literal name arrays a hand-edited counter lives in. Every number below was read from those outputs, never recalled.

**(b) The five counters this diff MOVED**, each with `archivo:línea`, before → after, and what it measures.

1. `packages/wiki/src/mcp/tool-names.ts:18` — “fifteen” → “seventeen” `registerTool(` call sites. Measures: the number of registration sites on the wiki server (measured 16 at base, so the word was already one behind; it now matches 16 + 1).
2. `test/mcp/union-inventory.ts:18-20` — “16 wiki tools” → “17 wiki tools”, “30 names and not 31” → “31 names and not 32”. Measures: the UNION surface (wiki declaration + graph registry minus the yielded `list_stacks`).
3. `test/mcp/union-inventory.ts:64` — the literal array 30 entries → 31, `list_pages` added in sorted position. Measures: the same union surface, as a snapshot every union suite compares against.
4. `test/mcp-server.test.ts:87` and its literal at `:93-110` — title “registers all 16 expected tools” → “all 17”, and the literal 16 names → 17. Measures: the WIKI registry as the shared fixture registers it (not the union: this suite never sees a graph tool).
5. `test/mcp/tools-list-requires-stack.test.ts:52` and its literal `:53-65` — “eleven” → “twelve” and 11 names → 12. Measures: only the STACK-SCOPED subset of wiki tools (the ones whose `stackId` is required); `ingest_source` and `export_okf` are asserted separately, so it is not the registry count.

**(c) The finding the Chief asked for: one more counter encodes the same union set, this diff did NOT move it, and it stayed green.**

`.github/scripts/docker-images-check.sh:97-104` declares `UNION_TOOL_NAMES=( … )` — 30 whitespace-separated names, exactly the union's 30 at base — asserted as SET EQUALITY in both directions against the PUBLISHED container's `tools/list` (`:272-285`, and `list_stacks` exactly once at `:286-290`). So it is load-bearing, not decorative: after the next image build it fails with `served but unrecorded: list_pages`. It did not fail here because it inspects a container image, not the worktree, and because CI has created no run since `2026-11-29T21:44:01Z` (AGENTS.md, “Branch protection”) — `ci.yml:189` is its only caller. Its own prose is ALREADY stale at base: `:228`, `:277`, `:283`, `:291` all say “28 recorded names” while the array carries 30. DECLINED, NOT FIXED: outside this feature's edit surfaces and a CI/delivery artifact.

**CORRECTED on 2026-12-08 (the original claim above is refuted).** The record is not held back by a container: `test/artifact/docker-images-check-union-record.test.ts:31` imports `EXPECTED_UNION_TOOLS` from `../mcp/union-inventory.js`, `:34` pins `const SCRIPT_SOURCE = ".github/scripts/docker-images-check.sh";`, `:42-45` read it with `readFile(resolve(ARTIFACT_REPO_ROOT, SCRIPT_SOURCE), "utf8")` — the script text on this repository's disk — `:56-65` `recordedUnion()` parses `UNION_TOOL_NAMES=(` out of that text, and `:72-74` (`toHaveLength(EXPECTED_UNION_TOOLS.length)`) plus `:77-85` (the two-way set comparison, including `expect(expected.filter((name) => !recorded.includes(name)), "served but unrecorded").toEqual([])`) compare those two literals against each other; the suite states it in its own header at `:17-18`: “This suite closes the hole where it can actually run: no Docker, no network, no child process, no git history — just two literals on disk, compared.” So the record had to hold 31 in the worktree at `fb7dea17`, not after some future image build: the two Fase 4 failures recorded in L8 are two files of this repository compared to each other. Only the script's own runtime half needs a container — `$served` parsed from the image's `id:2` reply at `.github/scripts/docker-images-check.sh:257-271` and `$expected` printed from the array at `:272`, compared at `:272-285` — so the “stayed green because it inspects a published container” reading applies to that half alone, never to the Docker-free artifact test that failed.

**(d) Inert numbers that stayed green and would stay green for any set** (hand-written prose/titles, no assertion behind them): `test/mcp/stdio-self-served-kg.test.ts:348` (“19-name union”; the assertion derives from `EXPECTED_UNION_TOOLS` at `:231-232`), `test/mcp/mcp-auth-policy.test.ts:28`, `test/mcp/one-image-both-mcp-surfaces.test.ts:10`, `test/mcp/union-inventory.ts:9` (“a 28-name array”), `packages/api/src/host/mcp-http.test.ts:9` (“the same 16 tools”), `packages/api/src/host/mcp-union.ts:17,121` (“19 tools”, “the 19-name surface”), `packages/wiki/src/mcp/server.ts:13` (“The same 14 tools”), `packages/wiki/src/mcp/tools.ts:50` (“Register all 12 wiki tools”), and `packages/llmwiki-kg/ts/src/mcp/union.ts:50-51` (“17 names instead of 18” — the F15 decline).

And the two load-bearing counters that CORRECTLY did not move because they encode sets this change does not touch: `packages/llmwiki-kg/ts/src/mcp-tools.test.ts:203,210` (`toHaveLength(15)`, the graph registry alone) and `test/mcp/no-graph-inventory.test.ts:59-76` (`GRAPH_ONLY_TOOLS`, the 14 graph-only names, plus its title at `:126`).

### L7 — close-out

**Final chain:** `c625254a → 9db7e1d4 → bf0dde48 → 55040e5d → 744a4886 → this commit`. Base `c625254a040bed584c59fe8de57bf7e422b09ecf`; `9db7e1d4` is the C3 reconnaissance and this plan (doc only, 152 lines); `bf0dde48` is the one work unit (`list_pages` + its suite + the six edit sites + three literals, 9 files, +450/-6); `55040e5d` is the L5 evidence committed out of `/tmp`; `744a4886` is the two independent-verifier probes (the row path and the schema bounds, 1 file, +116/-4); this commit closes the tasks. Zero push, zero merge, zero PR — the environment Manager certifies the pair.

**Verifier verdict:** no blockers, 11/11 PASS, S1–S10 met. Its two advisories: (i) the schema pin compared property names only, closed by `744a4886` (the suite now pins `required` and every property's type and bounds, so it is EIGHT protocol-level cases, not seven); (ii) on a no-database deployment `read_page` and `wiki_status` fail on the vendored default DSN, and `isDatabaseConfigured` treats a real Postgres on that default DSN as file mode — both pre-existing and outside this change.

**No tracked task is pending:** T1–T5 each read `done` above, each with the commit that holds it. Nothing in this feature is owed to a later pass.

**Declined, not fixed (two defects).** (1) F15 — `packages/llmwiki-kg/ts/src/mcp/union.ts:50-51` states the union advertises “17 names instead of 18” while the union this feature serves is 31; the prose is stale, and correcting a KG doc comment is outside this feature's edit surfaces. (2) On a no-database deployment `read_page` and `wiki_status` settle a named Stack to the row backend before consulting `isDatabaseConfigured` and then fail on the vendored default DSN — reproduced at base dist as `connect ECONNREFUSED 127.0.0.1:5432`. Pre-existing, outside this change, reported here rather than repaired.

**Undelivered by decision:** the L6(c) counter census finding — `.github/scripts/docker-images-check.sh:97-104` still records the union's 30 names at base and will fail with `served but unrecorded: list_pages` after the next image build, and its own prose (`:228`, `:277`, `:283`, `:291`) already says 28 while the array carries 30. It is a CI/delivery artifact outside this feature's edit surfaces, so it is documented in L6(c) and left for whoever owns that gate.

### L8 — the tenth counter, and the commit that closed it

**Fase 4 came back `NOT CERTIFIED`, and two of its failures were this feature's.** The environment's certification run returned `tier=backend-unit exit=1 passed=8354 failed=15 skipped=19 identified=17` and `backend-db exit=1 passed=684 failed=15`. Two failures were NEW and unadjudicated, both assertions of one file, `test/artifact/docker-images-check-union-record.test.ts`, with these two messages verbatim:

```
records one name per expected tool, not fewer: expected [ compile_wiki, export_okf, ...(28) ] to have a length of 31 but got 30   (:72:88)
served but unrecorded: expected [ list_pages ] to deeply equal []                                                                (:81:90)
```

**The measurement the Chief cancelled, and why cancelling it lost nothing.** The BASE-vs-BRANCH tier run was aborted by order before `test:unit` started, so the only cost paid was `corepack pnpm install --frozen-lockfile` at exit 0 plus a throwaway container. The classification is by construction, not by measurement: at `c625254a` the inventory held 30 and the record held 30, so the test passed; at `fb7dea17` the inventory holds 31 and the record held 30, so it failed — two files of one repository, no database, no image, no environment. The base worktree created for that run stays at `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/base-c625254a`, detached at `c625254a040bed584c59fe8de57bf7e422b09ecf`, clean, and is not deleted.

**The fix: `0cce07c5`** — `fix(ci): record list_pages in the image union gate`. ONE file, `git show --numstat` = `1	1	.github/scripts/docker-images-check.sh`, inserting `list_pages` between `lint_wiki` and `list_pending_resolutions` (`.github/scripts/docker-images-check.sh:99`) so the record goes 30 → 31 and the array stays alphabetical inside its wiki block. The stale prose counts in that file (“the 30 names” at `:28` and `:84`, “the 28 recorded names” at `:228`, `:277`, `:283`, `:291`) were ALREADY false before this change and stay untouched: this change fixes only what our change made false.

**The Lead's measurements after the fix, each with its exit code:**

- `corepack pnpm exec vitest run test/artifact/docker-images-check-union-record.test.ts test/mcp/union-inventory-matches-registries.test.ts packages/api/src/parity/flow-surface-parity.test.ts test/mcp/no-graph-inventory.test.ts` → **exit 0**, `Test Files 4 passed (4)`, `Tests 22 passed (22)`.
- `bash -n .github/scripts/docker-images-check.sh` → exit 0.
- `awk '/^UNION_TOOL_NAMES=\($/{f=1;next} f&&/^\)$/{f=0} f' .github/scripts/docker-images-check.sh | wc -w` → **31**.

This correction pass re-ran the failing suite alone at `0cce07c5` (`corepack pnpm exec vitest run test/artifact/docker-images-check-union-record.test.ts`) → exit 0, `2 passed (2)`, and re-measured the record with the `awk`/`wc -w` line above → 31.

**The live `/mcp` re-capture was DELETED from this Lead's scope by the Manager**, because the environment Manager owns that handshake measurement (31 tools plus the symmetric difference `{list_pages}` against the foreign contract). Recorded here as a deletion, not as a measurement: this Lead performed no re-capture and claims none.
