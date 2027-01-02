# The KG MCP surface: one published image, one `/mcp` policy, and the shapes this is not

Maintainer reference. This page is repo-facing (plain `.md`, not published on the
Mintlify site) and exists because several shapes were asserted in review that the code
does not have. It records the real shape of the surface the repository publishes, the one
authentication policy that surface carries, the listener `serve` mode binds for itself,
and the second Dockerfile that ships nowhere.

Every claim below is cited by `path:line`. Where a claim is not cited, this page does
not assert it.

## One published image, two modes, one endpoint

The repository publishes **exactly one** container image, the root `Dockerfile` (226
lines, three stages — `FROM … AS build` at `:47`, `prod-deps` at `:113`, `runtime` at
`:148`). It documents one port, `EXPOSE 4173` (`Dockerfile:214`), and one entrypoint,
`ENTRYPOINT ["/usr/local/bin/entry.sh"]` (`Dockerfile:226`).

`docker/entry.sh:91-104` turns that entrypoint into two modes and nothing else:

| How it is started             | What runs                                                              | What is served                                    |
| ----------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| `docker run <tag>` (default)  | `node /app/dist/api.js serve` (`docker/entry.sh:104`)                   | MCP over **stdio** — the union of all 40 tools    |
| `LLMWIKI_MODE=host`           | `node /app/dist/api.js host --port $LLMWIKI_PORT` (`:84`, `:86`)        | viewer + graph + MCP at `/mcp`, default `4173` (`:81`) |
| an explicit command           | run verbatim (`docker/entry.sh:91-95`)                                  | whatever that command serves                      |

Both modes start from one function, `createUnionMcpServer`
(`packages/api/src/host/mcp-union.ts:137`): the wiki's own server plus
`registerKgToolsOn`. An image that advertises one tool set over stdio and another over
HTTP is the defect this shape exists to close, one transport at a time.

**How each mode finds its database, and which name wins.** The operator is told to publish
`AKS_DATABASE_URL`, and the graph resolves ONE connection string from it: `DATABASE_URL` (trimmed,
non-empty) wins, `AKS_DATABASE_URL` (trimmed, non-empty) is its fallback, and the vendored default
answers when neither names one. That resolution is made once, in
`packages/llmwiki-kg/ts/src/database-url.ts` (`resolveDatabaseUrl`), and every graph surface inherits
it — the read pool `db.ts` memoises, the wiki dimension's write handle, the memoised config those
callers fall back to, and the `DATABASE_URL` that `scripts/apply-schemas.sh:60` reads. Reads and
writes therefore cannot disagree about which database they use: there is one answer and one place it
is decided. `docker/entry.sh:45` carries
`export DATABASE_URL="${DATABASE_URL:-${AKS_DATABASE_URL:-}}"` — the same preserving bridge the
reference recipe has, and the reason the published name reaches the variable the server reads.
**An explicit `DATABASE_URL` always wins**; a blank or unset one falls back
to `AKS_DATABASE_URL`; a blank pair stays blank in the shell (the reference recipe's own decision)
rather than inventing a DSN, so no connection string is baked into the image — and inside the
process a blank pair resolves to the vendored default. It stands above the explicit
command branch (`:94`) and above the mode dispatch (`:98`) because the image runs its own schema
runner through that branch.

**A blank `DATABASE_URL` names nothing, on either side of the graph.** The resolver trims and tests
for non-empty, so a present-and-empty `DATABASE_URL` falls through to `AKS_DATABASE_URL` and then to
the vendored default — it is not a DSN the layer attempts. The wiki dimensions' file-versus-database
decision asks the same resolver (`isDatabaseConfigured`,
`packages/wiki/src/dimensions/activation.ts`, consumed by
`packages/wiki/src/dimensions/stack-authority.ts`), so a deployment whose only connection name is
`DATABASE_URL` is a database deployment for both reads and writes, and one that names neither is
file-backed. Measured before this unification, on the same `dist/api.js` and the same tree,
`DATABASE_URL` unset versus set to `""` was indistinguishable: identical boot, `/health` 200 with an
identical body, `GET /stacks` 500 `Internal Server Error` — the graph layer was attempting the empty
string as a DSN. That is the divergence the single resolution removes; the image-level
re-measurement belongs to the delivery step, and this page does not claim it.

**The second Dockerfile is not a deliverable.** `packages/llmwiki-kg/Dockerfile` and
`packages/llmwiki-kg/docker/` remain in the tree as a reference build that ships nowhere;
`createKgApp()` at `packages/llmwiki-kg/ts/src/index.ts:41` remains as a standalone
composition for tests, not a deliverable. The section
[The second recipe](#the-second-recipe-a-reference-build-that-ships-nowhere) below says
what that means precisely.

## The union: 40 tools, and `list_stacks` answered by the wiki

The surface is the union of the wiki's 20 tools (`WIKI_MCP_TOOL_NAMES`,
`packages/wiki/src/mcp/tool-names.ts`), which include the compile-job tool group — the two
read-only readers `compile_jobs_list` and `compile_job_status` (`packages/wiki/src/mcp/compile-job-tools.ts` —
the MCP face of `GET /api/compile/jobs` and `GET /api/compile/jobs/:jobId`, publishing those
routes' own `{ jobs }` and `CompileJobView` bodies under the fixed 50-job cap) and the write
tool `compile_job_create` (the MCP face of `POST /api/compile/jobs`: it starts the Stack's
recompile-all job through the host's acceptance seam, returns the bare `CompileJobAccepted`
body, and answers the seam's `busy` and `jobs_unavailable` refusals as JSON payloads) — and the graph's
twenty-one (`MCP_TOOLS`,
`packages/llmwiki-kg/ts/src/mcp/tools.ts`, whose five contradiction tools are declared in
`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`, whose derived veracity view is declared in
`packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.ts`, whose three override tools
`retire_relationship`, `supersede_relationship` and `supersede_document` are declared in
`packages/llmwiki-kg/ts/src/mcp/override-tools.ts`, whose `replace_document` is declared in
`packages/llmwiki-kg/ts/src/mcp/replace-document-tools.ts` and whose `compile_kg` is declared in
`packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts`), minus
the name both declare: **40 names**, with `list_stacks` advertised **once**. Those two counts are
measured, not carried: 20 is the length of the `WIKI_MCP_TOOL_NAMES` array
(`packages/wiki/src/mcp/tool-names.ts`) and 40 is the length of `EXPECTED_UNION_TOOLS`
(`test/mcp/union-inventory.ts`), which `test/mcp/union-inventory-matches-registries.test.ts`
derives from BOTH live registries with `UNION_YIELDS_TO_WIKI` applied — 20 + 21 − 1.
Four of the twenty-one graph tools are
HTTP clients of the graph API; the other seventeen work on the Stack's stored rows or through the
route handler instead — `lint_kg`,
`list_findings`, `list_contradictions` and `list_contradiction_verdicts` read them, `graph_health`
measures them, `list_link_candidates` proposes from them, `accept_finding` records one decision in
them, `resolve_contradiction` records one verdict in them, `list_contradiction_blocks` reads the
quarantine their grave judgements opened, `resolve_contradiction_block` closes one of those blocks,
`contradiction_veracity` counts the verdict rows the reader above serves, `retire_relationship`
retires one live relationship by appending an `EdgeRetired` event, `supersede_relationship` marks
one live relationship replaced by appending an `EdgeSuperseded` event, `supersede_document` marks
one live document row replaced by appending a `DocumentSuperseded` event and writing that row's
mark in the same transaction, `replace_document` replaces one live document's content in place
through the PUT's shared core, re-chunking, re-extracting and reconciling the subjects the source
no longer states, `compile_kg` compiles the Stack's knowledge graph through the whole-stack
route's own exported handler (`stackId` alone) or one document through the per-document compile
route's handler (`documentId`; `mode` `changed` by default or `all` full on both branches; `dryRun` only with
`documentId`), and does not compile the wiki; `kg_maintenance` runs
the three maintenance operations the HTTP routes own. The three
flow-parity tools are
[below](#the-three-tools-the-flow-parity-work-added); the lint and its repair path have
their own sections ([lint_kg](#lint_kg-the-report-only-lint-and-the-rules-it-can-fire),
[accept_finding](#accept_finding-the-repair-surface-that-records-a-decision)), and the
contradiction surface has its own three
([below](#list_contradictions-the-stored-contradictions-in-three-shapes),
[below](#list_contradiction_verdicts-what-the-engine-was-billed-for) and
[below](#resolve_contradiction-the-verdict-a-human-records)), and the quarantine it opens has its
own pair ([below](#list_contradiction_blocks-the-queue-a-grave-judgement-opened) and
[below](#resolve_contradiction_block-the-one-way-transition-that-closes-a-block)), and the override
path over extraction has its own section
([below](#retire_relationship-the-override-path-over-extraction)), and the supersession act beside
it has its own
([below](#supersede_relationship-the-supersession-act)), and the document axis of that act has its
own ([below](#supersede_document-the-supersession-act-on-the-document-axis)), and the replacement
of a source in place has its own
([below](#replace_document-the-mcp-face-of-the-source-replacement-put)), and the KG compile
surfaces have their own
([below](#compile_kg-the-mcp-face-of-the-kg-compile-routes)).

The collision is resolved by name, not by ordering. `UNION_YIELDS_TO_WIKI` is the single
literal `"list_stacks"` (`packages/llmwiki-kg/ts/src/mcp/union.ts:53`), and the graph's
contribution is `MCP_TOOLS` filtered on it (`packages/llmwiki-kg/ts/src/mcp/union.ts:62-63`),
so `query_stack`, `traverse_stack`, `get_entities`, `lint_kg`, `accept_finding`, `list_findings`,
`graph_health`, `kg_maintenance`, `list_link_candidates`, `list_contradictions`,
`list_contradiction_verdicts`, `resolve_contradiction`, `list_contradiction_blocks`,
`resolve_contradiction_block` and `contradiction_veracity` join the surface while the graph's
`list_stacks` does not. `retire_relationship` joins it last, as the override path over extraction,
`supersede_relationship` beside it, as the supersession act, `supersede_document` as that act's
document axis, `replace_document` as the MCP face of the source-replacement PUT, and `compile_kg`
as the MCP face of the KG compile routes (the whole Stack without `documentId`, one document with
it).
The **wiki** implementation answers, for three reasons:

1. The existing tools must not change behaviour, and the client that already talks to
   this image is calling the wiki's `list_stacks`.
2. The wiki implementation reads the wiki stack store the client already sees; the graph
   one proxies `GET ${baseUrl}/stacks`
   (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:685`), an HTTP hop per listing.
3. That hop would also make a listing depend on the graph REST surface being up, which S7
   exists to prevent.

The graph's own `list_stacks` stays registered on the standalone graph server; only this
surface yields it. A duplicated name in one `tools/list` is a defect — the client cannot
tell which implementation answers — so the exclusion happens at the source rather than by
de-duplicating the reply.

## Every graph tool's position on the ontology's two classes

A graph row carries an `ontology_verdict` (`accepted` or `rejected`, the `CHECK` at
`packages/llmwiki-kg/db/schema.sql:479-482` and `:507-509`), both classes are returned by
default, and every tool states its position on that distinction. Silence is the defect
this section closes: the three tools that return graph content carry `accepted_only`, and
the eighteen that do not say why.

| Tool | `accepted_only` in the advertised `inputSchema` | Forwarded as | Position |
| --- | --- | --- | --- |
| `query_stack` | `"type": "boolean"`, `default: false` (`packages/llmwiki-kg/ts/src/mcp/tools.ts:343-347`) | the `accepted_only` field of the `POST /aks/v1/context` body (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:544-545`) | carries it |
| `traverse_stack` | same (`packages/llmwiki-kg/ts/src/mcp/tools.ts:382-386`) | `?accepted_only=` on `GET /aks/v1/traverse` (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:616-618`) | carries it |
| `get_entities` | same (`packages/llmwiki-kg/ts/src/mcp/tools.ts:429-433`) | `?accepted_only=` on `GET /aks/v1/entities` (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:648-650`) | carries it |
| `list_stacks` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:442-457` is its whole schema) | — | excluded, with the projection that decides it |
| `lint_kg` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:462-471` is its whole schema) | — | reports both classes and returns no rows to narrow; each finding names its own class |
| `accept_finding` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:476-492` is its whole schema) | — | takes an id, never a class: it recomputes the report, looks the finding up by id, records the decision and returns no rows to narrow |
| `list_findings` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:497-506` is its whole schema) | — | returns findings, not rows: each finding names its own class, and the list applies no filter at all |
| `graph_health` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:511-520` is its whole schema) | — | excluded on purpose: a parameter that could hide one class would remove the only observability the report provides ([above](#the-health-report-measured-wide-and-served-on-both-transports)) |
| `kg_maintenance` | absent (`packages/llmwiki-kg/ts/src/mcp/tools.ts:525-553` is its whole schema) | — | takes a Stack, a mode and an optional `confirm`, never a class: its three modes operate on stored rows, and none of them selects by verdict |
| `list_contradictions` | absent (its whole schema is `stackId`, `packages/llmwiki-kg/ts/src/mcp/tools.ts`) | — | reads the contradiction rows, not graph rows: an entity finding and a relationship finding are both `kg_contradiction_findings` rows, and the table carries no verdict to narrow |
| `list_contradiction_verdicts` | absent (its whole schema is `stackId`, `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`) | — | reads the contradiction EVALUATIONS, not graph rows: one row per candidate the engine was billed for, a withheld one included, and `kg_contradiction_verdicts` carries no graph verdict to narrow |
| `resolve_contradiction` | absent (its whole schema is `stackId`, `findingId`, `status`, and the optional `reason`, `actor` and `refutedBy`, `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`) | — | six statuses record only a status and an instant on one `kg_contradiction_findings` row and touch no graph row; `refuted` retires the named relationship edge(s) by appending `EdgeRetired` events and one `ResolutionRecorded` to the event log, so it applies something without returning rows to narrow |
| `list_contradiction_blocks` | absent (its whole schema is `stackId` and an optional `status`, `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`) | — | reads the QUARANTINE rows, not graph rows: a block records that acting on a judgement was suspended, and `kg_contradiction_blocks` carries no graph verdict to narrow |
| `resolve_contradiction_block` | absent (its whole schema is `stackId`, `token`, `resolution`, `reason` and `actor`, `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`) | — | appends a `ResolutionRecorded` event and derives one `kg_contradiction_blocks` row from the fold, not a graph row: no `ontology_entities` or `ontology_relationships` row changes and there are no rows to narrow |
| `contradiction_veracity` | absent (its whole schema is `stackId`, `packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.ts`) | — | counts the contradiction EVALUATIONS, not graph rows: `kg_contradiction_verdicts` carries no graph verdict to narrow, and a parameter that hid a class would subtract rows from a population it states |
| `retire_relationship` | absent (its whole schema is `stackId`, `relationshipId`, `reason` and `actor`, `packages/llmwiki-kg/ts/src/mcp/override-tools.ts`) | — | names one live relationship row and appends an `EdgeRetired` event that the single projector marks it with: it selects no rows by verdict and returns no rows to narrow |
| `supersede_relationship` | absent (its whole schema is `stackId`, `relationshipId`, `supersededBy`, `reason` and `actor`, `packages/llmwiki-kg/ts/src/mcp/override-tools.ts`) | — | names one live relationship row and appends an `EdgeSuperseded` event that the single projector marks it replaced with: it selects no rows by verdict and returns no rows to narrow |
| `supersede_document` | absent (its whole schema is `stackId`, `documentId`, `supersededBy`, `reason` and `actor`, `packages/llmwiki-kg/ts/src/mcp/override-tools.ts`) | — | names one live document row and appends a `DocumentSuperseded` event that the same command marks it replaced with, in one transaction, reconciling the subjects only that document attributed (retiring them with the act's `reason` and `actor`, or detaching only this document's attribution when another document still supports them): it selects no rows by verdict and returns no rows to narrow |
| `replace_document` | absent (its whole schema is `stackId`, `documentId`, `content` and the optional `filename`, `reason` and `actor`, `packages/llmwiki-kg/ts/src/mcp/replace-document-tools.ts`) | — | names one live document row and replaces its content in place through the PUT's shared core, returning the `DocumentReplaceResponse` document rather than graph rows: it selects no rows by verdict and returns no rows to narrow |
| `compile_kg` | absent (its whole schema is `stackId`, optional `documentId`, `dryRun` and `mode`, `packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts`) | — | compiles the Stack's knowledge graph through the whole-stack route's own exported handler (`stackId` alone) or one document through the per-document compile route's handler (`documentId`, with `mode` selecting `changed` (the default) or `all` (full); `dryRun: true` returns the spend-brake plan), returning the route's `CompileKgResultDto`, `CompileResultDto` or `CompilePlan` body rather than graph rows: it selects no rows by verdict and returns no rows to narrow |

All three descriptions are one string, `ACCEPTED_ONLY_DESCRIPTION`
(`packages/llmwiki-kg/ts/src/mcp/tools.ts:57-60`), so the wording cannot drift between
the tools, and every graph tool's description carries `ONTOLOGY_CLASS_DISCLOSURE`
(`:40-47`): rejected items are present by default, one argument removes them, and a
rejected item is marked as such in the rendered text.

**The schema is advice; the handler is the guard.** `inputSchema` cannot enforce a
`"type": "boolean"`, and a model hands over `"false"` as text — which a truthiness test
reads as true. A present-but-non-boolean argument is therefore refused before any
request is built, with `Error: 'accepted_only' must be a boolean.`
(`packages/llmwiki-kg/ts/src/mcp/handlers.ts:72`, the refusal itself at
`packages/llmwiki-kg/ts/src/mcp/handlers.ts:80-83`, called from the `checkedStackArgs` call
sites at `packages/llmwiki-kg/ts/src/mcp/handlers.ts:535`, `:599` and `:631`). An **absent**
argument is not a refusal: it is the wide
default, and only a present one is forwarded, so a caller that omits it inherits the
route's own default instead of a value the tool invented.

**The class of a refused edge is not in the AKS payload**, so `query_stack` resolves
refused edges from the Stack's graph projection when `accepted_only` is not `true`, and
appends `UNRESOLVED_CLASS_DISCLOSURE` when that resolution was incomplete
(`packages/llmwiki-kg/ts/src/mcp/handlers.ts:454-470` is the projection read, and the keys it
resolves are `packages/llmwiki-kg/ts/src/mcp/handlers.ts:485-502`;
`packages/llmwiki-kg/ts/src/mcp/format.ts:49-52` is the disclosure). With `accepted_only: true`
the second read is not paid for at all, because every refused edge is already gone upstream.

**`list_stacks` has no `accepted_only`, and the projection is the reason.** The listing
is the `stacks` table — `STACK_COLUMNS` at `packages/llmwiki-kg/ts/src/routes/stacks.ts:66-67`,
the ordered select at `:390-396` — and a `stacks` row carries the Stack's *declaration*
plus its own metadata. The verdicts live per row in `ontology_entities` and
`ontology_relationships` (`packages/llmwiki-kg/db/schema.sql:403-404`, `:424-425`), so a
Stack listing has no class to narrow. The argument is absent rather than accepted and
ignored, and this is the same implementation the union yields
([above](#the-union-40-tools-and-list_stacks-answered-by-the-wiki)).

Two graph surfaces are not MCP tools and keep their own positions, both stated at their
own declaration rather than inherited: `GET /domain/kg/stacks/{stackId}/graph` defaults to
`false` (`packages/llmwiki-kg/ts/src/routes/stack_graph.ts:136`, the `accepted_only` member of
`StackGraphQuery`; the schema object itself opens at `:119`), and
`GET /aks/v1/export` defaults to **`true`**
(`packages/llmwiki-kg/ts/src/routes/aks/query-params.ts:160`) — the one surface whose
default differs, because the vendored AKS 0.1.0 relationship object is closed and cannot
carry the class, so a bundle holds the accepted class unless the caller asks for
everything.

### The health report: measured, wide, and served on both transports

`GET /domain/kg/stacks/{stackId}/graph/health` is the third graph surface, and the only route
that reports instead of returning rows. It is read-only, it takes no query parameters and no
body, and it answers one envelope per Stack: a scope statement plus **sixteen** axis records —
the seven it already served, `A1a`, `A1b`, `A1c`, `A2`, `A3`, `A4/entities` and
`A4/relationships`, and then the nine this feature's lint composes: `A5` orphan entity, `A6`
missing relation, `A7` duplicate entity, `A8` type undeclared and `A8` type unused, `A9`
relationship domain and range, `A10` graph cycles, and `A11` type composition per class —
each carrying its count beside the population it was measured against, with the rows
themselves named whenever there are any
(`packages/llmwiki-kg/ts/src/core/health/report.ts:62-77`, registered as
`STACK_GRAPH_HEALTH_PATH` in `packages/llmwiki-kg/ts/src/routes/stack_graph.ts`). The nine
are appended after the seven, so no position a consumer already reads moved (`:62-66`).

**The third maintenance check reports as unmeasurable, not as a zero.** Duplicate identity is
inexpressible in this schema rather than absent from the data — `unique_identity_per_stack`
forbids two rows with one identity key in a Stack, and the `fill_identity_key` trigger derives
that key from `lower(btrim(name))` — so `A7-duplicate-entity` answers `no-verificado` and its
reason names both, quoting the constraint and the trigger instead of describing them. A `0`
there would claim a search that could not have found anything, which is a false zero; the one
duplicate the schema can store is a disambiguated homonym, recorded at
`packages/llmwiki-kg/db/schema.sql:519-521` as the deliberate fix for merged names rather than a
defect.

**Three attribution directions, and none of them is ownership.** The structural zero counts
relationship rows that have no document column at all; the coverage ratio counts rows whose
two endpoints are each backed by a document set; and the evidence-presence count names the
rows that no `kg_evidence` row resolved to. The third one proves presence only: evidence is
recorded per candidate, and a relationship row is the merge of every candidate that asserted
it, so a row carrying evidence came from a set of documents and never from exactly one owning
document.

**It takes no `accepted_only`, on purpose.** The complaint the report answers is that
composition is invisible everywhere else — every graph reader filters by `ontology_verdict`
and none of them counts the split — so a parameter that could hide one class would remove
the only observability the report provides. Every figure it reports is the wide graph, and
the scope statement says so in words, naming `GET /aks/v1/export` as the surface that
defaults the other way so a reader is not left guessing which graph they are looking at.

**It is not HTTP-only any more, and the twin is the same report rather than a second one.** This
project is reached through the MCP server or the image, so an HTTP-only health report is invisible
to the client that actually consumes the product, and that is not cosmetic; the twin was a **named
follow-up** in `odd/tasks/kg-graph-health.md` (T11), because the MCP tool list is a consumer-visible
surface of its own. The flow-parity work built it as `graph_health`
([below](#graph_health-the-report-the-route-serves-reachable-over-mcp)), which imports
`measureStackHealth` and serialises what it returns
(`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:69`), so both transports answer ONE payload family
— all **sixteen** axes behind the same scope statement — instead of one composing a second report.
`lint_kg`, [below](#lint_kg-the-report-only-lint-and-the-rules-it-can-fire), stays the narrower
answer on purpose: its `axes` are the lint's nine, and it carries findings and a verdict, which this
report does not.

**What its numbers rest on.** The populations in a report are what a fixture produced: the
reachable database was schema-only and empty, so no axis population here has been validated
against a real Stack's data, and the bisected fixtures are the only source of real counts in
this delivery. Read the figures as a measurement of the schema's shape and of what the
database returns, not as a census of any production graph.

### `lint_kg`: the report-only lint, and the rules it can fire

`lint_kg` is one of the graph's twenty-one MCP tools, and the one that answers findings inside the whole
report around them (`packages/llmwiki-kg/ts/src/mcp/tools.ts:462-471`); `list_findings`
([below](#list_findings-the-bare-list-beside-the-report)) answers the bare list. It takes one required argument,
`stackId`, and nothing else — no `accepted_only`, no `limit`, no filter — and it answers one
JSON document with **three top-level keys, in this order: `findings`, `verdict`, `axes`**. The
document is the lint's own result serialised whole rather than an envelope assembled field by
field here (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:197-201`); the shape is `KgLintResult`
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:83-118`) and the literal it is built from
(`:151-168`) fixes that key order, because the field order of the object it stringifies *is* the
order on the wire. A document that listed the same fields in another order would be a second
envelope around one result, free to drift the first time the result gained a field — and it
gained one in this delivery.

**Two things narrow that serialisation, and neither is an envelope.** A finding of this Stack
that a human accepted through `accept_finding` is not reported again: the accepted ids are read
for this Stack only, their findings are dropped from `findings`, and `verdict` plus the axis
records that are measured *over* findings are recomputed from what survives — so `review` cannot
outlive the `HIGH` finding it named, and no axis counts a finding the list beside it no longer
holds (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:198-205`). `A7` and `A11` travel unchanged
because neither derives from findings. **The drop is keyed by finding id and never by rule**, so a
second finding of that same rule which nobody accepted keeps reporting — an acceptance that
silenced a whole rule would be a bug, not a decision. The read is one `select`: the report-only
pass writes nothing and takes no lock. A Stack that accepted nothing — or whose stored ids name no finding of
the current report — is answered with the aggregate's own serialisation, byte for byte.

**The key order is the wire, so a client sees what it did not see before.** `verdict` arrives
*between* `findings` and `axes` because that is where the result declares it
(`lint-stack.ts:151-168`); the key is additive — no field was removed, renamed or retyped — and
no test in this repository pinned the payload's key set before it landed (the tool's own test
reads `findings` and `axes` by name). A client that validates the tool result strictly against a
fixed list of keys will therefore see one key it has never seen; a client that reads named
fields, which is what the tool description has always invited, is unaffected.

**The `verdict` is enforced, and it is decided over the graph the compile wrote.**
`routes/ingest/verdict-gate.ts` reads it on the transaction the compile's write runs in
(`evaluateVerdictOnTransaction`, `:184`), after that write, so the lint judges the graph the compile
produced and not the graph as it stood before: a refusal rolls that write back, so no row of it
survives, and the extraction that produced those rows has already been paid for. Only a `HIGH`
threat refuses; a `MEDIUM` is consumed over MCP and never blocks an ingest. The enforcement is LIVE,
and NO shipped rule supplies the tier it reads today: the one production producer used to declare it
instead of deriving it — `kg.relationship-cycle`, whose finding writes `threat: "MEDIUM"` literally
(`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`), because nothing in this tree consumes
the declared acyclicity — so a cycle is reported and does not refuse. No severity can derive the
tier either, because
`threatOf` only falls back to `threatForSeverity`
(`packages/foundation/src/lint-threat.ts#threat-for-severity`), whose table reads `LOW` at every
severity: the axis says who must act, and a rule that decided from stored rows has already been
answered. `lintKgStack` folds its
findings into the verdict (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158`), a `HIGH` among
them would come out `review` (`packages/foundation/src/lint-verdict.ts:117`), and on the compile
route that verdict is the 409 the gate answers (`refuseUnlessClear`,
`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:385`; status at `routes/ingest/compile.ts:244`).
A fixture-annotated finding is how a test reaches the tier without a cyclic graph — never a rule
invented to reach it (S11).

The field is a
`LintVerdict<KgIdentifiedFinding>` (field at `lint-stack.ts:115`) — a discriminated union of three members,
`{ decision: "proceed", causes: [] }`, `{ decision: "review", causes: [cause, ...rest] }` and
`{ decision: "dismiss", causes: readonly T[] }`, so a verdict that looks enforced and names no
cause cannot be constructed (`packages/foundation/src/lint-verdict.ts:82-99`). `lintVerdict`
filters the findings whose threat is `HIGH` (`:117-119`): none means `proceed`, at least one
means `review` with those findings as its causes, and `dismiss` has no producer at all until a
review store exists (S5). **The field is read, and the reader is the gate named above.**
`compileChunks` extracts first, then writes the graph and reads that gate's verdict in ONE
transaction (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:305-310` is the transaction,
`:306` the write, `:307` the evaluation and `:309` the refusal), so the verdict is read from the rows
that write produced and a refusal undoes them instead of preventing them: nothing is written, and
the extraction is not refunded — the refusal's own sentence says so.

**What this paragraph said until this unit moved that commit was accurate for the code it then
described.** The ingest committed entities and relationships (`prepareIngest`) at
`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:266` and classified them afterwards
(`persistClassification`, `:271-285`) — the lines as the record cited them, before the move — so a
refusal after that commit would have left graph rows written while telling the caller the ingest did
not complete: true in the wiki dimension and a lie in this one. That was a correct description
rather than a mistake, and keeping the verdict unread was the honest answer while that order stood.
Moving that earliest commit is what made a refusal able to keep its promise, and it is no longer
outstanding. It has since moved one step further: the verdict is read inside that commit's own
transaction, over the rows it wrote, so the promise is kept by a rollback rather than by an early
exit — and the extraction is paid before the refusal can be raised.

**The absence pin (S7) is superseded the same way.** It asserted that no non-test file on the KG
ingest path named the lint verdict at all, which was the right pin only while "nothing can" was
true. It now pins CONFINEMENT and ORDER rather than silence — it fails, naming the file, on any
module other than `routes/ingest/verdict-gate.ts` that names this vocabulary, and it fails if the
gate's call stops following the provider stage or the graph write it judges — because the reader it
forbade now has to exist, in that position. That a refusal writes nothing is a different class of
evidence, pinned against the database in `routes/ingest/compile-verdict-refusal.test.ts`.

**`HIGH` is NOT produced here today, and the tier is still declared rather than derived.**
The rule that used to declare it, `kg.relationship-cycle`, writes `threat: "MEDIUM"` literally
(`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`), so a Stack whose
stored relationships close a declared-acyclic cycle gets the finding reported and its run proceeding
rather than `verdict.decision === "review"`. The read site is unchanged and would answer a `HIGH`:
`lintKgStack` composes the verdict by calling `lintVerdict`
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158` is the call site, not the read site), and
`lintVerdict` is where the tier is read: it filters on `threatOf(finding) === "HIGH"`
(`packages/foundation/src/lint-verdict.ts:117`) and returns `review` with that finding as its cause.
Every rule takes the default its severity implies — `info -> LOW`, `warning` and `error -> MEDIUM`
(`packages/foundation/src/lint-threat.ts:94-98`) — so no shipped rule can reach the blocking tier
today, and one that declared it would be the only way to.
The fixture keeps a test able to exercise the tier without inventing a rule to reach it (S11).

**It composes nothing.** The handler calls the one aggregate entry point,
`lintKgStack(tx, stackId)` (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:131`), which is
the same function the health route calls
(`packages/llmwiki-kg/ts/src/core/health/report.ts:76`). A tool that ran the detectors itself
would be a second composer, free to decide a Stack was judged by fewer rules than the route
judged it by. The dispatch hands it the **unresolved** dependencies, because this tool reads
stored rows rather than sending a request (`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:74-77`).

**One finding shape: eight required fields, one optional axis, and the id the report stamps.**
`rule`, `severity`, `tier`, `class`, `subject`, `message`, `engine` and `assumption` are
required and readonly (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:193-240`, members at
`:195-225`), and the composed report serves each of them as a `KgIdentifiedFinding` — the eight
fields unchanged plus the `id` `accept_finding` accepts
(`packages/llmwiki-kg/ts/src/core/lint/findings.ts:254-257`). `severity`
is the wiki linter's three — `error`, `warning`, `info` (`:123`) — and is never a provenance
tier. `class` is `entity` or `relationship` (`:143`), because this schema carries no
discriminator column: a row's class is the table it lives in, and a count of "findings" over a
graph with two classes is a number whose unit is unknown. The ninth, `threat`, is **optional
on the type only** (`:239`): an absent value means "the default my severity implies", the
blocking tier is reachable only by a rule that declares it, and because `JSON.stringify` omits
a field that is not there, a finding whose rule declares no `threat` leaves it out of this payload.
One rule does declare it: `kg.relationship-cycle` writes `threat: "MEDIUM"` literally
(`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`), so a Stack whose stored relationships
close a declared-acyclic cycle serialises the field — at the tolerable value, which is why the
verdict below is not reached — and no severity could stand in for it —
`threatForSeverity` maps `info -> LOW` and `warning`/`error -> MEDIUM`
(`packages/foundation/src/lint-threat.ts:94-98`) while `threatOf` (`:124-125`) fills only what a
rule left absent. `lintKgStack` composes the verdict by calling `lintVerdict`
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158` is the call site, not the read site),
whose `threatOf(finding) === "HIGH"` filter (`packages/foundation/src/lint-verdict.ts:117`)
returns `review` for a finding that declares the blocking tier — which no shipped rule does today —
and that decision is the one the compile route answers as `409`
(`packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:244`).

**The questions a finding owes and the `res_` token that holds it are a published consumer contract of their own: see [Finding questions and the run token](finding-questions-contract.md).**

**Every finding carries a `tier`, and today every finding is `deterministic`.** The tier
answers a different question from the severity: not how bad the finding is but whether it can
be reproduced. `deterministic` means it follows from stored rows alone, with no model in the
loop; `provider-judgement` and `derived-view` are named in the union and emitted by nothing
yet (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:134`). The field is required rather than
optional (`:199`) because a missing tier reads as "unknown provenance" in a report where every
other finding has one.

**Every finding names the engine that produced it and the assumption it rests on.** The two
fields are required and readonly, and they answer a question neither the severity nor the tier
can answer: what KIND of claim is this, and how far does it reach. `engine` names one of exactly
two reasoning systems — `semantic` or `deterministic`
(`packages/llmwiki-kg/ts/src/core/lint/findings.ts:163`) — and `assumption` is one of two,
`closed-world` or `open-world` (`:178`). Neither is part of a
finding's identity: the id hashes an explicit `[stackId, rule, class, subject, message,
occurrence]` (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:82`), so relabelling a rule
onto another engine does not rename a finding a consumer already holds — pinned by
`core/lint/finding-id.test.ts`, which derives one `kgf:` id for the same content under both
engine values.

**Closed-world presence says absence is a violation; open-world entailment says absence is not
evidence.** A closed-world finding is about a value that something in this graph requires and
does not hold — the reading `sh:minCount` states — so the missing value IS the defect. An
open-world finding is about a value that follows from what is stored, and an unknown thing may
exist where this graph cannot look, so it claims nothing about what is missing: an absent owner
is not an inferred owner. That is why every entailment is open-world by construction, and why
the two must never share one list unlabelled — mixing them is how a missing-owner bug becomes
an "inferred fact" nobody can check. A9 is the concrete case in this delivery: the sentence it
emits is the sentence the TypeScript rule emitted, and only the assumption beside it reads the
same — because both expressions belong to the one deterministic engine, and what changed when
the rule moved onto shapes was the validator, never the reasoning.

**Two engines, not four.** `shacl` and `typescript` were two labels for one reasoning system: a
declared constraint over stored rows, evaluated either by this package's code or by a shapes
engine. The axis that actually separates that from an entailment is `assumption`, not `engine`,
so collapsing the label loses nothing. `owl` was worse than redundant — nothing here declares an
axiom or invokes a reasoner, so the value claimed a capability this system never adopted, which
is exactly the invented field the `x-source` pin forbids elsewhere. `jev` named a library rather
than a reasoning system, and it folds into `semantic`.

**Which engines exist today, and nothing more.** Seven rules answer `deterministic` and say so —
A5's two, the orphan and the rejected-only state (`packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts:244`,
`:272`), A6 missing relation
(`packages/llmwiki-kg/ts/src/core/lint/missing-relation.ts:268`), A8's two rules and A10's two
(`packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts:108`,
`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:125`) — and all seven are
`closed-world`, because every one of them treats a row nobody stored as a defect. A9 answers
`deterministic` too (`packages/llmwiki-kg/ts/src/core/rdf/rules.ts:85`), `closed-world` as well,
because a shape over the same declaration is the same engine expressed another way.

**`semantic` is the one value with no emitter in this dimension today.** The classifier's
answers are stored as columns (`jev_choice`, `jev_confidence`, `jev_model`) rather than served
as lint findings, and the semantic pipeline in `packages/llmwiki-kg/ts/src/core/semantic/`
assesses claim pairs (`assess.ts`) without composing a `KgFinding`: no rule in
`core/lint/` reads a JEV verdict. So the slot is defined and unproduced, and it stays in the
union because a reader who one day receives a `semantic` finding must not have to guess what it
means. An unproduced value is named as unproduced, never left for a reader to infer from
silence.

**The nine records, in this order**
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:157-167`): `A5-orphan-entity`,
`A6-missing-relation`, `A7-duplicate-entity`, `A8-type-undeclared`, `A8-type-unused`,
`A9-relationship-domain-range`, `A10-graph-cycles`, `A11-type-composition/entities`,
`A11-type-composition/relationships`. Each carries its `count`, the `population` it was
measured against, and either a `populationLabel` naming that population or the `reason` it
could not be measured (`packages/foundation/src/health-report.ts:132`). The populations are
the **wide** graph — every ontology verdict class — and every label says so
(`packages/llmwiki-kg/ts/src/core/lint/axis-identity.ts:40-43`,
`packages/llmwiki-kg/ts/src/core/lint/type-consistency-axis.ts:68-70`), which is the same
position the health report takes.

**The ten rules, with the severity and the engine each ships.** Two of these ten ship
`error`: `kg.relationship-required-missing` and `kg.relationship-max-count-exceeded`, which both
DECLARE their threat as `HIGH` because a Stack whose graph does not meet a count its own declaration
states — short of the minimum, or past the maximum — refuses every compile until a human rules on
the document being ingested. The other eight are read-only: four `warning`s — three describing a graph the declaration cannot describe, and
one naming connections the declaration refused — and four `info`s, observations an agent can act on
without a defect to name. The package's other
error` rule is `kg.semantic-contradiction` — tier `provider-judgement`, the contradiction engine's —
and it is not one of these eight; the rule-registry paragraph below names it.

| Rule id | Severity | Engine | Class | Fires when | Declared at |
| --- | --- | --- | --- | --- | --- |
| `kg.orphan-entity` | `info` | `deterministic` | `entity` | an entity has no relationship row naming it on either side | `packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts:81`, `:231-247` |
| `kg.orphan-entity-rejected-only` | `warning` | `deterministic` | `entity` | at least one relationship row names the entity and not one of them carries the `accepted` verdict, so its only connections are claims this ontology refused | `packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts:90`, `:261-277` |
| `kg.missing-relation` | `info` | `deterministic` | `relationship` | two entities share a source chunk and no relationship connects them; one finding per pair per chunk | `packages/llmwiki-kg/ts/src/core/lint/missing-relation.ts:57`, `:253-270` |
| `kg.type-undeclared` | `warning` | `deterministic` | the class of the value | a stored `type` is not declared in the index ontology | `packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts:75`, `:191-200` |
| `kg.type-unused` | `info` | `deterministic` | the class of the declaration | a declared type has no row using it | `packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts:78`, `:210-219` |
| `kg.relationship-domain-range` | `warning` | `deterministic` | `relationship` | a relationship joins a `(from, to)` pair outside the domains and ranges declared for its type | `packages/llmwiki-kg/ts/src/core/rdf/rules.ts:35`, `:67-88` |
| `kg.relationship-required-missing` | `error` | `deterministic` | `entity` | an entity of a type the Stack's ontology states a `requirements` count for carries fewer edges of the named relationship type than its `minCount`; threat `HIGH`, declared by the rule | `packages/llmwiki-kg/ts/src/core/rdf/rules.ts`, `packages/llmwiki-kg/ts/src/core/rdf/validate.ts` |
| `kg.relationship-max-count-exceeded` | `error` | `deterministic` | `entity` | the same entity class over the OTHER bound: it asserts more edges of the named relationship type than the requirement's `maxCount`, and the sentence states the count asserted, the maximum declared and the difference, never a remedy; threat `HIGH`, declared by the rule | `packages/llmwiki-kg/ts/src/core/rdf/rules.ts:225`, `:338-377`, attributed at `packages/llmwiki-kg/ts/src/core/rdf/validate.ts:341`, `:361` |
| `kg.ontology-acyclicity-undeclared` | `info` | `deterministic` | `relationship` | once per Stack, while the ontology declares no acyclic relationship type: the record `A10` measures is a refusal, which is what makes the silence the only thing to report | `packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts:92`, `:239-249` |
| `kg.relationship-cycle` | `warning` | `deterministic` | `relationship` | the stored edges of a relationship type the ontology declares acyclic form a cycle: one finding per strongly connected component, naming the type and the full ordered path | `packages/llmwiki-kg/ts/src/core/rdf/rules.ts:98`, `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:111-129` |

**A record is not the same thing as a rule.** `A11` type composition is measured into two
records and declares no rule, because a declared type at zero is already `kg.type-unused` and
a second rule over one fact would report the same collision twice inside one report
(`packages/llmwiki-kg/ts/src/core/lint/type-composition-axis.ts:6-13`). `A10` is the other
case, and its rule changes with the declaration: while the ontology declares no acyclic
relationship type the record refuses and emits nothing, so the one `info` an agent can act on
is `kg.ontology-acyclicity-undeclared`; once a type is declared acyclic the record measures,
and each cycle found is a `kg.relationship-cycle` finding naming the type and the path.

**A9 is a shapes engine now, and its shapes come from the Stack's own declaration.** The
projection states one node per stored row under one fixed vocabulary (`ex:` is
`https://llmwiki.dev/kg#`), and entity types and relationship types get a namespace each
(`packages/llmwiki-kg/ts/src/core/rdf/projection.ts:93`, `:96`), so no shape can reach the
other kind through RDF punning. Superseded relationship rows are projected as the SQL path
reads them and carried as `ex:supersededAt` rather than dropped, because supersession is not
absence. For every relationship type whose declaration carries a domain or a range,
`buildShapes` emits one `sh:NodeShape` targeting that relationship type, with one property
shape per endpoint: `ex:from` constrained against the declared domains and `ex:to` against the
declared ranges, each stated as `sh:node [ sh:or ( sh:class ... ) ]` rather than `sh:in` — an
endpoint's value is an entity IRI, and a list of type names could never match it
(`packages/llmwiki-kg/ts/src/core/rdf/shapes.ts:231`). `sh:nodeKind sh:IRI` sits on both
endpoints (`:167`), stating the invariant the projection already holds rather than a
constraint the Stack chose. Declared subtypes travel as `rdfs:subClassOf` edges between type
classes (`:215`), so a `STARTUP` satisfies a domain declared on `COMPANY`; those same quads are
validated with the DATA graph too, because `sh:class` closure is evaluated there and not in
the shapes graph (`packages/llmwiki-kg/ts/src/core/rdf/validate.ts:260`) — one function, two
graphs, no second statement of the hierarchy, and no second validator to disagree with it (S2).
`detectRelationshipConsistency` calls that one function and returns its findings, and the
pairwise TypeScript comparison it replaced was deleted in the commit that wired it
(`packages/llmwiki-kg/ts/src/core/lint/relationship-consistency.ts:112`).

**A `requirements` entry becomes a shape over the ENTITY, and a count is what states it.** Where a
`relationships` entry says what an edge may connect, a `requirements` entry says how many edges an
entity of one type must carry
(`packages/llmwiki-kg/ts/src/core/ontology-requirements.ts`), so `buildShapes` emits a second kind
of `sh:NodeShape`: its `sh:targetClass` is the declared ENTITY type and its property shape carries
`sh:path` set to the relationship TYPE, `sh:minCount` always and `sh:maxCount` only when the
declaration bounds the count (`packages/llmwiki-kg/ts/src/core/rdf/shapes.ts`). Only the OUTGOING
direction is expressible this way — counting edges that point AT an entity needs `sh:inversePath`
and a different projection, which this version excludes. The projection states no forward triple
from an entity to its own edges (an edge states `ex:from` and `ex:to` on the RELATIONSHIP node), so
`validate.ts` derives `<entity> <type/relationship/R> <target>` for exactly the types a requirement
counts and adds those quads to the DATA graph, the same way it carries the subtype hierarchy there.
A result is attributed by its constraint COMPONENT rather than by the pair logic — two counts, two
rules, each sentence naming its own fact. A min-count result becomes
`kg.relationship-required-missing` with the shortfall's sentence; a max-count result becomes
`kg.relationship-max-count-exceeded` with the excess's, which names the count the graph asserted, the
maximum the declaration states and the difference between them. Both are subject the entity's stored
NAME, both declare `HIGH`, and every other result keeps the attribution it had — a cardinality result
can never arrive as `kg.relationship-unattributed-result` (the focus node is an entity this
projection holds) and never as A9's pair verdict, and a domain-and-range result never arrives as
either count rule. The KIND is read from the component and never from the arithmetic: the engine
already stated which bound the focus node crossed, so comparing the observed count against `minCount`
would be a second answer to a question the report answered.

**What the shapes do not do is part of the contract, stated as plainly as what they do.**

- **Nothing declared, no shape (S4).** An entity or relationship type that declares nothing gets
  no shape: there is no catch-all shape, no `sh:closed` and no default target, and a constraint
  leaving both sides empty says nothing, so a shape for it would invent a requirement its Stack
  never adopted. Free-form rows keep the general validation they already had, and nothing forces
  them into an ontology.
- **No OWL and no reasoning (S5).** Nothing here declares an OWL axiom, infers a fact or closes a
  class; the only hierarchy stated is the one the declaration already carries, reproduced and
  never extended. The axioms the declaration can state are acyclicity and antisymmetry,
  each measured over stored edges rather than inferred by a reasoner.
- **No transitivity (S5).** A `RelationshipConstraint` carries a type, its domains and its ranges
  and nothing else, so no relationship type can be declared transitive and no chain is collapsed
  into a direct edge: "A requires B, B requires C" says nothing here about "A requires C", and
  the graph reports nothing about it. `acyclicRelationshipTypes` is a separate key and states
  acyclicity only: it says a chain of a declared type may not close on itself, never that a chain
  is a direct edge, and its twin `antisymmetricRelationshipTypes` states antisymmetry only: two
  live edges of a declared type in opposite directions cannot both hold, which likewise says
  nothing about transitivity. The declaration is per Stack, and it also decides contradiction
  retrieval: opposite-direction edges of a declared antisymmetric type become contradiction
  candidates for the semantic contradiction engine, while an undeclared type never pairs this way.
  A pair that becomes a candidate this way is classified `inverted_ordering` by the deterministic
  guard rather than left to the model: one predicate the Stack declares antisymmetric, asserted
  `A -> B` and `B -> A` over the same unordered endpoint pair, is a structural either/or. It is a
  member of `CONTRADICTORY_CLASSIFICATIONS`, so it is reported as a contradiction like
  `direct_contradiction`, keeps the model's severity band unchanged, and its policy base
  recommendation is `human_review`.
- **No SPARQL endpoint and no triplestore (S6).** The data graph and the shapes graph are built
  in memory per call from `select` reads, validated and dropped; the whole delivery adds two
  libraries, `n3` and `rdf-validate-shacl`, and no service to deploy or operate.

**A result the shapes engine cannot attribute is reported, not counted.** A generated shape
targets a projected relationship, so nearly every result resolves to the `(type, from type, to
type)` triple A9 states — but a relationship whose endpoint belongs to another Stack is
projected while that endpoint is not, and the shape then judges a node the adapter cannot
resolve to a pair. Each such focus node becomes a finding of its own rule,
`kg.relationship-unattributed-result`, severity `warning`, subject the focus node
(`packages/llmwiki-kg/ts/src/core/rdf/rules.ts:44`, `:116-129`), because a violation that
vanished into a counter would be the dropped-row failure this projection exists to prevent.
That id is deliberately not A9's: a caller filtering on `kg.relationship-domain-range` must be
able to see that a coverage diagnostic is not a verdict about its declaration. It is a served
finding like any other, so `accept_finding` records a decision about it: the rule registry
classifies all fourteen rules the lint can fire — this diagnostic, `kg.relationship-cycle`, the
declared-requirement rule, the `kg.semantic-contradiction` the contradiction engine reports and the
`prose-contradiction` rule the prose pass reports
included — and the acceptance is keyed
by finding id, so a rule whose subject names no stored row
is still acceptable (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:210`). A rule id the
registry does not classify is answered by name through the one helper that spells that refusal
(`:448`), so a rule that arrives unclassified is refused as a code, never quietly dropped.

**One refusal, and a second that refuses only while nothing is declared.** `A7-duplicate-entity`
**cannot fire**: an exact duplicate is unrepresentable under `unique_identity_per_stack` and the
`fill_identity_key` trigger, so no query over stored rows could find one, and the record carries
the shipped reason instead of a `0` that would claim a search which could not have found anything
(`packages/llmwiki-kg/ts/src/core/lint/axis-identity.ts:69-82`,
`packages/llmwiki-kg/ts/src/core/lint/duplicate-entity-axis.ts`). `A10-graph-cycles` refuses on a
condition of the DECLARATION rather than of the schema: while no relationship type is declared
acyclic there is no graph to measure — a cycle in a symmetric, directional or unspecified
relation is not a defect at all — so no type can be selected for a trail and the record ships
`the ontology declares no acyclic relationship type, so cycle validation is unavailable`
(`packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts:53-54`). That is the default, and it is not
a verdict about the rows: `A10` never reads an absence of cycles as a declaration of acyclicity.

**Declare one and the same axis measures.** `acyclicRelationshipTypes` names the relationship
types the Stack asserts acyclic, and `A10` then walks the stored edges of those types only — an
edge of a type nobody declared can never contribute. `measured-empty` says the declared types
hold no live edge, a `0` over a non-empty population states which types were searched and that
superseded edges were left out (`packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts:77-82`), and
a cycle is one `warning` whose message names the type, the whole ordered path and that the axiom
for that type is declared — `declared acyclic relationship type "<TYPE>" forms a cycle: <id1> ->
<id2> -> ... -> <id1>` — because "a cycle was detected" cannot be acted on. The walk is a
traversal over the projection, never an entailment: nothing here declares an OWL axiom, derives
`A→C` from `A→B→C`, or reuses the traversal as a reasoner.

**A superseded relationship is history, so it never participates.** A cycle is computed over the
edges the model currently asserts, and a row carrying `superseded_at` is a retracted claim, so a
cycle that closes only through one is not reported — it is a defect the human's own supersession
already removed. The exclusion lives in the cycle detector and not in the RDF projection, which
keeps projecting superseded rows because `A9`'s population depends on them.

**An axis whose ontology declaration is missing is refused with its reason, not reported as
zero.** A Stack may carry no ontology at all, and then the declaration an axis would judge is
absent:

- `A8`'s two records say `the index declares no ontology, so declared-versus-used types cannot be compared`
  (`packages/llmwiki-kg/ts/src/core/lint/type-consistency-axis.ts:61-62`);
- `A9` says `the index declares no ontology, so no domain or range can be judged`, and — with
  an ontology present that constrains no relationship type — `the index declares no relationship domain or range, so no pair can be judged`
  (`packages/llmwiki-kg/ts/src/core/lint/relationship-consistency-axis.ts:48-49`, `:52-53`);
- `A11`'s two records say `the index declares no ontology, so per-type composition cannot be named`
  (`packages/llmwiki-kg/ts/src/core/lint/type-composition-axis.ts:87-88`).

`refusedAxis` fixes `count` and `population` at `0` and the state at `no-verificado`
(`packages/foundation/src/health-report.ts:327`), and the shared state union defines that
state as "could not be measured at all, and `reason` says why — it is never a zero wearing a
different name" (`:102-110`). That sentence is why the reason is the whole product of a
refused record, and why a reader must never read one as a clean result.

**The tool writes nothing, calls no model, and has no repair path.** Every detector and every
measurement issues `select`s and the aggregate issues none of its own
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:46-47`). There is no `--fix`, no apply
mode and no correction path, by design: a linter that repaired what it found would make its
own next report unverifiable. The repair path is a different surface, `accept_finding`
([below](#accept_finding-the-repair-surface-that-records-a-decision)), which the lint does not
know exists and cannot call. The property is pinned rather than promised — a test
fingerprints every table the lint reads before and after a run and asserts byte equality
(`packages/llmwiki-kg/ts/src/core/lint/lint-report-only.test.ts`) — and the tool's own
description ends on the wiki dimension's sentence, unchanged: `No LLM call, and nothing is written.`
(`packages/llmwiki-kg/ts/src/mcp/tools.ts:120-144`).

### `accept_finding`: the repair surface that records a decision

`accept_finding` is the graph's sixth MCP tool and the only one about acting on a finding
(`packages/llmwiki-kg/ts/src/mcp/tools.ts:474-493`; its whole schema is `:476-492`). It takes
`stackId` and `findingId` and nothing else — no finding object, no rule, no action — because
the id is the only value that crosses from the report to the repair path. Like `lint_kg` it is
served from the Stack's stored rows and not from `baseUrl`: the dispatch hands it the raw
dependencies (`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:78-81`) and it recomputes the report
with the same aggregate entry point (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:453-455`)
through the handle the caller injected or the package's own pool
(`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:697-705`).

**It is the one writer of a DECISION, and it writes one row.** (`kg_maintenance` is the other
writer in this dimension and a different kind of thing: it runs the maintenance operations the HTTP
routes own, so a `reclassify` or a `synthesize` mode writes classifications and descriptions and a
confirmed `prune` deletes classification-log events — never an acceptance, and never through this
table.) A well-formed request that
names a finding of the current report is recorded in `kg_finding_acceptances`, keyed
`(stack_id, finding_id)` — Stack-scoped even though the id currently carries the Stack, because
two Stacks sharing a finding must not silence each other — by
`packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts`. The write rides its own
transaction: the advisory lock is `pg_advisory_xact_lock` taken as that transaction's first
statement, so the lock and the insert are one handle and therefore one DSN by construction. The
answer is `outcome: "accepted"`, and the detector never learns of it.

**All fourteen rules the registry names are accept-capable, and a rule outside them is still refused
by name.** The acceptance is keyed by finding id, so it needs no row to land on; what the rule
registry records is which row anchor a rule would have needed — for `kg.relationship-cycle` a
cycle key over the edges of a type the declaration calls acyclic, for
`kg.relationship-unattributed-result` the focus node of a result this projection could not resolve,
neither of which any single row carries. It is a total map over the fourteen rule constants — a rule
added to that union without an entry is a compile error
(`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:210`) — and the totality is guarded by a test
and not by that union alone: a case derives the exported `KG_*_RULE` constants from the package's
own sources and requires the registry's keys to be exactly that set, so a fifteenth rule nobody
registers fails at build time instead of refusing a served finding. A rule id the registry does not
classify still answers `unsupported_finding_rule:<rule>` (`:135-137`) rather than being stored in
silence. That guard sits on the registry and not on the report for one reason: a lint rule that
arrives with no entry must fail LOUDLY, because an acceptance recorded against a rule this surface
cannot classify would be a decision nobody could name afterwards.
The refusals that remain, each an exact token with its own named constant
(`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:112-124`):

| Reason | When it is answered |
| --- | --- |
| `finding_not_found` | no finding in this Stack's recomputed report carries the id — the data moved, or the id came from another Stack |
| `malformed_finding_id:<id>` | the value is not a `kgf:` id and sixteen lowercase hex characters, so no finding could ever have carried it |
| `unsupported_finding_rule:<rule>` | the finding matched a rule id the anchor registry does not classify — no rule the lint fires is in that state today, and the totality case above keeps it that way |
| `subject_ambiguous` | a row-anchored rule — `kg.orphan-entity` and its rejected-only sibling, whose subjects are entity names — names a subject that zero rows or more than one carry |

**The id is derived from the finding's own content, and nothing stores it.** `findingId` is
`kgf:` plus the first sixteen hex characters of the sha256 over the canonical JSON array
`[stackId, rule, class, subject, message, occurrence]`
(`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:82`), where `occurrence` is the 0-based
index of a finding among findings sharing one `(rule, class, subject, message)` tuple; the
composed list is stamped once, after every rule has spoken
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:144-150`,
`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:100`). A stale id therefore names no
finding rather than a different one, and the answer is `finding_not_found`.

**`repaired` and `accepted` stay distinguishable.** The payload carries `findingCount` beside
`acceptedCount` (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:281-296`), in the same seven
keys for both outcomes: an accepted finding keeps
`findingCount` at the report's own length and sets `acceptedCount` to the Stack's stored total
after its insert, so `acceptedCount + 1` holds literally — and a second acceptance of the same id
answers that same total rather than one more, because the id is the key. A repaired finding would
leave both unchanged and be absent from the next run. This surface does not answer `repaired`: one
call cannot prove an absence the next run has to show.

**`verified` is not an acceptance store, and nothing here touches it.** The row this call writes
lives in `kg_finding_acceptances` and in no other table — no entity row, no relationship row and no
`verified` flag (`packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts:161-166`). Flipping
`verified` instead would be a different judgement about the graph, and it would carry two permanent
consequences: it changes which rows a `?verified_only=true` export returns
(`packages/llmwiki-kg/ts/src/routes/aks/export.ts:84`, the parameter and its `false` default at
`packages/llmwiki-kg/ts/src/routes/aks/query-params.ts:144`), and it pushes the row into
`refused_verified` for every later reclassify run
(`packages/llmwiki-kg/ts/src/routes/reclassify/run.ts:126`). So the two never share a column: an
acceptance records a human's decision about a finding, and `verified` stays exactly what the
graph's own classification made it.

**The linter still cannot write.** The acceptance is written by this call and by nothing the
report runs: `packages/llmwiki-kg/ts/src/core/lint/lint-report-only.test.ts` fingerprints every row
the lint reads before and after a run and asserts byte equality, and the write path above lives in
a module the lint never imports. `No LLM call, and nothing is written.` remains `lint_kg`'s own
sentence, and it is the one sentence this tool may not carry.

### The tools the flow-parity work added, and the contradiction reader

The flow this repository is reached through — ingest, lint, findings, decisions, health,
maintenance — has to be reachable over MCP as well as over HTTP (S2), so the registry gained three
names. Each states what it is NOT as plainly as what it is, because every one of them sits beside a
sibling a client could mistake it for.

Three more — `list_contradictions`, `list_contradiction_verdicts` and `resolve_contradiction` —
arrived with the contradiction engine rather than with the flow-parity work, and they are
documented in this section for the same reason: `list_contradictions` sits beside `list_findings`
and answers a different population, so a client that mistook one for the other would read lint
findings where it asked for stored contradictions; `list_contradiction_verdicts` sits beside
`list_contradictions` and answers the EVALUATIONS rather than the findings, so a client that
mistook one for the other would read a withheld judgement as a contradiction it has to resolve; and
the resolver sits beside `accept_finding` and records a verdict about a row the lint does not
derive, so a client that mistook one for the other would believe a contradiction had been repaired.

Two more arrived with the quarantine, and they are the answer surface rather than a fourth
population: `list_contradiction_blocks` sits beside `list_contradictions` and answers the BLOCKS a
grave judgement opened — not the judgements — and `resolve_contradiction_block` sits beside
`resolve_contradiction` and closes one of those blocks, so a client that mistook the finding
resolver for the block resolver would record a verdict that leaves the run withheld.

#### `list_findings`: the bare list beside the report

`list_findings` answers one Stack's current lint findings as a JSON array and nothing else
(`packages/llmwiki-kg/ts/src/mcp/tools.ts:495-507` is its whole entry, the handler at
`packages/llmwiki-kg/ts/src/mcp/list-findings.ts:72`). It takes `stackId` and no other argument,
and the dispatch hands it the raw dependencies rather than the resolved ones
(`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:82-85`) for `lint_kg`'s reason: it answers from stored
rows instead of sending a request. The findings are `lintKgStack`'s own, serialised
(`packages/llmwiki-kg/ts/src/mcp/list-findings.ts:85-86`), so there is one composer here and not a
second one.

**The acceptance filter is deliberately not applied here.** `lint_kg` drops the findings a human
accepted and re-measures the axes over what survives; this tool answers what the lint reports
today, including the findings this Stack has already accepted, and it says so in its own
description (`packages/llmwiki-kg/ts/src/mcp/tools.ts:190-199`). An acceptance records a decision
and repairs nothing, so a listing that silently hid one would answer a different question than the
one it names. A caller that wants the narrowed view calls `lint_kg`.

**A Stack id that names no row is refused, not answered empty.** Both `list_findings` and
`graph_health` resolve the Stack first (`packages/llmwiki-kg/ts/src/mcp/list-findings.ts:78`,
`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:65`) and answer the route's own sentence for an id
nothing holds, because `[]` for a Stack that does not exist tells a client the graph is clean — the
same lie `lint_kg` once told with a clean report.

#### `list_contradictions`: the stored contradictions, in three shapes

`list_contradictions` answers the contradiction findings one Stack has **stored**, as a JSON array
and nothing else (`packages/llmwiki-kg/ts/src/mcp/tools.ts` is its whole entry, the handler at
`packages/llmwiki-kg/ts/src/mcp/contradictions.ts:92`). Its HTTP twin is
`GET /stacks/:stackId/contradictions`
(`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:42`), which serves the same payload
unwrapped. Both read through ONE function, `readContradictionFindings`
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:298`), and neither composes anything:
the rows are that read's own `StoredContradictionFinding` values, serialised. A second query here
would be a second interpretation of the same table, free to disagree about a column, an order or a
Stack's tenancy.

**This is the only reader the table has.** The semantic engine judges a contradiction AFTER the
compile's write transaction has committed — a billed call that is never repeated for free — and
persists it in a second transaction (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts`).
Until this tool existed nothing in production read those rows back, so a finding was told to the
caller once, in one response body, and was unreachable afterwards. That is also why the flow's
`contradiction_cases` operation stopped being declared absent: it is served here, over both
transports (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`).

**Three shapes arrive from the one reader**, and that is the point of a single tool rather than two:
an edge pair is `class: "relationship"` under `kg.semantic-contradiction`, a node is
`class: "entity"` under `kg.semantic-type-mismatch`, and a prose finding is `class: "prose"` under
`prose-contradiction`; rows stored before `odd/tasks/node-pass-cull.md` S1 removed the node-node
family may still carry the historical `kg.semantic-node-conflict` rule. They are rows of the same
table written by the same store, so a client filters on `class` and `rule` instead of choosing a
tool. The prose rule is the discriminator — there is no `findingKind` key.

**A prose finding is one shape of the same table**, and it states its own provenance and weight:
`rule: "prose-contradiction"`, `class: "prose"`, `tier: "provider-judgement"`,
`classification: "contradicted"`, `threat: "MEDIUM"` and `severityBand: "moderate"`. It is emitted
only for a confident `contradicted` answer about a wiki page paragraph against the source span its
citation names (its own prose gate, separate from the KG contradiction gate: `classification`
must be `contradicted` at a confidence of at least `0.7`). `threat` is always `MEDIUM`, so a prose
finding opens no quarantine block and never refuses an ingest.

**Every column the row holds is served**, in the store's own order: `stackId`, `findingId`, `rule`,
`threat`, `tier`, `class`, `subject`, `message`, `confidence`, `classification`, `severityBand`,
`explanation`, `evidenceFingerprint`, `status`, `resolvedAt`, `runs`, `firstSeenAt`, `lastSeenAt`, then
the three keys appended after `lastSeenAt`: `documentId`, `affectedRelationshipIds` and
`refutedRelationshipIds` — the last two derived rather than columns of this table. `documentId` is
the persisted `kg_contradiction_findings.document_id`, a string or `null` — `null` means the write
carried no provenance, never `""` and never an omitted key. `affectedRelationshipIds` is EVERY relationship side the finding names
(`kg_contradiction_affected_rows` with `row_kind = 'relationship'`, with no retired filter), and
`refutedRelationshipIds` is the subset of those whose `ontology_relationships.retired_at` is not
null. Both arrays are sorted in code units and are `[]` when the finding names none — `[]` means
none, never "not measured" — so `refutedRelationshipIds` is always a subset of
`affectedRelationshipIds`. A caller offering which side to refute reads `affectedRelationshipIds`;
a caller showing what was retired reads `refutedRelationshipIds`.

**The `prose` key is APPENDED after `refutedRelationshipIds` and is present only when the stored
value is non-null.** It is the last key of every prose finding and is absent from every KG finding,
so the 21 keys above keep their exact order and a KG row serialises byte-identically to what it
served before the column existed (`docs/mcp-payload-pins.md`). Its value is an object whose six
fields are all optional: `documentId` (a string or `null` — the `stack_documents` row the cited
source resolved to, `null` when it did not), `page` (the page slug), `line` (the 1-based line of the
claim paragraph), `claim` (the claim paragraph), `citation` (the citation marker the claim carried)
and `fragment` (the exact source span the citation names). The server validates the stored jsonb on
read and keeps only those six known, well-typed fields: a stored value that is not an object — or
that keeps none of them — drops the key rather than failing the read, because a prose value nothing
can interpret must not refuse the finding's own facts. The column is `kg_contradiction_findings.prose`
(`migration_contradiction_prose.sql`, nullable `jsonb`, mirrored in `schema.sql`).

**A prose finding's `refuted` verdict is the finding's own**, and differs from the KG path: it
records `status: "refuted"` and `resolvedAt` on the finding row and STOPS there — it appends NO
`ResolutionRecorded` event to the graph event log and retires NO `EdgeRetired` edge, because a
prose finding names no `ontology_relationships` row (`affectedRelationshipIds` is `[]`). `reason`
and `actor` are still required non-blank in the request body for `refuted`, and the resolve answer
keeps its eight keys unchanged; a prose finding's `refuted` answers `[prose.documentId]` in
`refutedSourceDocumentIds` when non-null and `[]` otherwise, verifies `reason` and `actor` in the
request only, and does not persist them anywhere. `refutedBy` does not apply to prose: a non-empty
one is refused `422 not_an_affected_relationship`, and the 409 `no_refutable_claim` does not apply to a prose
finding (its own branch answers `refuted` without requiring a relationship side).

**The `auto_retired` sweep never retires a prose finding.** The sweep only considers a still-
`reported` finding whose affected rows are exactly two `row_kind = 'relationship'` rows, and a prose
finding names none; it also never reads the graph's cardinality declarations for one.

**Where a prose finding comes from, and the one explicit backfill surface.** The prose pass runs at
compile time, composed into the KG dimension's post-commit step (`withProsePass`,
`packages/llmwiki-kg/ts/src/core/contradiction/prose-pass.ts`), with a `changed` change set naming
only the compiled source's page. A whole-Stack audit is the explicit, HTTP-only
`POST /stacks/:stackId/contradictions/prose-audit` (`packages/llmwiki-kg/ts/src/routes/stacks-prose-audit.ts`),
which has no MCP twin (the twenty-one-tool registry is unchanged) and answers the pass's own summary
`{stackId, candidatesRead, pairsJudged, findingsKept, engineOff}`. A deployment that configured no
contradiction engine answers that route `200` with `engineOff: true` and zero counts; a KG-only
deployment with no injected wiki reader port answers the named no-op default with zero candidates.
A pair whose derived finding id is already stored is skipped without a vendor call, so a second
identical audit bills nothing, writes no duplicate row and bumps `runs` while keeping
`first_seen_at` and any non-`reported` status. The stated limitation: a pair that produced NO finding
leaves no row and is re-judged on a later audit. A prose-pass failure at compile time writes no
finding and never fails the committed compile.

**Two things the prose detector cannot witness are limits of v1, not gaps in the pass.** Source
integrity is the first: the detector reads the stored `wiki.source_documents.content` and slices
the lines the citation names, so a source whose stored line is truncated or otherwise defective is
a SOURCE defect, not a contradiction — the detector cannot repair or judge a source defect, and an
unresolved or out-of-range citation yields no prose finding (it stays a linter finding).
Non-ingested human decisions are the second: a decision that was never ingested as a source is not
evidence the detector can cite, because the truth a prose finding states is stored source against
prose. A prose finding therefore names only the claim and the stored span its citation resolves
to, never a repaired source or an external decision.

The finding's `message` names both stored assertions, sorted by code unit, each rendered as
`"subject" TYPE "object" [polarity/modality]`. The bracketed force suffix is present whenever the
row stores either axis, with `unstated` for an axis it does not store (for example
`[negative/unstated]`), and omitted when both axes are unset — so two assertions differing only in
force never render the same text.

Nothing is invented: `confidence`, `classification`, `severityBand` and `explanation` are the model's
own answer and the assessor's deterministic sentence about it, stored in the four nullable columns
`migration_contradiction_judgement.sql` adds — they were dropped before persistence until S3, which
is why the row used to say `HIGH` without saying what the judgement was. They are `null` for a row
written before that migration and for any producer that is not a judgement, and `resolvedAt` is the
row's own `resolved_at` — `null` while the finding is still only `reported`, and the instant a
human's verdict or the assessment sweep auto-retired it. It is NOT `lastSeenAt` under another
name: that column moves on every re-assessment, which answers "when did the graph last disagree"
rather than "when did a person settle it".

**`status` carries one non-human terminal state: `auto_retired`.** When an assessment runs and one
of this Stack's `reported` edge-pair findings no longer names a candidate pair (both edges live and
not `rejected` — `accepted` or unjudged, the same values the scan admits — admitted by the candidate
rules under the Stack's effective ontology including the default `PRECEDES` antisymmetric floor, not
suppressed by the declared predicate cardinality),
the persistence seam moves the row to `status: "auto_retired"` with `resolvedAt` set and keeps the
row, its affected rows and its verdicts as history — no row is deleted and no migration was added
(`status` is plain text with no CHECK by design). A `node` finding or a finding whose affected rows
are not exactly two relationship rows is left untouched, and another Stack's findings are never
read. `auto_retired` is NOT a resolution verdict and is absent from `RESOLUTION_STATUSES`:
`resolve_contradiction` on such a row answers `already_resolved` (`409`), because the state is
terminal — a later assessment never auto-reopens it, and the re-upsert refreshes `message`/`runs`
without touching `status` or `resolvedAt`. `list_contradictions` still serves every row in the same
order, adds no key and accepts no filter, so an `auto_retired` row is read as non-pending by its
`status` and non-null `resolvedAt`. An open HIGH block on an auto-retired finding is closed to
`justified` (the only state that lifts the quarantine hold and leaves the default open queue), with
no `ResolutionRecorded` event; a HIGH row auto-retired asks nothing in the composed report
(`questions: []`, no `token`), and its verdict rows stay stored but stop marking edges `contested`
(`GET /domain/kg/stacks/{stackId}/graph`).

**The answers, told apart.** An empty array means this Stack's assessment has stored no
contradiction, which is a successful answer; a Stack id that names NO row is refused with the
resolver's own sentence instead, because `[]` for a Stack that does not exist would report a
contradiction-free Stack that is not there. Over HTTP that refusal is the sibling routes' `404`, and
an id that is not a UUID is the router's `422`. No LLM call is made on either transport and nothing
is written.

**The ingest job shows them too, and that is VISIBILITY, not a second surface to resolve on.** The
engine used to run only on the graph's own compile route (`routes/ingest/compile-chunks.ts`), so a
job-driven ingest — which writes through the dimensions port instead — judged the change
(`packages/wiki/src/dimensions/kg/contradictions.ts`) and then reported nothing about it. The job
record now carries the judgement on `byDimension.kg.contradictions`
(`docs/ingest-lint-contract.md`): one UNCAPPED question per `HIGH`, each with its `kgf:` finding id
and, while the block is open, the `res_` token `resolve_contradiction_block` takes; and the
non-grave judgements capped at 1000 with `omittedCount` beside them. Nothing about RESOLUTION moved:
there is still no job action, and the two tools above — each with its own HTTP twin — are still the
only way to answer a finding or close a block. The rows are the SAME `kg_contradiction_findings`
rows this
tool reads — the assessment persists them before the job record is built — so a client that has a
job and a client that has `list_contradictions` are looking at one store.

**The billed call stays where it was.** The assessment is report-once-and-forget: one vendor
judgement at the compile, with no transaction open across it (`core/lint/compile-lint.ts:21`), and
every reader afterwards — this tool, the job record, the resolution flow — reads the rows it stored.
Widening the visibility therefore bought no extra request per read, which is the constraint the
old MEDIUM exclusion was registered to protect. **That exclusion is WITHDRAWN** (2026-12-01, "todo
viaja al job"): a MEDIUM contradiction now travels on the ingest job's record as a question beside
the HIGHs, at its own declared tier, so a reader must not believe MEDIUM is MCP-only. The two tiers
are bounded differently ("HIGH sin cap, MEDIUM con cap"): every HIGH travels because it is rare and
blocks a run, while the frequent tier is capped at `MAX_FINDINGS_PER_DIMENSION` and what the cap
withholds is counted in `byDimension.kg.contradictions.omittedQuestions` — never silently dropped. The constant in
`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts` keeps the sentence as superseded text, and what
still holds is narrower: no HTTP route serves a MEDIUM **resolution**.

#### `list_contradiction_verdicts`: what the engine was billed for

`list_contradiction_verdicts` answers the contradiction **evaluations** one Stack has stored, as a
JSON array and nothing else (`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts` is its registry
entry, the handler at `packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.ts`, the dispatch arm at
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts`). Its HTTP twin is
`GET /stacks/:stackId/contradiction-verdicts`
(`packages/llmwiki-kg/ts/src/routes/stacks-contradiction-verdicts.ts`), which serves the same payload
unwrapped. Both read through ONE function, `readContradictionVerdicts`
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts`), and neither transport composes
anything: the rows are that read's own `StoredContradictionVerdict` values, serialised. The read
itself resolves each recorded claim anchor against `ontology_relationships`, so the evidence a
verdict serves is the graph's own statement rather than a second opinion about it.

**A different table, because an evaluation is not a finding.** `kg_contradiction_findings` holds
conclusions. A candidate the severity gate rejected produced none: the model answered, the answer was
paid for, and the gate declined to report it. Recording it in the findings table would have needed a
column saying "this row is not really a finding", and every reader that already treats those rows as
findings — this page's `list_contradictions`, the flow's `contradiction_cases` operation,
`accept_finding` — would have had to ask. `kg_contradiction_verdicts`
(`migration_contradiction_verdicts.sql`, mirrored into GROUP 15 of `db/schema.sql`) holds ONE ROW PER
BILLED EVALUATION, whether or not it became one, and `(stack_id, candidate_key)` is its idempotency
mechanism for the findings table's reason: the candidate key is stable and order-independent, so a
re-evaluation upserts, moves `last_seen_at` and increments `runs`.

**What a rejected candidate used to be.** The assessment's counters — `withheld` (the severity gate
dropped it) and `suppressed` (a multi-valued declaration settled it without a request) — say HOW MANY
were filtered and never WHICH pair, with what classification, band, confidence or explanation, or
whether it became a finding. Those counters are still on the outcome, and this table is the audit
trail they could not give: `becameFinding` and `findingId` are what separate a rejected judgement
from a confirmed contradiction.

**What is deliberately ABSENT: a candidate that was never asked about.** The heuristics that run
before a request — an undeclared class, a class with no real definition (missing, blank or the
generated placeholder), a multi-valued predicate, an empty change set, the pair ceilings — bill
nothing, so no model judged those candidates and none of them has a row here. "We paid and this is
what came back" and "we never asked" are different facts, and a reader that conflated them would
read a never-billed skip as a judgement.

**Every column the row holds is served**, in the store's own order, and the two claims it names are
resolved beside it: `stackId`, `candidateKey`, `kind`, `claimAnchor`, `claimAId`, `claimBId`,
`claimA`, `claimB`, `rule`, `classification`, `severityBand`, `confidence`, `sufficiency`,
`explanation`, `becameFinding`, `findingId`, `runs`, `firstSeenAt`, `lastSeenAt`. `kind` is which
pass produced the evaluation — `edge-pair` or `node-ontology` — and `rule` is the finding rule that
pass raises (`kg.semantic-contradiction`, `kg.semantic-type-mismatch`), so a client reads a verdict
in the same vocabulary it reads a finding. HISTORICAL rows written before
`odd/tasks/node-pass-cull.md` S1 removed the node-node family are still read and served verbatim,
carrying `kind: "node-node"` and `rule: "kg.semantic-node-conflict"`; no current run produces them.
The five judgement columns are nullable with no default, because absence is honest and a zero would
read as an answer nobody gave.

**The two claims the judgement was about.** `claimAId` and `claimBId` name the two
`ontology_relationships` rows the evaluation compared — the touched edge first, its peer second — and
they are RECORDED at the write site rather than re-derived when the payload is built. Only
`edge-pair` carries an anchor, because only that pass compares claims: a claim is a projection of
one relationship row, while `node-ontology` compares one entity against the literal
`class:<Name>` of its declared class, and the historical `node-node` rows compared two
`ontology_entities` rows. None of those ids names a claim, so node kinds carry `null` here BY
DESIGN. An entity id or a `class:` string stored in this position would answer no relationship row
at all, and would then read as a claim that does not exist — absence wearing the shape of a
measurement.

**`claimAnchor` is what tells the two nulls apart.** It is `claim-pair` when both anchors are
recorded, `not-a-claim` for a node pass (this evaluation was never about a claim: a stated fact, not
a gap) and `unrecorded` for an `edge-pair` row written before the anchor was recorded (an unknown).
`claimAId: null` on its own does not say which of the two it is, so reading a null claim as "unknown"
without checking the discriminator is the mistake this key exists to prevent.

**What a claim resolves to, and what is never invented.** For a recorded anchor, `claimA` and
`claimB` carry the claim's `statement`, its force as `polarity` plus `modality`, and a `resolution`;
for a node kind both are `null`, never an empty claim. The content comes from the relationship row
and the statement is COMPOSED by `normalizeEdge`
(`packages/llmwiki-kg/ts/src/core/contradiction/normalize.ts`) as `<subject> <predicate> <object>`, not
read from a column. The force travels as two axes and never as one scalar confidence: "a model that
was unsure" and "a deterministic rule that was wrong" both produce a single number, so one number
cannot tell them apart. It is the force the classifier read, which means a row that states none
reads as a plain positive assertion rather than as a blank. An anchored claim that was retired, or
that no row answers, reads `resolution: "unknown"` while the VERDICT is still served: a judgement
does not stop having happened when the row it judged goes.

**The documents behind a claim, as a LIST.** Each claim carries one more key, `evidence`, holding
`{ resolution, documents }`. `documents` is every stored document that stated the claim —
`documentId`, `filename`, `storagePath`, `sizeBytes` and `contentType` — read through
`relationship_source_documents` -> `stack_documents` (`packages/llmwiki-kg/db/schema.sql`, GROUP 17
and GROUP 3). The hop is EDGE level and it is a SET: the attribution table is keyed
`(relationship_id, document_id)`, so one claim may cite MANY documents, and a single document field
would answer one source for a claim two sources stated. The rows arrive in the order they became
sources, and the whole Stack's claims are resolved by one statement per table rather than one per
claim.

**`A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED".`** That is the
schema's own sentence beside the attribution table, and it governs `evidence`. Every edge written
before that table existed has zero rows there, and so does every row a path that holds no document
wrote — a backfeed, a consolidation, a repair — so an empty list would report a count nobody took.
The claim therefore answers `resolution: "unknown"` with `documents: null` when nothing measured it,
and `resolution: "stated"` with the list when something did. The two resolutions are INDEPENDENT: a
claim the graph still states (`claimA.resolution: "stated"`) can have UNKNOWN evidence, and that
combination is the exact false green this surface removes. `[]`, `0` or the word "unsupported" in
place of the unknown state is a defect, not a formatting choice.

**A closed attribution is not support.** A document that stopped being a source gains `detached_at`
and KEEPS its row, so forgetting a document closes its attribution instead of erasing it
(`packages/llmwiki-kg/ts/src/core/source-forget.ts`). This read splices that same
`detached_at is null` predicate, which is why a forgotten document never appears in `documents`: the
filter the retirement rule reads is what decides what support is, and it is one definition rather
than two. A claim whose every attribution row is closed therefore reads UNKNOWN, not empty. The
supersession columns on `stack_documents` are a different axis that no write path sets
(`packages/llmwiki-kg/ts/src/core/kg-events/column-policy.ts`), so they are neither filtered nor
served.

**The answers, told apart.** An empty array means this Stack's compiles billed nothing, which is a
successful answer; a Stack id that names NO row is refused with the resolver's own sentence instead,
because `[]` for a Stack that does not exist would report a Stack that never paid for a judgement.
Over HTTP that refusal is the sibling routes' `404`, and an id that is not a UUID is the router's
`422`. No LLM call is made on either transport and nothing is written.

#### `contradiction_veracity`: the aggregate a Stack's verdicts form

`contradiction_veracity` answers a **derived view** of one Stack's contradiction state as one JSON
document (`packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.ts` is its registry entry and its
handler, the aggregate at
`packages/llmwiki-kg/ts/src/core/lint/contradiction-veracity.ts`). Its HTTP twin is
`GET /stacks/:stackId/contradiction-veracity`
(`packages/llmwiki-kg/ts/src/routes/stacks-contradiction-veracity.ts`), which serves the same payload
unwrapped. The two readers above answer LISTS; this answers the shape of the same rows, so a client
learns how a Stack is doing without paging every evaluation it paid for.

**It counts `kg_contradiction_verdicts`, never `contradiction_cases`.** `contradiction_cases` holds
the six-state registry vocabulary and has NO production writer — `openCase`
(`packages/llmwiki-kg/ts/src/core/registry/case-store.ts`) is reached only by a test harness, while
`packages/llmwiki-kg/ts/src/routes/ingest/compile-stages.ts` writes verdicts and never a case — so a
count over it would report zeros for a Stack nobody wrote. The verdict table is the one production
fills, and it is the population this view states.

**The population is part of the answer.** `population` names the table (`kg_contradiction_verdicts`),
the number of verdict rows the document was formed over (`verdictRowsRead`), and what that number
counted in words (`label`), so no breakdown can be read without knowing what it is a breakdown OF.
One `group by` produces every figure: `byClassification`, `bySeverityBand` and `byRule`. All three
judgement columns are nullable, and a NULL answer is counted under `unanswered` rather than dropped,
because dropping it would make the buckets silently under-sum the population beside them.

**No scalar confidence, not even averaged.** A single number cannot tell "a model that was unsure"
from "a deterministic rule that was wrong" — both produce `0.6` — which is the argument that keeps
`polarity` and `modality` separate fields (`packages/llmwiki-kg/ts/src/core/semantic/types.ts`). The
distribution over the existing `classification` is served instead, and neither `confidence` nor
`sufficiency` appears anywhere in the document.

**`anchors` states how much of the population the claim evidence reaches.** `recordedPair` counts the
`edge-pair` rows whose two anchors are stored, `notEdgePair` counts the node pass plus the historical
`node-node` rows — which have no claim to name, so they are anchorless BY DESIGN — and `nullAnchor`
counts every row without a recorded pair, so `nullAnchor - notEdgePair` is exactly the part whose anchor was never recorded,
and `nullAnchor + recordedPair` is the population. Half a pair counts as no pair: the same rule the
verdict reader applies (`packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts`).

**The answers, told apart, and one of them is LOUD.** A Stack with at least one verdict row answers
`200` with the view. A Stack with ZERO verdict rows is REFUSED — `isError` with the sentence `No
contradiction verdict rows were read for Stack '<id>' in kg_contradiction_verdicts: zero rows read
is not zero contradictions.` over MCP, and `409` carrying that same sentence over HTTP — because a
document of zeros cannot distinguish a Stack that was read and holds nothing from a Stack nothing
was read for, and this repository has paid for that class of false green before. A Stack id that
names NO row keeps the resolver's own sentence instead — `Error: Stack '<id>' not found` over MCP,
the sibling routes' `404` over HTTP — so "there is no such Stack" and "there is nothing to count"
never collapse into one answer. No LLM call is made on either transport and nothing is written.

#### `resolve_contradiction`: the verdict a human records

`resolve_contradiction` records a human's decision about **one stored contradiction finding**: a
`status` and the instant, plus — for the `refuted` verdict only — the ground and the relationship
sides it retires (`packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts` is the handler,
`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts` its registry entry, and
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts` its dispatch arm). Its HTTP twin is
`POST /stacks/:stackId/contradictions/:findingId/resolve`
(`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts`), and both go through ONE writer of the
finding row, `resolveContradictionFinding`
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts`); the `refuted` verdict's act is
`refuteContradictionFinding` (`packages/llmwiki-kg/ts/src/core/lint/contradiction-refutation.ts`),
which flips the row with that same function and then appends the events.

**The statuses are a closed union, not a database constraint.**
`reported | auto_retired | keep_both | mark_disputed | supersede | reject_claim |
request_more_evidence | human_review | refuted` is what the column can hold today:
`reported` names the state before anyone decided, `auto_retired` is the assessment sweep's
terminal state (not a resolution; see `list_contradictions`), and only the SEVEN verdicts are
accepted as a resolution: resolving a row back to `reported`, or into `auto_retired`, is refused. The table carries no `check` constraint on purpose — a new one
over live rows is a migration failure waiting for the first value an older derivation left behind —
so the union is enforced by the type system and by the two boundaries that parse a caller's input:
an MCP `status` outside the seven is an argument error, and an HTTP body naming one is a `422` on
`["body", "status"]`.

**The body is `{status, reason?, actor?, refutedBy?}`, and its requirement is conditional on the
verdict.** `reason` and `actor` are REQUIRED non-blank strings when `status` is `refuted`; for the
other six verdicts they stay optional and are ignored exactly as before, and a missing or blank one
is an argument error over MCP (`isError` set, `Error: '<field>' must be provided.` / `must be a
string.` / `must not be blank.`) and the route's existing `422` validation envelope on
`["body", "reason"]` or `["body", "actor"]` over HTTP. `refutedBy` is an optional array of
relationship ids (`ontology_relationships.id`, uuid text), deduplicated, and every id must be one of
the finding's affected relationship sides (`kg_contradiction_affected_rows` where
`row_kind = 'relationship'`): omitted, it defaults to the single affected side when the finding names
exactly one; a finding with two relationship sides requires `refutedBy`, and a `refutedBy` supplied
but empty after deduplication is refused too.

**Six statuses record a decision and never apply it.** `keep_both`, `mark_disputed`, `supersede`,
`reject_claim`, `request_more_evidence` and `human_review` write the status and the instant on the
finding row and nothing else: no entity, no relationship and no version is deleted, rewritten or
re-versioned by them, no event is appended, and the graph is untouched. A client that read
`supersede` as "apply the supersession" would report a repair that never happened.

**`refuted` is the one verdict that applies something, in ONE transaction.** The finding row is
read, its affected relationship sides are derived and `refutedBy` is validated BEFORE anything is
written, so a refused call changes nothing. Then, in one transaction: the finding flips to `refuted`
with `resolved_at` under the same `status = 'reported'` predicate; for each effective relationship id
the stored edge identity (`from`, `to`, `type`, `polarity`, `modality`) is read from
`ontology_relationships` — a read, never a write — and when its `retired_at` is null ONE
`EdgeRetired` is appended through `edgeRetirement` and the KG emitter with the body's `reason` and
`actor`, then `projectStack` projects the mark so the retired edge is no longer served while its row
still exists; and ONE `ResolutionRecorded` is appended through `appendResolutionRecorded`
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-store.ts`) with the finding's
affected rows as `sides`, `decision: "rejected"`, the `reason` and the `actor`. There is no direct
CRUD on `ontology_*`, `graph_events` stays append-only, no row is deleted and no migration was
added.

**An already-retired edge is idempotent; an already-refuted finding is not.** An affected edge that
already carries `retired_at` gets NO second `EdgeRetired`, while the finding is still refuted and
the `ResolutionRecorded` is still appended, because the decision itself is a fact the log did not
hold yet. A finding that is already `refuted` answers `already_resolved` (`409`) like any other
standing verdict: the first verdict stands.

**A HIGH block is NOT auto-closed by a refutation.** The act never calls `projectResolution` and
never writes `kg_contradiction_blocks`: an open block on the same finding stays open, and the rows it
withholds stay withheld, until someone answers it through `resolve_contradiction_block`. The
historical evidence of a refutation is the event log (`EdgeRetired` plus `ResolutionRecorded`) and
the finding's own `status` and `resolved_at`.

**Refusals carry their code verbatim, and the HTTP status follows what the refusal depends on.**
`404` `stack_not_found` and `finding_not_found`; `409` `already_resolved` and `no_refutable_claim` (a
`refuted` verdict on a finding whose affected rows name zero relationship sides would leave a
refutation with no retired edge); `422` body shape (unknown `status`, a missing or blank `reason` or
`actor` when `refuted`, a malformed `refutedBy`) and the two domain refusals decided against the
row's sides: `not_an_affected_relationship` (a `refutedBy` id — including a non-uuid string — that is
not an affected side) and `refuted_by_required` (two or more relationship sides with `refutedBy`
omitted, or empty after deduplication). Over HTTP a refusal body stays the router's `{detail:
message}` envelope and the message contains the code verbatim; over MCP a domain refusal is a payload
with `isError` unset and `reason` equal to the code, while an argument error is an `isError`
`errorResult`.

**A second resolution is refused, and the first verdict stands.** Only a row still in `reported`
can be resolved — the transition rule lives in the `UPDATE`'s own predicate
(`and status = 'reported'`), so two concurrent calls cannot both win — and a second call answers
`already_resolved`, naming the verdict that is recorded, rather than overwriting a decision nobody
can reconstruct. An id no row carries answers `finding_not_found`; both refusals are payloads with
`isError` unset over MCP, and over HTTP they are `409` and `404` carrying the tool's own sentence in
`detail`. A recorded verdict answers `200` with the payload itself, exactly as the two transports
serve it.

**The answer shape is the same on both transports and grew one more key.** `{ outcome, findingId,
status, reason, resolvedAt, message, refutedRelationshipIds, refutedSourceDocumentIds }` — the seven
existing keys keep their names and order and `refutedSourceDocumentIds` is appended LAST on every
answer. `refutedRelationshipIds` carries the stored finding's derived retired subset when a row
exists and `[]` when no row carries the id. `refutedSourceDocumentIds` names the source documents
that backed the refuted claims on a recorded verdict: for a KG finding the deduplicated,
code-unit-sorted `document_id` set of the OPEN `relationship_source_documents` rows of the finding's
own `refutedRelationshipIds`, scoped to the Stack by both `support.stack_id` and
`document.stack_id`; for a prose finding `[prose.documentId]` when non-null and `[]` otherwise. The
refusal builders carry `[]` — a call that recorded nothing named no source document — and `[]`
means "none", never "not measured". `status` carries the row's current status (`"refuted"` after
the act) or `null`.

**No `resolved_by`, and the absence is a decision.** Nothing on either transport authenticates an
ACTOR: the HTTP surface checks a shared API key (`packages/llmwiki-kg/ts/src/auth.ts`), which names
no person, and MCP carries no caller identity at all. A `text` column filled from the request would
hold whatever a client typed and would read later as evidence of who decided, which these surfaces
cannot establish. The column arrives when actor identity does.

The ANSWER still records an actor, and it records it as PROVIDED, NOT VERIFIED. Answering a block —
and refuting a claim — appends a `ResolutionRecorded` event carrying the rows the finding named, the
decision, the reason, the instant and the caller-supplied `actor` (S2, Q4) — the actor is a label
the caller states, kept in the append-only log and never in a column, and the log records who SAID
they acted without being able to prove it. The stamp is unchanged: still no `resolved_by` column,
still no authenticated identity on either transport.

**The policy is not consulted here, and it never will be by itself.**
`proposeResolution` (`packages/llmwiki-kg/ts/src/core/lint/contradiction-policy.ts`) is a pure,
deterministic, non-LLM function that RECOMMENDS a status from the row's `runs`: three or more
sightings recommend `human_review`, exactly one recommends `request_more_evidence`, and anything
else recommends `mark_disputed`. It writes nothing and this surface never calls it — a machine does
not close a disagreement between people — which is also why nothing here is wired to it yet.

#### `list_contradiction_blocks`: the queue a grave judgement opened

`list_contradiction_blocks` answers the QUARANTINE blocks one Stack holds, as a JSON array of rows:
`stackId`, `token`, `findingId`, `status`, `note`, `createdAt` and `resolvedAt`
(`packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.ts` is the handler,
`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts` its registry entry, and
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts` its dispatch arm). Its HTTP twin is
`GET /stacks/:stackId/contradiction-blocks`, and both go through ONE reader,
`readContradictionBlocks`
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-store.ts`).

**`note` is the legacy column**, read back as stored and never written by the answer: the reason and
the actor of a resolution live in the log and in nothing else (`resolve_contradiction_block` below),
so a block answered by this build carries `{"note": null}`.

**A block is not a finding.** A finding says what the graph disagrees about; a block says that acting
on that disagreement was suspended until a human answers, and its lifecycle is its own: it is opened
by the judgement, it carries a `res_` token minted once, and it ends when someone justifies or
rejects it. So they are two tables, two readers and two tools, and folding one into the other would
make "this claim is disputed" and "this write is still waiting for an answer" the same word.

**`status` is an argument, and the default is `open`.** The two questions are different ones: the
queue a human works from is the OPEN blocks, and the record of what was decided is the answered
ones. An unfiltered list would answer neither, so the default is the queue and `open | justified |
rejected` selects the other. A block that disappears from the queue is still readable by asking for
the state it became, which is what makes a decision auditable rather than invisible.

**The answers, told apart.** An empty array means this Stack holds no block in that state, which is a
successful answer; a Stack id that names NO row is refused with the resolver's own sentence instead,
because `[]` for a Stack that does not exist would report a quarantine-free Stack. Over HTTP that
refusal is the sibling routes' `404`, an id that is not a UUID is the router's `422`, and a `status`
outside the three is a `422` on `["query", "status"]`. No LLM call is made on either transport and
nothing is written.

**A held row is no longer served, and this is where that is stated.** Every read path that serves
the graph now splices ONE predicate
(`packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-filter.ts`): a row is held while
`kg_contradiction_affected_rows` names it for a finding whose block has not been JUSTIFIED. A
justification lifts the hold; a rejection keeps it, because rejecting a contradiction means the
disagreement stands. The surfaces that honour it are the five an agent reasons with — `query_stack`,
`traverse_stack`, `get_entities`, `GET /domain/kg/stacks/:stackId/graph` (nodes, edges and the
`truncated` count) and `POST /aks/v1/context` (the catalog the model chooses from, the entities it
chose and the edges between them) — plus `GET /aks/v1/entities/:name`, which is the lookup
`traverse_stack` anchors itself with. A Stack holding no open block answers exactly what it answered
before the filter existed.

**Two doors stay open, deliberately.** `GET /aks/v1/export` is the archival contract: a bundle that
silently omitted rows would not be a copy of the Stack. The rendered pages are a synthesis of what
the documents said, which a quarantined edge does not un-say. A client that needs to know what is
held reads `list_contradiction_blocks`, which is the answer surface for exactly that question.

**Two payload members make contradiction state and its absence answerable, and neither of them is a
disclosure.** They are ADDED to `GET /domain/kg/stacks/{stackId}/graph` and nothing existing was
renamed, removed or restructured.

`edges[].contested` is a NAMED state derived at read time from `kg_contradiction_verdicts`, the
table the compile actually writes:

- `{ "resolution": "contested", "rules": [...] }` is an ASSERTION — a stored verdict says a pair
  this edge belongs to is contradictory, and `rules` names the judgements that said so.
- `{ "resolution": "unknown" }` is everything else, and the payload never emits `"uncontested"`.
  The linter buys one evaluation per CANDIDATE PAIR, so an edge carries a verdict row only if some
  pair involving it was judged. Zero rows does not mean the edge is clean; it means the system
  cannot tell "never considered" from "considered and found compatible", and neither can a reader.
  A verdict whose classification is not contradictory — including a `compatible` answer — is not
  an assertion either: one compatible PAIR is not a clean EDGE, because every other pair that edge
  belongs to is still unevaluated.

NODES CARRY NO MARK AT ALL. A verdict anchors `ontology_relationships` rows and nothing else, so a
node's state would have to be inferred from its incident edges, which would manufacture a claim the
data does not contain. The entity half is recorded as undeliverable rather than faked.

`withheld` reports what this Stack is holding, not what one page would have carried: `{ nodes: {
count, reasons }, edges: { count, reasons } }`, where a reason is `{ finding_id, rule, count }`. The
number is Stack-wide — every row of each kind that a judgement holds under a block that is not
`justified` — so a row your `limit`, `min_confidence`, `accepted_only` or a retired edge would have
excluded anyway is still counted, and it can exceed what one filtered page would have shown. The two
kinds are separate because the graph serves both. `count` is DISTINCT ROWS and a reason is per
judgement, so the reasons out-sum the count when one row is held twice — the row was withheld once
and is attributable twice. The read
behind it is the COMPLEMENT of the predicate that hides rows (`<> 'justified'`, so a status this
build does not know fails closed and is counted too); the two must stay in step, because a summary
computed by a second query is free to disagree with the filter and then it is a lie rather than a
measurement. It names the FINDING and never the row: a client takes a finding id to
`list_contradiction_blocks` and asks what is being held, while the payload itself carries no id, no
label and no type of anything it withheld. That is this feature's LIMIT: it makes "why is this
absent" answerable, not absent rows visible.

A zero `count` is a MEASUREMENT, not a fabricated one. Every member of the payload is built inside
the request transaction after the Stack resolver succeeded, so a Stack that does not exist answers
that resolver's `404` and never reaches the object at all; a served Stack always comes from a
statement that ran. `0` means "read and found none" and cannot mean "not read".

#### `resolve_contradiction_block`: the one-way transition that closes a block

`resolve_contradiction_block` records a human's answer to ONE open block: a `resolution`, a REQUIRED
non-blank `reason` and a REQUIRED non-blank `actor`
(`packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.ts` is the handler, the registry entry and the
dispatch arm as above). Its HTTP twin is
`POST /stacks/:stackId/contradiction-blocks/:token/resolve`
(`packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.ts`), and both go through ONE writer,
`resolveContradictionBlock` (the same store file).

**Two verdicts, ONE tool.** `justified` records that both claims stand; `rejected` records that the
pair is a real conflict. They are one question with two answers, which is the shape
`resolve_pending_resolution` already gives justify and reject, so a second tool per verb would
double the registry for no capability and would make a client choose a tool name instead of passing
the answer it reached. `open` is deliberately not a member: it is the state BEFORE an answer, so
resolving a block back to it would be a reset dressed as a decision.

**The answer IS the resolution event.** One act, one record (Q4): the store reads the block, appends
ONE `ResolutionRecorded` event through the event log — the pair the finding named
(`kg_contradiction_affected_rows`), the decision, the reason, the instant the fact became true (the
envelope's `occurredAt`) and the caller-supplied actor — and then folds that event through the
projector's own `recordResolution` arm. The block's `status` and `resolvedAt` are DERIVED from the
fold of that event, which is what keeps the quarantine predicate (`status <> 'justified'`) truthful
without a second decision mechanism: a `justified` answer lifts the hold and serves the held rows
again, and a `rejected` one keeps the hold.

**The pair is one side or two, and never fabricated.** A finding that names one stored row (a node's
entity row) resolves with one side; an edge pair resolves with its two distinct relationship rows.
A block whose finding names zero or more than two affected rows is refused with `unanswerable` — no
event is appended and the block stays open — because an answer over an invented side is not what the
human decided.

**The reason and the actor live in the log only.** Neither is written to a column: the free-text
`note` is never written by this transition (a free-text column is refused by `column-policy.ts`),
and the actor is PROVIDED, NOT VERIFIED (Q1; above, under "No `resolved_by`"). A missing, non-string
or blank `reason` or `actor` is an argument error (`isError` over MCP, `422` on `["body", field]`
over HTTP) refused before anything is written.

**Only an OPEN block may be answered, and a second answer is refused.** The row is read and locked
first, so two concurrent calls cannot both append: the loser answers `already_resolved` with the
standing status and instant and appends NO second event. A token no block of the Stack carries
answers `block_not_found`; both refusals are payloads with `isError` unset over MCP, and over HTTP
they are `409` and `404` carrying the tool's own sentence in `detail`. A recorded verdict answers
`200` with the payload itself.

**It records a decision; it applies nothing.** No entity, no relationship and no finding status is
touched: closing a block says a human has answered the question the judgement raised, and a client
that read `rejected` as "delete the row" would believe the graph had been repaired. `docs/kg-event-sourced-graph.md`
(§"The resolution event: declared, folded, and produced") carries the event's own contract.

#### `retire_relationship`: the override path over extraction

`retire_relationship` is the narrow MCP mutation tool that retires ONE live relationship row by
EVENT: it takes four required non-blank arguments — `stackId`, `relationshipId` (the id of the live
`ontology_relationships` row in this Stack, the uuid `list_contradiction_verdicts` carries as
`claimAId`/`claimBId`), the `reason` the decision was reached and the `actor` who states it
(`packages/llmwiki-kg/ts/src/mcp/override-tools.ts` is its registry entry,
`packages/llmwiki-kg/ts/src/mcp/retire-relationship.ts` its handler, and
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts` its dispatch arm). Its HTTP twin is
`POST /stacks/:stackId/relationships/:relationshipId/retire`
(`packages/llmwiki-kg/ts/src/routes/stacks-relationship-retirement.ts`), where the two extra inputs
arrive in a JSON body validated as required non-blank strings.

**Required on the input, optional on the event's type — a deliberate decision.** `reason` and `actor`
are REQUIRED non-blank strings on the tool input and on the route body (the same rule
`supersede_relationship` and `supersede_document` state), and OPTIONAL on `EdgeRetiredPayload`
(`readonly reason?: string; readonly actor?: string;`, `core/kg-events/vocabulary.ts`). The input is
required because the repository has no optional-but-blank-refused shape and because the alternative —
optional with a default — would either invent a ground or leave the gap open for every caller that
omits it. The payload type is optional because historical `EdgeRetired` records exist that carry
neither field, and absence stays ABSENT: the fold never invents a ground for them. The builder
`edgeRetirement(claim, ground)` requires the ground, so a new retirement always states it and every
producer hears it from the typecheck.

**It retracts an edge by EVENT, never by writing `ontology_relationships`.** In one transaction it
reads and locks the live row, builds the payload with the pure builder `edgeRetirement`
(`packages/llmwiki-kg/ts/src/core/kg-events/emissions.ts`), appends ONE `EdgeRetired` event through
`createKgEmitter` carrying the row's five-part identity (`from`, `to`, `type`, `polarity`,
`modality`) plus `reason` and `actor` verbatim, folds it through the projector's own `retireEdge`
arm, and calls `projectStack` so `ontology_relationships.retired_at` is projected by the ONE writer.
The edge is MARKED, never deleted: the row still exists after retirement, and `graph_events` is
append-only. `reason` and `actor` are log only — `reason` is free text and the why is never a live
column, and `actor` is caller-supplied and recorded as PROVIDED, NOT VERIFIED (no transport carries
an authenticated identity, so the log records who said they acted, not who did).

**A success payload is `{ outcome: "retired", relationshipId, from, to, type, polarity, modality,
retiredAt, message }`.** `from`, `to`, `type`, `polarity` and `modality` are the identity the server
read from the live row (the identity the event carries), `retiredAt` is the appended event's
`occurredAt` derived from the fold, and `message` is `Relationship '<id>' retired`. The payload does
NOT echo `reason` or `actor`: the ground lives in the log, exactly as on the supersession act.

**Three domain refusals are JSON payloads with `isError` unset, and each message names the
relationship id.** `stack_not_found` (`Relationship '<id>' was not retired: Stack '<stackId>' not
found`), `edge_not_found` (`Relationship '<id>' not found`) and `already_retired`
(`Relationship '<id>' is already retired`). A missing, non-string or blank `relationshipId`, `reason`
or `actor` is an argument error (`isError` over MCP) refused before any write:
`Error: '<field>' must be provided.`, `Error: '<field>' must be a string.` or
`Error: '<field>' must not be blank.` Over HTTP the path axis is checked first — `stackId` and
`relationshipId` answer `422` on `["path", <field>]` — and a missing, blank or non-string `reason` or
`actor` answers `422` on the `body` axis; a `relationshipId` that is not a uuid is refused
`edge_not_found` before any query. `200` is the unwrapped payload, `404` covers an unknown Stack and
`edge_not_found`, and `409` covers `already_retired`, each carrying the tool's own sentence in
`detail`.

#### `supersede_relationship`: the supersession act

`supersede_relationship` is the narrow MCP mutation tool that marks ONE live relationship row
REPLACED by EVENT: it takes five required non-blank arguments — `stackId`, `relationshipId` (the id
of the live `ontology_relationships` row in this Stack, the uuid `list_contradiction_verdicts`
carries as `claimAId`/`claimBId`), the opaque reference `supersededBy` naming what replaces it, the
`reason` the decision was reached and the `actor` who states it
(`packages/llmwiki-kg/ts/src/mcp/override-tools.ts` is its registry entry,
`packages/llmwiki-kg/ts/src/mcp/supersede-relationship.ts` its handler, and
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts` its dispatch arm). Its HTTP twin is
`POST /stacks/:stackId/relationships/:relationshipId/supersede`
(`packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession.ts`), where the three extra
inputs arrive in a JSON body validated as required non-blank strings.

**It is the second override act, and it is not retirement.** Q5 keeps the two apart: `retired`
records that the edge was FALSE, `superseded` records that it was TRUE and is REPLACED, and both are
marks, never deletes. So an edge that already carries `retired_at` is refused `already_retired` — a
false claim is retracted, never superseded — and an edge that already carries `superseded_at` is
refused `already_superseded`.

**It marks a row by EVENT, never by writing `ontology_relationships`.** In one transaction it reads
and locks the live row, builds the payload with the pure builder `edgeSupersession`
(`packages/llmwiki-kg/ts/src/core/kg-events/emissions.ts`), appends ONE `EdgeSuperseded` event
through `createKgEmitter` carrying the row's five-part identity (`from`, `to`, `type`, `polarity`,
`modality`) plus `supersededBy`, `reason` and `actor`, folds it through the projector's own
`supersedeEdge` arm, and calls `projectStack` so `ontology_relationships.superseded_at` and
`superseded_by` are projected by the ONE writer. `superseded_reason` stays unwritten: the why lives
in the log. The row still exists afterwards, and `graph_events` is append-only.

**`actor` is caller-supplied and recorded as PROVIDED, NOT VERIFIED.** No transport carries an
authenticated identity (above, under "No `resolved_by`"), so the log records who *said* they acted;
it cannot prove it. That is a LIMIT of the record, not a defect of this tool.

**A success payload is `{ outcome: "superseded", relationshipId, supersededBy, supersededAt,
message }`.** `supersededAt` is the appended `EdgeSuperseded` event's `occurredAt` as the fold
derived it, and `message` is `Relationship '<id>' superseded`.

**Four domain refusals are JSON payloads with `isError` unset, and each message names the
relationship id.** `stack_not_found` (`Relationship '<id>' was not superseded: Stack '<stackId>' not
found`), `edge_not_found` (`Relationship '<id>' not found`), `already_superseded`
(`Relationship '<id>' is already superseded`) and `already_retired` (`Relationship '<id>' is already
retired`). A `relationshipId` that is not a uuid answers `edge_not_found` before any query. A
missing, non-string or blank `relationshipId`, `supersededBy`, `reason` or `actor` is an argument
error (`isError` over MCP, `422` on `["path", "relationshipId"]` or `["body", <field>]` over HTTP)
refused before any write: `Error: '<field>' must be provided.`, `Error: '<field>' must be a string.`
or `Error: '<field>' must not be blank.` Over HTTP, `200` is the unwrapped payload, `404` covers an
unknown Stack and `edge_not_found`, and `409` covers `already_superseded` and `already_retired`, each
carrying the tool's own sentence in `detail`.

#### `supersede_document`: the supersession act on the document axis

`supersede_document` is the narrow MCP mutation tool that marks ONE live `stack_documents` row
REPLACED by EVENT: it takes five required non-blank arguments — `stackId`, `documentId` (the id of
the live `stack_documents` row in this Stack), the opaque reference `supersededBy` naming what
replaces it, the `reason` the decision was reached and the `actor` who states it
(`packages/llmwiki-kg/ts/src/mcp/override-tools.ts` is its registry entry,
`packages/llmwiki-kg/ts/src/mcp/supersede-document.ts` its handler, and
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts` its dispatch arm). Its HTTP twin is
`POST /stacks/:stackId/documents/:documentId/supersede`
(`packages/llmwiki-kg/ts/src/routes/stacks-document-supersession.ts`), where the three extra inputs
arrive in a JSON body validated as required non-blank strings.

**It is the same act as `supersede_relationship`, one grain up, and it reconciles what the superseded
document was the only source of.** The owner's scenario is a document: re-ingesting a corrected
version adds claims and picks no winner, so the original would stay live beside it. The mark is a
mark and never a delete. In the SAME transaction the act runs the shared per-document
reconciliation (`reconcileDocumentAttributions` in
`packages/llmwiki-kg/ts/src/core/document-reconciliation.ts`) in its whole-document mode: every
entity and every relationship whose open attribution is ONLY this document's is retired through
`EdgeRetired` / `NodeRetired` with the act's `reason` and `actor` (both stored in the log only),
while a subject another document still attributes keeps living and only loses this document's
attribution. Rows are never deleted, no other document's graph is touched, and a document with no
open attribution is a no-op. Because the reconciliation runs at supersede time, a superseded
document no longer feeds served edges; the served read is NOT changed to join `superseded_at` —
`retired_at is null` stays its only filter.

**It marks the row by EVENT, in ONE transaction.** In one transaction it reads and locks the live
row (`for update`), builds the payload with the pure builder `documentSupersession`
(`packages/llmwiki-kg/ts/src/core/kg-events/emissions.ts`), appends ONE `DocumentSuperseded` event
through `createKgEmitter` on one minted instant, and writes `superseded_at` (that same instant,
never `now()`) and `superseded_by` (the caller's reference) on that `stack_documents` row. The
projector `projectStack` writes none of it: `stack_documents` is not one of the four tables it
projects, so the command that appends the fact writes the row's mark, and a mark that unexpectedly
touches no row throws so the transaction — event included — rolls back. The reconciliation then
rides the same transaction through the one emitter and the one projector. `superseded_reason` stays
unwritten: the why lives in the log. The row still exists afterwards, and `graph_events` is
append-only.

**`actor` is caller-supplied and recorded as PROVIDED, NOT VERIFIED.** No transport carries an
authenticated identity (above, under "No `resolved_by`"), so the log records who *said* they acted;
it cannot prove it. That is a LIMIT of the record, not a defect of this tool.

**A success payload is `{ outcome: "superseded", documentId, supersededBy, supersededAt, message }`.**
`supersededAt` is the minted instant the appended `DocumentSuperseded` event carries as its
`occurredAt`, and `message` is `Document '<id>' superseded`.

**Three domain refusals are JSON payloads with `isError` unset, and each message names the document
id.** `stack_not_found` (`Document '<id>' was not superseded: Stack '<stackId>' not found`),
`document_not_found` (`Document '<id>' not found` — an absent row and a forgotten one alike) and
`already_superseded` (`Document '<id>' is already superseded`). A `documentId` that is not a uuid
answers `document_not_found` before any query. A missing, non-string or blank `documentId`,
`supersededBy`, `reason` or `actor` is an argument error (`isError` over MCP, `422` on
`["path", "documentId"]` or `["body", <field>]` over HTTP) refused before any write:
`Error: '<field>' must be provided.`, `Error: '<field>' must be a string.` or
`Error: '<field>' must not be blank.` Over HTTP, `200` is the unwrapped payload, `404` covers an
unknown Stack and `document_not_found`, and `409` covers `already_superseded`, each carrying the
tool's own sentence in `detail`.

#### `replace_document`: the MCP face of the source-replacement PUT

`replace_document` is the MCP twin of `PUT /stacks/:stackId/documents/:documentId`: it replaces
ONE live document's content in place under the SAME `documentId`, through the SAME
transport-neutral core the HTTP route calls (`replaceDocumentCore` in
`packages/llmwiki-kg/ts/src/routes/documents/replace-core.ts:405`, registry entry in
`packages/llmwiki-kg/ts/src/mcp/replace-document-tools.ts`, handler `replaceDocumentTool` in
`packages/llmwiki-kg/ts/src/mcp/replace-document.ts:197`, dispatch arm at
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:97-99`). The existing HTTP PUT keeps its own multipart
envelope, statuses, body and `{detail, code, existingDocumentId?}` refusal shape unchanged
(`packages/llmwiki-kg/ts/src/routes/documents/replace.ts`); only the transport translation differs.

**It is declared out of flow on both transports.** A correction of an ingested source is not a
step of the ingest-to-findings flow: `replace_document` sits in `KG_OUT_OF_FLOW_TOOLS`
(`packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts:139`) and its HTTP twin
`PUT /stacks/:stackId/documents/:documentId` in `KG_OUT_OF_FLOW_ROUTE_GROUPS` (same file), the
same classification `supersede_document` and `retire_relationship` carry.

**Arguments are JSON, not multipart.** `stackId`, `documentId` and `content` are required; `content`
is the full replacement markdown as a UTF-8 string. `filename` is optional and used ONLY to
classify the extension (default extension `.md`, e.g. `doc.md`; normalised like HTTP, so `.MD` and
`.markdown` count as `.md`), and the stored filename and `storage_path` are never rewritten.
`reason` and `actor` are optional and recorded on the reconciliation events; when omitted they
default to the route's own act, `source_replaced` and `documents-api` (`REPLACE_ACT`,
`packages/llmwiki-kg/ts/src/routes/documents/replace-write.ts:63`), and a supplied value is recorded
verbatim as PROVIDED, NOT VERIFIED.

**The same core decides every domain rule.** Validations, the Class I/II split, the extension
check, `already_superseded`, `hash_conflict`, the same-hash no-op, the provider stage, the single
write transaction (re-chunk in place, delete surplus chunks, re-extract, reconcile the graph
subjects the source no longer states) and the post-commit assessment all belong to
`replace-core.ts`, so the two transports cannot disagree about any of it. A Class I upload document
writes its bytes back to the path it already owns; a Class II source document persists them into
the live wiki corpus row through structurally typed ports (`wikiSourceUpdate` / `wikiSourceProbe`,
`packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.ts`) that the API host composes in
the union server (`packages/api/src/host/mcp-union.ts:145-149`). A KG-only deployment with no wiki
corpus keeps the no-op defaults: a Class I replacement answers `not_linked`, and a Class II source
document is refused `source_not_updatable` before any provider call because its bytes have nowhere
to live.

**The accepted answer is the complete `DocumentReplaceResponse`**
(`packages/llmwiki-kg/ts/src/dto.ts:508-516`), in its declared key order: `documentId`,
`sourceHash`, `chunks`, `retiredEdges`, `wikiSourceUpdated`, `wikiSource`, and the optional
`assessment` last. `wikiSource` is the tri-state `updated | not_linked | unchanged`
(`wikiSourceUpdated` is always `wikiSource === "updated"`): `unchanged` is the same-hash no-op,
which runs no provider and retires nothing. `assessment` is present only when the Class II
post-commit step measured something; the same-hash no-op and a deployment with no runtimes omit it.
The pinned shape and its reasons are in `docs/mcp-payload-pins.md` (section "The `replace_document`
payload and refusal contract").

**Refusals come in the two MCP shapes, and neither is a partial write.** A missing, non-string or
blank argument is an `isError` result in the established sentence idiom (`Error: '<field>' must be
provided.` / `must be a string.` / `must not be blank.`); an empty `content` string is a valid
argument shape and earns the shared core's `invalid_file` refusal (`Uploaded file is empty`). A
domain refusal is a JSON text payload with `isError` unset: `{ outcome: "refused", documentId,
reason, message }`, plus `existingDocumentId` on `hash_conflict` alone, where `reason` is the PUT's
own machine token and `message` its own sentence. The tokens are the PUT's nine: `stack_not_found`,
`document_not_found`, `already_superseded`, `extension_mismatch`, `hash_conflict`,
`source_not_updatable`, `invalid_file`, `payload_too_large` and `provider_unavailable`. A
non-UUID `documentId` answers `document_not_found` before any query, as `supersede_document` does.

**The 25 MiB content cap is enforced here because MCP has no BFF.** The UI's BFF refuses uploads
above 25 MiB with `payload_too_large`; the MCP tool has no BFF in front of it, so it measures the
UTF-8 BYTES of `content` against `MCP_REPLACE_MAX_BYTES = 25 * 1024 * 1024`
(`packages/llmwiki-kg/ts/src/mcp/replace-document.ts:46`) and answers the same token and detail
(`File exceeds 26214400 byte limit`) before any query. The engine's own upload bound remains 50 MiB
(`MAX_UPLOAD_BYTES`, `packages/llmwiki-kg/ts/src/core/files/constants.ts:24`) for the HTTP route;
the HTTP PUT contract is otherwise unchanged.

**It does NOT auto-compile, matching the UI.** Replacing a source updates the document, its chunks,
the graph's reconciliation and the live wiki corpus row, and stops there: no page compile and no
graph compile runs. Like the UI — which shows "updated; recompile the page" and leaves compilation
to a separate action — the caller runs `compile_wiki` (wiki MCP) or the compile-kg route afterwards
when the compiled view should follow. The tool description says so, and no page or graph compile is
written by the replacement call itself.

#### `compile_kg`: the MCP face of the KG compile routes

`compile_kg` is the MCP face of TWO existing routes, chosen by its arguments:

- with only `stackId` it mirrors `POST /stacks/:stackId/compile-kg`, adapting the route's OWN
  exported handler (`createCompileKgHandler`,
  `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts`), and compiles every live document of
  the Stack sequentially;
- with `documentId` it mirrors `POST /stacks/:stackId/documents/:doc_id/compile`, adapting that
  route's OWN exported handler (`createCompileHandler`,
  `packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:762`), and compiles that one document.

Registry entry in `packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts`, handler in
`packages/llmwiki-kg/ts/src/mcp/compile-kg.ts`, dispatch arm in
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts`. The adapter supplies only what each handler reads
(`req.params.stackId`, the `mode` query on both branches, plus `req.params.doc_id` and the
`dry_run` query on the per-document branch) and captures the status and JSON body it writes; every
compile rule — Stack validation,
liveness lookup, lock keys, provider availability, the sequential live-document loop, the
per-document read/heal/spend-brake/verdict stages, the withheld-contradiction entry and the 200
bodies — stays in the routes' cores. An optional `McpDependencies.compile` group (`run`,
`decisions`, `findings`, `compileLocks`, mirroring both `CompileKgRouterDependencies` and
`CompileRouterDependencies`) lets a caller or test bind the same four collaborators the routes
take; absent, each defaults the way the routes default it, with the runner bound to
`McpDependencies.database` or the package pool.

**It is KG-only and does NOT compile the wiki.** Compiling the wiki is `compile_wiki`; the
description says so and the tool writes no page. Use `compile_kg` after an ingest or
`replace_document` when the compiled knowledge graph should follow those changes. It calls the
configured extraction provider for every live document the whole-Stack branch compiles (or for
the named document only); a `dryRun` call calls no provider at all.

**Arguments are JSON: `stackId` required, `documentId`, `dryRun` and `mode` optional.** A missing,
non-string or blank `stackId` is an `isError` result in the established sentence idiom
(`Error: 'stackId' must be provided.` / `must be a string.` / `must not be blank.`); a non-blank
string that is not a UUID is forwarded to the route and earns that route's own refusal. A present
`documentId` must be a non-blank canonical UUID: a non-string, blank or non-UUID value answers
`Error: 'documentId' must be a string.` / `Error: 'documentId' must not be blank.` /
`Error: 'documentId' must be a UUID.` as an `isError` result. A present `dryRun` must be a JSON
boolean (`Error: 'dryRun' must be a boolean.`), never coerced from text. A present `mode` must be
the string `all` or `changed`: a non-string answers `Error: 'mode' must be a string.`, and any
other string answers `Error: 'mode' must be one of all, changed.` as an `isError` result before
either route is called.

**`mode` selects `changed` (the default) or `all` on BOTH branches.** The KG compile default moved
from `all` to `changed` (deliberate contract change): both the wiki compile surfaces
(`compile_wiki`, `POST /api/compile`) and the KG compile surfaces now default to `changed`, with
`all` forcing a full compile. On these routes absent `mode` behaves as `changed`, the incremental
compile. Explicit `all` is the full compile: it re-extracts every chunk of every live document the
branch compiles and neither reads nor writes the document compile ledger or the L2 chunk extraction
cache (`public.chunk_extractions`). `changed`: an L1-unchanged document
whose stored chunk state and `(model_version, prompt_version, ontology_version)` tuple match its
ledger row (the tuple's `prompt_version` hashes the prompt/schema identities, the chunk metadata
framing template `PROMPT_CHUNK_METADATA_TEMPLATE` and the resolved generation knobs — effective
max tokens, sampling temperature, reasoning effort and the resolved OpenRouter provider block —
and the extraction prompt carries no `chunk_index`, so identical chunk bytes at any position
share one `prompt_version` and re-folded cached answers attribute to the current chunk index)
skips description synthesis and semantic assessment; when its chunks also all have a
usable cached raw answer it skips extraction too (zero provider calls), re-folds the cached answers
through the same parse/fold with the current chunk index, still runs
consolidation/verdict/audit (cached raw extractions are re-folded and replayed through
consolidation idempotently: rows upsert, the observable snapshot stays unchanged) and leaves its
existing findings persisted; the Stack-level answer marks it `status: "skipped"` with
`reason: "unchanged"` (counted in `totals.skipped` and named in `totals.skippedDocuments`, with its
chunks counted in `totals.reusedChunks`), and the `documentId` branch answers a valid
`CompileResultDto` with zero extraction counters, `reused_chunks = chunks_read`,
`extracted_chunks = 0` and `extraction_pending: false`. A document with no L1 ledger hit extracts
only the chunks missing from L2 (each fresh answer is cached unless it failed or was shape-mangled),
runs description synthesis when requested and semantic assessment as today even when every chunk was
replayed from L2 — so a previously withheld document is assessed again and still withheld on retry
— and records its ledger row only when the compile was clean and not withheld. The mode is never echoed as a key in any response body; the bodies keep the same
key sets whatever mode was requested, while the additive counters (`totals.reusedChunks`,
`totals.extractedChunks`, `totals.skippedDocuments`, `reused_chunks`, `extracted_chunks`) and the
changed-mode plan numbers reflect what the mode did. The counters come from the compile seam's
tally: `extractedChunks`/`extracted_chunks` count chunks with one provider extraction call within
a compiled or unchanged-skipped document (a document that failed mid-compile contributes no
tally), and `skippedDocuments` names the unchanged subset of `skipped`. Over HTTP,
the whole-stack route parses `?mode=` and answers `400 invalid_request` in its
`{error:{code,message}}` envelope for a value outside `all`/`changed`; the per-document route
appends `?mode=` after `?dry_run=` and answers `422 literal_error` at `["query","mode"]`. The
MCP tool guards the argument itself, so an invalid mode is an `isError` result before any route
call.

**Rollout — `mode: "all"` re-extracts stored chunks and does NOT re-chunk.** Stored chunk content
now carries a bounded `document:`/`section:`/`context:` header prepended before trimming, hashing
and embedding (see `docs/ingest-api-contract.md` §5.1.2), so `content_hash` covers the header and a
compile never re-chunks a stored document in either mode. Documents stored before this content
landed keep their header-less rows and old `content_hash` values until re-ingested or replaced
through `replace_document` (or the PUT route); the ERP prod document (8 chunks) requires re-ingest
or backfill, and no backfill tool was built. Because `mode: "all"` ignores both caches, it
re-extracts whatever chunks are stored and never produces the header on an existing document.

**`dryRun` applies ONLY with `documentId`.** The Stack-level route accepts no `dry_run`, so
`dryRun: true` without `documentId` answers this refused payload with `isError` unset:

```text
{ outcome: "refused", reason: "invalid_request", message: "`dryRun` requires `documentId`: the Stack-level compile-kg route has no dry run, so only the per-document compile route can plan one." }
```

`dryRun: false` without `documentId` is ignored and behaves as absent (the whole-Stack compile).
With `documentId`, `dryRun: true` is the spend brake: it answers the `CompilePlan`
(`dry_run: true`, `planned_chunks`, `planned_chat_requests`, `cap`, `would_refuse`, `reused_chunks`)
and writes nothing (no ledger row, no cache row); `dryRun: false` or absent runs the real compile.
In `mode: "changed"` the plan and the spend brake always run the read-only L2 preflight and count
its cache misses as the planned extraction requests, including for a document the L1 ledger marks
unchanged (an all-warm unchanged document plans `0` with `reused_chunks` equal to `chunks_read`;
missing or corrupt L2 rows plan their misses and are bounded by the brake), so `would_refuse` is
computed on those cache-miss requests and a fully cached document is neither planned as refused
nor answered `413`, while a document with missing or unusable L2 rows is refused when its misses
exceed the cap.

**The accepted answer is the answered route's 200 body UNMODIFIED, per branch.** With only
`stackId` it is `CompileKgResultDto` (`stackId`, `documents`, `totals` with
documents, compiled, skipped, failed, findingsCreated, durationMs, reusedChunks, extractedChunks,
skippedDocuments, declared key order); a withheld contradiction there is NOT a refusal but a
`status: "failed"` document entry on a 200. With `documentId` it is `CompileResultDto` (fifteen
keys in declared order) for a real compile or `CompilePlan` for `dryRun: true`. Neither body
echoes `mode` as a key: the key sets are the same whatever mode was requested. There is no wrapper
and no discriminator. The pinned shapes and
reasons are in `docs/mcp-payload-pins.md` (section "The `compile_kg` payload and refusal
contract").

**Refusals come in the two MCP shapes, and the per-document branch names the document.** On the
Stack-level branch the route's `{error:{code,message}}` envelope becomes a JSON payload with
`isError` unset: `{ outcome: "refused", reason, message }` (keys in that order), carrying the
route's own tokens (`invalid_request`, `unknown_stack`, `stack_inactive`, `stack_lookup_failed`,
`busy`, `provider_unavailable`, `internal_error`). On the `documentId` branch:

- a tokenised `409 busy` envelope becomes `{ outcome: "refused", documentId, reason: "busy",
  message }` with `isError` unset (keys in that order);
- a tokenised `409` withheld refusal `{ code: "compile_withheld_by_contradiction", message,
  pending }` becomes `{ outcome: "refused", documentId, reason:
  "compile_withheld_by_contradiction", message, pending }` (keys in that order), keeping the
  route's `pending` object whole (`tokens`, `findingIds`, `nextStep`);
- a tokenless `{detail}` body (404 unknown document, 409 no stored chunks or verdict, 413 over
  cap, 500 cap defect) becomes an `isError` result carrying `Error: <detail sentence>` verbatim,
  inventing no token; a non-string `detail` (the 422 validation array) or a plain-text body
  becomes `errorResult("Error: " + JSON.stringify(body))` or `errorResult("Error: " + body)`
  respectively.

A refused call writes nothing.

**Its flow-surface declaration.** The `compile` operation declares
`mcp: { kind: "present", tools: ["compile_kg"] }` (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`),
while the whole-stack route stays in `KG_OUT_OF_FLOW_ROUTE_GROUPS`
(`packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts`) with a reason naming `compile_kg` as
its MCP twin; the `ingest` operation's MCP absence reason is narrowed to ingest alone.

#### `graph_health`: the report the route serves, reachable over MCP

`graph_health` serves exactly what `GET /domain/kg/stacks/{stackId}/graph/health` serves: the scope
statement and all sixteen axis records, with no findings and no verdict
(`packages/llmwiki-kg/ts/src/mcp/tools.ts:509-521` is its whole entry, the handler at
`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:56`, and the dispatch arm at
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:86-88`). It imports `measureStackHealth` and
serialises its answer (`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:69`), so the two transports
cannot disagree about which axes exist.

**It is not `lint_kg` under another name, and the difference is the axis set.** The lint answers
findings, a verdict and its own nine axes; the report answers sixteen axes and no findings
(`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:11-17`). Declaring one the other's twin would have
stated a sameness a client would disprove on its first call.

**It takes no `accepted_only`**, for the reason the route does not
([above](#the-health-report-measured-wide-and-served-on-both-transports)): every figure it reports
is the wide graph, and the scope statement says so in words.

#### `kg_maintenance`: one tool, three modes, and the routes' own code

`kg_maintenance` is one tool whose required `mode` is one of exactly three values — `reclassify`,
`prune`, `synthesize` (`packages/llmwiki-kg/ts/src/mcp/tools.ts:523-554`, the closed set at
`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:86`, the dispatch arm at
`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:89-92`). One tool and not three because the flow
names ONE operation, and three names would have made that declaration false while growing the
union's inventory by two more names than the flow has operations.

Each mode calls the operation's own core function instead of a copy of it — `reclassifyStack`,
`pruneClassificationFailures` and `backfillStack`, dispatched by a switch over the checked mode
(`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:340-347`). `reclassify` and `prune` expose a
core function the route handler merely validates and forwards, so this tool calls what the handler
calls; `synthesize` does not, so it is invoked through a minimal request/response adapter that
supplies the path parameter and captures the JSON body the handler would have sent
(`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:169-211`). That extraction is owed where the
adapter stands, and it is named as owed rather than presented as a clean shape.

**Two gates are the routes' own, and both refuse instead of answering something plausible.**
`reclassify` is refused when the deployment configures no classifier, in the route's own words
(`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:258-260`), because a sweep that decided nothing
and answered success is indistinguishable from one that found nothing stale. A Stack nothing holds
is refused with the routes' `Stack '<id>' not found` sentence.

**`prune` is a dry run unless the call confirms it, and `mode` is required.** `mode: "prune"`
reports the retention window and deletes nothing until the call also sends `confirm: true`, and
only that boolean does: absent or `false` reports and deletes nothing, and any other value is
refused by name rather than coerced. The flag is FORWARDED to `pruneClassificationFailures` rather
than decided by the tool
(`packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts:272`), so the tool and `POST
/stacks/:stackId/classification-log/prune?confirm=true` delete on one rule and the default on both
transports is the report. `confirm` is read by `prune` alone — `reclassify` and `synthesize` IGNORE
it, because their HTTP routes read no such flag either and a refusal here would be a divergence
invented on one transport. A `confirm` that is not a boolean is refused by name
(`Error: 'confirm' must be a boolean.`), the `accepted_only` precedent. A call that names no `mode`
is refused with the accepted set spelled out
(`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:130`), and a `mode` outside the three is refused
echoing what was read, so a client never has to guess the vocabulary.

**It is the second writer in this dimension and it writes no acceptance.** `reclassify` and
`synthesize` write classifications and descriptions through the routes' own transactions;
`accept_finding` ([above](#accept_finding-the-repair-surface-that-records-a-decision)) remains the
only surface that records a decision in `kg_finding_acceptances`.

## One `/mcp`, one auth policy, and the operator consequence

A single endpoint cannot carry two policies, so the one `/mcp` carries the graph's:
`X-API-Key`. The policy is the graph package's own middleware, not a copy of it —
`apiKeyPolicy` is `createRequireApiKey(kgConfig)` (`packages/api/src/host/mcp-http.ts:144`),
bound factory declared at `packages/llmwiki-kg/ts/src/auth.ts:46`. `packages/api` declares
no `express`, so the Express surface the middleware needs is a two-method facade
(`status`, `json`) over the real `ServerResponse`
(`packages/api/src/host/mcp-http.ts:165-177`); the refusal body is therefore
`auth.ts`'s own bytes and cannot drift from it.

Enforcement is the **first statement** of `handleMcpHttp`
(`packages/api/src/host/mcp-http.ts:238`), through `admitApiKey`
(`packages/api/src/host/mcp-http.ts:186-193`) — before any method handling and before any
body is parsed, so a refused caller learns nothing about the surface, not even which
methods it accepts. The refusal is `401` with
`{"detail":"Invalid or missing API key. Provide it in the X-API-Key header."}`
(`packages/llmwiki-kg/ts/src/auth.ts:63`, status at `:23`, message at `:20-21`).
`handleMcpHttp` is reached only under `isMcpHttpPath(req.url)`
(`packages/api/src/host/server.ts:628`; the predicate is
`packages/api/src/host/mcp-http.ts:126-129`), so no other route changed.

**The pass-through default is the graph's, unchanged.** `authEnabled` is derived as
"`AKS_API_KEY` is not empty" (`packages/llmwiki-kg/ts/src/config.ts:316`, field at `:144`),
and the middleware calls `next()` without inspecting the header when it is false
(`packages/llmwiki-kg/ts/src/auth.ts:52-56`). So:

| `AKS_API_KEY` | `/mcp` behaviour                                                    |
| ------------- | ------------------------------------------------------------------- |
| unset / empty | **pass-through**: every request is served, no header inspected      |
| set           | the header is **required**; missing or wrong both answer the `401` above |

**The consequence, stated plainly and never silently:** an operator who sets `AKS_API_KEY`
now needs `X-API-Key` for the **streamable-HTTP wiki tools too**, because one endpoint
cannot carry two policies. Before this change the wiki `/mcp` inspected no header at all.
stdio (`serve`, the container's default mode) is unaffected — there are no headers on that
transport, so there is nothing for the policy to inspect. `/health` is unaffected as well:
it is a graph route outside `isMcpHttpPath`.

Measured, six request outcomes against a spawned `dist/api.js host --port 0`
(`test/mcp/mcp-auth-policy.test.ts`, 6/6): no header with a key configured → `401` with
those exact bytes; correct header → `200` and the whole union; **wrong** header →
the same `401` and the same bytes (so the check is real rather than "a header is present");
`/health` without a header in the same child → `200`; no key configured → `200` and the
union; stdio `serve` with a key configured → the union, unaffected.

## `serve` (stdio): the graph listener the process binds for itself

Four of the graph tools are HTTP clients of a graph API. What they are handed is
`ResolvedDependencies` (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:365-369`), and it is
exactly `baseUrl`, `apiKey` and `fetchImpl` — no pool, no database handle. The wider
`McpDependencies` (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:318-348`) is what a caller
injects, and its optional `database` belongs to the tools that work on stored rows; the HTTP four
never read it. The other seventeen — `lint_kg`, `accept_finding`, `list_findings`, `graph_health`,
`kg_maintenance`, the contradiction readers and resolvers, the override acts, `replace_document`
and `compile_kg` — read or transact through the package's own handle, or through the route
handlers `compile_kg` adapts (the whole-stack and per-document compile handlers) with the
optional `compile` collaborators
(`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:265-284`,
`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:697-705`,
`packages/llmwiki-kg/ts/src/mcp/list-findings.ts:85-86`,
`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:69`) and need no listener at all. For the
four that do, a stdio process that bound nothing would advertise tools whose every call died
at a socket, so `serve` binds one itself: `startGraphListener`
(`packages/api/src/host/mcp-union.ts:369-393`) mounts `createApp()` alone on a loopback
address (`:378` binds port `0`, `:396` is `127.0.0.1`) and dispatches **only**
`/aks/v1` (`packages/api/src/host/mcp-union.ts:333`, predicate at `:341-344`), so the graph
app's write routes (`/documents`, `/ingest`, `/synthesize`, `POST /stacks`) are not
published on a port `serve` opened on its own initiative.

Three properties are structural rather than configured:

- **The announcement goes to stderr**, never stdout: in this mode stdout IS the protocol
  channel. The line is
  `[kg] serving the graph tools from http://127.0.0.1:<port>`
  (`packages/api/src/main.ts:464`), and stdout stays parseable JSON-RPC byte for byte.
- **An explicit `AKS_BASE_URL` still wins and binds nothing.** `configuredKgBaseUrl`
  (`packages/api/src/host/mcp-union.ts:305`) is the single reader of that rule and
  `selfServedKgBaseUrl` refuses to answer when it is set
  (`packages/api/src/host/mcp-union.ts:324-330`), so an operator naming an external graph
  API gets no listener and no announcement.
- **The listener dies with the session.** It is closed on stdin `end`
  (`packages/api/src/host/mcp-union.ts:287-290`), not on the transport's `onclose`, which
  the SDK's stdio transport fires only from its own `close()`. Without that hook the
  process keeps an open handle and `serve` stops exiting 0 when its client closes stdin.

**What a graph tool answers with no usable database** is
`AKS server returned 500: Internal Server Error`, as plain text and **without** a tool-level
`isError` flag. That is the honest outcome for a deployment with no Postgres: the graph
route ran in the same process and failed on its database. The missing flag is the graph's
ported behaviour for a non-200 response, not a defect introduced by this composition.

Registering the graph tools touches nothing at boot: it converts each tool's own
`inputSchema` and installs handlers, opens no connection and resolves no Stack. A tool that
needs a backend fails per **call**, and only its own call.

## The second recipe: a reference build that ships nowhere

`packages/llmwiki-kg/Dockerfile` (140 lines, `EXPOSE 8000` at `:117`,
`CMD ["node", "packages/llmwiki-kg/ts/dist/index.js"]` at `:140`) and
`packages/llmwiki-kg/docker/` are **a reference build, not a deliverable**: nothing pushes
them, no tag names them, and the published `linux/amd64` artifact is the root image only.

The evidence for that verdict, cited rather than assumed:

- **No workflow pushes any image.** `publish.yml` publishes the npm package through OIDC
  Trusted Publishing and touches no registry; `ci.yml` builds and runs containers and
  pushes nothing.
- `urgosxd7/llmwiki:latest` appears exactly twice in the repository, both in
  `docker-compose.hub.yml:47` and `:60`. Publishing an image is a human step.
- `createKgApp()` at `packages/llmwiki-kg/ts/src/index.ts:41` stays as a **test
  composition** — `packages/llmwiki-kg/ts/src/kg-app.test.ts` mounts it directly — and is
  not the entrypoint of any published artifact.

CI still builds and boots that recipe
(`.github/scripts/docker-images-check.sh`, second check), because an abandoned Dockerfile
rots into one that does not build, and a green pipeline would not notice. **That check is
about the tree, not about the product**, and no wording anywhere may call the recipe shipped
or published.

Retiring the file, its `docker/` directory and the remaining references is tracked work,
not a silent omission: the list of what still names it — including
`test/artifact/kg-container-entry.test.ts`, `test/package-selection-union.test.ts`,
`packages/llmwiki-kg/docker-compose.yml:23-25`, `packages/llmwiki-kg/README.md:76,565-566`,
`docs/turborepo.md` and the recipe's own `packages/llmwiki-kg/Dockerfile:5` "WHY BOTH
EXIST" comment — is recorded in `odd/tasks/one-image-both-mcp-surfaces.md`, L7.

## Why the mount cannot live inside `createApp` (the reference composition)

The reasoning below is about `createKgApp`, which the published image does **not** run. It
is kept because it explains the shape of the reference composition and because the same
property decides where a self-served graph listener can mount.

`installFallbacks` (`packages/llmwiki-kg/ts/src/server.ts:247`) appends a terminal handler
at `packages/llmwiki-kg/ts/src/server.ts:250-252`:

```ts
app.use((_req: Request, res: Response) => {
  res.status(404).json({ detail: "Not Found" });
});
```

That handler is pathless, so it matches every request Express has not already answered,
and it **responds** rather than calling `next()`. It is installed at
`packages/llmwiki-kg/ts/src/server.ts:320`, two lines before `createApp` returns
(`:322`).

**So any route appended to the returned app is unreachable**: the catch-all answers first.
A mount added to the result of `createApp()` would answer `{"detail":"Not Found"}` exactly
like a path that was never mounted, and the defect would present as "the mount did not
work" rather than "the mount was installed one step too late". `createKgApp` is therefore
an outer app that claims `/mcp` before delegating every other path to `createApp()`
(`packages/llmwiki-kg/ts/src/app.ts:78`, the `/mcp` registration at `:81-87`, the
delegation at `:88`).

That is also why the published image's `serve` mode mounts `createApp()` on its **own**
listener instead of appending a route to it: `packages/api/src/host/server.ts:67` imports
`createApp` from `@repo/kg/server` and `createGraphApp` returns it unmodified
(`packages/api/src/host/server.ts:578-579`), so anything changed inside it would land in
the wiki's listener too.

### The composed app: `/mcp` is claimed before the inner app sees anything

`createKgApp` (`packages/llmwiki-kg/ts/src/app.ts:78`) is two registrations and nothing
else:

1. `app.all(MCP_HTTP_PATH, guard, express.json({ strict: false }), handler, mcpErrorHandler)`
   at `packages/llmwiki-kg/ts/src/app.ts:81-87` claims the **exact path** `/mcp` with its
   own guard, its own parser, the MCP handler and the chain's own error middleware.
2. `app.use(createApp(...))` at `packages/llmwiki-kg/ts/src/app.ts:88` hands every other
   path — all of them, because an `/mcp` request is answered inside the chain above and
   never falls through — to the untouched inner app.

Order is the whole contract. The route is registered first, so an `/mcp` request is
answered there and never falls through to the inner app's catch-all; every other path skips
it entirely and keeps the inner app's middleware, routers, `404` body and error handler
exactly as the existing suite pins them. `/mcp` requests also never reach the inner body
parser, so no request is parsed twice.

### A route, not a prefix — and `all`, not `post`

Both halves of that first registration are deliberate, and each was measured on the built
image after a working version had got it wrong.

**A route, not a prefix mount.** `app.use("/mcp", …)` prefix-matches, so it also claims
`/mcp/mcp` and `/mcp/<anything>`. Measured against the pre-fix build, `POST /mcp/mcp`
with a valid key answered `406` carrying the SDK's own envelope —
`{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must
accept text/event-stream"}}` — which means the MCP chain ran, where the pre-branch build
had answered `404`. The exact-path route answers `404 {"detail":"Not Found"}` for
`/mcp/mcp` and `/mcp/<anything>`, identical to any path no router knows, and the test
`does not claim /mcp/mcp: only the exact path is served`
(`packages/llmwiki-kg/ts/src/kg-app.test.ts:164`) compares the nested path against a
non-KG route inside the same test, so the assertion is "the MCP handler never ran" rather
than a literal string.

**`all`, not `post`.** The Streamable HTTP transport answers three methods on the one
path: `POST` carries JSON-RPC requests, `GET` opens the server-sent-event stream replies
are streamed over, and `DELETE` ends a session. A `POST`-only route never enters the
chain for the other two methods at all, so the SSE stream would be silently dropped —
no error, just a client that waits forever — and session teardown would answer as an
unmounted path. That is why the registration is `app.all`, and
`still serves GET and DELETE, the transport's SSE and session methods`
(`packages/llmwiki-kg/ts/src/kg-app.test.ts:180`) pins both.

### The error middleware is what keeps a parse failure in the KG envelope

`express.json({ strict: false })` (`packages/llmwiki-kg/ts/src/app.ts:84`) hands the
handler an already-parsed body, which is what the SDK transport prefers over reading the
stream again. That convenience is not by itself an error-handling property: a body the
parser rejects leaves it as `next(err)`, and before this middleware existed that error
left the whole chain. Measured on the built image, `POST /mcp` with body `{oops`
answered `400` with Express's **default HTML error page**, carrying a `SyntaxError`
stack whose frames named `node_modules` paths — an internal disclosure, on a public
endpoint, in a shape no KG route uses.

`mcpErrorHandler` (`packages/llmwiki-kg/ts/src/mcp/http.ts:196-214`) is what makes the
envelope true. It is a four-argument error middleware placed **after** the parser inside
that same `app.all` chain (`packages/llmwiki-kg/ts/src/app.ts:81-87`), and the position
is the whole mechanism: Express only invokes an error middleware registered after the
layer that failed, so listing it after `express.json` is exactly what lets it receive
the parser's `next(err)`. It answers a parse failure with a fixed
`400 {"detail":"Invalid JSON body"}`, and any other failure in the chain with a generic
4xx/5xx `detail` — never `err.message`, never a stack, never HTML. Re-measured after the
fix: `400`, `application/json; charset=utf-8`, body exactly
`{"detail":"Invalid JSON body"}`, and no `SyntaxError`, no `node_modules`, no stack frame.
`is answered with the KG error envelope, never an HTML stack trace`
(`packages/llmwiki-kg/ts/src/kg-app.test.ts:107`) asserts that envelope and each of those
absences.

**Why this is spelled out.** The middleware does not explain itself. An error handler
whose only visible job is saying "Bad Request" reads like ceremony, and the obvious next
move — delete it, nothing reaches it — restores the HTML stack page on the one input
that does.

### The transport is stateless, and there is no session map on purpose

`MCP_HTTP_PATH = "/mcp"` is declared once, at `packages/llmwiki-kg/ts/src/mcp/http.ts:58`,
so the mount and any client constant cannot drift. Each request runs `answerMcpRequest`
(`packages/llmwiki-kg/ts/src/mcp/http.ts:111-128`), which builds a fresh server with
`createMcpServer` (`:116`), constructs one `StreamableHTTPServerTransport` from
`STATELESS_OPTIONS` (`:117`, constant at `:79-81` — the SDK's documented stateless mode),
hands the already-parsed `req.body` to `handleRequest` (`:122`), and closes the server in
`finally` (`:126`).

**There is no session map in this module, and that absence is the design.** A session map
would be per-process memory, so the moment two replicas sit behind one load balancer a
client's second request lands on a process that never saw its `initialize`. Stateless
costs one re-initialization per request and makes the listener answerable by any number of
callers without coordination; `server.close()` in the `finally` is what stops a per-request
server from leaking its transport listeners after the reply is already written.

The published surface's HTTP handler follows the same shape in `packages/api`; the
substantive difference is where the body comes from — this module calls no body
middleware, so the wiki handler reads JSON itself, while here `express.json` has already
parsed it. A rejection from the handler itself is forwarded with `next`
(`packages/llmwiki-kg/ts/src/mcp/http.ts:147`) rather than answered inline, so a
transport-level failure reaches the same envelope.

### The typing boundary: two named assertions, at one edge

`packages/llmwiki-kg/ts/tsconfig.json:17` enables `exactOptionalPropertyTypes`. The root
config that compiles `packages/api` does not (`tsconfig.json:2-19`; it sets `strict` at
`tsconfig.json:6` and nothing finer), which is why `packages/api/src/host/mcp-http.ts:256`
can spell `{ sessionIdGenerator: undefined }` inline while this package cannot. The
installed SDK declares the option as `sessionIdGenerator?: () => string`
(`node_modules/@modelcontextprotocol/sdk/dist/esm/server/webStandardStreamableHttp.d.ts:48`)
and its interface member as `onclose?: () => void`
(`node_modules/@modelcontextprotocol/sdk/dist/esm/shared/transport.d.ts:75`), while the
class it ships exposes an accessor typed `(() => void) | undefined`
(`node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.d.ts:70-71`) —
two declarations of the same member that agree at runtime and disagree under the
stricter flag. Those two dependency lines move when the dependency is upgraded; the
two assertions below are the stable place to read the fact.

| Assertion           | Where                                         | What it bridges                                           |
| ------------------- | --------------------------------------------- | --------------------------------------------------------- |
| `STATELESS_OPTIONS` | `packages/llmwiki-kg/ts/src/mcp/http.ts:79-81` | the option field accepts `() => string` only              |
| `asTransport()`     | `packages/llmwiki-kg/ts/src/mcp/http.ts:97-99` | `onclose` optionality between the class and the interface |

**This is an upstream typing defect worked around at one boundary, not a design
compromise.** Each assertion carries its reason in JSDoc at the point of use
(`packages/llmwiki-kg/ts/src/mcp/http.ts:69-78` for the option,
`packages/llmwiki-kg/ts/src/mcp/http.ts:83-96` for the interface), and neither changes
what the process does.

## Deployment observation: the provider-free tools inherit a provider boot gate

`packages/llmwiki-kg/ts/src/index.ts:33` runs `validateConfig(config)` inside a `try`
(`:34` is the call) and exits the process on failure (`:38`); the listener is bound
afterwards, at `packages/llmwiki-kg/ts/src/index.ts:69`. `validateConfig`
(`packages/llmwiki-kg/ts/src/config.ts:335`) performs five checks, each of the form "a
provider is selected but the credential for it is empty". **It checks presence; it does
not call a provider.** A credential that is present and wrong passes this gate.

Eighteen of the graph's twenty-one MCP tools call no provider at all — four read the graph through
the HTTP API and fourteen read or write the stored rows: `query_stack`, `traverse_stack`,
`get_entities` and `list_stacks` proxy the graph API (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:548`,
`:620`, `:652` and `:685`), while `lint_kg` and `accept_finding` run no provider at all
(`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:265-284`,
`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:697-705`), and `list_findings` and
`graph_health` neither (`packages/llmwiki-kg/ts/src/mcp/list-findings.ts:85-86`,
`packages/llmwiki-kg/ts/src/mcp/graph-health.ts:69`); the contradiction readers, resolvers,
quarantine pair, veracity view, `list_link_candidates` and the override acts read or write stored
rows without a provider too. `kg_maintenance` calls a model only in two of its three modes —
`reclassify` and `synthesize` — while `prune` only reads unless the call confirms the deletion it
reported (`packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts:340-347`); and `replace_document` calls
the configured embedding and extraction provider only for an accepted replacement, while a
same-hash no-op and a refused call call none (`packages/llmwiki-kg/ts/src/mcp/replace-document.ts:197`);
and `compile_kg` calls the configured extraction provider for the documents and chunks its
compile mode extracts on either branch (or for the named document on the `documentId` branch),
while a `dryRun: true` plan, an argument error, a refused envelope or an unconfigured-provider
refusal calls none
(`packages/llmwiki-kg/ts/src/mcp/compile-kg.ts`).
Those eighteen therefore inherit a boot
gate they do not need.

**This applies to the reference composition only** — the published image starts
`dist/api.js`, which does not run `validateConfig` — and it is **recorded, not fixed**.
Making the check lazy would change boot semantics that
`packages/llmwiki-kg/ts/src/config.test.ts:416-417` pins as a throwing contract, which is
not a zero-cost change and is a decision for whoever retires the recipe.

## Verifying the published surface

The acceptance criterion has two parts, and the second one is the one that catches a
wrong answer:

1. `tools/list` on the **built artifact** enumerates the 40 names, with `list_stacks` once
   — the count and the exact set, not "more than 40".
2. One real `tools/call` succeeds end to end through the same transport a client uses.

Enumeration alone is not evidence: a surface can advertise a tool whose every call dies at
a socket, which is exactly what `serve` mode did before it bound its own graph listener.
The suite that holds both here is `test/mcp/one-image-both-mcp-surfaces.test.ts` (the
union against the built distribution), `test/mcp/stdio-self-served-kg.test.ts` (the
self-served listener, its stderr announcement, and an `AKS_BASE_URL` that wins and binds
nothing) and `test/mcp/mcp-auth-policy.test.ts` (the six request outcomes above). The
container-level gate is `.github/scripts/docker-images-check.sh`: it runs the built root
image in `host` mode against the viewer's origin gate and in `serve` mode over one stdio
MCP session, asserting `initialize` and then that `tools/list` advertises all 40 names with
`list_stacks` exactly once.

**Both gates carry this inventory now, and saying how each one checks is what makes the
agreement mean something.** `test/mcp/union-inventory.ts` (`EXPECTED_UNION_TOOLS`) is a
40-name literal that `one-image-both-mcp-surfaces.test.ts` and `mcp-auth-policy.test.ts`
compare with `toEqual`, so a missing name, an extra name and a changed order each fail
there; `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES`) carries the same 40
names and compares the container's `tools/list` against them in both directions, so a name
recorded but served nowhere and a name served but unrecorded each fail the image gate.
The suite is the exactness gate; the container script is the reachability gate, and
`test/artifact/docker-images-check-union-record.test.ts` compares the two literals without
Docker.

A negative control belongs with that: an unmatched path such as `/mcp-nope` must answer
the router-never-ran body `{"detail":"Not Found"}`, which is what
`packages/llmwiki-kg/ts/src/kg-app.test.ts:164` asserts for `/mcp/mcp`.
