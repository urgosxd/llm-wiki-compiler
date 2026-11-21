# KG graph health — read-only, report-only

Feature branch `feat/kg-graph-health`. Base `HEAD` is `26d7c500e1964251494a1eadac2fc43fc4abacda`.
Contradiction detection is deferred by decision (L1): nothing here plans, scaffolds or provisions it.

## Specs

### Scope

- **S1** — Human, verbatim (L1): "solo deja para el final lo de contradicciones porque será un mecanismo mucho más grande, por ahora solo el health del graph como en wiki". This unit builds the graph health report only. Contradiction detection is deferred, with its reason recorded, and must not be built, planned, scaffolded or provisioned here.
- **S2** — "Read-only, deterministic, no model, no provider spend, no writes of any kind."

### The report contract, copied from the wiki linter — not reinvented

- **S3** — "count **plus** the population it was measured against — a number without a denominator lies by omission"
- **S4** — "named items, not only the aggregate"
- **S5** — "a third state, `no-verificado`, for an axis that could not be measured — a refused measurement, never a zero". Ruled (L8, D4): the shared type carries **three** states — `measured`, `measured-empty`, `no-verificado` — because population 0 with count 0 is a *successful* measurement of nothing and must not render as unmeasurable. A `no-verificado` axis never carries a nonzero count or a non-empty item list.
- **S6** — "the response states its scope in words"
- **S7** — "`deterministicErrors` was removed there because nothing read it. Do not recreate a verdict nothing consumes."
- **S8** — "If the wiki shape can be shared, share it; if it cannot, say why before writing a parallel one. Two report shapes for one product is the same defect as two transports." Resolution recorded in §Open decisions; nothing is written until it is ruled. Ruled (L6, D1): the shape is declared **once** in `@repo/foundation`; `@repo/kg` adopts it; `@repo/wiki` keeps its own and is **untouched**; and a test in `@repo/api` — the only package allowed to import both — asserts the two are field-for-field compatible, so divergence fails CI instead of drifting. The eventual wiki migration is then a **deletion**, not a rewrite.

### Surface

- **S9** — "Extend the existing report surface; do not add a third transport." Ruled (L7, D3): the report extends the existing non-oracle router as `GET /domain/kg/stacks/:stackId/graph/health`; `/aks/v1/*` is a 1:1 oracle port and must not grow a route. The MCP twin is a **named follow-up**, and its cost is not cosmetic: "this project is reached through the MCP server or the image. An HTTP-only health report is invisible to the client that actually consumes the product."

### Tests

- **S10** — "a test that proves the health check mutates nothing. Run every axis over a fixture and assert the graph tables are byte-identical afterwards." That is the pin a future repair smuggled into the health path would fail.
- **S11** — "one per axis, each bisected — a fixture carrying the condition produces the finding with its population, and a clean fixture produces silence with its population. An axis that only ever reports is as useless as one that never reports."

### Hard constraints

- **S12** — "`wiki ↔ kg` and `{wiki,kg} → api` stay forbidden." If reusing the wiki report type needs a reach across that boundary, stop; "a shared type belongs in `@repo/foundation`, not in a cross-package import."
- **S13** — "No `.env`, no keys, no credentials, no provider spend, no adopted test containers (`TESTCONTAINERS_REUSE_ENABLE=false`). The database-backed suites are real here: they fail without a database, and `LLMWIKI_TEST_ALLOW_NO_DATABASE=1` is never set in a committed script."
- **S14** — "Nothing pushed, no PR, no merge. Slices of ~400 authored lines." with "`Risk:` line on every commit."
- **S15** — "Report every premise with `path:line`; an absence claim needs the command whose output was empty."

### The five candidate axes (Phase 1 measured them; the ruling selects)

- **S16** — the candidates measured in §Map are ruled (L7, D2) into **five axis records**: **A1a** direct attribution — 0, labelled **structural**, because no column exists rather than because nothing is unattributable, and those are different facts, one of them a defect; **A1b** transitive coverage through `entity_source_documents` — a real ratio with a real denominator; **A2** staleness — `no-verificado`; **A3** endpoint integrity — 0 whose reason is the foreign key; **A4** class composition. Two denominators are two axis records, never one: a single axis record cannot carry two denominators honestly. The asymmetry is the headline — entities have `entity_source_documents` (`packages/llmwiki-kg/db/schema.sql:215-221`), relationships have nothing, so attribution exists on one side of the graph and not the other.
- **S17** — Ruled (L8): the shipped wiki gate at `packages/wiki/src/linter/health.ts:324` (the stated invariant) and its enforcement at `packages/wiki/src/linter/health.ts:369` inside `emptyPopulationReason` (`packages/wiki/src/linter/health.ts:365-371`), registered as the first entry of `REFUSAL_CHECKS` at `packages/wiki/src/linter/health.ts:453` requires `population > 0`, so an empty wiki renders as **unmeasurable** when it is measured and empty — the exact "an empty index and an empty Stack must be distinguishable" defect this campaign fixed once, reintroduced one layer up in the gate. That is a **separate defect for a separate unit**: named here with its `path:line`, deliberately **not fixed here**, because "a cross-package fix smuggled into a KG delivery is how the last three branches grew to 3,500 lines."
- **S18** — Ruled (L9): the reachable pgvector container is schema-only and **empty**, `DATABASE_URL` and `LLMWIKI_TEST_DATABASE_URL` are unset, and no `psql` is on `PATH`. The bisected fixtures are therefore the only source of real counts, and **the report's populations will never be validated against real data in this unit**. That limitation is stated, not implied.
- **S19** — Ruled (L6): the A4 rationale, in the Manager's own correction of its premise — "nothing in production hides composition, because nothing in production counts it. Six readers filter by verdict and none reports it." There is no shipped digest at all: the only `graphHash` is the test instrument at `test/fixtures/kg-ingest-measure.ts:291`.

## Map (Phase 1 — measured, not proposed)

Workspace layout established first: `pnpm-workspace.yaml:4-8` maps `@repo/kg` to `packages/llmwiki-kg/ts`, `@repo/wiki` to `packages/wiki`, `@repo/foundation` to `packages/foundation`, `@repo/api` to `packages/api`. There is no root `src/` and no `libs/` (`ls src`, `ls libs` both exit 2). Authoritative KG DDL is `packages/llmwiki-kg/db/schema.sql` (no migration runner: `packages/llmwiki-kg/db/migration_kg_ontology_verdict.sql:11-12`).

### A1 — Attributable-ness: direct attribution is structurally zero

- `ontology_relationships` carries **no** `document_id`, `source_document_id` or chunk column. Live `information_schema.columns` returns 30 columns, none document-shaped; DDL at `packages/llmwiki-kg/db/schema.sql:181-204`.
- **`stack_id` is NOT document attribution.** `stacks` has no document column (`packages/llmwiki-kg/db/schema.sql:13-16`); `stack_documents.stack_id references stacks(id)` (`packages/llmwiki-kg/db/schema.sql:43`), so a stack is 1:N over documents, and `stack_id` identifies a collection, not a document.
- Entities DO have document attribution that relationships lack: `entity_source_documents(entity_id, document_id, stack_id, contributed_at)` at `packages/llmwiki-kg/db/schema.sql:215-221`, written at `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:340`.
- **Answer: 0 relationship rows are directly attributable to a document, and that is structural** — no column records it, so it is 0 for every row that can ever exist. This is the headline of the map, and it is a measurement, not a defect this unit fixes.
- Transitive attribution does exist through the endpoints' `entity_source_documents`, but it yields a document **set** per relationship, never a document: a cross-document edge has two disjoint endpoint sets, so "which document does this relationship belong to" is not well defined in general.
- Population: the reachable database is **empty** (every `count(*)` returned 0), so no attributable/unattributable ratio can be reported from data. That population is `no-verificado` in this environment; a populated KG database settles it.

### A2 — Staleness: the signal does not exist

- `source_hash` identifies a document version: `packages/llmwiki-kg/db/schema.sql:61` on `stack_documents`. `content_hash` identifies chunk text: `packages/llmwiki-kg/db/schema.sql:101` on `document_chunks`. `extracted_at` identifies a row's extraction instant: `packages/llmwiki-kg/db/schema.sql:162` (entities), `:194` (relationships). `last_seen_at` is entity-only: `:159`.
- No graph-hash and no schema-version column: `grep -rn "graph_hash\|graph_hash_v\|schema_version" --include=*.ts --include=*.sql .` returns only `test/ci/fallow-report-gate.test.ts:32`, unrelated tooling.
- **Not computable.** A relationship records *that* an extraction ran, never *what* fed it (no document or chunk reference), and no hash is recorded at extraction time to compare against `stack_documents.source_hash`. The relationship upsert's `do update set` covers only confidence, description and verdict, and never refreshes `extracted_at` (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:688-717`).
- `updated_at` is not a substitute: `stack_documents` has no `updated_at` column at all, and `stacks.updated_at` (`packages/llmwiki-kg/db/schema.sql:21`) is stack metadata, not document content.
- **Verdict: `no-verificado`**, with the reason naming the absent extraction-input record. This is exactly the third state's purpose — a refused measurement, not a zero.

### A3 — Endpoint integrity: 0 because the constraint makes it 0

- `from_entity_id uuid not null references ontology_entities(id) on delete cascade` at `packages/llmwiki-kg/db/schema.sql:185`; the same for `to_entity_id` at `packages/llmwiki-kg/db/schema.sql:186`.
- Live `pg_constraint` confirms both real PostgreSQL foreign keys targeting `ontology_entities.id`, with `confdeltype='c'` and `condeferrable=false` — cascade, not deferrable.
- Relationship identity is `(stack_id, from_entity_id, to_entity_id, type)` on UUID foreign keys (`packages/llmwiki-kg/db/schema.sql:203`); endpoint names and types are not stored, so there is no `(name,type)` identity to dangle.
- **A dangling endpoint is impossible by construction.** The report's 0 must say the foreign key is what makes it 0 — not that a check found nothing.

### A4 — Class composition: the only surface that counts it

- The three columns exist on BOTH tables: `packages/llmwiki-kg/db/schema.sql:403-405` (entities) and `:424-426` (relationships), each `ontology_verdict text not null default 'accepted'`, `ontology_rejection_reason text`, `ontology_offending_type text`.
- CHECKs, verbatim: `check (ontology_verdict in ('accepted', 'rejected'))` at `packages/llmwiki-kg/db/schema.sql:480-481` (entities) and `:508-509` (relationships); the reason domain at `:483-486` and `:511-514`; and the equivalence **`check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not null));`** at `packages/llmwiki-kg/db/schema.sql:488-489` (entities) and `:516-517` (relationships). The live catalogue returns the identical expression for both.
- Verdict domain as exercised: `export type OntologyVerdict = "accepted" | "rejected";` at `packages/llmwiki-kg/ts/src/schema.ts:122`; rejection decided at `packages/llmwiki-kg/ts/src/core/graph-extraction.ts:418` and `:671`; accepted-wins collision rule at `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:604-609`.
- **The hash premise, corrected.** `graphHash` is identity-only but it is **not production code**: its only definition is `test/fixtures/kg-ingest-measure.ts:291`, selecting `(name, type)` at `:293` and `(from.name, type, to.name)` at `:296-300`, with no verdict component. `test/dimensions/kg-graph-hash-includes-class.test.ts:78` already pins that flipping every row to `rejected` leaves the digest unchanged.
- So the accurate statement is stronger and narrower than the brief's: class composition is invisible to the digest, that is already pinned, and **no shipped surface counts it** — six readers filter by verdict and none reports the composition. This report would be the only observability in the product that states it.
- Counts require data: the reachable database is empty, so all four numbers are 0 and prove nothing. Fixtures settle them.

### A5 — Graph readers: they do disagree, twice

- Six readers, each carrying a verdict filter: `readEntities` (`packages/llmwiki-kg/ts/src/core/graph_read.ts:631`, filter `:642`,`:651`, `ACCEPTED_ENTITY_CLAUSE` at `:368`); `pickEntityIdByName` (`:481`, filter `:492`); the traverse walk (`walkGraph` at `:593`, statement `:526-569`, filter `:557` bound at `:608`, `ACCEPTED_EDGE_CLAUSE` at `:371`); `/aks/v1/context` (`packages/llmwiki-kg/ts/src/routes/aks/context.ts:350`, `verdictClause` at `:337-338`); `/aks/v1/export` (`packages/llmwiki-kg/ts/src/routes/aks/export.ts:172`, `:204`, `verdictClause` at `:65-66`); `GET /domain/kg/stacks/:stackId/graph` (`packages/llmwiki-kg/ts/src/core/stack_graph.ts:220`, `verdictClause` at `:180-181`).
- Disagreement (a), default visibility: `/aks/v1/export` defaults `accepted_only` to **true** (`packages/llmwiki-kg/ts/src/routes/aks/query-params.ts:160`, rationale at `export.ts:158-160`), while `packages/llmwiki-kg/ts/src/routes/stack_graph.ts:119` defaults to **false** and `graph_read.ts:623-625` records that it is "the only one that defaults to the WIDE answer".
- Disagreement (b), what a row is: the traverse walk synthesises `null::text as ontology_verdict` for its seed row (`packages/llmwiki-kg/ts/src/core/graph_read.ts:535-537`), and readers project different column sets — `ONTOLOGY_CLASS_COLUMNS` at `packages/llmwiki-kg/ts/src/core/stack_graph.ts:158` versus `ENTITY_COLUMNS + CLASSIFICATION_COLUMNS` at `graph_read.ts:645`.
- Consequence for the report: the axes must state **which graph they measured** — wide (all verdicts) or accepted-only. That is part of the scope statement S6, not an implementation detail.

### The surface

- `/aks/v1/*` is a 1:1 port of the Python oracle and must not grow a route (`packages/llmwiki-kg/ts/src/routes/stack_graph.ts:5-11`).
- An existing read-only GET outside that namespace already exists to extend: `STACK_GRAPH_PATH = "/domain/kg/stacks/:stackId/graph"` at `packages/llmwiki-kg/ts/src/routes/stack_graph.ts:204`, registered at `:217-223`, mounted at `packages/llmwiki-kg/ts/src/server.ts:228-229`.
- So the report extends that router (e.g. `GET /domain/kg/stacks/:stackId/graph/health`) — existing transport, existing router, additive route. Express 5 (`packages/llmwiki-kg/ts/src/routes/aks.ts:23`).
- The wiki precedent is MCP-only: `lint_wiki` at `packages/wiki/src/mcp/wiki-read-tools.ts:369-385`, the registration call at `:369` with the name at `:370`. KG's own convention pairs each MCP tool with an HTTP twin (`packages/llmwiki-kg/ts/src/mcp/dispatch.ts:39-46`, `packages/llmwiki-kg/ts/src/mcp/tools.ts:110`), so whether the report gets an MCP twin in this unit is recorded in §Open decisions.

## Open decisions — awaiting the ruling

- **D1 (S8) — the shared shape.** Ground truth: `packages/wiki/src/linter/health.ts` is 585 lines and its per-axis shape is hard-coded to a closed five-literal union — `HealthAxisIdV1` at `:61-63`, ordered list `HEALTH_AXIS_IDS` at `:81-87`, discriminant `readonly axis: HealthAxisIdV1;` at `:106` — while `HealthReportV1` at `:167-171` carries wiki-specific `scope` and `attribution`. The third state is `export type HealthMeasurementStateV1 = "measured" | "no-verificado";` at `:96`. The scope statement is `HEALTH_SCOPE_STATEMENT` at `:180-183`, injected as `scope` at `:579-584`. Nothing health-related exists in `@repo/foundation` (`grep -rn "Health\|health" --include=*.ts packages/foundation/src/` returns empty). `@repo/kg` cannot import it (S12). Options:
  - **(A)** Generalize in `@repo/foundation` and migrate `@repo/wiki` in this unit. One shape, but rewrites the shipped response contract of a just-landed feature inside a KG unit, and blows past the ~400-line slice.
  - **(B)** Declare the shared shape in `@repo/foundation`, adopt it in `@repo/kg`, migrate `@repo/wiki` later. One declaration, but two live shapes until the wiki migrates — which is the defect S8 names.
  - **(C)** Declare the shape locally in `@repo/kg`, hold the conventions of S3-S7 field for field, and pin the agreement with a test. No cross-boundary reach, no wiki change, but a parallel declaration of the same ~20-line structure.
  - Recommendation: **(C)** for this unit, because S8's real subject is divergent conventions — a count without a denominator, no third state, no scope statement, a verdict nothing reads — not two declarations of one small structural type. (A) and (B) both put a change to a shipped wiki contract inside a KG unit. The letter of S8 favours (B), so this is the human's call.
- **D2 (S16) — which axes ship.** A3 and A4 are unambiguous. A2 is `no-verificado` only, by measurement. A1's definition is genuinely ambiguous and the two readings report different things: (i) direct attribution, structurally 0 and constant — honest but carries no information across datasets; (ii) transitive coverage through `entity_source_documents`, a real ratio with a real denominator. Recommendation: report **both numbers inside one axis** — "directly attributable: 0, no column records it" beside "attributable via endpoint documents: X of N" — which honours S3 and lies about nothing.
- **D3 (S9) — MCP twin or HTTP only.** The HTTP route extending the stack-graph router is settled. Whether an MCP tool ships in the same unit depends on whether the wiki's MCP-only precedent or the KG's twin convention governs. Recommendation: HTTP route in this unit; MCP twin as a follow-up, since the MCP tool list is a consumer-visible surface and the report is not yet ruled stable.
- **D4 (S5) — vacuity versus refusal.** Population 0 with count 0 is a *successful* measurement of nothing, and must not render as `no-verificado`; `no-verificado` is reserved for an axis whose signal does not exist. The report must keep those two apart, because an empty database would otherwise look like an unmeasurable one.

## Tasks

| ID | Task | Specs | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Ruling on D1-D4 — **complete**, see L6-L9 | S5, S8, S9, S16 | human decision | — |
| T2 | Declare the shared shape in `@repo/foundation` with its three states; pin field-for-field compatibility from `@repo/api` | S3-S8, S12, S17, S19 | `gentle-ai-worker`, test-first | `0d1240b3` + `1912795b` |
| T3 | Axis A3 endpoint integrity: 0 whose reason is the foreign key | S3, S4, S6, S11 | `gentle-ai-worker`, test-first | `95561b20` |
| T4 | Axis A4 class composition: accepted/rejected per table, both populations, rejected rows named | S3, S4, S6, S11 | `gentle-ai-worker`, test-first | `5719d4f0` |
| T5 | Axes A1a and A1b as two records: structural 0, and transitive coverage | S3, S4, S6, S11, S16 | `gentle-ai-worker`, test-first | `209fca73` |
| T6 | Axis A2 staleness as `no-verificado` with its reason | S5, S6, S11 | `gentle-ai-worker`, test-first | `209fca73` |
| T7 | The mutation pin: every axis over a fixture, graph tables byte-identical afterwards | S10 | `gentle-ai-worker` | `bb752225` |
| T8 | The read-only route on the stack-graph router | S2, S9 | `gentle-ai-worker` | `6fd22998` |
| T9 | Help text and docs for the new route | S9 | `gentle-ai-worker` | `adbe784e` |
| T10 | Independent verification of every ruled S# | all | `gentle-ai-verify` | — |
| T11 | **Named follow-up, not this unit:** MCP twin so the report is reachable by "the client that actually consumes the product" | S9 | — | — |

T2 through T9 run in order; T3, T4, T5 and T6 are independent of each other once T2 lands and may be parallelised only with disjoint surfaces.

## Log

- **L1** — Human, verbatim: "solo deja para el final lo de contradicciones porque será un mecanismo mucho más grande, por ahora solo el health del graph como en wiki"
- **L2** — Manager brief, the contract being copied: "`feat/wiki-health-lint` landed at `main` = `26d7c500e1964251494a1eadac2fc43fc4abacda` and established the shape." Plus: "Two report shapes for one product is the same defect as two transports." Plus: "Contradiction detection is explicitly OUT of scope by decision." Plus: "**Do not build, plan, scaffold, or provision for contradiction detection in this unit.** **Name it as deferred, with the reason, and stop.**"
- **L3** — Phase 1 evidence. A first read-only reconnaissance pass produced a map with invented paths; it was rejected, not corrected in place. A second independent pass re-established every premise from the source and the live catalogue. Facts in §Map are that second pass. Corrections it forced: the wiki tool is at `packages/wiki/src/mcp/wiki-read-tools.ts:369-385`, not `packages/wiki/src/mcp/tools.ts:370-390`; `HEALTH_SCOPE_STATEMENT` is at `:180-183`, not `:223`; `libs/` and a root `src/` do not exist; `@repo/kg` is `packages/llmwiki-kg/ts`, not `packages/kg`; and the claim that `stack_id` attributes a relationship to a document is false, because a stack is 1:N over documents.
- **L4** — Decision: contradiction detection deferred with its reason. The mechanism is "mucho más grande" (L1) and is not a health axis; deferring it keeps this unit read-only and keeps the report's `deterministic` character. Recorded as deferred, not as a task, not as scaffolding.
- **L5** — Evidence of the environment: the reachable database is the pgvector container on port 32944, user and database `test`, and it is **schema-only, every table empty**. `LLMWIKI_TEST_DATABASE_URL` and `DATABASE_URL` are both unset and no `psql` binary is on `PATH`. Consequence: every count in §Map that needs rows is reported as empty-population, never as a proportion.
- **L6** — Manager ruling on D1, verbatim: "declare in foundation, adopt in kg, and pin the agreement in `@repo/api`". Plus: "Not (A): rewriting a just-landed 585-line contract inside a KG unit is exactly the cross-unit reach I have been refusing all campaign." Plus: "Not (C), because duplicating the 20 lines in `@repo/kg` adds a third declaration to reconcile instead of two." Plus: "an agreement test alone is a tripwire; a shared declaration plus the tripwire is closure." Plus the premise correction this document triggered: "You corrected my premise, and it matters" — there is no shipped digest at all, and "nothing in production hides composition, because nothing in production counts it. Six readers filter by verdict and none reports it." Plus: "Put that sentence in the report; it is stronger than what I sent you and it is yours."
- **L7** — Manager ruling on D2 and D3, verbatim: "both numbers, as two **directions**, not one axis". Plus: "A1a direct attribution: 0, and label it **structural** — 0 because no column exists, not 0 because nothing is unattributable. Those are different facts and one of them is a defect." Plus: "entities have `entity_source_documents`, relationships have **nothing**." Plus: "HTTP now, MCP twin as a **named** follow-up". Plus: "this project is reached through the MCP server or the image. An HTTP-only health report is **invisible to the client that actually consumes the product**. So the follow-up is not optional polish; it is the difference between a measurement and a measurement nobody can read."
- **L8** — Manager ruling on D4, verbatim: "yes, and you found a defect in the **shipped** wiki contract". Plus: "the wiki's validity gate at `health.ts:324` **requires `population > 0`**" and "the type needs **three** states: `measured` / `measured-empty` / `no-verificado`". Plus: "Implement it in the foundation shape, so kg gets it and wiki can adopt it when it migrates." Plus: "do **not** fix `health.ts` in this unit. **Name the wiki gate as a separate defect with `path:line` in your report**, and I will open it as its own unit. A cross-package fix smuggled into a KG delivery is how the last three branches grew to 3,500 lines."
- **L9** — Manager ruling on the environment finding, verbatim: "the reachable pgvector container is schema-only and empty, and `DATABASE_URL` / `LLMWIKI_TEST_DATABASE_URL` are unset. That means the bisected fixtures are the only source of real counts — which is fine, but it also means **the report's populations will never be validated against real data in this unit**, and that limitation must be stated rather than implied."
- **L10** — Manager ruling on risk, verbatim: "`none` for a read-only additive route, flipping to `item 3` if the shape work touches a shipped contract. With D1 as ruled, the foundation declaration is **new** — additive — and the wiki contract is untouched, so `Risk: none` holds. State that reasoning in the commit rather than just the verdict." Plus: "Proceed to T2. Slices of ~400 authored lines, nothing pushed, no PR, no merge."
- **L11** — Evidence for T7, T8 and T9, and the corrections they forced. **Correction to A1b (T5):** its `populationLabel` carried the attributable figure, which is the same defect the Manager had rejected one commit earlier for A3 — a derivable number stated twice and smuggled into a field whose job is to describe the denominator. `count` remains the FINDING (unattributable rows), the attributable figure is `population - count` with no field of its own, and both are now pinned (`bb752225`, which also lands T7). **T7's instrument** is the repository's existing write-free idiom — `md5(string_agg(t::text, '|' order by t::text))` per table, as in `routes/ingest-harness.ts:274-298` — extended to digest `stack_documents` as a WHOLE row, because the ingest harness restricts that table to `id` + `audit` and `source_hash` is the document version a staleness argument rests on. Verified teeth by temporarily injecting an `update` into `core/health/report.ts`: both pin cases failed and named `ontology_entities`; reverted before the commit. **T8** landed at `6fd22998` extending the existing router, with `Risk: item 3` stated and mitigated (additive route, unchanged sibling, `http-contract.test.ts` green); the 404 comes from `resolveStack` (`core/stack_resolver.ts`), the router's own resolver, reused rather than reinvented. **T9** landed at `adbe784e` in `docs/kg-mcp.md` and `docs/concepts/kg-open-classification.mdx`. **Finding, not fixed:** `packages/llmwiki-kg/README.md` has an endpoint reference but documents no `/domain/kg` route at all, so the sibling graph endpoint was never listed there either — documenting the child and not the parent was refused, and the gap is reported instead. **Note for the controller:** the pre-commit hook reports the branch past the ~400-line slice (11,100 authored lines in 57 commits since `origin/main`), which is a delivery-strategy signal for the human, not a gate failure.
