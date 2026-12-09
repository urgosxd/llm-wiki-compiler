# Wiki event-sourced topology — phases 1-2 (shadow emission, shadow projection)

Branch `feat/wiki-event-sourced-topology`, based on `main` at `a75a7ae0`. The shared event store
(`public.graph_events`, published as `@repo/foundation/graph-events`) already exists and is
CONSUMED, never modified: `packages/foundation/src/graph-events/` and the `graph_events` DDL are
out of bounds for this feature. The scope is phases 1 and 2 of the migration order only — shadow
emission beside the existing wiki write path, and a shadow topology projection diffed against what
the resolver produces today. There is no flip in this feature.

## Specs

Quoted verbatim from the user's request. These are authoritative over any summary.

### S1 Objetivo

Objetivo: Versionar la topologia del wiki — que conceptos existen y que enlaces los unen — sin tocar el contenido de las paginas.

### S2 Alcance

Alcance — Dentro: nodos conceptuales, aristas de enlace (resolucion de menciones y links curados). Fuera, y es la decision que hace viable este feature: el cuerpo de las paginas. Markdown en disco y git siguen siendo la fuente de verdad del texto. El event store nunca gobierna wiki.pages.body.

### S3 Los dos conflictos: doble escritor, y dos formas de arista

El problema que hace que wiki vaya segundo — Dos conflictos que KG no tiene: 1. Doble escritor. wiki.pages lo escribe el compilador de markdown. Si ademas lo escribe un proyector, hay dos escritores de la misma tabla y el resultado depende del orden. Por eso la proyeccion del wiki no es wiki.pages: es una tabla de topologia (wiki.page_links con from/to y vigencia). pages.links queda como lo que es — un artefacto renderizado, propiedad del compilador. 2. Dos formas de arista. pages.links es un text[] denormalizado que se reemplaza completo en cada compilacion (no consultable a punto en el tiempo); curated_links si son filas con identidad y provenance. Hay que declarar cual manda: el evento manda, las dos son proyecciones.

### S4 Eventos

Eventos: ConceptDeclared · ConceptMerged · ConceptDeprecated · LinkEstablished · LinkWithdrawn · SourceAttached

### S5 Identidad (bloqueante)

Identidad — bloqueante: El nodo wiki es (page_directory, slug), pero existen wiki.concept_aliases y wiki.category_members: una mencion puede resolver a un concepto ya existente y cambiar la identidad canonica. Antes de emitir eventos hay que fijar la canonicalizacion — si dos alias del mismo concepto generan dos identidades, el grafo se duplica y ningun diff lo detecta.

### S6 Quien emite

Quien emite: El resolvedor de enlaces, en el momento en que resuelve una mencion a un destino. Ahi esta el contenido semantico: un enlace que no resolvio no es una arista. pages.links pasa a ser proyeccion de esas resoluciones.

### S7 Criterio de aceptacion

Criterio de aceptacion: La topologia reconstruida tiene que ser identica a la que el resolvedor produce hoy, y el render de paginas tiene que seguir dando el mismo markdown.

### S8 Riesgos

Riesgos: Item 2 (seguridad) — el log y la topologia son tablas nuevas con stack_id; sin RLS por tabla, el check revienta, pero peor si alguien lo exime. Item 3 — pages.links es consumido por buildGraphData (src/viewer/graph.ts). Cambiar su forma sin cambiar el viewer rompe el grafo del visor en silencio.

## Decisions

Binding decisions this feature must not drift from. Each names the evidence it rests on at `a75a7ae0`.

### D1 The event is authoritative; `pages.links` and `curated_links` are both projections (S3)

Declared in writing, as required. `wiki.pages.links` is a rendered artefact and keeps its single
writer: `buildPage` derives it with `extractWikilinkSlugs(body)`
(`packages/wiki/src/pages/list.ts:219`) and `upsertStoredPage`
(`packages/wiki/src/dimensions/wiki/page-store.ts:426`) is the only writer of `wiki.pages`.
`wiki.curated_links` is a row set with identity and provenance
(`packages/wiki/src/dimensions/wiki/curated-links-row-store.ts:49-51`). Neither is consulted as
truth by the shadow projection. If a real case contradicts this, it is reported rather than
absorbed.

### D2 Wiki node identity is the canonical page identity, and the alias hazard moved

The node identity is `(page_directory, slug)` with `page_directory = 'concepts'`. **`wiki.concept_aliases`
is a dead table**: `migration_wiki_db_parity.sql:76` states "`wiki.concept_aliases` is READ by
nothing and WRITTEN by nothing". The live alias facts are per page — `wiki.pages.aliases` (jsonb),
produced by `foldedNamesByGroupSlug` (`packages/wiki/src/compiler/extraction-identity.ts:209`) and
read back through `renderPageMarkdown` (`packages/wiki/src/dimensions/wiki/page-scan-source.ts:198`).
So the S5 hazard is real but its home is different from the one S5 names, and canonicalisation is
derived from the same decision the compile already takes, never from a new one.

### D3 Canonicalisation is inherited, not invented (S5)

A merged-away name does not reach a page: `bindConceptsToCanonicalNames` rewrites the run's
extractions to `entry.canonicalName` before any page is written
(`packages/wiki/src/compiler/extraction-identity.ts:16-22`), the alias page is ORPHANED rather than
deleted (`orphanSupersededAliasPages`, `packages/wiki/src/compiler/index.ts:967`), and the
resolver's row source filters orphaned pages out
(`packages/wiki/src/dimensions/wiki/page-scan-source.ts:178`). The alias→canonical map is
`supersededPageSlugs` (`packages/wiki/src/compiler/extraction-identity.ts:200`). Reusing that
decision is not a product decision; inventing a second rule WOULD be, and is forbidden here.

### D4 The emitter is the link resolver, joining the caller's transaction (S6, and binding rule 5)

Emission happens inside the existing resolution seam — `resolveAndApplyLinks`
(`packages/wiki/src/compiler/resolver.ts:692`), whose call site already passes `seams.transaction`
(`packages/wiki/src/compiler/index.ts:2019`) — and appends through `EventStore.append`, which takes
the caller's `DatabaseHandle` by contract (`packages/foundation/src/graph-events/store.ts`). The
ambient handle is reachable with `activePageBatchTransaction()`
(`packages/wiki/src/dimensions/wiki/page-batch-transaction.ts:65`). No new transaction, no outbox.

### D5 The shadow projection is a new table, never `wiki.pages` (S3)

`wiki.page_links` is the topology projection: `(from, to)` with validity. It gets the same tenant
predicate as the other wiki tables and an entry appended to `REQUIRED_TENANT_TABLES`
(`scripts/apply-schemas.sh:279`), never a reorder of existing entries.

### D6 `buildGraphData` is a named follow-up, not a change in this slice (S8, binding rule 8)

The real call site is `buildGraphData` at `packages/wiki/src/viewer/graph.ts:95` (the assignment
spells it `src/viewer/graph.ts`, package-relative). The viewer is NOT touched in this slice, and
`pages.links` keeps its shape, so `buildGraphData` needs no change for this feature to be correct.
Moving the viewer onto `wiki.page_links` is recorded as follow-up F1.

## Tasks

One task per row. `Route` is the executor; `Status` moves only on observed proof.

| ID | Specs | Route | Status | Risk | Commit | Task |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | S5, D2, D3 | worker | pending | none | pending close-out | Canonicalisation of the wiki node identity, with a test that fails if two aliases of one concept yield two stream keys. No wiring into the write path yet. |
| T2 | S3, S8, D5 | worker | pending | item 2 | pending close-out | `wiki.page_links` DDL with the tenant predicate, RLS enabled and forced, and an APPENDED `REQUIRED_TENANT_TABLES` entry. No existing entry reordered. |
| T3 | S4, S6, D4 | worker | pending | none | pending close-out | Shadow emission inside the existing compile transaction at the resolver seam; the six event types of S4; reads unchanged, page bytes unchanged. |
| T4 | S1, S3, S7, D1, D5 | worker | pending | none | pending close-out | Shadow projection rebuilt from the log into `wiki.page_links`, plus the diff against today's resolver topology quoted in BOTH directions (empty) and replay-twice identity. |
| T5 | S2, S7 | worker | pending | none | pending close-out | Byte-identical markdown proof on a stacked compile: capture the pages, run again, diff. Any text change stops the feature. |
| T6 | S1-S8 | verify | pending | none | n/a (verdict) | Independent verification of the whole feature document and every in-scope spec. Not the implementer. |

## Log

### L1 — the user's request, verbatim

Objetivo: Versionar la topologia del wiki — que conceptos existen y que enlaces los unen — sin tocar el contenido de las paginas.

Alcance — Dentro: nodos conceptuales, aristas de enlace (resolucion de menciones y links curados). Fuera, y es la decision que hace viable este feature: el cuerpo de las paginas. Markdown en disco y git siguen siendo la fuente de verdad del texto. El event store nunca gobierna wiki.pages.body.

El problema que hace que wiki vaya segundo — Dos conflictos que KG no tiene: 1. Doble escritor. wiki.pages lo escribe el compilador de markdown. Si ademas lo escribe un proyector, hay dos escritores de la misma tabla y el resultado depende del orden. Por eso la proyeccion del wiki no es wiki.pages: es una tabla de topologia (wiki.page_links con from/to y vigencia). pages.links queda como lo que es — un artefacto renderizado, propiedad del compilador. 2. Dos formas de arista. pages.links es un text[] denormalizado que se reemplaza completo en cada compilacion (no consultable a punto en el tiempo); curated_links si son filas con identidad y provenance. Hay que declarar cual manda: el evento manda, las dos son proyecciones.

Eventos: ConceptDeclared · ConceptMerged · ConceptDeprecated · LinkEstablished · LinkWithdrawn · SourceAttached

Identidad — bloqueante: El nodo wiki es (page_directory, slug), pero existen wiki.concept_aliases y wiki.category_members: una mencion puede resolver a un concepto ya existente y cambiar la identidad canonica. Antes de emitir eventos hay que fijar la canonicalizacion — si dos alias del mismo concepto generan dos identidades, el grafo se duplica y ningun diff lo detecta.

Quien emite: El resolvedor de enlaces, en el momento en que resuelve una mencion a un destino. Ahi esta el contenido semantico: un enlace que no resolvio no es una arista. pages.links pasa a ser proyeccion de esas resoluciones.

Criterio de aceptacion: La topologia reconstruida tiene que ser identica a la que el resolvedor produce hoy, y el render de paginas tiene que seguir dando el mismo markdown.

Riesgos: Item 2 (seguridad) — el log y la topologia son tablas nuevas con stack_id; sin RLS por tabla, el check revienta, pero peor si alguien lo exime. Item 3 — pages.links es consumido por buildGraphData (src/viewer/graph.ts). Cambiar su forma sin cambiar el viewer rompe el grafo del visor en silencio.

### L2 — reconnaissance, and the two corrections it forces

Read at `a75a7ae0`, every claim resolved in the tree:
- The shared store is merged and consumable: `packages/foundation/src/graph-events/index.ts` publishes
  `createEventStore`, `nodeStreamKey`/`edgeStreamKey`, `replayAll`, `replayFromCheckpoint`.
  `append` joins the caller's transaction, which is exactly binding rule 5.
- CORRECTION to S5's premise: `wiki.concept_aliases` is dead (`migration_wiki_db_parity.sql:76`).
  The alias facts live in `wiki.pages.aliases`. Recorded as D2.
- CORRECTION to S8's citation: `buildGraphData` is `packages/wiki/src/viewer/graph.ts:95`.
  Recorded as D6.
- `event_type` is plain `text` with no CHECK on type names
  (`packages/llmwiki-kg/db/migration_graph_events.sql:186`), so S4's six event types need no DDL.

### L3 — follow-ups named by this document

- F1. Move the viewer's graph onto `wiki.page_links` once the topology table is projected. Call
  site: `buildGraphData`, `packages/wiki/src/viewer/graph.ts:95`. Deliberately not done here
  (binding rule 8).
- F2. `pnpm run typecheck:tests` is red on a PRE-EXISTING wiki diagnostic
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`). Not this feature's; not fixed here, and
  `test-typecheck-baseline.json` is not touched (binding rule 9).
