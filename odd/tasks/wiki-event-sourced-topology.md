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
| T1 | S5, D2, D3 | worker | done | none | a4813549 | Canonicalisation of the wiki node identity, with a test that fails if two aliases of one concept yield two stream keys. No wiring into the write path yet. |
| T2 | S3, S8, D5 | worker | done | item 2 | bbe0003b | `wiki.page_links` DDL with the tenant predicate, RLS enabled and forced, and an APPENDED `REQUIRED_TENANT_TABLES` entry. No existing entry reordered. |
| T3 | S4, D4 | worker | done | none | 100dd26b | Event vocabulary and the emitter for the six S4 types: payload shapes, keys derived through the T1 module, per-stream versions folded from the log, appended through `EventStore.append` into a caller-supplied transaction. No wiring into the compile yet. |
| T4 | S1, S3, S7, D1, D5 | worker | done | none | ba44e5b6 | Shadow projection rebuilt from the log into `wiki.page_links`, plus the diff against today's resolver topology quoted in BOTH directions (empty) and replay-twice identity. Where a log actually exists it must also prove a replay over a log built from the AMBIGUOUS case reproduces the identical topology and that the ambiguous name's key is absent from the projection. Advisory from T2's verification, binding on this row: where the projection stamps `valid_to` from an event `occurred_at` that equals the row's `valid_from`, it must SKIP the interval rather than insert a zero-length one — `page_links_vigencia_check` refuses `valid_to = valid_from`, so a naive apply fails loudly on the first same-instant withdrawal. S7 is now SATISFIED: the diff is EMPTY in BOTH directions across every measured population — single compile, after ADD, after REMOVE, replay/rebuild, genesis-only, generation-typed, generation-dropped. The two generation populations were the measured gap this row reported `partial` for; T10 (the closure that states what the generation stage changed) is the BACKSTOP that closed them, and T11 is the STILL-OPEN source fix in the emitter. |
| T5 | S2, S7 | worker | done | none | 6478362b | Byte-identical markdown proof on a stacked compile: capture the pages, run again, diff. Any text change stops the feature. DONE: `test/markdown-byte-identity.test.ts` proves BOTH halves on real bytes — emission does not change the artefact (a port-wired compile and a port-stripped compile of two independently built states produce identical page payloads, 3/3 pages, 1466 bytes each, `differing=0`) and a stacked compile does not move the prose (first compile vs the same corpus compiled again: 1377 bytes each, `differing=0`; and vs a full regeneration of every page that really rewrote all three: 1377 bytes each, `differing=0`). The second run is REPORTED rather than assumed (`compiled=0 skipped=3 pages_written=[]` on the no-change pass, `compiled=3 pages_written=["alpha-topic","beta-topic","gamma-topic"]` on the regeneration). No production change was needed and none was made. Evidence: L16. |
| T7 | S6, D4 | worker | done | none | 4962a0a9 | Wire the emitter into the resolver seam: compute the delta from each rewritten page's BEFORE and AFTER bodies, emit ConceptDeclared/LinkEstablished/LinkWithdrawn, ride the AMBIENT batch transaction, and leave the file-backed path emitting nothing. |
| T8 | S4, S5 | worker | done | none | 0d3a0acb | Emit ConceptMerged where the compile already orphans a superseded alias page, and record in the document why ConceptDeprecated and SourceAttached are deliberately deferred with their reasons and a named follow-up. |
| T9 | S7, D1 | worker | done | none | 8a3c8492 | First-emission completeness (GENESIS), in the SAME transaction: every page in the resolver's index with NO node stream history gets its ConceptDeclared and its CURRENT out-links stated once, so the log covers the whole topology rather than only the pages this run rewrote. BINDING: (a) idempotency is proven at the STREAM level, not by a count — a second genesis pass must emit nothing, and a 23505/ConcurrencyError may be read as "already stated" ONLY when the stream demonstrably has prior history, never for a real race, with both pinned by test; (b) genesis reads the current page links, and that is the ONE legitimate read of the read model in this feature — it is marked with a genesis flag in the event metadata so a fact backfilled from the tables is always distinguishable from a fact observed in a run, and determinism after genesis depends only on the log; (c) the "pages with no stream history" selection is ONE query, never N+1 per page, and must stop being O(all pages) once the Stack has history, measured and quoted on a Stack large enough to show the delta — if it cannot be bounded, that is reported, not shipped as an every-run full scan. |
| T10 | S6, S7, D1 | worker | done | none | ba6a1776 | Backstop only, NOT the fix: reconcile the log against the resolver's index every run — one fold, one anti-join per direction, establish unstated edges and withdraw stated-but-gone ones (including a vanished page's), idempotent in steady state, provenance per page. The source defect is T11, which must close before any flip. |
| T11 | S6, S7 | worker | done | none | 2c9a8f0f | Close the source defect T10 is only a net for: make the RESOLVER's delta reconcile the whole page against the edges the LOG already states for it, instead of the before/after of its own rewrite, so a link the generation stage typed (or dropped) is stated at the source by the stage that owns the gate's verdict. Must close before any flip. CLOSED: each rewritten page's fact decision now compares the link set its FINAL, gate-approved body resolves to against the edges the LOG currently holds for it, and the page's previous body is an input only to the WRITE decision (`rewritePage`). A generation-typed link is therefore stated in the SAME run, unflagged, by the stage that owns the gate's verdict; the backstop keeps the pages nothing rewrites and is no longer why the source is complete. One comparison rule, one log state, two populations. L15 records the evidence and what moved. |
| T6 | S1-S8 | verify | done | none | verdict (no blocker), feature head 6478362b | Run LAST, after T11. Independent verification of the whole feature document and every in-scope spec. Not the implementer: the verifier was independent of every implementer and returned `no blocker`, with its five advisories (A-E) and its S7 NODE-half limit recorded in the Log. |
| T12 | S1, S3, S4, S7, D5 | worker | done | item 2 | 7fa417e7 | Extend the PERSISTENT projection to NODES and diff the node set from the log against the resolver's index with the same anti-join shape T10 uses. The Manager does not accept an edge-only criterion: node omission must be exactly as visible as edge omission is now. If the node side is derivable trivially from page existence, say so and SHOW it — trivial is fine, absent is not. APPENDED AFTER T6, as were T13 and T14: table order in this document is not execution order, and these three were ordered late by the Manager. **BUILT:** `wiki.page_nodes` exists in BOTH build paths — new `migration_wiki_page_nodes.sql`, mirrored statement for statement at the END of `schema.sql`, and APPENDED at the END of `SCHEMA_FILES` and of `REQUIRED_TENANT_TABLES` in `scripts/apply-schemas.sh` with no existing entry reordered (D5) — with RLS enabled AND forced, one `ALL` `tenant_isolation` policy carrying BOTH `using` and `with check` on the same `nullif(current_setting('app.stack_id', true), '')::uuid` predicate, its own grant, and `page_nodes_vigencia_check` so the zero-length skip is ENFORCED rather than preferred. `topology-projection.ts` folds nodes on the SAME replay (`nodeRows` beside `nodes`; `ConceptMerged` AND `ConceptDeprecated` retire a node; `declared_at`/`retired_at` are the events' own `occurred_at`; a same-instant declaration/retirement leaves NO row, and forcing one into the table answers 23514) and `rebuildWikiPageLinks` writes BOTH tables on the caller's transaction, delete-then-insert, idempotent. **THE FINDING IS CONFIRMED, NOT REFUTED**, and it was measured before any producer existed: `[node-diff] after the removal, before the depletion reaches the projection: index=2 node(s), page_nodes=3 current node(s) | log_not_in_index=1 | index_not_in_log=0 | rows=[{"direction":"log_not_in_index","pageId":"concepts/gamma-topic"}]`. So `ConceptDeprecated` GAINED A PRODUCER: reconciliation sweeps `log \ index` over NODE streams (`vanishedNodesOf`, `topology-emission.ts`) and states a BACKFILLED (`genesis: true`) deprecation for each; candidates are the fold's node streams minus the keys the index justifies (no key decoding, no second fold), and each candidate's NEWEST fact is read with ONE `readStream`, so a merged-away alias — absent from the index by design (D3) — is never restated as a deprecation and a steady-state run states ZERO node facts. Cost: the fold is unchanged (one read per scope); the sweep adds one stream read per candidate, which is none in steady state and one per merged alias or vanished page afterwards. After the fix, both directions are empty with the population printed: `[node-diff] after the removal: index=2 node(s), page_nodes=2 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]`. **THE S4 RECORD CHANGES WITH IT: FIVE of the six declared types are now produced** (ConceptDeclared, ConceptMerged, ConceptDeprecated, LinkEstablished, LinkWithdrawn) and `SourceAttached` is the ONLY declared-not-produced type; the "four of six" count in L10 is superseded by this row and by L17, and T8's row is NOT edited, as directed — a reader must never infer coverage from the type union. Tests: new `test/topology-node-diff.test.ts` (5 cases; RED observed twice — the table absent, then the producer absent — plus the verifier's A1 probe, which pins the PRE-EXISTING limitation that a RETIRED node never returns, so a returning page strands the node diff `index_not_in_log=1`; that limitation is follow-up **F9**, and the probe is its red line) plus a node-row assertion added to the real-compile case of `test/topology-projection-diff.test.ts`. **THE TWO CHANGED ASSERTIONS ARE A CORRECTION, NOT A LEGALISATION, and are recorded as such:** two existing assertions in `test/genesis-emission.test.ts` ("withdraws the edges AND retires the node of a page that VANISHED from the index, in TWO facts") and `test/resolver-emission.test.ts` ("emits no edge for a target the resolver's index does not hold") were CHANGED because a vanished page now produces TWO facts instead of one — the edge closes AND the node is retired — and each case now asserts each claim as its OWN claim (the edge fact filtered to `streamKind = 'edge'`; the `ConceptDeprecated` separately, with `genesis: true` and its identity), so a merged expectation cannot erase which claim is which. What makes it a CORRECTION rather than a legalisation is the COUNTER-CASE: case 4 of `test/topology-node-diff.test.ts` proves a MERGED-away alias must NOT produce a deprecation, and without that test the sweep would be indistinguishable from a bug that deprecates every alias. The resolver case also names the fixture choice that decides its deprecation: it hands reconciliation an index of ONE page, a narrowing that is the FIXTURE's and not production's. **THE INFERRED DEPRECATION'S INSTANT IS AN OBLIGATION, and it is met:** its `occurred_at` is the emission scope's own instant — the one every fact of that run carries — never a fabricated past, never copied from the vanished page's other facts, never a per-fact `now()`; case 3 asserts it is strictly AFTER the node's declaring `occurred_at` and EQUAL to the row's `retired_at`, because those are one fact stated twice. `genesis: true` stays on it, and the consequence is ONE follow-up, **F7**. **`APPEND_ONLY_RELATIONS` did NOT grow:** `wiki.page_nodes` is a mutable projection and is judged by the normal INSERT+UPDATE rule, proved by mutation in L17, not by reading. Risk stays `item 2` for the independent verifier. S4 now reads FIVE of six produced with `SourceAttached` alone, and F5 is narrowed to that one type. L17 records the evidence and the exact probes the verifier should run. |
| T13 | S7, D1 | worker | done | none | 9d2d79b5 | Ship test/topology-reconcile-vs-projection.test.ts for the verifier's advisory B: the log must not gain a fact that justifies nothing. Fold the log after a merge and assert the current edge set equals the index's resolved set, a second rebuild is byte-identical, and the next reconcile over the same index appends ZERO rows. Drop the redundant post-merge emission and assert ABSENCE if cheap; otherwise pin the current behaviour explicitly as a KNOWN redundant emission with the reason, so the next person inherits a red line instead of a paragraph. **FIXED, NOT PINNED — the fix is cheap and it was confirmed in the code.** `topology-events.ts`'s `loadWikiStreamVersions` now folds NODE state beside the edge state, in the same single pass and from the same single read: `ConceptDeclared` makes a node current, `ConceptMerged` and `ConceptDeprecated` end it, and a retirement closes every edge the fold currently holds that is incident to the page whose identity ended. That is the same rule the PROJECTOR applies (`retireNode` closes every incident interval), so the emitter's `held` and the projection's `valid_to is null` rows can no longer disagree — which is what stops the run after a merge from appending a `LinkWithdrawn` for an edge the merge already closed. **The close is CONDITIONAL, exactly as the projector's is**, and that is the one thing the task's sketch did not say: `retireNode` refuses to retire a node that has no interval to end, and my first unconditional cut disagreed in the OTHER direction (case 3 below catches it). `topology-emission.ts` was NOT changed — the fold's change needed nothing there, and the published `WikiLogFold` gained no field, so no caller, fixture or other test changed shape. New `test/topology-reconcile-vs-projection.test.ts`, 3 cases, on the real database with the real port and the real projector: the advisory-B case (populations asserted first, then the diff quoted in both directions, then ZERO rows of any type on the following reconcile and no `LinkWithdrawn` at all), the rebuild byte-identity case (row FINGERPRINT with instants at full precision, 3 rows, not a count), and the divergence case that fails if the close is ever made unconditional. RED observed three times: the defect itself (2 redundant `LinkWithdrawn`), then each mutation of the fold restored byte-exactly. L18 records the evidence. |
| T14 | S7, D1 | worker | done | none | 68619418 | Cost of the reconcile backstop, measured and recorded as a bound beside T9's claim: facts emitted on an in-sync run (must be 0), facts emitted on EACH of the two gap populations, and the added wall time of an emitting run versus the PRE-T10 emission on the same corpus (ba44e5b6). The per-Stack marker stays rejected. **MEASURED — all three, on a 200-page / 399-fact corpus, and asserted where they are deterministic.** NUMBER 1: an in-sync run emits **0 facts / 1 statement** (printed 8.2, 8.6 and 14.7 ms). NUMBER 2, each population measured ALONE: **generation-typed = exactly 1 fact** (`LinkEstablished` gen-p001→gen-p003) and **generation-dropped = exactly 1 fact** (`LinkWithdrawn` gen-p000→gen-p001), 1 statement each, and the pass after both states 0. NUMBER 3: the emitting run read **372.1 / 311.4 / 293.5 / 251.7 / 320.9 ms at HEAD against 251.6 / 243.1 / 238.2 ms at `ba44e5b6`**, on the SAME corpus — 200 pages stating 399 facts at both ends — a delta of **roughly +60 to +120 ms, i.e. 0.3–0.6 ms per page per emitting run**. Bound: **linear in the log plus the page set, per emitting run**, beside T9's 1 statement / 399 rows fetched / ~3 ms. At **ten thousand pages this backstop costs a few seconds on every emitting run**, which is the point at which it must be revisited — not hidden behind the word "linear". The distinction the record must carry: the backstop pays its comparison EVEN WHEN IT EMITS NOTHING — the zero facts and one statement are the EMISSION, not the price; the price is the fold and the set work, which happen whether or not a fact is written. Consequence recorded with F7 (not built, not scheduled, not answered): once the source states the facts, the honest question stops being "is the backstop cheap" and becomes **whether reconcile still has to run on every emitting run, or can become a periodic repair**. The measurement lives in `test/topology-cost-bound.test.ts`, split out under the house rule that a test file over 400 lines is split rather than compacted; counts are asserted, milliseconds are printed and never asserted. L20 records the evidence, the three Manager rulings and the follow-up consequence. |
| T15 | S6, S7 | worker | done | item 3 | c02e77e1 | Make the port's membership ONE derivation from the same source that builds the index, so no post-seam stage supplies a `known` set: new `index-membership.ts` (`isIndexMember`, `indexMembershipOf`) applied where the index is built AND by the port, which loads it lazily once per emission scope from `createIndexMembershipSource`; `PageTopologyRewrite` loses `known`, and `link-repair`/`link-review` stop passing one. **R1 REPRODUCED before the fix** (a repaired link onto an ORPHANED slug stated `LinkEstablished alpha-topic -> gamma-topic`, `log_not_in_index=1`) and the mutant that restores the listing as the derivation goes RED on it; **R2 cannot differ** — the review's edit is additive and its only added target is the article's own slug — pinned under BOTH memberships. **F12 is now a MEASUREMENT on both cases** (target ORPHANED, target MERGED), with the withdrawal asserted by provenance (`genesis: true`), the projection equal to the resolver's index in both directions, and A's body BYTE-IDENTICAL; the mutant that lets only a VANISHED source be closed goes RED on exactly those two assertions and stays GREEN on the three membership ones. Two findings recorded and NOT fixed: **F13** (an edge to a retired identity lives in `pages.links` and never in the log, so the pages-side comparison must narrow targets too or S7's pages half must say render-only) and **F14** (a merge in the same emission scope does not close its incident edges in the scope's `held`, so the same run's reconcile states a redundant `LinkWithdrawn`). Evidence: L24. |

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
- F3 (the Manager's "F2" — recorded as F3 because F2 above is the pre-existing typecheck debt). An
  ambiguous alias is a regenerable FINDING, never a domain fact and never an event: it must surface
  through the lint/finding layer, and it is deliberately NOT built in this slice.

### L4 — T1 executed: the identity module, and the three calls it had to take (S5, D2, D3)

New pure module `packages/wiki/src/dimensions/wiki/page-topology-identity.ts` plus its colocated
`page-topology-identity.test.ts`; nothing consumes it yet (T3 does), and no existing file was touched.
Exports: `WIKI_PAGE_DIRECTORY` (read off `CONCEPTS_DIR`, never a parameter), `wikiPageId` (through
`qualifiedPageId`), `wikiNodeStreamKey`, `WIKI_LINK_EDGE_TYPE` = `"links-to"`,
`wikiEdgeStreamKey`, `WikiPageAliasDeclaration`, `WikiIdentityCycleError`, `canonicalWikiSlug`,
`canonicalWikiNodeStreamKey`.

RED was observed twice: the module absent (`Cannot find module './page-topology-identity.js'`), then
a first cut with no canonicalisation, which failed the S5 test exactly as S5 describes —
`expected '["concepts/network science"]' to be '["concepts/networks"]'`, one concept with two
identities. GREEN: 8/8 in that file; `tsc --noEmit` exit 0; `pnpm run lint` "2452 files scanned; 550
baseline violations … no regression".

Three calls taken here, each because the alternative was dead code or a spelling-dependent answer:

1. **The own rule is checked on the name as given AND on the slug it forms.** Checking only the given
   spelling made `canonicalWikiSlug("Networks", …)` resolve to the page that merely CLAIMS
   `Networks`, while `canonicalWikiSlug("networks", …)` returned the page `networks` — one identity,
   two answers depending on spelling. A page is its own identity in both spellings.
2. **Intermediate designations are followed, and a ring is refused.** The spec's "if the slug a
   declaration points at is itself only reachable as an alias of another page, follow it" cannot be
   honoured while also stopping at every own slug, because an alias always designates a page — and
   with own-wins at every hop a ring is UNREACHABLE, which would have left the cycle guard as code no
   test can fail. So the walk follows designations and refuses re-entry, which makes
   `WikiIdentityCycleError` provable with a fixture of two pages that each claim the other's name. A
   page designating ITSELF is not a hop and resolves to itself, so a stored self-alias is not corrupt.
3. **A nameless slug is refused with the store's own `InvalidStreamKeyError`.** A node identity is ONE
   composite component, so the store's emptiness test cannot see an empty page-part behind the
   `concepts/` prefix: `""` and `"   "` would both key to `["concepts/"]`. The same typed error is
   therefore raised for the page-part, with the store's component name, and never caught here.

Two pages claiming the SAME display name — CORRECTED in L5. This entry first recorded that such a
name resolved to the first declaration in the given order. That was a winner chosen by READ ORDER,
which this feature may not depend on, and it is replaced by the inherited rule: a display name two
different pages claim designates NOTHING, which is `uniqueTitleMap`
(`packages/wiki/src/compiler/link-anchoring.ts:225-242`) — see L5 for the rule, the pin and the
follow-up it generates.

### L5 — T1 corrected: an ambiguous name designates nothing, inherited from `uniqueTitleMap`

Review found the defect: `aliasesByDisplayName` kept the FIRST declaration to claim a display name.
That is a winner chosen by read order, and read order is what this feature may not depend on — the
page set arrives from `listStoredPagesUnfiltered` and `readdir`, and a replay must derive the same
key from the same log. The repository already answers this shape, so the answer is inherited, not
invented: `uniqueTitleMap` (`packages/wiki/src/compiler/link-anchoring.ts:225-242`) deletes a title
two pages declare, records it ambiguous, never re-admits it, and leaves the target OUT "because a
wrong target is worse than a visibly unresolved one". `aliasesByDisplayName` now does exactly that —
same page twice keeps its name, two different pages make the name designate nothing — and
`canonicalWikiSlug` returns `null` for it in either declaration order. The walk treats such a name as
a DEAD END, so a chain running into it also resolves to `null`; it is not a
`WikiIdentityCycleError`, because a cycle is corrupt data while an ambiguity is a legitimate state.

Ambiguity suppresses the DESIGNATION, never the NODE: a page that exists is a node in the log whether
or not a name can designate it, and only the outgoing link resolves to nothing. That is pinned now
rather than left to statement order — each claimant's own slug keeps its key in both orders, and no
key is derivable from the disputed name in any spelling (`Shared Name`, `shared-name`, `Shared-Name`).

RED before GREEN: the two ambiguity tests failed against the first-declaration rule —
`expected 'alpha' to be null` for the disputed name and `expected 'alpha' to be null` for the chain
into it — with 9 passing; after the change 13/13 pass, the original S5 two-aliases-one-key test
unchanged. The cycle guard and its test are untouched.

Recorded here, not built: F3 (the Manager's "F2") — an ambiguous alias is a regenerable FINDING and
must surface through the lint/finding layer, never as a domain fact and never as an event. T4's row
now names the test it owes where a log exists: a replay over a log built from the ambiguous case
reproduces the identical topology, with the ambiguous name's key absent from the projection.

### L6 — T2 executed: `wiki.page_links` exists in both build paths (S3, S8, D5)

New `packages/wiki/src/dimensions/wiki/migration_wiki_page_links.sql`, mirrored statement for
statement at the END of `packages/wiki/src/dimensions/wiki/schema.sql`, and APPENDED to both arrays
in `scripts/apply-schemas.sh` — `SCHEMA_FILES` after the `migration_graph_events.sql` entry and
`REQUIRED_TENANT_TABLES` after `wiki.kg_extracted_chunks`. No existing entry was reordered,
re-sorted or reformatted, and `LEGACY_TENANT_TABLES_EXEMPT` is untouched (D5). No TypeScript reads
or writes this table yet: T2 is the DDL only, and `wiki.pages` keeps its single writer.

The shape is the Lead's direction verbatim: `(stack_id, from_page_id, to_page_id)` as the primary
key, `valid_from` defaulting to `now()`, `valid_to` nullable with
`page_links_vigencia_check` (`valid_to is null or valid_to > valid_from`), and
`idx_wiki_page_links_target` on `(stack_id, to_page_id)` as the counterpart of
`idx_wiki_curated_links_target`. Both id columns carry `concepts/<slug>`, the same spelling
`wiki.curated_links.source_page_id`/`target_page_id` carry, and the file says so. The row is the
CURRENT state — a withdrawal sets `valid_to`, a re-establishment resets `valid_from` and clears
`valid_to` — and that choice is stated in both copies, because it is the one a later reader will
question: a row per validity interval would be a second copy of the log, hence a second authority.

RLS is `enable` AND `force` with `tenant_isolation` carrying BOTH `using` and `with check`, copied
from `wiki.curated_links` rather than from `wiki.pages` (S8) — measured on a scratch database built
from the runner: `page_links | rls=t force=t`, one `ALL` policy whose `qual` and `with_check` are
both `(stack_id = (NULLIF(current_setting('app.stack_id'::text, true), ''::text))::uuid)`, and
SELECT/INSERT/UPDATE/DELETE all true for `llmwiki_app`. The grant is written in the file because a
table created after `migration_rls_tenancy.sql` must grant for itself.

RED was a real failing check, not a narrative: `db-parity-migration` was 9/9 green before the
change (quoted in the task's evidence), and after adding the DDL to `schema.sql` ALONE it failed
with `wiki.page_links` under `missing` for dimension `tables` — the fresh install had the table and
the migration path did not, which is the drift this task exists to close. GREEN: the same file 9/9
after the migration file and both registrations landed, `kg-rls-tenant-catalog` 6/6,
`kg-rls-write-refusal` 8/8 (its derived population now includes `wiki.page_links`, so the generic
cross-tenant and unbound INSERT probes cover it), `tenant-registration-coverage` 2/2, `tsc --noEmit`
exit 0, `pnpm run lint` "2452 files scanned; 550 baseline violations … no regression", and
`./scripts/apply-schemas.sh --check` against a scratch database built by the runner itself:
"policies: 49", "schema parity: 474 declared columns all present", "ok: every tenant table enforces
row-level security." The scratch database was dropped afterwards.

One measured detail worth keeping: on a fresh build the runner reports
`relation "page_links" already exists, skipping` when it reaches the migration, which is the mirror
being a no-op exactly as intended rather than a second creation.

### L7 — independent verification of T2: `no blocker`, and the probe test it required

The verifier returned `no blocker` on T2 and named ONE durable gap: `grep -rn
"vigencia\|page_links" test/ scripts/ --include=*.ts` matched NOTHING, so the primary key, the
vigencia rule and the policy's two halves rested only on `db-parity-migration`'s catalogue
comparison — and that comparison reads a frozen fixture against `schema.sql`, so a rule deleted from
BOTH copies at once moves both sides by the same amount and is invisible to it. The verifier never
writes, so the probe test is committed with this work unit.

New `test/dimensions/wiki-page-links-vigencia.test.ts` (6 cases, 305 lines) pins it against a real
database, on the shared `createKgPostgresHarness` and the `asAppRole` discipline of
`kg-rls-write-refusal.test.ts` rather than a second harness: the catalogue reads take the two halves
of `tenant_isolation` (exactly one row, `cmd = ALL`, `qual` and `with_check` non-null and EQUAL —
equality and not text, because Postgres deparses the predicate and a formatting assertion would
break on an engine upgrade) and the two `pg_class` flags; the write probes run as `llmwiki_app` with
`app.stack_id` bound in the SAME transaction, and every rejection asserts the row count for that
Stack BEFORE and AFTER, unchanged. The file records why the catalogue half is the load-bearing one: a
relation with RLS enabled and NO policy refuses every write with the same `42501` a correct policy
produces, so "the write was refused" cannot distinguish governed from ungoverned.

RED was mutation, and it was observed four times through the real test — the per-run database is
rebuilt from the registered SQL files on every run, so the mutation was applied to the copies it
reads, with a byte-exact backup taken first (`sha256sum` recorded) and verified restored afterwards:

1. `constraint page_links_vigencia_check` removed from both copies → 2 failed | 4 passed, and the
   failure names the rule: "must be REFUSED (valid_to must be strictly after valid_from) —
   /page_links_vigencia_check/ must hold — and was ACCEPTED". Both the zero-length and the inverted
   interval cases failed; the primary key case still passed, so the two rules are pinned separately.
2. `drop policy if exists tenant_isolation …; create policy …` removed from both copies (RLS left
   enabled and forced) → 5 failed | 1 passed, starting with "wiki.page_links must have exactly one
   policy: expected [] to deeply equal [ 'tenant_isolation' ]" — and every write probe then failed
   with `42501 new row violates row-level security policy`, which is the very conflation the
   catalogue case exists to break. That measurement is why assertion 1 is not behavioural.
3. `alter table wiki.page_links force row level security;` removed from both copies → 1 failed | 5
   passed: "wiki.page_links: RLS must be FORCED or the policies do not bind the owner: expected false
   to be true", and every WRITE probe still passed — the flag is invisible to behaviour, which is the
   whole reason it is read from the catalogue.
4. `primary key (stack_id, from_page_id, to_page_id)` removed from both copies → 1 failed | 5 passed,
   naming the key: "must be REFUSED (one row per (stack, from, to); a re-establishment rewrites the
   row) — /page_links_pkey/ must hold — and was ACCEPTED".
5. Both files restored from backup, `sha256sum -c` OK on both, and the file passes 6/6 — re-run
   together with `kg-rls-write-refusal` as 14/14 in one command.

So each of the four asserted rules (policy halves, enabled+forced, vigencia, primary key) was
mutation-RED-pinned by its own mutation, and each mutation failed only the case that names it. Two
are labelled rather than claimed: assertion 4 — "a rejected write leaves the table unchanged" — is
an invariant carried by `expectRefused` for every rejection, and its failure mode (a refusal that
still wrote) was NOT synthesised, so it is GREEN-observed only; and the `enabled` half of assertion 2
was never mutated on its own, though dropping the whole `enable` statement would remove the table
from the derived population of the sibling suite rather than fail it, which is why this file reads
both flags by name instead of deriving them.

T4's row gained the verifier's advisory in the same table shape, and stays `pending`: where the
projection stamps `valid_to` from an event `occurred_at` equal to the row's `valid_from`, it must
SKIP the interval rather than insert a zero-length one, or the apply fails loudly on
`page_links_vigencia_check`.

### L8 — the plan restructure, then T3 executed: the vocabulary and the emitter (S4, D4)

**Restructure first, because T3 as written bundled three decisions.** The T3 row now carries only the
vocabulary and the emitter. Two rows were APPENDED after T5 and before T6, with their ids, specs and
text as directed: T7 (wire the emitter into the resolver seam, compute the delta from each rewritten
page's BEFORE and AFTER bodies, ride the AMBIENT batch transaction, leave the file-backed path silent)
and T8 (`ConceptMerged` where the compile orphans a superseded alias page, plus the written reason
`ConceptDeprecated` and `SourceAttached` are deferred, with a named follow-up). T6's row was amended
to begin "Run LAST, after T8." and stays last. No existing id was renumbered, deleted or reordered,
and `## Specs` and D1-D6 are untouched.

**T3 executed.** New pure module `packages/wiki/src/dimensions/wiki/topology-events.ts` and its
colocated `topology-events.test.ts`. NOTHING imports it: no resolver, no compile pipeline, no SQL,
and `page-topology-identity.ts` was read and not touched, so no behaviour anywhere changes in this
task. Exports: `WIKI_TOPOLOGY_EVENT_TYPES` (frozen, S4's six names in S4's order), `WikiTopologyEventType`,
`WIKI_TOPOLOGY_GRAPH_KIND`, the six payload interfaces and their union, `WikiTopologyInput` (slugs in,
because a slug is what the compile holds), `WikiTopologyFact` (unversioned), `wikiTopologyFact`,
`loadWikiStreamVersions`, `WikiTopologyBatch`, `appendWikiTopology`.

RED was observed behaviourally, through the real suite, before the GREEN below — the in-batch
increment removed from `takeVersion` and the module otherwise complete: `Tests 4 failed | 6 passed
(10)`, and the two cases the task names failed by name, each with the store's own sentence:
`EventAppendError: stream "["concepts/probe-pair-from-…","concepts/probe-pair-to-…","links-to",null,null]"
is at version 1 where the next event must be version 2; a stream is a sequence, so a version is never
skipped or repeated` (two facts on one stream in one batch) and the same for
`["concepts/probe-chain-…"]` (a later batch of the same session), plus the six-fact case, whose
`LinkEstablished`/`LinkWithdrawn` pair shares one edge stream. GREEN after restoring it: `Tests 10
passed (10)` in that file. Said plainly: a SEPARATE module-absent RED was not observable, because the
module and its test were authored in the same step; the removal above is the RED this task's TDD is
evidenced by, and it is the one the assignment itself names as the acceptable behavioural RED.

The six cases of the assignment, and where each is pinned: `streamKind`/`eventType`/`streamKey` per
event against `wikiNodeStreamKey`/`wikiEdgeStreamKey` AND one node (`["concepts/identity-pin"]`) and
one edge (`["concepts/identity-pin","concepts/identity-target","links-to",null,null]`) pinned to the
literal encoded bytes, so the two cannot drift together silently; `graph_kind = "wiki"` for every
appended row; a second batch on the same stream at version 2 AND two facts on one stream in one batch
at 1 and 2; a re-used version refused **by the database** as `ConcurrencyError` (`sqlState` `23505`,
`streamVersion` 1, one row left) — which needed a REAL race to be provable at all, see below;
`loadWikiStreamVersions` returning the MAX per stream and ABSENT (not zero) for a stream with no rows;
an empty batch writing nothing (row count unchanged); and the whole batch landing or none, proven by
appending inside a caller transaction that is then rolled back, with the log unchanged. That last one
is S8/binding-rule-5's proof that the emitter joins the caller's transaction.

Why the collision case is a race and not a single-transaction attempt: `EventStore.append` reads the
streams it is about to touch INSIDE the caller's transaction, so a version the same transaction
already wrote is refused there as a version gap (`EventAppendError`) before any insert. The database
is the arbiter only where that read cannot see the conflicting row, i.e. across two writers — so the
case runs two real transactions under `llmwiki_app` with `app.stack_id` bound in each, holds the
first uncommitted, and only commits once `pg_locks` shows the second WAITING (`locktype =
'transactionid' and not granted`). It observed the wait in 45 ms; a wait that never happens throws,
naming the race rather than passing slowly. The suite uses `createKgPostgresHarness` and `asAppRole`
exactly as `test/dimensions/wiki-page-links-vigencia.test.ts` does, reads and counts on the bypassing
connection, and never mocks the store.

Four calls taken inside the module, each because the alternative is a decision made twice:

1. **`ConceptMerged` is a NODE stream of the ALIAS page.** Not an edge: an edge stream's key needs a
   relation type no resolver produces, so the log would hold an edge the resolver's topology does not
   — the one-directional difference S7 refuses. Not the canonical page: that node's history would
   then carry a fact about a different page, and "replay this node's stream" would stop being enough.
   The alias page is the page whose identity the fact ENDS, which is also why the compile orphans it
   rather than deleting it. Stated in the module header because a later reader will ask.
2. **The version cursor is MUTABLE, and that is load-bearing.** The store's reads run on the store's
   own connection, so a fold cannot see rows this transaction appended and has not committed: an
   emitter that appended twice per transaction with a copied map would re-state version 1 and be
   refused as a gap. The map therefore advances as the batch is built, which is the same mechanism
   that makes two facts on one stream in one batch consecutive. A caller that wants the fold intact
   afterwards copies it (`new Map(fold)`). **T7 reads this first.**
3. **The fold is a MAX over `stream_version`, read once** with `readFrom(stackId, "wiki", REPLAY_START)`
   — the published `"0"` rather than a literal of its own. `seq` gaps cannot move a per-stream version
   because `stream_version` is contiguous per stream, so MAX is valid where COUNT over `seq` is not.
   Absence from the map means "no history" and is treated as 1; a stream is never present as zero.
4. **The payloads carry no discriminant and no slugs.** The name is `event_type`, a column; a copy in
   the payload would be a second spelling free to disagree. The ids come from `wikiPageId`, so a
   payload never holds the half-identity a slug is. `metadata` carries `jobId` when there is one and
   OMITS the key when the batch's job is `null` — a key present with a null value is
   indistinguishable from one somebody forgot to read.

What the emitter cannot decide for its caller, which T7 inherits: when a fact happened (the caller's
`occurredAt`), which facts the delta contains (BEFORE/AFTER bodies), whether a name resolved at all
(an unresolved mention is not an edge, S6), and whether the compile is row-backed (the file-backed
path must emit nothing, and `activePageBatchTransaction()` is how the ambient transaction is reached).
It also cannot pre-check a version for anyone: the unique constraint arbitrates, deliberately.

Validation, quoted: `corepack pnpm exec tsc --noEmit` exit 0; `pnpm run lint` — "ESLint ratchet: 2455
files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression." The
whole suite and `typecheck:tests` were NOT run (the latter is pre-existing red, F2), and the focused
file is the only test run. `git status --short` shows this document plus the two new files and nothing
else: no scratch path, no cache, no temp directory inside the worktree.

### L9 — T7 executed: the resolver emits inside the caller's transaction, and the two defects that surfaced (S6, D4)

New `packages/wiki/src/dimensions/wiki/topology-emission.ts`; edits to `compiler/resolver.ts`,
`compiler/index.ts`, `trust/page-apply.ts`, `dimensions/wiki/page-source-seam.ts`; new
`test/resolver-emission.test.ts` (9 cases). Nothing outside these surfaces was touched:
`topology-events.ts`, `page-topology-identity.ts`, SQL, scripts, the viewer and every existing test
are unmodified.

**The shape, as directed.** The port is structural on the trust side (`PageTopologyEmitter`, beside
`PageSink`/`PageRemover`/`PageBatchTransaction`), so the resolver never names a database. The row
owner builds it in `resolvePageSeams` and it travels through `PageSeams` to the compile's call site,
which passes `seams.topologyEmission` as an APPENDED last parameter of `resolveAndApplyLinks` — no
existing positional argument moved, so `okf-refresh` and every test call keep compiling unchanged.
`resolveAndApplyLinks` wraps the page WRITE SINK when a port AND a row sink are present: each sink
call appends that page's facts and then writes the page, so the facts join the batch transaction
`applyCompilePageWritesLocked` already runs in. No transaction is opened, closed or re-entered, and
`applyCompilePageWritesLocked` is called exactly as before. No port or no sink ⇒ nothing is emitted
and the link extraction is not even computed, which is how the file path stays byte-identical.

**The delta.** `resolveLinks` keeps its published signature and return value; the work moved into a
private `resolveLinkWrites`, and only `resolveAndApplyLinks` asks for deltas. Before/after are the
two BODIES of the same read-modify-write — `page.originalBody ?? page.body` (the exact baseline
`rewritePage` uses) and the gate-approved body — and the extraction is `extractWikilinkSlugs`, the
function `buildPage` fills `pages.links` with, never a second parser. Each extracted target is
mapped to a slug and DROPPED unless the resolver's index holds that page (S6), dropped again unless
its namespace is the one page directory. Per sink call the order is `ConceptDeclared` (only when
this run reports the page created), then `LinkEstablished`, then `LinkWithdrawn`; the whole page is
one `store.append`, which commits or rolls back with its page.

**Two defects the tests found, both fixed here.**

1. **T3's fold and T3's cursor do not agree.** `loadWikiStreamVersions` answers a MAX over
   `stream_version` (T3's published contract), while `appendWikiTopology`'s `takeVersion` reads the
   map it is handed as "the version to WRITE". Passing the fold straight through states a version
   the stream already holds, and the second compile on any stream dies — observed, not reasoned:
   `EventAppendError: stream "["concepts/alpha","concepts/beta","links-to",null,null]" is at version
   1 where the next event must be version 2`. This module therefore keeps the MAX for the
   "was this node ever declared" question and seeds the append cursor at `max + 1`. **T4 must do the
   same on any stream it appends to**; `topology-events.ts` is out of bounds here and was not edited.
2. **A created page's before-body is NOT empty.** Treating it as empty (so that a new node's
   generated links are stated) re-states every link of every page the run reports as created — and
   the compile folds its seed slugs into that set for inbound resolution (`finalizeWiki`,
   `index.ts:2012-2013`), so a seeded page that already existed would re-establish its whole
   out-link set on every compile. It was measured as an extra `LinkEstablished` in the second run of
   the re-declaration case. The honest reading is the one S6 states: this phase emits what the
   RESOLUTION changed, so the before body is the write baseline in every case.

**One additional rule, taken for a stated reason.** `ConceptDeclared` is suppressed when the node's
stream is already in the fold. Without it a page in the run's created set is re-declared on every
compile whether or not it existed before — the per-run heartbeat the same task forbids — and the
flag alone cannot answer the question because of the seed-slug folding above. `highest.has(nodeKey)`
is the exact answer, and the fold it reads is the one already loaded. Mutation-RED: removing that
check makes the re-declaration case fail (`expected 3 to be 2`).

**RED before GREEN.** The final test file with the wiring neutered (`const emits = false`, sink not
wrapped) reported `4 failed | 5 passed (9)` — the four cases that assert facts exist failed on empty
results (`expected [] to have a length of 1`, `expected [] to deeply equal [Array(2)]`), while the
negative cases (unchanged link set, unknown target, no port, byte identity) passed, which is exactly
what "no emission exists yet" must look like. Restored: `Tests 9 passed (9)`. Said plainly: the
"does not re-declare" case passes vacuously under that RED because it asserts an ABSENCE; the rule it
pins is the mutation-RED above. The `+1` cursor bug and the created-page bug were both caught by this
file before GREEN, and both are recorded above with their observed messages.

**Validation.** `test/resolver-emission.test.ts` + the four suites that pin link behaviour and page
bodies on the same path — `test/resolver.test.ts`, `test/compile-write-backend.test.ts`,
`test/compile-write.test.ts`, `test/compile-marker-ordering.test.ts` — reported
`Test Files 5 passed (5) · Tests 27 passed (27)` in one run. `corepack pnpm exec tsc --noEmit` exit 0.
`pnpm run lint`: "ESLint ratchet: 2457 files scanned; 550 baseline violations in 392 files across 417
rule/file entries; no regression" — reached after the `max-lines` budget forced the private helpers
in `resolver.ts` to be compacted (420 → 399 code lines; no baseline refresh, no suppression).
`bash scripts/fallow-ci.sh`: "0 dead-code, 0 complexity, 0 duplication introduced since d5173379
(verdict pass)" — reached after it reported 5 clone groups in the new test file, deduped by extracting
the shared case helpers (`alphaAndBeta`, `runAlphaRewrite`, `rewriteAlpha`, `runFreshRewrite`,
`expectOneEdgeFact`, `expectNoFact`, `rowsSince`), with no ignore comment, `.fallowrc` entry or
baseline line. NOT run: the whole suite, and `pnpm run typecheck:tests` (pre-existing red, F2).

**What T4 and T8 must know.**
- Ordering and stream use: exactly ONE `store.append` per REWRITTEN page, in the order
  `applyCompiledPageWrites`'s batch visits the pages, with the three facts of a page in the order
  above inside it. Never one append per compile, and never a batch spanning two pages.
- Emission is bounded by the REWRITE set. A page the resolver does not rewrite emits nothing, and a
  link the GENERATION stage typed into a page is not stated by this seam because it did not change in
  this phase. So the log covers nodes and edges this phase touched, not the whole corpus, and a full
  replay of a Stack that has just started emitting will NOT match the resolver's topology for pages
  nothing has rewritten yet. T4's diff must scope itself to what the log covers, or the gap belongs
  in the document as a named limitation rather than silently smoothing the criterion.
- `occurredAt` is fixed the FIRST time an emission scope emits, so one run shares one instant; `jobId`
  is `null` (the resolver has no job id). `graph_kind` is `wiki` and the stream keys come from T1.
- `okf-refresh`'s `resolveAndApplyLinks` call passes no port, so an OKF import emits nothing. Named
  follow-up F4 (recorded here, deliberately not built): give that call site the same port once
  imports are in scope.

The T7 row is `done` from the evidence above and its commit stays `pending close-out`.

### L10 — the plan change T7 forced, and S7 is NOT narrowed to fit it (S4, S7, D1)

**The coverage limitation T7 measured, stated without softening.** Emission today is bounded by the
REWRITE set. A page the resolver does not rewrite emits nothing, and a link the generation stage
typed into an unchanged page is not stated. A replay over a Stack that has only STARTED emitting
therefore does NOT match the resolver's topology for pages nothing has rewritten. That is a
limitation of the log, not a reading of the criterion.

**S7 is not being re-scoped to fit it**, and the Manager's reason is now the rule: a diff bounded to
what the log covers would satisfy the criterion by NARROWING WHAT IT IS ALLOWED TO MEAN — a green
over a population nobody declared. Complete is the criterion. Binding rule 6 still governs: what
differs is reported, never absorbed by adjusting the criterion.

**T9 closes the gap, and runs before T4's diff.** The row was APPENDED between T8 and T6 (T6 stays
last, unrenumbered, unedited). It is GENESIS: in the same transaction, every page in the resolver's
index with NO node stream history gets its `ConceptDeclared` and its CURRENT out-links stated once,
so the log covers the whole topology rather than the pages one run rewrote; after the first pass
every page has history and only deltas are emitted. Its three binding conditions are in its row:
idempotency proven at the STREAM level (a second genesis pass emits nothing; a `23505` /
`ConcurrencyError` counts as "already stated" ONLY where the stream demonstrably HAS prior history,
never for a real race, both pinned by test), the genesis metadata flag that keeps a fact backfilled
from the tables distinguishable from a fact observed in a run, and a selection that is ONE query and
must stop being O(all pages) once the Stack has history — measured, or reported as unbounded.

**Consequence for T4, which is binding on that row: the shadow diff runs over the WHOLE Stack.** No
exclusion list, no "except genesis" clause. If it is not empty after T9, what differs is reported.

**F4 is accepted as named and is NOT closed.** `okf-refresh.ts` calls `resolveAndApplyLinks` with no
port, so an OKF import emits nothing at all. T9's idempotent genesis backfill is what makes that
hole RECOVERABLE — the next compile states what the OKF path failed to state — and that mitigation
does not make F4 disappear. It makes it non-silent. That is the whole claim being made.

**S4 declares six types and this feature PRODUCES four.** `ConceptDeclared`, `ConceptMerged`,
`LinkEstablished`, `LinkWithdrawn` are produced in phases 1-2 (T7, T8, T9). The remaining two are
DECLARED-not-PRODUCED, deliberately, with their reasons:

- `ConceptDeprecated` — there is no deprecation action in the wiki compile today. `wiki.pages.archived`
  exists as a column, but nothing in this feature's scope sets it; emitting a deprecation for a state
  no code path reaches would invent a fact.
- `SourceAttached` — source attribution is PROVENANCE, not topology. S7's criterion compares nodes
  and edges, and `blog_events.metadata` already carries `job_id`/`document_id`/`source_hash` for
  attribution, so a dedicated event is not needed for the acceptance criterion.

This is a SCOPED DEFERRAL, not an unimplemented requirement, and **no test may exercise either of the
two as if it worked**: a reader must not infer coverage from the type union. Named follow-up **F5**
is the name for that declared-not-produced pair (T3 declares the vocabulary in full; nothing produces
`ConceptDeprecated` or `SourceAttached` in phases 1-2).

### L11 — T8 executed: `ConceptMerged` where the compile already orphans the alias page (S4, S5)

Edits, all inside the allowed surfaces: `trust/page-apply.ts` (the port widened, one capability added),
`dimensions/wiki/topology-emission.ts` (the merge fact and its append), `compiler/orphan.ts` (the orphan
pass states it, and takes the batch transaction), `compiler/index.ts` (the call site passes the
transaction and the port), plus the new `test/concept-merged-emission.test.ts`. NOT touched:
`topology-events.ts`, `page-topology-identity.ts`, SQL, `scripts/**`, the viewer, `page-source-seam.ts`,
`resolver.ts`, and every existing test — the last two because the port signature did not force them.

**No second merge decision is computed.** The alias→canonical map is `supersededPageSlugs` as the
compile already decided it (`extraction-identity.ts:200`), consumed at the one place that applies the
decision, `orphanSupersededAliasPages`. The subject is the ALIAS page's node stream (T3's choice,
inherited and not re-litigated); the canonical page gets nothing from the merge, which its own case
pins.

**The port did not become a database.** `PageTopologyEmitter` is now a callable interface — the
rewrite facts it already carried — with ONE capability beside them, `merge({aliasSlug,
canonicalSlug})`. A second capability and not a wider request, because the two facts have different
subjects and arrive from different stages; a merge field on the page request would oblige every
rewrite to deny a merge it never established. It is still a structural function type declared on the
trust side, so the resolver and the orphan pass name no handle, no transaction and nothing from
`@repo/kg`.

**Why `page-source-seam.ts` was not touched, and what that costs.** The seam field is still
`PageSeams.topologyEmission?: PageTopologyEmitter`, so the merge rides the port already resolved
rather than a new seam. Consequence, stated rather than smoothed: **`jobId` is `null`** for every fact
this feature emits, because `resolvePageSeams` builds the port with `(db, stackId)` only and a job id
would have had to travel through a file outside T8's surfaces. That is T7's rule kept, not weakened:
one instant per emission scope (unchanged, fixed the first time the scope emits) and `jobId` null
unless the compile has one — today it has none at this seam.

**The repeat rule, implemented and stated in the module header.** A merge is stated EXACTLY where the
orphaning write is STORED, and nowhere else: the emission lives inside the sink wrapper, so no fact
exists that a stored page does not exist for. Because that write and the fact share one transaction,
"the log already holds it" and "the page is already orphaned" cannot disagree — there is no state in
which one is true and the other is not. Concretely: an already-orphaned alias produces no write, so a
later run over the same merge states nothing; a merge that genuinely happens AGAIN (the alias page came
back and was superseded again) appends the same fact at a NEW version, which is a new statement of a
new occurrence and not a duplicate. No count, no fold probe and no memory of a previous run is
involved, and none was invented.

**One measurement worth keeping.** Mutating `orphanPage`'s already-orphaned guard away (observed, then
restored byte-exactly) did NOT produce a duplicate fact: `orphanPage` returned a write, and the write
was then refused by the trust floor (the doubled `orphaned: true` frontmatter), so the sink was never
called and nothing was stated. That is why the rule is written as "stated where the write is STORED"
rather than "where the write is decided": three gates can refuse a write — the orphan guard, the
planner and the floor — and every one of them means silence. Said plainly: the repeat case is a
GREEN-observed pin with no synthesizable single-switch mutation, because the rule has no switch; the
emission sits inside the sink wrapper and that placement IS the rule.

**RED before GREEN.** With the port widened but nothing wiring it (`orphanSupersededAliasPages` still
five parameters, no merge call), the finished test file reported `Tests 2 failed | 5 passed (7)`:
`expected [] to have a length of 1 but got +0` on the merge case and `expected [] to deeply equal [
'ConceptMerged' ]` on the re-merge case, while the five absence cases passed — the two that assert a
fact exists fail, which is exactly what "no emission exists yet" must look like. Those five pass
vacuously under that RED and each names its own rule; two of them are mutation-pinned instead (the
canonical-page case by the fact that the emitted stream key IS the alias node key and only one row is
written, the repeat case as described above). GREEN after wiring: `Tests 7 passed (7)`.

**The cases, and what each pins.** A merge states ONE `ConceptMerged` on the alias page's node stream
with `graph_kind='wiki'`, the T1 key from `wikiNodeStreamKey`, version 1, and payload
`{aliasPageId: "concepts/vector-db", canonicalPageId: "concepts/vector-database"}` (the stream key is
also pinned to the literal encoded bytes, `["concepts/vector-db"]`, so identity module and expectation
cannot drift together); the canonical page's stream gets nothing and only the alias is written; no port
⇒ no rows and the page is still orphaned; the FILE-backed path (no port, no sink, no transaction) ⇒ no
rows and the artifact on disk really does gain `orphaned: true`; rolling the CALLER transaction back
leaves `graph_events` unchanged while the sink was reached, which is the proof the fact joined the
caller's transaction rather than opening one; an already-orphaned alias ⇒ no write and no new fact; a
re-merge after the page returns ⇒ one new fact at version 2. Each case starts from an empty log for
this Stack, so a version assertion is about one merge and not about which case ran first.

**The orphan batch now takes the transaction T7 left it without.** `orphanSupersededAliasPages` gained
`transaction` and `topology` as APPENDED parameters (no existing positional argument moved), and
`commitLiveOutcome` passes `seams.transaction` and `seams.topologyEmission`. That is required rather
than incidental: the emitter refuses to append outside an ambient batch transaction, and a fact that
committed alone would describe an orphaning that never happened. Row-backed runs therefore orphan a
merge in ONE transaction instead of one per page; the file backend supplies no transaction and is
byte-unchanged.

**S4's other two types are recorded in L10 above**, with their reasons and named follow-up F5:
`ConceptDeprecated` and `SourceAttached` are DECLARED-not-PRODUCED, and no test in this slice exercises
either as if it worked.

**What T9 must know.**
- The selection question genesis asks ("does this node have stream history") is already answerable from
  the fold this module loads: `highest.has(wikiNodeStreamKey(slug))`, the exact test `ConceptDeclared`
  suppression uses. Absence is "no history" by T3's fold contract; a stream is never present at zero.
- The cursor must be seeded at `max + 1` (T7's measured trap, restated in `FoldedLog`). A genesis pass
  that appends to a stream it just read the MAX of will be refused as a version gap otherwise.
- The genesis metadata FLAG has nowhere to travel yet: `topology-events.ts`'s `metadataOf` carries only
  `jobId`, and that module was out of T8's bounds. T9 needs it in its surfaces, or the flag goes in the
  batch and `metadataOf` grows one field — do it there, not by a second metadata writer.
- `jobId` is `null` at this seam (see above), so a genesis flag is the ONLY thing that will distinguish
  a backfilled fact from an observed one.
- The port now has one precedent for adding a capability beside the call: extend the interface, keep the
  field name, and no existing call site changes.
- Genesis must not re-emit per run: the same "stated where it is stored, inside the caller's
  transaction" placement applies, and a genesis pass has no write to gate on — it gates on the stream
  fold, which is why its idempotency is a STREAM question (T9 binding condition (a)).

The T8 row is `done` from the evidence above and its commit stays `pending close-out`.

### L12 — T9 executed: GENESIS states the whole topology once, inside the caller's transaction (S7, D1)

Edits, all inside the allowed surfaces: `trust/page-apply.ts` (the port widened by ONE capability),
`dimensions/wiki/topology-events.ts` (the metadata flag, and nothing else), `dimensions/wiki/topology-emission.ts`
(the genesis pass and the header that documents it), `compiler/resolver.ts` (the index snapshot and the
transaction the pass joins), plus the new `test/genesis-emission.test.ts` and three corrected cases in
`test/resolver-emission.test.ts`. NOT touched: `compiler/index.ts` (the restructure lives in the resolver, so
no call site moved), `page-source-seam.ts` (the port was already resolved there — no new seam field, no job id),
SQL, `scripts/**`, `packages/foundation/**`, the viewer, `page-topology-identity.ts`, and every other existing
test. `git status --short` shows exactly those six paths and no scratch, cache or temp path inside the worktree.

**The shape.** `PageTopologyEmitter` gains `genesis(request)`, a third capability beside the call and `merge`
(T8's precedent, same field name, no call site changed): the request is the resolver's WHOLE index, each entry
a slug and the links that page's CURRENT body resolves to. `resolveAndApplyLinks` now opens the batch itself
when a port, a row sink AND a transaction are all present, and calls `genesis` BEFORE the writes; it passes NO
transaction down to `pageStoreOptions`, so the whole phase is still exactly ONE transaction. Before the writes,
because genesis states where the pages ARE and the run's deltas then describe only what it moved: a page with
no history that this run rewrites gets its full current link set from genesis and only the change from the
delta, and a page this run creates is declared once instead of twice.

**Who computes the links, and why that matters for S6.** The resolver does, in `indexTopology`, through
`resolvedTargets` — the same `extractWikilinkSlugs` extraction and the same index filter the deltas use — from
`page.originalBody ?? page.body`, the same write-decision baseline `rewritePage` uses. The emitter is never
asked a second time how a mention resolves, so genesis and the deltas cannot disagree about what an edge is,
and an unresolved mention is not an edge in either.

**Condition (a) — idempotency at the STREAM level, and no caught conflict.** The skip is
`alreadyStated(folded, slug)` = `folded.cursor.has(wikiNodeStreamKey(slug))`. The cursor is seeded from the
fold (one past the highest version each stream holds, T7's `+ 1` trap kept), so its PRESENCE means "this node
has been stated" — by a committed fact, or a moment ago by this transaction's genesis — and its VALUE means
"the version to write next". `FoldedLog` therefore carries ONE map for both questions; the separate `highest`
map was removed rather than kept beside it, because after genesis the deltas must see a declaration that is
still uncommitted and `highest` cannot. **No `ConcurrencyError` is caught anywhere** (the Manager's preferred
answer): genesis has no `try`/`catch`, so a conflicting append surfaces and fails the transaction it rode. Both
halves are pinned: the idempotent second pass by exact counts, and a genuine race by two real transactions
under `llmwiki_app` where the loser's fold cannot see the winner's uncommitted row, the case proving the loser
is WAITING on the unique index (`pg_locks`) before it releases the winner, and asserting `ConcurrencyError`,
`sqlState: "23505"` and that the refused pass stored nothing.

**Condition (b) — the ONE legitimate read of the read model, and the flag is decided PER PAGE.** Genesis reads
the current page links, which is the read model, and it is the only such read in this feature: the page bodies
and their resolved links come from the resolver's index, and the emitter reads ONLY the log to decide which
pages are unstated. The provenance travels with each entry: `PageTopologyIndexEntry.created` says whether THIS
run wrote the page, and genesis states a created page's facts WITHOUT `metadata.genesis` (they are the run's own
observations — nothing about them was read out of an older table state) and every other page's facts WITH it
(their content really was read out of the tables a previous run wrote). The two populations leave as two
appends inside the SAME emission scope — same fold, same instant, same ambient transaction, one shared version
cursor — and the suppression rule is unchanged, so a created page is still declared exactly once per run, by
genesis, never twice. **This is the corrected rule, and it was corrected after review**: the first cut flagged
every genesis fact, which labelled facts OBSERVED in a run as backfilled — a provenance error condition (b)
exists to prevent, because a flag that is true for observed facts cannot answer "was this seen, or
reconstructed". Verified by exact counts per `(eventType, genesis)` pair over a Stack holding both populations:
`ConceptDeclared/genesis: 2`, `ConceptDeclared/observed: 1`, `LinkEstablished/genesis: 1`,
`LinkEstablished/observed: 1`, with the created page declared once at version 1 with `metadata: {}`, and no
`(eventType, streamKey)` pair stated twice in one run.

The flag rides `metadataOf` in `topology-events.ts` — the one reason that file is in this task's surfaces.
`WikiEventMetadata` EXTENDS the store's `EventMetadata` instead of widening it, so an envelope still satisfies
the store's type and the flag rides the free-form `metadata` jsonb; the interface is module-private because
nothing outside the module names it (fallow refused the export as dead). The module header now states the read,
why it is necessary, that determinism AFTER genesis depends only on the log, that no second genesis-shaped read
exists, and why the flag is per page.

**Condition (c) — ONE query, measured, and the bound REPORTED rather than hidden.** The selection is asked of
the SAME fold this scope loads for the version cursor, so genesis issues NO statement of its own; a run with a
port folds the log once (the fold is asserted to load ONCE for a run rewriting several pages) and asks it a
second question. Measured on a 200-page corpus with a 399-row log, then on a 1198-row log, each unit warmed
once and the second reading reported:

- shipped selection, 399-row log: **1 statement, 399 rows fetched, 3.0 ms**; at 1198 rows: **1 statement, 1198
  rows fetched, 9.5 ms**.
- rejected, one `readStream` per page: **200 statements, 127.3 ms** for the same 200 pages.
- rejected, ONE set-difference semi-join (`jsonb_array_elements_text` candidate keys, `not exists` against
  `graph_events`): **1 statement, 0 rows returned, 1.2 ms**.

Statement counts are deterministic; the milliseconds are one run, and repeated runs of the same case gave
2.5–6.1 ms for the 399-row fold, 8.8–12.8 ms for the 1198-row fold, 104–217 ms for the per-page probe and
1.1–2.8 ms for the semi-join. The orderings do not change across those runs.

So the Manager's expectation is CONFIRMED and its consequence is stated plainly: the semi-join is one
statement returning ZERO rows in the steady state and costs an index probe per candidate page — **linear in
the page set, not O(log)** — while the shipped fold returns the LOG'S rows, so it is **linear in the log, not
O(pages)** (399 → 1198 rows took 3.0 ms → 9.5 ms). Neither is sublinear; that is the reported bound, and the
shipped one is chosen because it is the fold this phase already needs, adding zero statements, whereas the
semi-join would be a SECOND statement on every run. **No per-Stack "genesis done" marker is shipped**: O(1) is
reachable only by a marker, and a marker cannot be invalidated for a page that appears later (the OKF import
that emits nothing, F4), which would silently defeat the recovery genesis exists to provide. A marker is
PROPOSED for the Manager's decision, never shipped here. The case that pins the recovery property is
"picks up a page that appears LATER".

**Condition (d) — for the record.** T4's shadow diff runs over the WHOLE Stack: no exclusion list and no
"except genesis" clause. Genesis is what makes that possible — before it the log covered only the pages earlier
runs rewrote (L10), so a whole-Stack diff could only have been green over a population nobody declared; after
one pass every page in the resolver's index has node history and only deltas follow. Nothing here creates an
expectation of exclusions. Stated limitation, unchanged and not smoothed: the population is the resolver's
INDEX, so an orphaned page (filtered out of that index by `page-scan-source.ts`, D3) is not declared by
genesis — the compile orphans it and T8 states its `ConceptMerged`, which is its topology.

**RED before GREEN, observed.** With the wiring neutered (`await port.genesis({ pages })` replaced by
`void port; void pages;`, everything else intact) the finished file reported `Tests 7 failed | 2 passed (9)`:
"states every page and every current link…", "states NOTHING on a second genesis pass…", "picks up a page that
appears LATER…", "does not re-declare a node an OBSERVING run already stated", "flags the facts it backfilled as
genesis…", "emits only deltas on top of genesis…", and the measurement case — each failing on the empty log
(`expected [] to have a length of 399 but got +0`, `expected +0 to be 2`). The two passing under that RED are
the no-port case (which asserts an ABSENCE) and the race case (which calls the PORT's `genesis` directly, so
the mutation could not reach it). Restored: `Tests 9 passed (9)`.

A SECOND mutation pinned condition (a) specifically: `alreadyStated` forced to `false` made FOUR cases fail with
exact duplicate declarations — `expected { ConceptDeclared: 6, … } to deeply equal { ConceptDeclared: 3, … }`,
`{ 7 } vs { 4 }`, `{ 4 } vs { 3 }`, and a later compile re-declaring (`['ConceptDeclared', …]` where
`['LinkEstablished']` was expected) — then restored byte-exactly.

**RED for the provenance fix, quoted.** The two cases that pin the per-page rule were written FIRST, against the
first cut (every genesis fact flagged). They failed with exactly the defect: `AssertionError: expected
{ 'ConceptDeclared/genesis': 3, …(1) } to deeply equal { 'ConceptDeclared/genesis': 2, …(3) }` — the created
page's declaration and its initial edge were counted in the genesis population, and the observed population did
not exist. After the fix (split per page, two appends, one scope): `Tests 11 passed (11)` in that file, and the
corrected created-page case in `test/resolver-emission.test.ts` asserts the created page's declaration at
version 1 with `metadata: {}` plus exactly one observed edge. Because the flag decides itself per page there is
no separate switch to mutate: the split IS the rule, and the counts-per-pair assertion is what fails if it is
ever collapsed back.

**Three existing cases in `test/resolver-emission.test.ts` were corrected, not weakened.** Genesis now runs
inside the same resolution, so those cases' logs hold backfilled rows too. Each assertion became an exact
statement about the NEW truth: `expectOneEdgeFact` asserts that the run OBSERVED exactly one fact (everything
else is marked genesis) and pins that fact; the created-page case asserts the `fresh` node is declared EXACTLY
once with `{genesis: true}` and that the edge is the one observed fact; the fold-count case asserts three
OBSERVED facts and keeps `folds === 1`, which is now stronger (genesis and the deltas share one fold). One
consequence worth recording: in a real compile the declaration of an index page is now stated by GENESIS, so
T7's own created-declaration branch is pre-empted inside the same transaction — and for a page the run CREATED
that declaration is stated as an OBSERVATION (no flag), which is the corrected per-page rule above; the
observing path is also pinned by the "OBSERVING run" case in the new file, which calls the port directly.

**Validation, quoted.** `test/genesis-emission.test.ts` + `test/resolver-emission.test.ts` +
`test/concept-merged-emission.test.ts` + `test/resolver.test.ts` + `test/compile-write.test.ts` reported
`Test Files 5 passed (5) · Tests 40 passed (40)` in one run (11 of them in the genesis file, including the two
provenance cases). Targeted PRESERVE runs on the rows-only callers of
the same seam: `test/compile-write-backend.test.ts` 2/2, `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`
3/3, and the no-port caller `test/okf-refresh-drains-pending.test.ts` + `test/okf-links.test.ts` 6/6.
`corepack pnpm exec tsc --noEmit` exit 0. `pnpm run lint`: "ESLint ratchet: 2459 files scanned; 550 baseline
violations in 392 files across 417 rule/file entries; no regression." `bash scripts/fallow-ci.sh`: "Fallow CI: 0
dead-code, 0 complexity, 0 duplication introduced since d5173379 (verdict pass; 2 dead-code … inherited, not
counted)" — reached after it reported `WikiEventMetadata` as an unused type export (unexported) and THREE clone
groups involving the new test file (its setup helpers and the blocked-writer poll reshaped, no ignore comment
and no `.fallowrc` change). NOT run: the whole suite and `pnpm run typecheck:tests` (pre-existing red, F2).

**One forced compaction, stated because it is unrelated code.** `resolver.ts` has no `max-lines` allowance and
sat at 397 code lines; this task's addition took it to 428. Five pure one-expression helpers (`aliasList`,
`differsFromDisk`, `knownEntriesOf`, `pageIdOf`, `slugPartOf`, `anchorFor`) were turned into arrow expressions
with identical semantics — the same change L9 recorded when the budget forced the same file's helpers to be
compacted (420 → 399). `resolver.ts` is back at exactly 399 code lines, with no baseline refresh and no
suppression. Behaviour is unchanged and the proof is the unmodified suites above.

**What T4 and T5 must know.** After ONE resolution with a port, the log covers the resolver's index: every
non-orphaned page declared, every link its body resolved at that instant stated. A replay therefore matches the
resolver's topology for the whole Stack, so T4's diff needs no exclusion (condition (d)). Two honest caveats:
the instant is the emission scope's (one per run, shared by genesis and the deltas), so a BACKFILLED fact is
stated "as of" that run's read rather than as of an old observation; and `jobId` is still `null` at this seam
(T8's record), so `metadata.genesis` is the only thing separating a backfilled fact from an observed one — which
is exactly why the flag is decided per page, and why the created page's facts carry NO flag while a
pre-existing page's facts carry it.

The T9 row is `done` from the evidence above and its commit stays `pending close-out`.

### L13 — T4 executed: the shadow projection and its diff, `partial` for ONE measured gap (S1, S3, S7, D1, D5)

New `packages/wiki/src/dimensions/wiki/topology-projection.ts` and `test/topology-projection-diff.test.ts` (8 cases).
NOTHING else was touched: the resolver, the emitter, `topology-events.ts`, `page-topology-identity.ts`, SQL,
`scripts/**`, `packages/foundation/**`, `packages/llmwiki-kg/**`, the viewer and every existing test are
unmodified, and the projection is not wired into the compile.

Exports: `WikiPageLinkRow`, `WikiTopologyProjection`, `projectWikiTopology(store, stackId)` (the fold, no
writes) and `rebuildWikiPageLinks(store, tx, stackId)` (the fold plus the table).

**The seven calls taken inside the module**, each with its reason in the file header:

1. The fold is the harness's `replayAll` over `readFrom(stackId, "wiki", REPLAY_START)`, and `seq` is treated
   as an ORDER and never a count: the identity counter is not transactional, so gaps are normal after any
   rollback and any arithmetic on `seq` would skip events after the first gap.
2. Nodes and edges are the payload's qualified ids — `wikiPageId`'s output, produced once by the emitter — and
   the module's own identity decision is a GUARD: an id whose directory is not `WIKI_PAGE_DIRECTORY` (read
   from the identity module, never spelled) names no page of this table and is refused rather than written.
3. A ZERO-LENGTH interval is not inserted: an end not strictly after its start asserts "valid for no time",
   which is the same statement as "never existed", and `page_links_vigencia_check` refuses to store the
   difference. An INVERTED interval (non-monotonic clocks across runs) is dropped by the same rule.
4. The table holds the CURRENT interval, one row per edge: a re-establishment resets `valid_from` and clears
   `valid_to`, and an edge that is already valid keeps the start it has.
5. `ConceptMerged` RETIRES the alias node and closes every edge incident to it at the merge's instant, which is
   what keeps the projection comparable with a page set where the alias is orphaned and therefore unlisted.
6. Idempotency is delete-then-insert on the CALLER's transaction, safe because this projection is the table's
   only writer, and chosen over an upsert because a rebuild must also REMOVE rows the log no longer produces.
7. `ConceptDeprecated` and `SourceAttached` are ignored, deliberately and visibly: the first has no producer in
   this feature and the second is provenance, not topology (F5).

**The diff, quoted, in both directions — every measurement the task requires, all EMPTY:**

```
[topology-diff] single compile: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] before the change: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] after ADDING a link: pages.links=2 edge(s), page_links=2 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] after removing a link: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] genesis only: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
```

Each line also states the POPULATION both sides hold, because an empty `EXCEPT` over two empty sets is not
evidence: the query is one `EXCEPT` per direction over (i) every non-orphaned `concepts` page's `links` from
`wiki.pages` and (ii) the projection's `valid_to is null` rows, with NO exclusion list, NO sampling and no
"except genesis" clause. The corpora come from `compileAndReport` with only the model stubbed, so the facts are
the real emitter's and `links` is the real writer's (`upsertStoredPage`). The ADDED link is established by the
RESOLVER (a prose mention it wraps); the REMOVED one is a withdrawal the resolver itself decides (the gate
refuses a mislabelled link), and the case asserts the closed interval (`valid_to` set, `valid_from < valid_to`)
so the withdrawal path is proven to REACH the projection.

Also proven, in the same file: replay-twice identity (two folds of one log are deeply equal, and a second
rebuild leaves `wiki.page_links` byte-equal to the first); the zero-length skip (one emission scope, so both
facts carry ONE instant — the projection stores NO row, absent and not null, and the same row inserted directly
is REFUSED by the database with `23514`); the merge retirement (a second scope closes both incident intervals);
the ambiguous case (two pages claiming one display name produce a projection IDENTICAL to the unambiguous
equivalent — instants compared out because they are two runs' clocks — with `concepts/shared-name` asserted
ABSENT from both the node set and the edge rows, each instance folding its OWN log); and the GENESIS-only case
(three pages written by the real sink BEFORE any log entry, then one compile that rewrites none of them: the
log's only edge fact is `genesis: true`, and the diff is empty — which is what T9 bought).

**The ONE gap, MEASURED in both directions, and it is why this task is `partial`.** A link the GENERATION stage
typed into a page that already has history is never stated, and neither is one that generation removed:

```
[topology-diff] generation-typed link: [{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/gamma-topic"}]
[topology-diff] generation-dropped link: [{"direction":"log_not_in_pages","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
```

Diagnosis, from the same case: the log holds exactly one edge fact after all three runs —
`LinkEstablished(concepts/alpha-topic → concepts/beta-topic)` — because T7's delta is the before/after of the
RESOLVER's own read-modify-write, and generation has already stored the new body by the time that phase reads
it. A model-typed link is therefore in the "before" body (the delta is empty, nothing is appended), and a link
generation dropped is likewise gone from "before" (no withdrawal is appended). This is L10's rewrite-set bound
applied to CHANGED pages rather than only to untouched ones, and it is not a defect of the projection: the
projection states exactly what the log holds. It is not fixed here either, because the emitter and the resolver
are outside this task's surfaces. Named follow-up **F6**: state the generation-stage delta (or compare against
the page's stored `links` at the next run's genesis) so the log covers the link set the compiler actually
writes, not only the part the resolver moved.

S7 is therefore proven for the topology the RESOLVER emits, and NOT in general; binding rule 6's answer is to
report what differs rather than to narrow the criterion, which is what the two rows above are.

**RED, observed — three mutations, each restored byte-exactly (`sha256sum -c` OK).**

1. `rebuildWikiPageLinks`'s insert neutered (the fold still runs, the table stays empty): THREE cases failed with
   the honest diff, `pages_not_in_log` 1 row —
   `{"direction":"pages_not_in_log","from_page_id":"concepts/alpha-topic","to_page_id":"concepts/beta-topic"}` —
   which is the "fails on an empty projection" RED this task names.
2. The zero-length skip removed from `closeEdge`: the same-instant case failed with
   `PostgresError: new row for relation "page_links" violates check constraint "page_links_vigencia_check"`,
   SQLSTATE `23514` — the T2 advisory's failure, observed rather than assumed.
3. The incident-edge loop removed from `retireNode`: the merge case failed with `true, true` where `false,
   false` was expected — the edges stayed current under a node whose identity was superseded.

The replay-twice, ambiguity and genesis-only cases have no single-switch mutation (each asserts an equality or
an ABSENCE that the same code produces), and they are stated as such rather than dressed up as REDs.

**Validation, quoted.** `test/topology-projection-diff.test.ts`: `Tests 8 passed (8)`, with the diff output
above. `corepack pnpm exec tsc --noEmit`: exit 0. `pnpm run lint`: "ESLint ratchet: 2461 files scanned; 550
baseline violations in 392 files across 417 rule/file entries; no regression" — reached after the ratchet
refused the test file at "File has too many lines (406). Maximum allowed is 399", trimmed to 399 counted lines
by inlining three one-row type aliases and compacting a statement, with no suppression, no ignore comment and no
baseline refresh. `bash scripts/fallow-ci.sh`: "Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced
since d5173379 (verdict pass; 2 dead-code … inherited, not counted)" — reached after it reported TWO clone
groups of mine (the duplicated endpoint guards in `establishEdge`/`withdrawEdge`, merged into `wikiEdgeKey`;
and my `inBatch` copied from `test/genesis-emission.test.ts`, reshaped into `inTenant` + `inBatch`), with no
`.fallowrc` edit. NOT run: the whole suite, and `pnpm run typecheck:tests` (pre-existing red, F2).

The T4 row is `partial` from the evidence above and its commit stays `pending close-out`.

**CLOSURE (after T10).** The Lead re-verified the feature at the commit that holds this projection work,
`ba44e5b6`, with their own run of `test/genesis-emission.test.ts test/topology-projection-diff.test.ts
test/resolver-emission.test.ts` — `29 passed` — and the two populations this entry reported as the gap now
measure EMPTY with the SAME setup and the SAME real compile:

```
[topology-diff] generation-typed link: pages.links=2 | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] generation-dropped link: pages.links=0 | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
```

Every other population above is still `0 | 0`. The two cases were not weakened: their setup, their corpus and
their diff query are unchanged and only the EXPECTATION is flipped — the same assertions now demand an empty
diff instead of naming the missing row — so they stand as the regression pins for F6, and T10 is what makes
them pass. S7 was reported `partial` while it was partial and is now `done` on observed evidence, never on a
narrowed criterion: the WHOLE-Stack comparison, both directions, no exclusion list, is empty on every
population measured — single compile, after ADD, after REMOVE, replay/rebuild, genesis-only, generation-typed
and generation-dropped. The T4 row is `done` with `Commit: ba44e5b6`; T10 is the BACKSTOP that closed the
generation populations and T11 remains the STILL-OPEN source fix in the emitter.

### L14 — T10 executed: reconciliation replaces genesis, F6 is CLOSED by a repair net, and the source defect is named as T11 (S6, S7, D1)

**The Manager's ruling first, because it governs what T10 is.** T10 is a REPAIR NET, NOT THE FIX. Reconciliation reads
the current page state, so if it were the mechanism that kept the log true the feature would invert: after the flip the
read model would be the source of truth and the log a derived transcript needing repair every run — the opposite of S1 —
and no diff would reveal it, because the diff compares exactly those two sides. So reconciliation is ALLOWED as a
backstop and FORBIDDEN as the mechanism of record, and the source defect is T11: the resolver's own delta must reconcile
a page against the edges the LOG states for it, so the stage that owns the gate's verdict states the fact at the source.
This is the SECOND read of the read model this feature permits (T9's genesis was the first); it was reported before
shipping, and **every future read of the read model inside this feature is a reportable event**.

**Why T11 and not "generation states its own links".** The link gate is the sole authority on which links exist: it
judges the model's inline links and the resolver's together, immediately before `finalizeWiki` writes. An emitter in
the GENERATION stage would state links the gate may then demote — facts about edges that never existed. Reconciling
against the gate-approved body keeps ONE authority and needs no second emitter.

**What was built.** `emitReconcile` replaces `emitGenesis` on the same port capability (`reconcile`, renamed from
`genesis`; no call site moved, the field name is the only change on the trust side) and stays where T9 put it: before the
writes, inside the caller's batch transaction. Nodes are unchanged — `ConceptDeclared` only for a page whose node stream
has no history. Edges are the new part, and they are SET-BASED, in two in-memory differences against ONE fold:
`index \ log` establishes (per page, in index order, so a declaration stays ahead of its edges) and `log \ index`
withdraws (in the log's own order). A page that VANISHED from the index is covered by the second difference without
being named specially, which is the only thing that can close its edges: nothing states an event for a deleted page
(`ConceptDeprecated` has no producer, F5). Provenance is per page, as T9 established: a page this run CREATED leaves
WITHOUT `metadata.genesis` (the run observed it), every other page WITH it (its content was read out of the tables);
withdrawals are always backfilled, because the page they are about is not one this run created.

**The fold moved, and only its SHAPE.** `topology-events.ts`'s `loadWikiStreamVersions` now returns a `WikiLogFold` — the
version `Map` it always was, plus `edges`: per edge stream, the endpoint slugs and whether the stream's NEWEST fact is
`LinkEstablished`. One `readFrom`, both questions, no second log read and no query per page; the injected fold loader
kept its name and its `Map` contract, so no caller or test changed shape. `topology-emission.ts`'s `FoldedLog` carries
that edge state beside the version cursor it already had.

**"Unstated" is `the log does not currently hold this edge`, NEVER `this edge has no stream history`** — stated in the
module header because the narrower rule is tempting and wrong: it would stay silent on a link generation RE-TYPED after
a withdrawal (the log says gone, the page links there), which is an F6-class hole of exactly the kind this pass exists to
close. The Manager's ruling is that nothing in T10 is narrowed to buy silence.

**F6 IS CLOSED, and here is the measurement in the place it was measured.** `test/topology-projection-diff.test.ts`'s two
gap cases were flipped to assert EMPTY (same setup, same real compile, opposite expectation) and KEPT as the regression
pins. Before T10 the same case printed:

```
[topology-diff] generation-typed link: [{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/gamma-topic"}]
[topology-diff] generation-dropped link: [{"direction":"log_not_in_pages","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
```

After T10, in both directions, with the population each side holds:

```
[topology-diff] before the gap: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] generation-typed link: pages.links=2 edge(s), page_links=2 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] generation-dropped link: pages.links=0 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
```

and the case also asserts the ROWS the log gained, so it cannot pass on a log that says nothing: `LinkEstablished
alpha→beta`, `LinkEstablished alpha→gamma` (the second run's index), `LinkWithdrawn alpha→beta`,
`LinkWithdrawn alpha→gamma` (the third run's). So F6 is CLOSED BY RECONCILIATION, not deferred — with the standing
caveat the ruling states: the log is kept true by a net until T11 moves that duty to the stage that owns the verdict.

**Condition 2 — zero facts in steady state, and exactly the missing directions, MEASURED.** In `test/genesis-emission.test.ts`:
an in-sync pass over a 200-page Stack with a 399-row log emits **0 facts**, one statement, and the same corpus after a
drift of one dropped and one added edge emits exactly **2 facts** — `LinkEstablished(gen-p001→gen-p003)` and
`LinkWithdrawn(gen-p000→gen-p001)` — then 0 again. The two REAL gap populations are pinned one case each with exact
counts: a link generation typed into a page with history → exactly ONE `LinkEstablished` at version 1, flagged genesis,
and silence afterwards; a page that vanished from the index → exactly ONE `LinkWithdrawn` at version 2, flagged genesis.
A run that both reconciles and rewrites states three facts with NO stream stated twice (one backfilled establishment, one
declaration of the page that appeared, one observed edge), which is the no-double-state pin.

**Condition 3 — the cost, as a BOUND, beside T9's claim (which this task changes).** Reconciliation adds NO statement of its
own: it asks the SAME fold T9 already needed, so per EMITTING run the bound is **linear in the LOG plus the PAGE SET** —
the fold returns the Stack's wiki log (rows grow with the LOG) and the two set differences scan every index page and its
links (work grows with the PAGE SET). Measured on 200 pages with a 399-row log, warmed once and the second reading
reported: in-sync pass **1 statement, 0 facts, 14.9 ms** | shipped fold **1 statement, 399 rows, 4.5 ms** | rejected
per-page probe **200 statements, 227.8 ms** | rejected set-difference semi-join **1 statement, 0 rows returned, 2.9 ms**.
On a ~3x longer log (1399 rows) the same fold reads **1 statement, 1399 rows, 11.9 ms**. Read next to T9's claim: T9
reported 1 statement / 399 rows / 3.0 ms for the genesis SELECTION; T10 keeps that one statement and adds the in-memory
set work over the page set, so the per-run cost of an emitting run is now log + pages, and nobody should read the earlier
figure as still current. Neither is sublinear, no marker is shipped (a marker cannot be invalidated for a page that
appears later, F4), and the millisecond figures are one run each — statement and fact counts are the deterministic ones.
Honest note: the 14.9 ms includes the two row-count statements the measurement wrapper issues on the harness connection;
the pass itself is the fold (4.5 ms) plus in-memory set operations.

**One correction OUTSIDE the original surfaces, authorized, and what it cost.** `test/resolver-emission.test.ts` failed 2 of
9 after T10 (`expected 5 to be 4`, `expected 6 to be 5`) and reported to the Lead before shipping. The cause is not a
defect: that suite never clears its log between cases and its sink CAPTURES writes instead of storing them, so by case 3
the log holds `alpha→beta` as WITHDRAWN while the fixture source still reports the link, and case 4's index holds only
`alpha` while the log still holds `alpha→beta` as current. Both are exactly the states reconciliation exists to repair.
No design that closes the DROPPED-link direction of F6 can keep case 4 silent (the two are the same shape), and the only
way to keep case 3 silent — narrowing establish to "no stream history" — is the F6-class hole the ruling forbids. The
Lead authorized option A: correct the two cases to the truth, never the truth to the tests. Each now asserts **zero
OBSERVED facts** (the DELTA states nothing, which is the rule the case always had) **plus the exact backfilled row** the
backstop added, and each carries a comment saying "this asserts a BACKSTOP repair, not a delta: the log still holds X
because <reason>", so reordering or isolating the suite breaks visibly. NO production code was changed to satisfy a test.

**Why the port's capability was renamed.** `genesis` described a one-time backfill of pages with no history; the call now
reconciles the whole index against the log on every run, so the name described a rule that no longer binds. The field,
the type (`PageTopologyReconcile`), the implementation and the two call sites are all inside this task's surfaces; the
fact-level `metadata.genesis` flag keeps its name because it names PROVENANCE, which is unchanged.

**RED before GREEN, observed.** Two mutations, each restored byte-exactly (`sha256sum -c` OK):

1. Reconciliation with NO edge work (both differences neutered: no establishments, no withdrawals): `15 failed` across the
   two suites — including the two new gap cases failing on empty results (`expected [] to deeply equal ['LinkEstablished']`,
   `expected [] to deeply equal ['LinkWithdrawn']`), the vanished-page case, the provenance case, and the measurement case
   (`expected [Array(200)] to have a length of 399 but got 200`). The diff suite printed the pre-T10 gap back, in the other
   direction: `pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]`.
2. Withdrawals removed only (establishments kept): `1 failed | 7 passed`, and the printed rows are the measured gap in the
   direction this task exists to close — `log_not_in_pages=2 | rows=[{"direction":"log_not_in_pages","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"},{"direction":"log_not_in_pages","fromPageId":"concepts/alpha-topic","toPageId":"concepts/gamma-topic"}]`.

Restored: `Test Files 2 passed (2) · Tests 20 passed (20)`. Said plainly: the in-sync "zero facts" case passes vacuously
under mutation 1 (it asserts an ABSENCE); the rule it pins is that the SECOND pass of the reconciled Stack adds nothing,
which mutation 1 cannot violate because it adds nothing ever. Its mutation-RED is the older `alreadyStated` mutation
recorded in L12.

**Validation, quoted.** `test/genesis-emission.test.ts` + `test/topology-projection-diff.test.ts`:
`Test Files 2 passed (2) · Tests 20 passed (20)`, with the diff output above. `test/concept-merged-emission.test.ts` +
`test/resolver-emission.test.ts` + `test/compile-write.test.ts`: `Test Files 3 passed (3) · Tests 22 passed (22)`.
`corepack pnpm exec tsc --noEmit`: exit 0. `pnpm run lint`: "ESLint ratchet: 2461 files scanned; 550 baseline violations
in 392 files across 417 rule/file entries; no regression" — reached after the two test files were compacted back under the
399-code-line budget (`genesis-emission.test.ts` 467 → 393, `topology-projection-diff.test.ts` 392) with no suppression,
no ignore comment and no baseline refresh. `bash scripts/fallow-ci.sh`: "Fallow CI: 0 dead-code, 0 complexity, 0
duplication introduced since d5173379 (verdict pass; 2 dead-code … inherited, not counted)" — reached after it reported
`emitReconcile` as a high-complexity function (13 cyclomatic, 18 cognitive, 42 lines, CRAP 49.5), split into
`emitReconcile` / `edgesResolvedBy` / `reconcileFacts` / `pageFacts` with no `.fallowrc` change. NOT run: the whole suite,
and `pnpm run typecheck:tests` (pre-existing red, F2).

**What T11 and T5 must know, and two honest limits.** (1) A run whose index does NOT hold the whole corpus now WITHDRAWS
the edges of the pages it does not hold — that is the vanished-page rule working, and it is correct only because a real
resolution's index is the whole corpus; a partial index passed to the port would close real edges. (2) Reconciliation
does not retire a VANISHED page's NODE: `ConceptDeprecated` still has no producer (F5), so the projection keeps the node
while its edges are closed. That is why the diff compares EDGES, and the node half remains F5's hole, not this task's.
(3) After the flip, T11 must move the establish/withdraw comparison into the resolver's own delta; until then, a link
generation types into a page is stated one run LATE (on the next resolution), which is the price of a net rather than a
source fix and must be stated as such if anyone asks about latency.

The T10 row is `done` from the evidence above and its commit stays `pending close-out`.

### L15 — T11 executed: the SOURCE compares against the LOG, and provenance proves it (S6, S7)

**The defect, stated as it was measured.** The resolver's delta was the before/after of its OWN
rewrite — `page.originalBody ?? page.body` against the body the link gate approved — and the
generation stage has already STORED the run's new body by the time that phase reads the page. So a
link generation typed into a page this run also rewrites sat on BOTH sides of the comparison: the
difference was empty, nothing was stated by the source, and reconciliation reported it a run later,
flagged as a backfill. The mirror held too: a link generation DROPPED from a rewritten page produced
no withdrawal from the source, and the net withdrew it — plus, because the net had to read the
`before` body the resolver also read, it stated a spurious withdrawal and a duplicate establishment
alongside the real one.

**The fix.** Each rewritten page's fact decision is now:

- the edges the LOG currently holds for that page — from the fold the emission scope already loads,
  advanced in place by every append the scope makes, so one log state answers every page — against
- the edges the page's FINAL, gate-approved body resolves to, through the SAME `resolvedTargets`
  (the extractor `pages.links` is filled with, filtered by the resolver's index) the write is made
  from.

`LinkEstablished` for approved-but-not-stated, `LinkWithdrawn` for stated-but-not-approved. The
previous body is no longer an input to the fact decision at all; it remains the baseline for the
WRITE decision in `rewritePage`, which is a different question and did not change.

**What that buys, and the four consequences the module header now states.** A link the generation
stage typed into a page the resolver rewrites is stated in the SAME run, by the delta, from the
gate's verdict — the stage that owns the authority on which links exist. The reconcile backstop and
the per-page emission now use ONE comparison rule (`resolved \ log` and `log \ resolved`) against one
log state, and they differ only in which pages they own: a page this run rewrote arrives at
reconciliation marked `rewritten: true` and its edges are the delta's; every other page, and every
page that vanished, is the backstop's. **If the two ever disagreed about a page they both held, that
would be a bug** — there is one rule, and the header says so. The link gate is still the sole
authority (an emitter in the generation stage would state links the gate may then demote — facts
about edges that never existed), which is exactly why emission lives in the resolver; and nothing is
routed through generation.

**The discriminating evidence is PROVENANCE, and it was RED first.** New cases in
`test/resolver-emission.test.ts` drive a REAL compile (`compileAndReport` with only the model
stubbed), because no direct-drive fixture can put generation before the resolver. Their corpus:
compile 1 establishes `alpha→beta` from a prose mention; compile 2 has GENERATION type
`[[gamma-topic|Gamma Topic]]` into alpha while the prose mention of Beta makes the resolver rewrite
the SAME page. Against the before/after delta the run produced THREE facts, and the two that name
gamma or the log's truth were BACKFILLED:

```
expected [ [ 'LinkEstablished', …(3) ], …(2) ] to deeply equal [ [ 'LinkEstablished', …(3) ] ]
  [ "LinkEstablished", "concepts/alpha-topic", "concepts/gamma-topic", true   ],
  [ "LinkWithdrawn",   "concepts/alpha-topic", "concepts/beta-topic",  true   ],
  [ "LinkEstablished", "concepts/alpha-topic", "concepts/beta-topic",  false  ],
vs
  [ "LinkEstablished", "concepts/alpha-topic", "concepts/gamma-topic", false  ]
```

That array IS the defect: the edge the gate approved was stated by the NET (`true`), the net also
withdrew an edge the page still holds, and the source restated an edge the log already had. After the
fix the same compile adds exactly one row — `LinkEstablished alpha→gamma`, unflagged — and:

- generation DROPPING the gamma link from a page the resolver rewrites adds exactly one row,
  `LinkWithdrawn alpha→gamma`, unflagged;
- a rewrite that keeps its link set in a Stack already in sync adds NOTHING of either provenance
  (`rowsSince(afterDropped)` is `[]`);
- a link GENERATION types into a page NOTHING rewrites is still stated by the backstop and IS flagged
  (`["LinkEstablished", "concepts/beta-topic", "concepts/gamma-topic", true]`), which keeps the
  boundary between the two mechanisms explicit rather than assumed;
- the rendered artefact is untouched: `wiki.pages.links` for the typed run is
  `["gamma-topic","beta-topic"]`, and the sink still receives byte-identical bodies with and without
  a port (the existing case, unchanged).

**T10 stays exactly what it was: the BACKSTOP.** It is no longer the reason the source is complete —
the source completes itself for every page it rewrites — and it keeps the two populations nothing else
can state: pages no run rewrote, and pages that VANISHED from the index. **The "one run late" limit
recorded in L14 now has a narrower domain**: it no longer applies to pages the resolver rewrites (the
run that types the link states it), and it still applies to pages nothing rewrites, which is the
backstop's whole domain and its whole cost.

**What moved in the tests, and what did not.** `test/resolver-emission.test.ts` (allowed surface)
gained the five compile-level assertions above; two of its existing cases were corrected to the NEW
truth, never weakened — `states the LOG's difference rather than the BODY's, on a rewrite that keeps
its link set` (the re-establishment after a withdrawal is now the source's OBSERVATION, not a
backfilled repair; the row set is the same one row) and `emits no edge for a target the resolver's
index does not hold` (the same `LinkWithdrawn alpha→beta` row, now unflagged). `test/genesis-emission.test.ts`
needed NO edit and none was made: its "does not double-state an edge when ONE run both reconciles and
rewrites" case still holds because the final gate demotes beta's added link as `redundant`, so beta is
not in the rewrite set and the backstop legitimately states its typed edge; its
"reconciles a link GENERATION typed into a page that already has history" case is now the FLAGGED
boundary pin, and the file passes 12/12 unchanged. `test/topology-projection-diff.test.ts` passes
8/8 unchanged, including the two F6 regression pins and the direct-drive delta-form cases at
`:500-501`, `:535-537` — which is what keeps the port's declared-delta form honest.

**Two measured facts about the implementation, each pinned by an existing test.** The scope's log
state must ADVANCE with its own appends (the store's read cannot see this transaction's rows):
mutating `stateAppended` away made the projection suite's zero-length case fail with
`expected undefined to be 'LinkWithdrawn'`, then was restored byte-exactly (`sha256sum -c` OK). And
the backstop's skip of rewritten pages is pinned by the discriminating case itself: without it the
net pre-empts the delta and the fact is flagged, which is the RED above.

**The port grew one field and lost none.** `PageTopologyPageFacts.links` (the whole approved set) is
what the resolver now supplies; `established`/`withdrawn` remain for the callers that drive the port
with a DECLARED delta (the projection's direct-drive cases), and the emitter applies ONE rule to
whichever it is handed — a declared delta is applied to the log's current state before the same
comparison, so the two forms cannot disagree about what becomes a fact. `PageTopologyIndexEntry`
gained `rewritten`. No call site moved, no seam was added, `topology-events.ts` was NOT touched
(its published fold contract already carried the edge state T10 added), and no SQL, script, viewer,
foundation, kg or existing-test file changed.

**Validation, quoted.** `test/resolver-emission.test.ts test/genesis-emission.test.ts
test/topology-projection-diff.test.ts test/concept-merged-emission.test.ts test/compile-write.test.ts`:
`Test Files 5 passed (5) · Tests 44 passed (44)` in one run. Every topology-diff population, in both
directions, unchanged and EMPTY:

```
[topology-diff] single compile: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] before the change: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] after ADDING a link: pages.links=2 edge(s), page_links=2 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] after removing a link: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] genesis only: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] before the gap: pages.links=1 edge(s), page_links=1 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] generation-typed link: pages.links=2 edge(s), page_links=2 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
[topology-diff] generation-dropped link: pages.links=0 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=0 | rows=[]
```

`corepack pnpm exec tsc --noEmit`: exit 0. `pnpm run lint`: "ESLint ratchet: 2461 files scanned; 550
baseline violations in 392 files across 417 rule/file entries; no regression" — reached after the new
compile block was compacted under the 399-code-line budget with no suppression and no baseline
refresh. `bash scripts/fallow-ci.sh`: "Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced
since d5173379 (verdict pass; 2 dead-code … inherited, not counted)" — reached after it reported ONE
clone group (this file's `beforeEach`/`afterEach`/`afterAll` block after the env restore was added
there, duplicated with `topology-projection-diff.test.ts`), fixed by moving the env restore into the
compile helper instead of the hook, with no `.fallowrc` change and no ignore comment. The
reconciliation measurement still reports `1 statement(s), 0 fact(s) emitted` on an in-sync pass and
the drift pass still emits exactly its two facts. NOT run: the whole suite, and
`pnpm run typecheck:tests` (pre-existing red, F2).

**No F7 was added, because no residual was found.** Two candidates were checked and neither is one:
a page whose planned write is SKIPPED states nothing and needs to state nothing, because the stored
body — and therefore the topology — did not change; and the vanished-page/node half of the projection
is already F5's hole, not a new one. One observation recorded without a follow-up id, since it is a
test seam rather than a product gap: the port's declared-delta form (`established`/`withdrawn`) now
has no production caller, and it is held in place by the projection's direct-drive cases.

### L16 — T5 executed: the markdown is BYTE-IDENTICAL, on both halves (S2, S7)

New file only: `test/markdown-byte-identity.test.ts`. No production file, no SQL, no script, no
viewer, no foundation, no kg file and no existing test changed — the proof needed no production
change, which is the outcome S2 and S7 require.

**Claim 1 (emission does not change the artefact) is measured between two INDEPENDENTLY built states,
not between one run and another run's output.** Two Stacks are provisioned per case and two fresh
project roots are created, the same three-source corpus is staged into each Stack's source rows, both
Stacks are asserted EMPTY before the compiles, and the two runs differ in exactly one thing:
`resolvePageSeams` is spied and the ONE member `topologyEmission` is dropped from the bundle it
returns (the same shape a file-backed run has, where `seams` is `{}`). The removal is proven on the
LOG, not trusted: the port run stated 6 facts, the stripped run stated NONE.

```
[byte-identity] claim 1 log: with_port=6 fact(s) ["ConceptDeclared","ConceptDeclared","ConceptDeclared","LinkEstablished","LinkEstablished","LinkEstablished"] | without_port=0 fact(s)
[byte-identity] claim 1: links derived from the stored bodies = [["alpha-topic",["beta-topic","gamma-topic"]],["beta-topic",[]],["gamma-topic",["alpha-topic"]]]
[byte-identity] claim 1 (port vs no port): pages=3/3 (expected 3) | left_bytes=1466 | right_bytes=1466 | differing=0
```

The comparison is the WHOLE page payload, per page, serialized to one `Buffer`:
`slug`, `page_directory`, `source_identity`, `title`, `summary`, `tags`, `links`, `aliases`,
`attribution_gaps`, `orphaned`, `archived`, `body`, plus the rendered markdown — which is captured
through the one public route that emits it, `createResolverPageSource().listConcepts()` `content`
(`renderPageMarkdown` is private, and re-rendering it in the test would be a second implementation of
the thing under test). Only the ledger columns `stack_id`/`created_at`/`updated_at` are excluded, and
the file says why: no two compiles can share a wall clock, and nothing on the emit path writes them —
the emit call sits inside the page's transaction BEFORE the write, so an emission that altered the
write would have to move a compared column. `links` is compared as a member of that payload AND
asserted against its own source: `page.links === extractWikilinkSlugs(page.body)`, the exact call
`buildPage` makes, so a body that moved cannot move `links` independently of it. The corpus that
makes the comparison non-vacuous is one where GENERATION wrote prose and no wikilink at all
(`"Alpha Topic cites Beta Topic and Gamma Topic in the same breath."`), so the `[[beta-topic|Beta
Topic]]` and `[[gamma-topic|Gamma Topic]]` in the stored bytes are the resolver's own edits — asserted
before the byte comparison.

**Claim 2 (a stacked compile is stable) uses a corpus the resolver must REWRITE on the first pass.**
Alpha's generated body names BOTH neighbours in prose and carries no wikilink, so the first compile
adds two links; the case pins that (`expectResolverAddedLinks`) before it compares anything, because a
corpus whose first pass added nothing would leave the second pass nothing to reproduce. The second
run is executed in BOTH forms and reported, so a reader can see it was a real run and not a call the
harness skipped:

```
[byte-identity] claim 2, first compile: links derived from the stored bodies = [["alpha-topic",["beta-topic","gamma-topic"]],["beta-topic",[]],["gamma-topic",[]]]
[byte-identity] claim 2 second compile: compiled=0 skipped=3 deleted=0 pages_written=[] errors=[]
[byte-identity] claim 2 (first vs second compile): pages=3/3 (expected 3) | left_bytes=1377 | right_bytes=1377 | differing=0
[byte-identity] claim 2 recompile: compiled=3 skipped=0 pages_written=["alpha-topic","beta-topic","gamma-topic"] errors=[] | log facts 5 -> 5
[byte-identity] claim 2 (first compile vs full recompile): pages=3/3 (expected 3) | left_bytes=1377 | right_bytes=1377 | differing=0
[byte-identity] claim 2, after the recompile: links derived from the stored bodies = [["alpha-topic",["beta-topic","gamma-topic"]],["beta-topic",[]],["gamma-topic",[]]]
```

The ordinary second compile of an unchanged Stack legitimately writes NOTHING: `detectChanges` finds
no change, the pipeline takes its no-change path, and `pages_written=[]` is what it reports — recorded
as the run's own answer rather than asserted to be the only correct outcome. The second form
(`compileRecompiling(root, ["all"])`) is the strongest available: every page is regenerated and the
run reports the three slugs it WROTE, so the prose went through generation and the resolution seam
again and came back byte-identical. That run emitted no new fact (5 → 5) because no EDGE changed,
which is the graph side behaving correctly and is not what this task measures.

**S7 is SATISFIED on the byte axis; the topology axis is T4/T10/T11's diff, already empty in both
directions.** Nothing here adjusts the criterion: no text moved, so there was nothing to smooth over.

**No RED, and why that is not an omission.** T5 is a proof, not a behaviour change: no production
line is written, and the property is either already true or the feature has a regression. Inventing a
failing test by breaking production code would be theatre, so the substitute is the strongest
available evidence — the two byte comparisons above — plus a permanent sanity check of the
COMPARATOR ITSELF, which mutates one character of ONE captured body and shows the comparison fails,
then shows the same pair is equal before the mutation (so the failure is the mutation and not a
comparator that always complains):

```
[byte-identity] comparator check: [{"slug":"alpha-topic","detail":"first difference at byte 361 of 578/578: left=\"a-topic|Gamma Topic]] in the same breath.\\n\",\"markdown\":\"---\\ntitle: \\\"Alpha Top\" right=\"a-topic|Gamma Topic]] in the same breathZ\\n\",\"markdown\":\"---\\ntitle: \\\"Alpha Top\""}]
```

**Validation, quoted.** `corepack pnpm exec vitest run test/markdown-byte-identity.test.ts`:
`Test Files 1 passed (1) · Tests 3 passed (3)`. `corepack pnpm exec tsc --noEmit`: exit 0.
`corepack pnpm run lint`: "ESLint ratchet: 2462 files scanned; 550 baseline violations in 392 files
across 417 rule/file entries; no regression" — reached with no suppression and no baseline refresh,
after the file was compacted under the 399-code-line budget and the `describe` wrapper was removed so
no arrow function exceeded 39 code lines. `bash scripts/fallow-ci.sh`: "Fallow CI: 0 dead-code, 0
complexity, 0 duplication introduced since d5173379 (verdict pass; 2 dead-code, 0 complexity, 0
duplication inherited, not counted)" — the FIRST run reported ONE clone group (44 lines, 2 instances:
this file's `conceptOf`/`writingAbout`/`stubProvider` block, identical to
`test/topology-projection-diff.test.ts`), fixed by folding those three helpers into one `stubModel`
that answers through the shared `extractionAnswer` fixture builder, with no `.fallowrc` change, no
ignore comment and no edit to the existing suite. NOT run, per the handoff: the whole suite and
`pnpm run typecheck:tests` (pre-existing red, F2). One deviation REPORTED rather than hidden: to be
sure the new file adds no diagnostic to that already-red gate, `tsc --noEmit -p tsconfig.test.json`
was run once and only its diagnostics for this file were read — there are none among the 236
pre-existing `error TS` lines, and `lint`/`fallow` were run after it as the gate of record.

**Population caveat, recorded as a risk rather than a follow-up.** Claim 1 compares a three-page
resolve-only corpus (no merge, so no orphaned alias, so `orphaned`/`archived` are `false` on both
sides). The merge/orphaning path that T8 emits `ConceptMerged` from is covered by T4's and T8's own
tests, not by this byte comparison; nothing observed suggests a difference, and widening this corpus
was out of T5's scope.

### L17 — T12 executed: the NODE projection, the vanished-node finding CONFIRMED, and `ConceptDeprecated` gains a producer (S1, S3, S4, S7, D5)

**What now exists.** `packages/wiki/src/dimensions/wiki/migration_wiki_page_nodes.sql` (new), mirrored at
the END of `wiki/schema.sql`, APPENDED at the END of `SCHEMA_FILES` and of `REQUIRED_TENANT_TABLES` in
`scripts/apply-schemas.sh` — nothing above either entry was reordered, re-sorted or reformatted, so a
concurrent append still merges cleanly (D5). Shape: `(stack_id uuid not null references
public.stacks(id) on delete cascade, page_id text not null, declared_at timestamptz not null,
retired_at timestamptz null, primary key (stack_id, page_id))` plus `page_nodes_vigencia_check`
(`retired_at is null or retired_at > declared_at`). That constraint is the one addition to the shape
this row's task gave, and it is the reason the zero-length skip is a RULE instead of a preference: the
sibling `page_links` skip is enforced by `page_links_vigencia_check`, so the node skip would otherwise
be a convention one edit away from silently storing a node that existed for no time. RLS is `enable`
AND `force`, one `tenant_isolation` policy with BOTH `using` and `with check` on
`stack_id = nullif(current_setting('app.stack_id', true), '')::uuid`, and its own
`grant select, insert, update, delete … to llmwiki_app` — the shape copied from
`migration_wiki_page_links.sql`, the sibling it must match.

**Where the projection moved.** `topology-projection.ts` only. The fold gained a node map beside the
edge map (one replay, two outputs): `WikiPageNodeRow`, `WikiTopologyProjection.nodeRows`, a
`declareNode`/`retireNode`/`closeNode` trio mirroring the edge trio, and a `ConceptDeprecated` arm that
retires a node the same way `ConceptMerged` does. `nodes` keeps its published meaning (current nodes,
sorted) and is now DERIVED from `nodeRows`, so the in-memory shape and the persistent shape cannot
disagree. `rebuildWikiPageLinks` writes BOTH tables in the caller's transaction, delete-then-insert,
chunked with driver parameters; the name is kept on purpose — one projection has one rebuild entry
point, and a second function named for symmetry would let a caller rebuild half of it. No other module
changed for the projection, and nothing in the compile calls it.

**The finding: CONFIRMED.** Before any producer existed, `test/topology-node-diff.test.ts`'s vanished-page
case passed the population, retired a page through the production writer `deleteStoredPage`, reconciled
the narrower index, and printed:

```
[node-diff] after the removal, before the depletion reaches the projection: index=2 node(s), page_nodes=3 current node(s) | log_not_in_index=1 | index_not_in_log=0 | rows=[{"direction":"log_not_in_index","pageId":"concepts/gamma-topic"}]
```

and the fact assertion failed with `expected [] to deeply equal [ [ 'ConceptDeprecated', true, …(1) ] ]`.
So a vanished page's node is never retired by the log today, exactly as predicted: its edges close (T10)
and its node stays current, which an edge-only criterion cannot see.

**The fix, and exactly what moved in `topology-emission.ts`.** Reconciliation gained `vanishedNodesOf`
plus `stillCurrentSlugOf` and the `EmissionScope.stackId` field, and `reconcileFacts` takes the resulting
facts as a fourth parameter, pushing them into the BACKFILLED population before the edge withdrawals.
The sweep is `log \ index` on NODE streams: candidates are the fold's cursor keys minus the node keys the
index justifies minus `folded.edges`' keys (which is the fold's own answer to "this stream is an edge"),
so nothing decodes a key and no second fold is made. Each candidate is then asked its NEWEST fact with
ONE `readStream(stackId, "node", key)`: only `ConceptDeclared`/`SourceAttached` leave a node CURRENT, so a
`ConceptMerged`-ended alias is skipped (absent from the index by design, D3, and a deprecation would be a
second, WRONG fact — case 4 pins it), and a node already retired is not restated (steady state is
silent, pinned by `expectSettled`). The slug comes from the event payload through `slugFromPageId`, the
inverse of the `wikiPageId` call the emitter wrote it with, never a second identity decision. Cost: the
fold is unchanged; the sweep adds one stream read per candidate — none in a Stack that never lost a
node, one per merged-away alias or vanished page afterwards. The fact rides the same append as every
other backfilled reconcile fact and carries `genesis: true`.

After the fix the same case prints both directions empty with the population intact:

```
[node-diff] before the removal: index=3 node(s), page_nodes=3 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]
[node-diff] after the removal: index=2 node(s), page_nodes=2 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]
```

**The derivation, shown.** The two sides are equal by construction and the construction is two rules:
`index \ log` is closed by reconciliation's declaration of every index page with no node history (case 1
and the real-compile case of the sibling suite), and `log \ index` is closed by the retirement sweep
(case 3). Both cases assert POPULATIONS as well as emptiness, so no case can pass over a projection with
zero rows on both sides. The test that would FAIL if the retirement rule stopped holding is case 3: delete
`vanishedNodesOf`'s call and it reports `log_not_in_index=1`; the test that would fail if the declaration
rule stopped holding is case 1, which would report `index_not_in_log=3`.

**RED, quoted.** 1) Before any production change: `test/topology-node-diff.test.ts` reported `4 failed (4)`
with `PostgresError: relation "wiki.page_nodes" does not exist` (`42P01`) — the projection did not exist.
2) After the DDL and the projection but BEFORE the producer: `1 failed | 3 passed (4)`, the failure quoted
above. 3) With the producer: `4 passed (4)`. The zero-length case 2 is RED-proven in the DB sense too: the
degenerate row is attempted through `insert … select` and asserted on SQLSTATE `23514`, not on a message.

**S4's record changes, and is stated where a stale count would otherwise be read.** FIVE of the six
declared types are now produced — `ConceptDeclared`, `ConceptMerged`, `ConceptDeprecated`,
`LinkEstablished`, `LinkWithdrawn` — and `SourceAttached` is the ONLY declared-not-produced type. That
supersedes L10's "this feature PRODUCES four" and the "DECLARED-not-PRODUCED" paragraphs in
`topology-emission.ts` and `topology-projection.ts`, both of which were edited to say so. T8's row was NOT
edited, as directed; a reader must never infer coverage from the type union, and must never read the old
count either.

**What the independent verifier should probe (this row is `Risk: item 2`, a new tenant table).**
(a) `psql`-level: `pg_class.relrowsecurity` and `relforcerowsecurity` true on `wiki.page_nodes`;
`pg_policies` holds exactly ONE row, `cmd = ALL`, with `qual` and `with_check` both non-null and EQUAL;
`llmwiki_app` has SELECT/INSERT/UPDATE/DELETE and a session with no `app.stack_id` bound can neither read
nor write it. (b) Registration: the file is the LAST entry of `SCHEMA_FILES` and `wiki.page_nodes` the
LAST of `REQUIRED_TENANT_TABLES`, with no reorder — `bash scripts/apply-schemas.sh --check` reports "ok:
every tenant table enforces row-level security"; the parity suite is what catches a table only one build
path has (9/9 here, including the catalogue comparison of the policy and both RLS flags). (c) The
zero-length rule: force the degenerate row and confirm `23514`, not `42501`. (d) The retirement sweep's
one risk: a candidate whose node stream is unreadable is SKIPPED silently (`stillCurrentSlugOf` returns
`undefined`), so probe that a `readStream` failure is the store's error and not a swallowed one.

**The two changed assertions, recorded as a CHANGE.** Two existing assertions — `test/genesis-emission.test.ts`'
"withdraws the edges AND retires the node of a page that VANISHED from the index, in TWO facts" and `test/resolver-emission.test.ts`'
"emits no edge for a target the resolver's index does not hold" — were **CHANGED because a vanished page now produces
two facts instead of one**: its edge closes (`LinkWithdrawn`, T10's fact) and its node is retired (`ConceptDeprecated`,
this task's fact). Each case now asserts each claim as its OWN claim: the edge assertion is filtered to
`streamKind = 'edge'` and keeps its `streamVersion`/`genesis` pin, and the node assertion is separate, carrying
`genesis: true` and the identity the store key derives. Merging them into one array assertion would erase which claim is
which, which is how the next reader loses the distinction.

**Why that is a CORRECTION and not a LEGALISATION.** The counter-case is what decides it: case 4 of
`test/topology-node-diff.test.ts` proves that a MERGED-away alias must NOT produce a deprecation — it is absent from the
index by design (D3 orphans it), and retiring it as "deprecated" would invent the wrong fact. Without that test, the
retirement sweep would be indistinguishable from a bug that deprecates every alias, and the two changed assertions
would read as tests bent to fit new behaviour. With it, the sweep has a stated domain: a node whose newest fact still
holds it CURRENT and whose page the index no longer holds. The resolver-emission case also names the fixture choice that
makes its second fact appear: it hands reconciliation an index of ONE page, a narrowing that is the fixture's, not
production's — a compile passes the whole corpus — and the case says so at the assertion.

**The inferred deprecation's instant is an obligation, and the code already meets it.** A reconciliation-inferred
deprecation is a fact about an ABSENCE nobody observed at the time, so its `occurred_at` is WHEN RECONCILIATION OBSERVES
THE ABSENCE: `appendFacts` fixes the emission scope's instant on the first fact it appends and every fact of that run
carries it, so the deprecation is stamped with the run's own instant — never a fabricated past timestamp, never copied
from the vanished page's other facts, never a per-fact `now()`. No production change was needed for this, and none was
made. Case 3 asserts both halves of the agreement: the event's `occurred_at` is strictly AFTER the node's declaring
`occurred_at`, and the row's `retired_at` (as the table stores it) EQUALS the event's instant — the row and the log are
one fact stated twice, so a disagreement would be two stories about when the node stopped being current. `genesis: true`
stays on the fact because the flag is what makes an INFERRED fact distinguishable from an OBSERVED one forever.

That flag is also the honest limit of the mechanism, and it is recorded as **ONE** follow-up, not two: **F7** is the
flip's source obligation (the T6 verifier's advisory A, the same obligation T11 served for edges) AND the consequence of
this inference, because they are one requirement. A projector that needs the `genesis` flag to reconstruct the truth is a
projector that cannot reconstruct truth from the log alone; after the flip reconciliation infers nothing, so a page's
disappearance must be stated by the stage that removes it, as an OBSERVED fact, at the instant it happens. Until then the
inferred deprecation is a BACKSTOP — flagged, and therefore auditable — and no reader may treat the log as
self-sufficient for node retirement.

**`APPEND_ONLY_RELATIONS` did not grow, and that was measured rather than read.** `test/dimensions/kg-rls-tenant-catalog.test.ts`
holds every `stack_id` relation to INSERT + UPDATE coverage unless it is declared append-only, and the declaration is the
hand-written `const APPEND_ONLY_RELATIONS: readonly string[] = ["public.graph_events"];` (line 105) — untouched by this
task, and `git diff` on that file is empty. `wiki.page_nodes` is a MUTABLE projection (a re-declaration rewrites a row, a
retirement updates it), so it must satisfy the normal rule, and it was proved to be judged by it: the policy was mutated
to `for select` in BOTH copies (backups taken to a `mktemp -d`, `sha256sum` recorded), and the catalogue suite answered

```
× covers both INSERT and UPDATE on every mutable derived relation
  → wiki.page_nodes: no policy covers INSERT and UPDATE, so that write is ungoverned; its policy commands are [SELECT],
    and it needs either one ALL policy or one INSERT plus one UPDATE policy: expected [ 'INSERT', 'UPDATE' ] to have a
    length of +0 but got 2
```

i.e. the table is in the MUTABLE population by derivation, not exempted into the append-only one. Both files were then
restored from the backups and verified (`sha256sum -c`: both `OK`), and the suite is 6/6 again (9/9 with db-parity).

**F5 is narrowed to ONE type.** It used to name a pair — `ConceptDeprecated` and `SourceAttached` — as
declared-not-produced. `ConceptDeprecated` now HAS a producer (this task's reconciliation sweep), so F5 is
`SourceAttached` ALONE, and its reason is unchanged and unchanged in kind: source attribution is PROVENANCE, not
topology, and S7's criterion compares nodes and edges. L10's paragraph and L15's lines that still say "`ConceptDeprecated`
still has no producer (F5)" are superseded by this entry; they are left in place because the Log is append-only history,
and this entry is what a reader must take as current.

**Verifier follow-up on this unit: one probe test, two citation fixes, two recorded residuals, one new follow-up.**

*A1 — a RETIRED node never returns, and it is now PINNED rather than left to be rediscovered.* `pageFacts`
suppresses `ConceptDeclared` once the node stream has HISTORY (`alreadyStated`), so a page that vanished, was
deprecated, and came BACK is never re-declared: it stays retired forever while its EDGES self-repair, because the
edge comparison runs against the index every run and the declaration does not. Measured by the verifier and
re-measured here as the fifth case of `test/topology-node-diff.test.ts` ("PINS a known limitation: a RETIRED node
never comes back, so a returning page strands the diff"), which writes the corpus, reconciles, removes one page
through the production removal writer, reconciles, WRITES THE PAGE AGAIN, reconciles, and prints

```
[node-diff] after the RETURN of a retired page: index=3 node(s), page_nodes=2 current node(s) | log_not_in_index=0 | index_not_in_log=1 | rows=[{"direction":"index_not_in_log","pageId":"concepts/gamma-topic"}]
```

with the node facts ending `["ConceptDeclared","ConceptDeclared","ConceptDeclared","ConceptDeprecated"]` and no
second declaration for the returned page. The case pins the CURRENT truth, not the wanted one, and says so in its
own comment: flipping `nodes` to three and `rows` to `[]` is exactly what "the node was re-declared" would have to
make true. **It is PRE-EXISTING, not a T12 regression**, and reachable at baseline through the MERGE route too: a
merge-retired alias that returns is stranded identically, because the same gate suppresses its re-declaration. It
is recorded as follow-up **F9** — the next id AFTER F7, and F8 is left to the pre-existing `typecheck:tests` red
the Manager names beside F2 — with its mechanism (`alreadyStated` gates the declaration on stream history, so a
returning node is indistinguishable from a steady one), its reachability, and what closing it requires: a
declaration rule that can re-declare a node whose NEWEST fact is a retirement, which is also what the FLIP needs,
so F9 belongs beside F7. This probe case is F9's red line.

*A5 — synthetic-only residual, recorded and NOT acted on.* A page ORPHANED in the rows with no stated merge (no
`ConceptMerged` in its node stream, and a node stream that still holds it CURRENT) is swept as `ConceptDeprecated`
by `vanishedNodesOf`. The verifier could not construct a user-reachable path to that state, and the reason is
structural: an alias orphaned by a compile predating emission has no node stream at all, so the sweep never sees
it as a candidate. The sweep is NOT changed for it; the residual is named so a future reader does not read the
silence as a proof.

*A2 — the historical Log paragraphs stay VERBATIM, deliberately.* Several append-only Log paragraphs still say
"this feature PRODUCES four" or describe F5 as a pair (`ConceptDeprecated` and `SourceAttached`). They are NOT
edited, and L17 does not insert "superseded by" text into them. The Log states what was true when it was written;
editing it would make it describe a past that did not happen, which is a worse defect than a stale count a reader
can date. This entry and T12's row are where the current count lives — five of six, `SourceAttached` alone — and
they are the ones a reader must take as current.

Two citation corrections the verifier found, both in files this task already owns: `test/resolver-emission.test.ts`
cited "the `not.toContain` below" in a case that has none (the file's only `not.toContain` is elsewhere), and
`test/genesis-emission.test.ts`'s title said "in ONE fact" for a case that now asserts two. The title now reads
"withdraws the edges AND retires the node of a page that VANISHED from the index, in TWO facts", and the comment
names the two assertions that are actually there.

**Final validation of this row, all observed.** `test/topology-node-diff.test.ts` 5/5; `test/genesis-emission.test.ts`
12/12; `test/resolver-emission.test.ts` 11/11; `test/topology-projection-diff.test.ts` 8/8;
`test/dimensions/db-parity-migration.test.ts` 9/9; `test/dimensions/kg-rls-tenant-catalog.test.ts` 6/6;
`corepack pnpm exec tsc --noEmit` exit 0; `pnpm run lint` "ESLint ratchet: 2463 files scanned; 550 baseline violations in
392 files across 417 rule/file entries; no regression"; `bash scripts/fallow-ci.sh` "0 dead-code, 0 complexity, 0
duplication introduced since d5173379 … (verdict pass; 2 dead-code, 0 complexity, 0 duplication inherited, not counted)".
NOT run: the whole suite and `pnpm run typecheck:tests` (pre-existing red, F2).

### L18 — T13 executed: advisory B is FIXED at the fold, and the fix is conditional because the projector's is (S7, D1)

**The defect, confirmed in the code and then observed.** `ConceptMerged` ends the alias page's identity, and the
PROJECTOR acts on it: `retireNode` (`topology-projection.ts`) closes every interval incident to the alias, so
`wiki.page_links` stops holding those edges as current the instant the fact is in the log. The fold the EMITTER works
from (`loadWikiStreamVersions`, `topology-events.ts`) read the same log and tracked only the two link events, so its
`edges` map still reported those edges as held. The next reconciliation then "repaired" a difference that did not
exist and appended one `LinkWithdrawn` per incident edge the merge had already closed. The project's reading was
correct, and it was MEASURED rather than reasoned: the case below failed, before any production change, with

```
AssertionError: a reconcile over a log the merge already accounts for must append nothing: expected { ConceptDeclared: 3, …(3) } to deeply equal { ConceptDeclared: 3, …(2) }
  +   "LinkWithdrawn": 2,
```

while the very same case printed the topology diff as EMPTY in both directions with both populations non-zero —
`[reconcile-vs-projection] after the merge: index=1 edge(s), page_links=1 current edge(s) | log_not_in_index=0 |
index_not_in_log=0 | rows=[]`. That pair of lines is the whole failure class: the projection was right before the
redundant fact and right after it, the diff was empty both times, and the only thing that moved was what the LOG
claims to have observed.

**The fix, and the one thing the task's sketch did not say.** The fold now carries NODE state beside the edge state, in
the SAME single pass and from the SAME single read: `ConceptDeclared` makes a node current, `ConceptMerged` and
`ConceptDeprecated` end it, and a retirement closes every edge the fold currently holds that is incident to that page.
`topology-events.ts` is the only production file changed; `topology-emission.ts` needed NOTHING (its `held` index is
derived from the fold's edge state, so it inherited the correction), the published `WikiLogFold` gained no field, and
no caller, fixture or other test changed shape. The projector is untouched, as the constraint requires; its behaviour
was the reference the fold was made to match.

**Why the close is CONDITIONAL, which is the whole reason this is not a one-line hack.** `retireNode` retires a node
only if the node currently has an interval to end — an undeclared page, or one already retired, closes nothing and
leaves its edges current. A fold that closed on EVERY merge would disagree in the other direction: it would report an
edge gone while the projection still holds it, and the next reconciliation would never withdraw it, because the fold
it compares against had stopped holding it first. So the state is MIRRORED, not re-decided: a set of currently
declared page ids, one membership test per node fact, one slug comparison per held edge when a retirement really ends
an identity. The invariant it buys is stated in the module header and TESTED in both directions: the fold's valid edges
are exactly the projector's `valid_to is null` rows.

**The test file, 3 cases, real database, real port, real projector.** `test/topology-reconcile-vs-projection.test.ts`
drives `createPageTopologyEmitter` inside the production batch scope (application role, tenant bound in the same
transaction) and folds through `rebuildWikiPageLinks` and `projectWikiTopology`:

1. **The advisory-B case.** The corpus is the alias, the page it links to and is linked from, and the page it merges
   into, so one edge survives the merge and two are incident to it. The POPULATION is asserted FIRST, because an
   absence over an empty log proves nothing: the log holds three `LinkEstablished`, one `ConceptMerged` and NOT one
   withdrawal, and the projection holds the two incident intervals CLOSED in either direction with their rows intact
   while the untouched edge stays current. Then the diff in both directions is printed with both populations, then the
   NEXT reconcile over the same index is asserted to append ZERO rows of ANY type and no `LinkWithdrawn` at all.
2. **Rebuild byte-identity.** Two rebuilds of one log, compared by a row FINGERPRINT — every column, instants as
   `to_char(… 'US')` text — and asserted to be 3 rows, so a projection that wrote nothing could not equal a second
   projection that wrote nothing. The in-memory fold is asserted equal to the second rebuild too.
3. **The divergence guard.** An edge into an alias the log never DECLARED, then the merge: the projector closes
   nothing, so the fold must close nothing, and case 3 asserts the fold's valid edges equal the projection's current
   rows for that log. This is the case that fails if the close is ever made unconditional.

**RED, observed, quoted, with every mutation restored byte-exactly (`sha256sum -c` OK).**

1. **The defect itself**, before any production change: `Tests 1 failed | 2 passed (3)` with the two redundant
   `LinkWithdrawn` rows quoted above. The two other cases passed, correctly — the byte-identity case is about the
   rebuild (unaffected) and the divergence case is satisfied by a fold that closes nothing at all.
2. **The fix's own mutation**: `foldNodeState(currentNodes, edges, event)` replaced by `void foldNodeState; void
   currentNodes;` — the whole retirement rule removed and nothing else touched — reproduced EXACTLY the original
   failure, `"LinkWithdrawn": 2`. So the fix is what makes the case pass, not the fixture and not the ordering.
3. **The conditional guard's mutation**: `if (!currentNodes.delete(pageId)) return;` replaced by
   `currentNodes.delete(pageId);`, i.e. the unconditional close the task's sketch described. Case 1 still passed and
   case 3 failed with `AssertionError: the emitter's fold and the projector must agree edge for edge: expected
   [ [ 'concepts/vector-db', …(1) ] ] to deeply equal []` — the fold claiming an edge the projection still holds.

After the restore, `sha256sum -c` reports `OK` and the file is `3 passed (3)` again.

**S7's reading is unchanged and nothing here narrows it.** This task removes a fact from the log; it does not touch the
criterion, the diff, the reconcile rule, or the projection. No suppression list, no "skip these" clause and no
narrowing of the establish or withdraw comparison was added anywhere: the fold now knows one more true thing about the
log, and reconciliation consequently has one less false difference to repair.

**Validation, all observed in this session.** `test/topology-reconcile-vs-projection.test.ts` + `test/genesis-emission.test.ts`
+ `test/topology-node-diff.test.ts` + `test/topology-projection-diff.test.ts` + `test/concept-merged-emission.test.ts`:
`Test Files 5 passed (5) · Tests 35 passed (35)` in one run, with the diff output quoted above. TWO ADDITIONS beyond the
authorized list, run because the fold is shared code and each of them reads it: `test/resolver-emission.test.ts`
(11/11, including its two T11 compile cases) and the module's own `topology-events.test.ts` (10/10) — `Test Files 2
passed (2) · Tests 21 passed (21)`. `corepack pnpm exec tsc --noEmit`: exit 0. `pnpm run lint`: "ESLint ratchet: 2464
files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression". `bash
scripts/fallow-ci.sh`: "Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d5173379 (verdict pass; 2
dead-code, 0 complexity, 0 duplication inherited, not counted)" — both on their FIRST run, with no suppression, no
ignore comment and no `.fallowrc` edit. NOT run, as directed: the whole suite and `pnpm run typecheck:tests`.

**STALE-ID CORRECTION, recorded here and NOT written into L17.** L17 ends with "F8 is left to the pre-existing
`typecheck:tests` red the Manager names beside F2". That is wrong twice over and the id must not be read that way:
the pre-existing typecheck red is **F2**, named in L3 and unchanged since, and **F8 is a stale GATE reference**, not a
follow-up id for that debt. What F8 points at is the 4-worker cap and the counts it was derived from: AGENTS.md records
1267 files / 8849 tests measured at `8a445adb`, the measured baseline at `a75a7ae0` is 1311 files / 9164 tests, and
this branch measures 1319 files / 9234 tests — so the cap's arithmetic rests on a baseline two moves old and needs
RE-MEASURING rather than assuming, which is the same class of defect this feature keeps finding: a number that was
true when it was written being read as if it were true now. L17 is append-only history and is left verbatim; this entry
is what a reader must take as current on both points.

### L19 — feature close-out: the gate is NOT GREEN on this host, F8/F9/F7 are recorded, and T14 stays BLOCKED

This entry closes the feature document. It records the measurement of the gate of record, the current
state of F7, F8 and F9, the current S4 count and the two corrected assertions, and the one task that
could not be executed. It rewrites no earlier entry and softens none of them: where an earlier
paragraph is superseded, this entry says so and leaves the paragraph verbatim.

#### (a) The gate measurement, and where its failure actually lives

The gate of record was run FOUR times across two trees, alternating between them, in this order:

| Run | Tree | Exit | Files | Tests | Failed | `onTaskUpdate` verbatim |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | branch | 1 | 1319 (1 failed) | 9234 (1 failed) | 1, identity NOT captured | yes |
| B1 | a75a7ae0 | 1 | 1311: 1307 passed, 4 skipped | 9164: 9159 passed, 5 skipped | 0 | yes |
| R2 | branch | 1 | 1319: 1315 passed, 4 skipped | 9234: 9229 passed, 5 skipped | 0 | yes |
| B2 | a75a7ae0 | 1 | 1311: 1 failed, 1306 passed, 4 skipped | 9164: 1 failed, 9158 passed, 5 skipped | 1 | no |

The command was `turbo run test --filter=//` — never a bare `pnpm test`, because the gate of record
is the turbo task and a bare run is a different measurement wearing the same name. It was run after
`pnpm run test:affected` declined with exit 78, because the branch changes
`scripts/apply-schemas.sh`. The baseline tree was a real second checkout —
`git worktree add /tmp/base-gate a75a7ae0` — installed with the store-cached
`corepack pnpm install --frozen-lockfile` (2.4 s), and the worktree was removed afterwards; the
baseline was never the main checkout and never a stash.

**Every non-zero exit is either identified or stated as UNIDENTIFIED.** B2's single failure was
`test/lint-honours-request-env.test.ts` → `lint honours the env it is handed > reads nothing when the
handed Stack has no corpus, even though the ambient one does` → `Test timed out in 30000ms.`
(32826 ms) — a timeout, in a lint suite this feature does not touch, on a run where B1 passes every
test on the same host. **R1's failing test identity was NEVER CAPTURED, and that is stated
plainly rather than reconstructed**: the run reported one failed file and one failed test and the
name was not kept, so no reader may treat R1's failure as identified, matched to B2's, or explained.
The shapes that appeared are the ones that were observed: starvation symptoms in **2 of 2 baseline
runs and 2 of 2 branch runs**, in TWO shapes — a worker RPC timeout, and the 30-second test timeout
above — with **zero assertion failures in any captured run**. Four runs, four non-zero exits, and
zero assertion failures among the runs that were captured; R1 is the one failure that was NOT
captured and is therefore classified nowhere, not even as a non-assertion.

**The conclusion, stated so it cannot be read the other way: the gate is NOT GREEN on this host for
the base commit itself.** A tree nobody changed in this feature, checked out at `a75a7ae0`, fails it.
So the gate is recorded as NOT GREEN for ENVIRONMENTAL reasons, naming B1 and B2 as the runs that
show it, and it is NEVER recorded as passing — not "green after retry", not "green modulo a flaky
test", not "green on the second attempt". What this feature's own units prove is what each row's
`Validation` quotes, on the focused suites, and nothing wider is claimed.

#### (b) F8 — the stale reference, and why "compare against the recorded gate" was impossible

`AGENTS.md` records the gate of record at `8a445adb` as **1267 files / 8849 tests**. Measured, the
baseline at `a75a7ae0` is **1311 files / 9164 tests** and this branch is **1319 / 9234**. A comparison
against the recorded figure was therefore never going to be comparable — the recorded number
describes a tree two moves old, and this feature would have "grown" the suite before writing a line.
The growth is also large enough that **the 4-worker memory cap needs re-measurement rather than
assumption**: on this host, at this suite size, that cap produces a RED gate on a tree nobody
changed, which makes "green full gate" unobtainable for every branch until the cap is re-measured
against this suite. That is F8, and it is a gate-provenance defect, not this feature's debt — the
pre-existing `typecheck:tests` red is **F2** (L3) and the two must not be read as one thing (L18
records the same correction).

**`AGENTS.md` was NOT edited, and it must not be edited from this branch.** The main checkout carries
another party's uncommitted edits in that file, so a correction written here would either collide
with theirs or, worse, invite a rebase that drops them. The correction belongs to whoever commits
those edits.

#### (c) F9 — advisory A1: a node the log RETIRED never comes back

The declaration of a node is gated on stream HISTORY (`alreadyStated`, `pageFacts`), so a page that
vanished, was deprecated, and then RETURNED is never re-declared: it stays retired forever while its
EDGE half self-repairs, because the edge comparison runs against the index every run and the
declaration deliberately does not. Measured, in `test/topology-node-diff.test.ts`'s fifth case, as
`index_not_in_log=1` after the page returns. This is **PRE-EXISTING and not a T12 regression**, and
it is reachable at BASELINE through the MERGE route: a merge-retired alias that returns is stranded
identically, by the same gate. It is therefore a known limitation with a named red line, exactly as
the verifier's advisory A said.

**Its red line is the fifth case of `test/topology-node-diff.test.ts`**, which asserts the CURRENT
truth — `index_not_in_log=1`, and no second declaration for the returned page — and would assert `[]`
the day the limitation is fixed. The case is the pin, not the fix, and flipping it is what closing F9
looks like. **Closing it needs a declaration rule that can re-declare a node whose NEWEST fact is a
retirement** — which is also exactly what a FLIP needs, because after the flip a returning page's
appearance must be stated as an observed fact rather than inferred from a re-read of the tables. F9
therefore belongs beside **F7**, and the two are one body of work, not two.

#### (d) F7 — ONE follow-up, carrying advisory A on the same terms

**S7 is met INDEPENDENTLY only for the rewritten population.** For every other page it is met **BY
CONSTRUCTION**, and a reader must not confuse the two: the log side of the diff is backfilled from
the same bodies `wiki.pages.links` is derived from, so that population cannot fail for an emitter
omission — the two sides are the same input read twice. An empty diff over it proves the pipeline is
consistent, not that the emitter is complete.

**What makes the criterion independent for the whole page set is the SOURCE fix, not the diff.**
After the flip, reconciliation must infer nothing: a page's disappearance has to be stated by the
stage that REMOVES the page, as an observed fact, at the instant it happens. That is F7, and it is
**the same follow-up advisory A named, not a second one**: **the genesis-flag obligation is the same
obligation** — a projector that needs `metadata.genesis` to reconstruct the truth is a projector that
cannot reconstruct truth from the log alone, so removing the inference and removing the need for the
flag are one requirement, not two.

#### (e) The S4 record, as it now stands

`ConceptDeprecated` gained a producer in T12 (L17), so **FIVE of the six declared types are
produced**: `ConceptDeclared`, `ConceptMerged`, `ConceptDeprecated`, `LinkEstablished`,
`LinkWithdrawn`. **`SourceAttached` is the ONLY declared-not-produced type**, and F5 is narrowed to
it alone, with its reason unchanged in kind: source attribution is PROVENANCE, not topology, and S7's
criterion compares nodes and edges.

**The historical paragraphs in L10 and L14 that say "four produced", and that treat F5 as a PAIR,
are deliberately left VERBATIM, and no "superseded by" text was inserted into them.** A Log states
what was true when it was written; editing it would make it describe a past that did not happen,
which is a worse defect than a stale count a reader can date. This entry is where the current count
lives, together with T12's row and L17.

#### (f) The two changed assertions, recorded as a CORRECTION and not a legalisation

Two EXISTING assertions were CHANGED — one in `test/genesis-emission.test.ts`, one in
`test/resolver-emission.test.ts` — because a vanished page now produces **TWO** facts instead of one:
its edge closes AND its node is retired. Each case now asserts each claim as its **own** claim (the
edge fact filtered by `streamKind = 'edge'` with its version and provenance pin; the
`ConceptDeprecated` separately, carrying `genesis: true` and the identity the store key derives), so
no merged array can erase which claim is which.

**What makes it a CORRECTION rather than a legalisation of new behaviour is the COUNTER-CASE**: case 4
of `test/topology-node-diff.test.ts` proves that a MERGED-away alias must NOT produce a deprecation.
Without that case the retirement sweep would be indistinguishable from a bug that deprecates every
alias, and the two changed assertions would read as tests bent to fit the code. With it, the sweep has
a stated domain and the change is the truth being corrected, never the truth being fitted.

#### (g) The reconcile backstop's provenance rule, and its permanent limit

The backfilled `ConceptDeprecated` carries `metadata.genesis: true`, and its `occurred_at` is **the
emission scope's own instant — the moment reconciliation OBSERVES the absence**, never a fabricated
or back-dated value and never a per-fact clock read; it EQUALS the row's `retired_at`, because the row
and the log are one fact stated twice and a disagreement would be two stories about when a node
stopped being current.

That flag is also why the mechanism has a ceiling: **T10 is a REPAIR NET, NEVER THE MECHANISM OF
RECORD** (L14's ruling, unchanged here), and **the per-Stack "genesis done" marker was REJECTED
PERMANENTLY** — it cannot see a page that appears later, which is the ordinary case, so it would go
silent exactly when it is needed. No marker is shipped and none is planned.

#### (h) T14 — BLOCKED, and the three numbers it still owes

T14's row is set to **blocked**. The measuring agent's identity is **unresolved after a host reboot**,
so the measurement has no result: **no cost number, no timing and no fact count was produced**, and
nothing in this document may imply otherwise, including the earlier figures recorded in L14 and L17,
which are a different reading taken for a different task and are NOT T14's three numbers.

The three numbers still owed are:

1. the facts emitted on an IN-SYNC run — which must be **0**;
2. the facts emitted on **EACH** gap population, SEPARATELY;
3. the **added wall time** of an emitting run against the PRE-T10 emission at **`ba44e5b6`**.

Nothing above is measured, and this entry invents no value, no range and no order of magnitude for
any of the three. The cost entry is written by whoever finishes T14.

### L20 — T14 executed: the three numbers MEASURED, the WIP inherited and repaired, and the cost recorded as a bound (S7, D1)

T14 was reopened by a fresh agent after the measuring agent's identity was lost to a host reboot. The
row is now `done` and `L19(h)`'s "NOT MEASURED" is superseded by this entry — the numbers exist, each
one was printed, and the deterministic ones are asserted in the suite rather than quoted from a
console.

#### (a) The WIP's exact state when I inherited it, and what I did with it

A stash on this worktree (`stash@{0}: t14-cost-bound wip`, ONE file, `test/genesis-emission.test.ts`,
+151/−108) and the same work exported as `/tmp/t14-cost-bound-wip.patch` (388 lines). Restored with
`git stash apply stash@{0}` — **applied, never popped**, so the stash entry is still there as the
backup, and `git stash list` still shows it.

**What was USABLE and was adopted unchanged in substance:** the measurement case split into named
units (`measureCost`, `measurePopulation`, `measurePass`, `probePerPage`, `reportCost`), the two gap
populations measured in SEPARATE passes instead of one drifted pass, the fact IDENTITIES asserted
(`LinkEstablished gen-p001→gen-p003`, `LinkWithdrawn gen-p000→gen-p001`) and not only their count, a
settled pass after both proving the repairs are state, the `withLinks` copy helper, and the header
paragraph that states why milliseconds are printed and never asserted. That work was correct: run
as-is, it produced all three numbers and 12/12 green.

**What was BROKEN was the formatting, and it was load-bearing in a way its author did not record:**
the patch collapsed ~10 multi-line `it.skipIf(...)` wrappers into single lines with three spaces
after the comma, collapsed `StoredWrite` and `EventRow` into one-line declarations, and left 200+
character lines inside `measureCost` and `reportCost`. That is why `pnpm run lint` passed on it: the
house rule is `max-lines` with `skipComments`, so collapsing existing code buys counted lines. The
file at HEAD is **397 of the 399 allowed counted lines**, so the WIP's compaction was buying room
from a limit, not from a preference. I did not keep it: I restored `test/genesis-emission.test.ts`
to HEAD, re-applied only the semantic work in house style, and then measured the cost — which is
what forced the split in (b). Two smaller WIP defects were repaired with it: `reportCost` printed the
`settled` count and the two populations on lines a reader could still sum, and `measurePass`'s
wall-time window included nothing but the pass (kept), while the emitting run T14's number 3 needs
was NOT measured at all (added).

#### (b) The layout: the file was at the cap, so the measurement was SPLIT, not compacted

With the measurement written in house style the file measured **476 counted lines** and
`pnpm run lint` answered `test/genesis-emission.test.ts:715 max-lines File has too many lines (476).
Maximum allowed is 399 … no frozen allowance for max-lines in this file`. A baseline allowance and a
suppression are both refused for this task, and the Manager ruled the split approved: `AGENTS.md`
itself says a test file over 400 lines is to be SPLIT, so the measurement moved to
**`test/topology-cost-bound.test.ts`** (name kept as ruled: the name says what it measures).

What MOVED is the measurement case plus its measurement-ONLY helpers: `bigIndex`, `foldLog`,
`Measured`, `warmThenMeasure`, `timeSelection`, `missingNodes`, and the new `measureCost`,
`measureEmission`, `measurePopulation`, `measurePass`, `withLinks`, `probePerPage`, `reportCost`,
`gapLine`. `reconcileWith` was superseded and deleted. **No coverage was lost:**
`test/genesis-emission.test.ts` keeps all **11** behavioural cases with their assertions unchanged
(12 before, 12 after the move across the two files — the measurement is the 12th and it lives in the
new file), and it now reads **317 counted lines**; the new file reads **233**. Every helper used by
both concerns is defined ONCE: the new file could not import from the sibling test module because
that module registers its own cases at import time, which would run them a second time under the
cost file's name — so the shared seam is written once per file in a DIFFERENT shape
(`PageBatchTransaction`-typed `batch` in the cost file, the `inBatch<T>` function in the sibling
one), and `fallow` confirms it: its first run reported exactly one 5-line clone group
(`test/genesis-emission.test.ts:124-128` vs `test/topology-cost-bound.test.ts:151-155`, the batch
helper's body) and after the change it reports **0 duplication introduced**.

#### (c) NUMBER 1 — facts emitted on an IN-SYNC run: **0**, with the statement count

`corepack pnpm exec vitest run test/topology-cost-bound.test.ts`, three readings, corpus 200 pages /
log 399 rows:

```
[reconcile] in-sync pass: 1 statement(s), 0 fact(s) emitted, 8.2 ms | shipped fold: 1 statement(s), 399 rows fetched, 4.4 ms | ... | 200 pages, log 399 rows
[reconcile] in-sync pass: 1 statement(s), 0 fact(s) emitted, 8.6 ms | shipped fold: 1 statement(s), 399 rows fetched, 2.6 ms | ... | 200 pages, log 399 rows
[reconcile] in-sync pass: 1 statement(s), 0 fact(s) emitted, 14.7 ms | shipped fold: 1 statement(s), 399 rows fetched, 3.7 ms | ... | 200 pages, log 399 rows
```

**Asserted, not reported:** `expect(cost.inSync.statements, "reconciliation adds NO statement of its
own").toBe(1)` and `expect(cost.inSync.rows, "NUMBER 1: a Stack already in sync emits ZERO facts")
.toBe(0)`. The set-based claim is asserted the same way on both rejected shapes: the shipped
comparison is **1 statement** returning **0 rows** in the steady state, while the per-page probe costs
**200 statements** for the same answer — that is the N+1 this task forbids, measured rather than
argued.

#### (d) NUMBER 2 — facts emitted on EACH gap population, SEPARATELY, never summed

Two passes on the same corpus, measured one at a time so neither hides the other:

```
[reconcile] generation-typed pass: 1 statement(s), 1 fact(s) emitted, 8.2 ms | facts=["LinkEstablished:[\"concepts/gen-p001\",\"concepts/gen-p003\",\"links-to\",null,null]"]
[reconcile] generation-dropped pass: 1 statement(s), 1 fact(s) emitted, 6.4 ms | facts=["LinkWithdrawn:[\"concepts/gen-p000\",\"concepts/gen-p001\",\"links-to\",null,null]"] | settled pass after both: 0 fact(s)
```

`generation-typed` — the GENERATION stage typed `[[gen-p003]]` into gen-p001's body, so the log lacks
one direction: **exactly 1 fact, `LinkEstablished` gen-p001→gen-p003, 1 statement**. `generation-dropped`
— the stage dropped gen-p000's link, so the log holds a direction the pages no longer do: **exactly 1
fact, `LinkWithdrawn` gen-p000→gen-p001, 1 statement**. Both are asserted by IDENTITY as well as by
count, and the pass after both is asserted to be **0** — the repairs are LOG STATE, not a re-statement
deferred to the next run. The populations are reported on separate lines on purpose: T14 owes each
one alone, and a reader who sums them learns a number that describes neither.

#### (e) NUMBER 3 — the added wall time of an EMITTING run, against `ba44e5b6` on the SAME corpus

The comparison is the emitting run itself — the pass that states a Stack's whole topology — because
that is the run the backstop is added to. Corpus at BOTH ends, quoted: **200 pages stating 399 facts**,
prefix `gen-p`, one link per page. Both runs are warmed first on a DISJOINT corpus of the same size
and shape (`warm-p`, 200 pages) and the log is cleared before the timed run, so neither reading
includes a cold connection and both state the same 399 facts.

Scratch worktree, and its removal:

```
git worktree add /tmp/t14-base ba44e5b6                              → HEAD is now at ba44e5b6
cd /tmp/t14-base && corepack pnpm install --frozen-lockfile          → Done in 1.7s (store-cached)
git worktree remove --force /tmp/t14-base                            → REMOVED; ls: cannot access '/tmp/t14-base': No such file or directory
```

`ba44e5b6` has no emitting-run timing of its own, so the SAME timing block was added to its
measurement case (warm on `warm-p`, clear the log, time the `gen-p` run) — the patch was applied in
the scratch worktree only and never to this branch. Three readings each:

```
[t14] emitting run at ba44e5b6: 200 pages, 399 fact(s) stated, 251.6 ms
[t14] emitting run at ba44e5b6: 200 pages, 399 fact(s) stated, 243.1 ms
[t14] emitting run at ba44e5b6: 200 pages, 399 fact(s) stated, 238.2 ms
[t14] steady pass at ba44e5b6 (context): 0 fact(s) emitted, 9.4 ms

[reconcile] emitting run: 399 fact(s) stated, 372.1 ms | ...   (pre-split reading)
[reconcile] emitting run: 399 fact(s) stated, 311.4 ms | ...   (pre-split reading)
[reconcile] emitting run: 399 fact(s) stated, 293.5 ms | ...   (pre-split reading)
[reconcile] emitting run: 399 fact(s) stated, 251.7 ms | ...   (after the split)
[reconcile] emitting run: 399 fact(s) stated, 320.9 ms | ...   (after the split)
```

**The delta, stated explicitly: roughly +60 to +120 ms on 200 pages, i.e. 0.3–0.6 ms per page per
emitting run** — the reconcile pass's added cost (T9's genesis selection is 1 statement / 399 rows /
~3 ms; the backstop adds the fold and the set work on top of it). Median against median: 311.4 ms vs
243.1 ms ≈ **+68 ms**. Said plainly rather than smoothed: the per-run spread is tens of milliseconds
(HEAD 251.7–372.1, base 238.2–251.6), so the LOWEST HEAD reading lands within 0.1 ms of the HIGHEST
base reading, and only the medians separate cleanly. That is why these numbers are printed and never
asserted — a single pair would not be evidence on its own, and no assertion may depend on a clock.

**The rate is recorded, not only the total, and with the boundary that ends it.** A 200-page reading
extrapolates badly and a reader will do it anyway: **0.3–0.6 ms per page per emitting run**, and at
**ten thousand pages this backstop costs a few seconds on EVERY emitting run** — three to six
seconds — and that is the point at which someone must revisit it. The bound is not a promise that
the cost is small; it is a statement of what grows and how fast.

#### (f) The bound, as recorded, and the distinction the record must carry

**Linear in the log plus the page set, per emitting run.** It sits beside T9's claim so no reader
concludes the feature's cost is unchanged: the fold reads every row the Stack's log holds (linear in
the log — the longer log probes 399 → 1599 rows fetched), the per-page work is one set comparison over
the resolver's index (linear in the page set), and both happen on every emitting run.

**And they happen even when NOTHING is emitted.** Zero facts and one statement on an in-sync run is
the **EMISSION**, not the **PRICE**: the price is the fold and the set work, paid whether or not a
fact is written. A reader who takes "0 facts" as "0 cost" has read the opposite of what was measured.

#### (g) The consequence that belongs to F7, recorded and deliberately NOT built

Once the SOURCE states its facts (T11, and F7 for the remove side), the honest question stops being
"is the backstop cheap" and becomes **whether reconcile still has to run on every emitting run, or can
become a periodic repair**. **That is a named follow-up consequence of F7, not a task in this
document:** nothing was built, the schedule was not changed, and the question is deliberately left
open — it is recorded so the source fix is understood as removing a PER-RUN cost and not only as
making S7 independent. The per-Stack "genesis done" marker remains permanently rejected and this
entry proposes no marker.

#### (h) Validation, quoted, and what was not run

- `corepack pnpm exec vitest run test/topology-cost-bound.test.ts` — **1 passed (1)**; three
  independent readings, the printed lines above.
- `corepack pnpm exec vitest run test/genesis-emission.test.ts` — **11 passed (11)**, every
  behavioural case unchanged by the move (this file and the cost file together: **12 passed (12)**).
- `corepack pnpm exec vitest run test/topology-node-diff.test.ts test/topology-reconcile-vs-projection.test.ts`
  — **8 passed (8)**; the node diff still prints `[node-diff] after the removal: index=2 node(s),
  page_nodes=2 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]` and the projection
  diff `[reconcile-vs-projection] after the merge: index=1 edge(s), page_links=1 current edge(s) |
  log_not_in_index=0 | index_not_in_log=0 | rows=[]`.
- `corepack pnpm exec tsc --noEmit` — exit **0**.
- `corepack pnpm run lint` — `ESLint ratchet: 2465 files scanned; 550 baseline violations in 392 files
  across 417 rule/file entries; no regression.` No baseline edit, no suppression, `eslint-baseline.json`
  untouched; counted lines **317** and **233**, both under 399.
- `bash scripts/fallow-ci.sh` — `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since
  main (verdict pass …)`, after the clone group its first run reported was removed by giving the new
  file its own `PageBatchTransaction` seam instead of a copy of the sibling's batch helper. The script
  warns that this checkout has no `origin/main`, so `--changed-since` could not be named and the
  verdict is the whole-tree form; `./node_modules/.bin/fallow --root . audit --gate new-only`
  (changeset form against `f317006a`) answered `✓ No issues in 2 changed files`.
- NOT run, deliberately: the whole suite and `pnpm run typecheck:tests` (the latter is the
  pre-existing red of F2). No production file, SQL file, script, dependency, projection, resolver or
  other test was touched — `git status --short` shows `test/genesis-emission.test.ts`,
  `test/topology-cost-bound.test.ts` and this document, and nothing else.

**S# covered: S7** (the acceptance criterion is now a measured cost rather than an unmeasured claim,
and its diff populations stay green) and **D1** (the backstop is a projection-level repair measured
against the resolver's index; `pages.links` and `curated_links` remain projections). Nothing in this
entry changes an earlier one: `L19(h)` said the three numbers were owed, which was true when it was
written; this entry pays them.

### L21 — F7 REFUTED on its own terms and F9 CLOSED: S7 is (ii), and here is the reachable population

This entry answers L19(d)'s question, closes L19(c)'s follow-up, and states which of the two the
criterion now is. It rewrites no earlier entry: **L19(d)'s paragraph and T4's row stay VERBATIM**, and
this entry is where the current sentence lives, exactly as L19(e) did for the S4 count.

#### (a) The S7 sentence, as it now stands — **(ii), not (i)**

> **S7 is met INDEPENDENTLY for the population the SOURCE states — every page the resolver rewrites,
> whose delta compares its gate-approved link set against the LOG — and BY CONSTRUCTION for one
> REACHABLE population: a page whose body the run's GENERATION stage wrote while the resolver's
> composed body stayed byte-identical (so no rewrite happened), whose resolved link set the log does
> not hold. That edge is stated only by the backstop, from the same body `wiki.pages.links` is derived
> from, so an empty diff over it proves the pipeline is consistent and NOT that the emitter is
> complete. The WITHDRAWAL half is independent over the WHOLE page set, because it derives from
> absence in the index and never from a body.**

Not (i): the claim that removing the establish inference loses no real coverage is **REFUTED**, twice,
and the first refutation is the ordinary bootstrap rather than a corner case.

#### (b) The refutation, with the scenario and the population

The claim was: "a page the generation stage wrote IS rewritten in the same run (it is in
`changedSlugs`)". `changedSlugs` membership is not a resolver WRITE. `collectFinalBodies` puts every
written page in the gate's body set, but `rewritePage` returns `null` when the gate-approved body
equals the one generation already stored, and only a non-null write reaches `emission.rewrites` — the
only thing that marks an index entry `rewritten: true` and the only thing that produces a delta. So a
model that types `[[gamma-topic|Gamma Topic]]` into a page whose resolver-composed body is otherwise
unchanged produces a page the run wrote and the SOURCE never states.

**Scenario 1 — the ordinary corpus bootstrap.** Compile a corpus: `alpha`'s generated body carries
`[[beta-topic|Beta Topic]]`, the resolver composes the same bytes and writes nothing, so the source
states nothing and the edge exists in the log only because reconciliation stated it. Measured, with
the inference REMOVED (one temporary mutation of `pageFacts`' establish push, restored byte-exactly —
`sha256sum -c` OK: `008f5a48…`):

```
[topology-diff] single compile: pages.links=1 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
[topology-diff] before the change: pages.links=1 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
```

Two compile passes, and the diff is STILL non-empty: the Manager's wanted direction, arriving by
LOSING the corpus's only edge. Six cases of the two diff suites failed under that mutation, starting
with the first compile. **Scenario 2 — T11's recorded boundary**: a link generation types into a page
NOTHING rewrites is stated by the backstop and IS flagged, which `test/resolver-emission.test.ts`
pins by name ("leaves the pages nothing rewrites to the backstop, whose fact IS flagged") and L15
records as the boundary; under the mutation that case reported `expected [] to deeply equal [
[ 'LinkEstablished', …(3) ] ]`. **Scenario 3 — F4**, the OKF import that emits nothing: L10 says
T9's idempotent genesis backfill is what makes that hole RECOVERABLE, and the establish rule is that
backfill. Removing it would make F4 permanent instead of non-silent.

So (i) was not available at this unit's surfaces, and it was not made to look available. **F7 stays
OPEN**, narrowed to a NAMED follow-up **F10**: the SOURCE must state the population this entry
measured — every page the run's GENERATION stage wrote, whether or not the resolver rewrote it — which
needs `packages/wiki/src/compiler/resolver.ts` (the gate's body set already holds those pages; only
`emission.rewrites` is narrower than it) and `test/resolver-emission.test.ts`. Neither is in this
unit's allowed surfaces, so neither was touched. Until F10 lands, the establish inference is the
coverage and no flip may assume otherwise.

> **AMENDMENT (L22) — READ THIS BEFORE PROPOSING IT AGAIN. The design "remove the establish
> inference from the backstop" was REFUTED, and it MUST NOT be re-proposed.** It was proposed once,
> mutated into the tree, measured, and withdrawn; its numbers are the ones quoted above and they are
> not a matter of taste:
>
> - **`pages_not_in_log=1` on the ordinary corpus bootstrap**, twice — a single compile of a corpus
>   whose only edge the source does not state loses that edge entirely, so the diff becomes
>   non-empty in the direction the criterion exists to forbid;
> - **6 of 20 cases — six cases across the two diff suites — failed** under that mutation, starting
>   with the FIRST compile, i.e. the very first thing a new Stack does;
> - **F4 (the OKF import that emits nothing) would go from recoverable to permanently wrong**, because
>   the establish rule is the backfill that recovers it.
>
> The reason it cannot work is structural and is NOT about the backstop's cost: a page the run's
> GENERATION stage wrote can be handed to the resolver and handed back with byte-identical bytes, so
> it is in `changedSlugs` and NOT in the emission's rewrite set, and with the inference gone nothing
> in that run states it. The fix was to WIDEN the source to every handed page (F10, landed in L22),
> never to narrow the net. A future reader who wants the net gone must first show that no page the
> run does not hand over can carry a link, which the four post-seam paths L22 enumerates as F11
> contradict today.

#### (c) The demonstration the Manager asked for, in BOTH states, quoted

With the rule as it stands (a deleted fact IS healed), and with the inference removed (it is NOT):

```
# COMMITTED red line, edge side: the log-side projection vs the resolver's index, both populations
# printed (test/topology-reconcile-vs-projection.test.ts)
[reconcile-vs-projection] after the merge: index=1 edge(s), page_links=1 current edge(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]
[reconcile-vs-projection] after DELETING one establishment from the log: index=3 edge(s), page_links=2 current edge(s) | rows=[{"direction":"index_not_in_log","edge":"concepts/vector-db -> concepts/embedding-index"}]
[reconcile-vs-projection] after the next reconcile: index=3 edge(s), page_links=3 current edge(s) | rows=[]

# COMMITTED red line, node side: the same tampering on a node fact (test/topology-node-diff.test.ts)
[node-diff] after DELETING gamma's only node fact from the log: index=3 node(s), page_nodes=2 current node(s) | log_not_in_index=0 | index_not_in_log=1 | rows=[{"direction":"index_not_in_log","pageId":"concepts/gamma-topic"}]
[node-diff] after the tampering was healed: index=3 node(s), page_nodes=3 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]

# MUTATION measurement, full-fidelity PAGES side (inference REMOVED, tree restored byte-exactly)
[topology-diff] single compile: pages.links=1 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
[topology-diff] before the change: pages.links=1 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 | pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","fromPageId":"concepts/alpha-topic","toPageId":"concepts/beta-topic"}]
```

SAID PLAINLY, because the Manager named a file and this is not it: the tampering demonstration is
COMMITTED in `test/topology-reconcile-vs-projection.test.ts`, whose diff compares the log-side
projection against the resolver's INDEX, not against `wiki.pages.links`. The pages-side variant of the
same tampering was written and measured first, and it printed
`[topology-diff] after DELETING alpha→gamma from the log: pages.links=2 edge(s), page_links=1 current
edge(s) | pages_not_in_log=1` and then `rows=[]` after the healing run — but `max-lines` refused it in
`test/topology-projection-diff.test.ts` (441 against a 399 cap, with no allowance in the baseline),
and a NEW sibling file is not in this unit's allowed edit surfaces. So the case was MOVED to the
sibling that already owned every helper rather than compacted, and only a two-line provenance
assertion stayed in the named file: `[topology-diff] generation-typed link: pages.links=2 edge(s),
page_links=2 current edge(s) | rows=[]` with the fact asserted to be a BACKFILL. Same anti-join, same
direction (`index \\ log`), and the pages-side numbers above are the mutation run's, not a claim that
a committed case prints them.

**The node half does NOT go "non-empty and stays", and that is a finding rather than an omission.**
The node declaration infers from page EXISTENCE in the index — "the index holds this page and the log
does not currently state it" — and reads no body, which is the same class as a withdrawal and is
therefore not the masking S7's criterion is about. F9 EXTENDS that inference rather than narrowing it:
a node whose newest fact is a retirement is simply not stated any more, so the same rule re-declares
it. A tampered node fact therefore heals by design; only the EDGE half has a body in the loop.

#### (d) F9 — CLOSED, and its red line flipped as a correction

`alreadyStated` gated `ConceptDeclared` on stream HISTORY, so a page that vanished, was retired and
returned stayed retired forever. It now asks the stream's NEWEST fact: `WikiLogFold.nodes` carries,
per node stream, the page's slug and whether its last fact is a declaration, so a
`ConceptMerged`/`ConceptDeprecated` leaves the identity DECLARABLE. That state rides the SAME single
fold (no read per page) and the emission scope advances it with its own appends, so a declaration that
is still uncommitted still answers "stated". The projector needed nothing: `declareNode` already
re-declares a retired node (resets `declared_at`, clears `retired_at`), so the emitter now agrees with
a rule the table already stated. **One improvement fell out and is recorded rather than banked
quietly**: the retirement sweep's per-candidate `readStream` (T12's cost note, "one stream read per
candidate") is GONE — the fold already knows every node's newest fact, so the sweep reads nothing per
subject and T12's figure is superseded.

The fifth case of `test/topology-node-diff.test.ts` is CORRECTED, and the correction is stated in the
case: it used to pin `Nodes: [alpha, beta]` with `index_not_in_log=1` and "no re-declaration"; it now
pins the re-declaration, the REOPENED row (`declared_at` reset, `retired_at` null, one row per page, no
duplicate), and an EMPTY diff. It is a correction and not a loosening because the population
assertions that made the old case honest are kept — three declarations, one retirement, then the
re-declaration — and both populations are still printed:

```
[node-diff] before the page vanishes: index=3 node(s), page_nodes=3 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]
[node-diff] after the RETURN of a retired page: index=3 node(s), page_nodes=3 current node(s) | log_not_in_index=0 | index_not_in_log=0 | rows=[]
```

RED was observed before GREEN: with the fix in place and the case unedited, it failed with
`CURRENT truth: the returning page is not a node again: expected [ 'concepts/alpha-topic', …(2) ] to
deeply equal [ 'concepts/alpha-topic', …(1) ]` — the assertion that used to hold no longer did, which
is what flipping a red line looks like from the inside.

#### (e) What genesis still legitimately reads, and the trade that did NOT arrive

Genesis is the ONE bootstrap: every page in the resolver's index with no node stream history gets its
`ConceptDeclared` and its CURRENT links, flagged `metadata.genesis` (per page — a page the run CREATED
carries no flag, because this run wrote it). It reads the resolver's index, never a second parser, and
after it the topology is derivable from the log. **The establish inference is NOT gone and was NOT
narrowed to the first pass**: it runs on every run, over the whole index, and it is the only cover for
(b)'s population. So the trade the Manager anticipated — "a Stack whose log loses facts is no longer
auto-healed from the tables; repair is explicit" — did NOT arrive: such a Stack is auto-healed here,
and that healing is simultaneously the masking (c) measures and the coverage (b) refutes removing.
That is F10's whole reason to exist: the day the source states what the run's generation stage wrote,
the establish rule can be withdrawn and the trade becomes real. No per-Stack marker, no second read
model and no new table was added for any of this.

#### (f) Validation, quoted

- `corepack pnpm exec vitest run test/topology-projection-diff.test.ts test/topology-node-diff.test.ts
  test/genesis-emission.test.ts test/topology-reconcile-vs-projection.test.ts
  test/resolver-emission.test.ts test/concept-merged-emission.test.ts` — **Test Files 6 passed (6) ·
  Tests 47 passed (47)**. Every population the Manager named is EMPTY, quoted from that run: single
  compile, after ADD, after REMOVE, genesis-only, generation-typed (2/2), generation-dropped (0/0),
  node 3/3 and node 2/2.
- Mutation RED, twice, both restored byte-exactly: the establish push removed (`sha256sum -c` OK on
  `topology-emission.ts`, `008f5a48…`), which produced (b)'s quotes; and the F9 case's own RED above.
- `corepack pnpm exec tsc --noEmit` — exit **0**. `corepack pnpm run lint` —
  `ESLint ratchet: 2465 files scanned; 550 baseline violations in 392 files across 417 rule/file
  entries; no regression.` Reached after `test/topology-projection-diff.test.ts` hit `max-lines
  (441)`: its two new cases were MOVED rather than compacted — the tampering case to
  `test/topology-reconcile-vs-projection.test.ts`, which already had every helper it needs and no
  duplication, and only a two-line provenance assertion stayed behind — leaving that file at 399/399
  with no baseline refresh and no suppression. `bash scripts/fallow-ci.sh` —
  `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d5173379 (verdict pass; 2
  dead-code, 0 complexity, 0 duplication inherited, not counted)`; the script warns that this checkout
  has no `origin/main` and that the whole-tree form was used for the uncommitted changeset, so the
  base was named explicitly with `FALLOW_BASE=d5173379`.
- NOT run, deliberately: the whole suite and `pnpm run typecheck:tests` (the pre-existing red of F2).
  Nothing outside the five edited paths was touched — `git status --short` shows
  `topology-emission.ts`, `topology-events.ts`, `topology-node-diff.test.ts`,
  `topology-projection-diff.test.ts`, `topology-reconcile-vs-projection.test.ts` and this document.
  No SQL, script, projector, resolver, viewer, foundation file or other test changed.

**S# covered: S7** — the acceptance criterion is now stated as the measured (ii) with its reachable
population and quoted tampering evidence, instead of "by construction" or a claim that did not survive
measurement — and **S4** by one accidental consequence that is recorded and not claimed: nothing in
F9 adds an event type; it only lets `ConceptDeclared` be stated again for an identity that ended.
**F7 stays open, narrowed to F10; F9 is closed.**

> **AMENDMENT (L23) — THE WITHDRAWAL SENTENCE ABOVE IS RETRACTED, and the retraction is a CODE PATH
> rather than a re-measurement.** L21(a) says the withdrawal half "is independent over the WHOLE page
> set, because it derives from absence in the index and never from a body". The second operand of
> `log \ index` IS the index, and for a page NO stage hands the resolver, the index's out-links are
> computed FROM THE STORED BODY — `packages/wiki/src/compiler/resolver.ts:475`:
>
> ```ts
> return { slug: page.slug, created: emission.created.has(page.slug), links: [...resolvedTargets(page.originalBody ?? page.body, emission.known)] };
> ```
>
> A page with no `handed` entry falls through to that `return`, so its index links are
> `resolvedTargets` over its body. The withdrawal half therefore derives from a body outside the handed
> set EXACTLY as the establishment half does, and S7's independent population is the HANDED page set —
> what L22(a) states. The line was re-read at `9cd92afd` before it was quoted here. This is recorded
> where the wrong sentence LIVES, not only where it was corrected, because a reader who stops at
> L21(a) must not leave holding a retracted claim.

### L22 — F10 EXECUTED: the SOURCE states every page it is HANDED, S7 is **(ii)** with a much wider independent population, and the refuted design is fenced

This entry executes the follow-up L21(b) narrowed F7 to, answers the three obligations F10 carried
(volume proportional to CHANGES, the pages-side form of criterion (i), and the byte-identity re-run),
and states which of the two the criterion now is. It rewrites no earlier entry: L19(d)'s paragraph and
T4's row stay VERBATIM, and L21(b) gained a fenced AMENDMENT rather than an edit.

#### (a) The S7 sentence, as it now stands — **(ii), with the independent population WIDENED to the whole handed set**

> **S7 is met INDEPENDENTLY for every page the resolver is HANDED — every page whose FINAL body this
> run's link gate read and judged, including the pages the run did NOT rewrite, so the population
> L21(b) measured (a link GENERATION typed into a page whose resolver-composed body stayed
> byte-identical) is now stated AT THE SOURCE, unflagged, in the run that typed it. It remains BY
> CONSTRUCTION for the pages NO stage of the run hands the resolver — the four post-seam paths listed
> below as **F11** — whose edges only the NEXT run's backstop states, from the same body
> `wiki.pages.links` is derived from, so an empty diff over them proves the pipeline is consistent and
> NOT that the emitter is complete. WITHDRAWAL is independent over the HANDED page set, and over the
> rest only by construction: for a page no stage hands, absence in the index is computed from the
> stored body (`packages/wiki/src/compiler/resolver.ts:475`).**

**(ii), not (i), and the reason is a CODE PATH rather than a measurement of the diff.** Everything the
GENERATION stage writes is now handed to the resolver by construction — the compile hands it
`pages.map((entry) => entry.slug)` as `allChangedSlugs` — so the population that made (i) unreachable
in L21(b) is gone. What remains outside the source is a page written after the seam.

**L21's WITHDRAWAL SENTENCE IS SUPERSEDED HERE, and it is a correction rather than a rewording.**
L21(a) says the withdrawal half "is independent over the WHOLE page set, because it derives from
absence in the index and never from a body". That was never true, and F10 is what makes the reason
visible: withdrawal is `log \ index`, so its second operand is the index — and for a page no stage
hands, the index's out-links ARE the stored body, read at
`packages/wiki/src/compiler/resolver.ts:475` (`resolvedTargets(page.originalBody ?? page.body, …)`).
The withdrawal half therefore derives from a body there EXACTLY as the establishment half does, which
means a stored body that lost a link and a stored body that gained one are the same dependency seen
from two directions. The corrected sentence is the one quoted above; L21 itself is left VERBATIM
because it is committed history, and this entry is where the current sentence lives.

#### (a2) F11 — the post-seam population, ENUMERATED and evaluated one path at a time

"Post-seam stages" was a summary, and a summary is not a finding. Each of the four paths is listed
with the question that matters — can it leave a page holding an edge NO stage of the run resolved? —
and the basis is the code that was read, not an inference from the stage's name.

1. **`repairAndApplyLinks`** (`packages/wiki/src/compiler/link-repair.ts:400`, called at
   `packages/wiki/src/compiler/index.ts:2032`). **YES.** `repairBody`
   (`link-repair.ts:243-259`) rewrites a `[[written target]]` whose target `identify` resolves into
   `[[slug|alias]]`, so the bytes `extractWikilinkSlugs` sees change from a target that names no page
   to one that names this page. `repairAndApplyLinks` applies those writes through
   `applyCompilePageWritesLocked` with `pageStoreOptions(sink, remover, transaction)` and **no
   topology port** — inside the run's transaction, after the resolution seam.
2. **The reference review stage** (`reviewEarlierPagesForRun`, `index.ts:2051` → `reviewEarlierPages`,
   `link-review.ts:247`). **YES.** It exists to edit pages this run did NOT generate (`index.ts:1880-1890`),
   `wrapMention` produces the edit body, and `applyEdits` (`link-review.ts:499-510`) writes them
   through `applyCompilePageWritesLocked` with the run's sink and transaction and **no port**. The
   page it edits is not in `changedSlugs`, so it was never handed to the resolver.
3. **The category assignment stage** (`assignCategoriesForRun`, `index.ts:2056` → `assignCategories`,
   `packages/wiki/src/categories/assign.ts:232-236`). **NO, it cannot hold an edge.** It receives the
   bodies read back for the run's ARTICLES, decides memberships from them and writes them to the
   CATEGORY store (`store.list()` / `flushCategories`); nothing in `packages/wiki/src/categories/**`
   or `packages/wiki/src/review/**` reaches a page writer (no `createPageWriteSink`,
   `upsertStoredPage` or `applyCompilePageWrites` in either tree). What it changes is membership, which
   is S5's identity input and not an edge, and no edge in this feature derives from it.
4. **The no-port paths: the OKF refresh, and F4 by name** (`packages/wiki/src/import/okf-refresh.ts:46-47`).
   **YES.** The call is `resolveAndApplyLinks(root, env, slugs, slugs, seams.resolver, seams.sink,
   seams.remover, undefined, undefined, seams.curatedLinks)` — no gate, no batch transaction, no
   topology port — so it composes and writes bodies with the resolver's OWN rule and emits nothing at
   all. Every edge it establishes is residual, which is exactly what L10 records as F4.

**F11 is NOT MEASURED.** No population was counted for any of the four paths, and nothing above says
how often they fire. The honest end state of phases 1-2 is therefore **criterion (ii), with F11, F7 and
F9 named as what a flip would require**: F11 for the pages no stage hands, F7 for the provenance
obligation that removing the backfill would carry, and F9's rule (a re-declarable node) for a
returning page. Path 3 is excluded by reading, and that exclusion is the one claim here that is
strong enough to save a future reader a probe.

#### (b) What moved, and the ONE comparison that did not

**The flag changed its meaning, and therefore its name** (`packages/wiki/src/trust/page-apply.ts`):
`PageTopologyIndexEntry.rewritten?: boolean` is now `sourced?: boolean`. It used to mean "this run
wrote the page", which was the resolver's proxy for "the source owns its edges"; the pages that break
that identity are exactly F10's population, so a flag named `rewritten` set on a page nobody rewrote
would be a lie a future reader would trip on. Its only consumers — `resolver.ts` (sets it) and
`topology-emission.ts` (both readers: the withdrawal sweep's `sourced` set and `pageFacts`' early
return) — are in this unit's allowed surfaces; nothing else in the tree read it.

**`emission.rewrites` became `emission.facts`, and it is filled for EVERY page in the gate's body set**
(`resolver.ts`, `gateFinalBodies`): `emission.facts.set(...)` sits BEFORE `rewritePage`, so the write
decision is no longer what decides whether a page's link set reaches the port. `indexTopology` reads
that map for the handed population — the approved, gate-judged link set — and only falls back to the
page's body for a page the run did NOT hand (the backstop's existing read of the read model).

**Where the facts are stated** (`resolveAndApplyLinks`): inside the caller's transaction, AFTER
reconciliation and BEFORE the batch's writes — `for (const handed of facts.values()) await
topology(handed)`. The wrapper (`emittingSink`) is kept for the path that resolves a port WITHOUT a
batch transaction, where the port's own contract refuses to append; that branch is behaviourally
unchanged, because a written page is always a handed page. One transaction, one ambient scope, one
fold, one instant: binding rule 5 is untouched and no second transaction or outbox appeared.

**THE RULE THAT DID NOT MOVE, and that is the point of the whole fix:** the comparison is still
`approved \ log` and `log \ approved` — the link set the gate's verdict produces against the edges
the LOG currently holds, read from the log by the existing fold. `resolvedTargets(validated.body)` is
the RESOLVER's own extraction (S6), not a read of the stored artefact: nothing in F10 reads
`wiki.pages`, `wiki.pages.links` or `wiki.page_links` to decide a fact, and the page's PREVIOUS body
stays the baseline of the WRITE decision only.

#### (c) THE VOLUME PROOF — 0 facts in sync, 1 fact for one change, and a statement count that does not move

`test/topology-reconcile-vs-projection.test.ts`, on a SIX-page chain staged through the real writer and
resolved through the real seam with the production port (all six pages handed every run, none of them
rewritten because their bodies are already final):

```
[f10-volume] in sync: 6 page(s) handed, 0 fact(s) emitted, 0 page(s) written, 1 statement(s) | one link added: 1 fact(s) emitted, 1 page(s) written, 1 statement(s)
```

Asserted as numbers, not as prose: the in-sync run is `{ statements: 1, facts: 0, writes: 0 }` — that
ONE statement is the emission scope's own READ, the fold, loaded once per scope and never once per
page — and one added link on ONE page is `{ statements: 1, facts: 1, writes: 1 }`, the fact being
`LinkEstablished alpha-topic → gamma-topic`. The comparison is therefore proportional to CHANGES; the
handed pages are compared in memory (`folded.held`, one lookup each) and nothing is stated per page.
The same shape holds in the backstop's own numbers, which T14 owns and which were RE-RUN here:
`[reconcile] emitting run: 399 fact(s) stated … | in-sync pass: 1 statement(s), 0 fact(s) emitted`.

#### (d) CRITERION (i) IN THE PAGES-SIDE FORM — the tampering pair, quoted

`test/topology-reconcile-vs-projection.test.ts`, the same six-page corpus, the page `alpha-topic` HANDED
to the resolver on every run and NOT rewritten on any of them (`resolveCorpus()` returns `0` writes
before and after the healing run, asserted):

```
[topology-diff] pages side, after DELETING alpha→beta from the log: pages.links=5 edge(s), page_links=4 current edge(s) | pages_not_in_log=1 | rows=[{"direction":"pages_not_in_log","edge":"concepts/alpha-topic -> concepts/beta-topic"}]
[topology-diff] pages side, after the healing run: pages.links=5 edge(s), page_links=5 current edge(s) | pages_not_in_log=0 | rows=[]
```

The pages column is `wiki.pages.links` — the compiler's own artefact, read out of the table — and the
log column is the CURRENT intervals of the projection rebuilt from `public.graph_events`. The healing
fact is the SOURCE's, and that is asserted where the two mechanisms are distinguishable: its
`metadata.genesis` is FALSE, so it was OBSERVED by a run, not backfilled from the tables. The
log-side companion (T13's file, unchanged and green) still shows the same healing for the pages no run
hands over: `[reconcile-vs-projection] after DELETING one establishment from the log: index=3 edge(s),
page_links=2 current edge(s) | rows=[{"direction":"index_not_in_log",…}]` → `rows=[]` after the next
reconcile.

#### (e) The three corrected assertions, and why they are corrections

1. `test/topology-projection-diff.test.ts`, "generation-typed link": the typed edge's fact flipped from
   `[["LinkEstablished", true]]` to `[["LinkEstablished", false]]`. The page is handed and not
   rewritten, so the SOURCE states it. RED observed first: `the typed edge is a SOURCE fact: expected
   [ [ 'LinkEstablished', true ] ] to deeply equal [ [ 'LinkEstablished', false ] ]`.
2. `test/resolver-emission.test.ts`, the case L21(b) named as T11's boundary
   ("leaves the pages nothing rewrites to the backstop, whose fact IS flagged") became
   "states a link GENERATION typed into a page the resolver was HANDED and did NOT rewrite (F10)", and
   it now asserts the POPULATION before the flag: the compile's captured output contains no
   `Resolved links in`, so the resolver wrote no page in that run, and the edge is `…gamma-topic, false`.
3. `test/genesis-emission.test.ts`, "does not double-state an edge when ONE run both reconciles and
   rewrites": `beta→delta` moved from the BACKFILLED population to the OBSERVED one, and the
   backfilled population is now the one declaration of the page that appeared. The case's own claim —
   no stream stated twice, asserted by `streamKey` — is unchanged and still holds.

**What makes these corrections rather than legalisations:** each one names a POPULATION that must
remain non-empty and a COUNTER-CASE that must stay empty. The volume case fails if the source ever
emits per page; the tampering pair fails if the healing fact becomes a backfill (i.e. if the
`sourced` flag stops covering handed-but-unwritten pages, which is exactly the regression a colour
change of that assertion would hide); and `test/topology-reconcile.test.ts`'s merge case
and `test/topology-node-diff.test.ts`'s merged-alias case still pin the absences (zero rows after a
merge, no deprecation for a merged alias) that a widening sweep would break.

#### (f) The obligations F10 carried, each answered

- **Volume proportional to CHANGES**: (c). 0 facts in sync over six handed pages, 1 fact for one
  change, 1 emitting statement in both — no per-page emission shipped.
- **Reading the body to decide must not appear**: (b). The decision's two sides are the gate's
  approved link set and the log's fold; the stored body is the `rewritePage` baseline only, exactly
  as T11 left it.
- **Byte identity re-run**: `test/markdown-byte-identity.test.ts`, unedited:
  `[byte-identity] claim 1 (port vs no port): pages=3/3 (expected 3) | left_bytes=1466 | right_bytes=1466 | differing=0`
  and `[byte-identity] claim 2 (first vs second compile): pages=3/3 … | left_bytes=1377 | right_bytes=1377 | differing=0`,
  with `claim 2 (first compile vs full recompile): … left_bytes=1377 | right_bytes=1377 | differing=0`
  and the recompile's report `compiled=3 skipped=0 pages_written=["alpha-topic","beta-topic","gamma-topic"] errors=[] | log facts 5 -> 5`
  — the second compile of the same corpus states NOTHING.
- **`wiki.pages` still has exactly one writer**: F10 added no write path. `git diff` touches no SQL and
  no store: the compile's writer remains `upsertStoredPage` (`packages/wiki/src/dimensions/wiki/page-store.ts:434`)
  reached through `createPageWriteSink` (`page-write-sink.ts:96`), and the projection keeps writing
  `wiki.page_links`/`wiki.page_nodes` only. The one other pre-existing INSERT into `wiki.pages`
  (`store-dimension.ts:367`, a different dimension seam) is as it was at `575a0db7`.
- **Every topology population and reconcile case still green, printed**: (g).

#### (g) Validation, quoted

**All green, in one run, 12 files / 66 tests:** `test/resolver-emission.test.ts`,
`test/topology-projection-diff.test.ts`, `test/topology-reconcile-vs-projection.test.ts`,
`test/genesis-emission.test.ts`, `test/topology-node-diff.test.ts`, `test/concept-merged-emission.test.ts`,
`test/topology-cost-bound.test.ts`, `test/markdown-byte-identity.test.ts`,
`test/okf-import-orchestrator.test.ts`, `test/okf-links.test.ts`, `test/compile-marker-ordering.test.ts`,
`test/resolver-dollar-patterns.test.ts` — **Test Files 12 passed (12) · Tests 66 passed (66)**. The two
`okf` suites and the two seam suites are the PRESERVE half: they call the same shared code with NO
port (`okf-refresh.ts:46` and the no-port resolver callers), which is the `emission === undefined`
branch, and they are byte-for-byte the behaviour they had at HEAD.

Every population, from that run: `[topology-diff] single compile`, `before the change`, `after ADDING a
link`, `after removing a link`, `genesis only`, `generation-typed link`, `generation-dropped link` —
`pages.links` and `page_links` equal on both sides and `rows=[]` in BOTH directions on every line
(`generation-dropped link: pages.links=0 edge(s), page_links=0 current edge(s) | log_not_in_pages=0 |
pages_not_in_log=0`). Node side: `declared from the index`, `before the removal`, `after the removal`,
`before the page vanishes`, `after the RETURN of a retired page`, `before the tampering`, `after
DELETING gamma's only node fact` (`index_not_in_log=1`), `after the tampering was healed` — `rows=[]`
except the tampered line, which is the red line. Reconcile: `after the merge` (`rows=[]`),
`after DELETING one establishment` (`index_not_in_log=1`), `after the next reconcile` (`rows=[]`).

- `corepack pnpm exec tsc --noEmit` — exit **0**.
- `corepack pnpm run lint` — `ESLint ratchet: 2465 files scanned; 550 baseline violations in 392 files
  across 417 rule/file entries; no regression.` No baseline edit, no suppression, no cast and no
  `ts-expect-error`; `resolver.ts` and `test/topology-projection-diff.test.ts` were both AT the
  `max-lines` cap of 399 code lines, and both stayed there — the resolver lost lines where the
  per-rewrite record collapsed and paid for the rest in comments.
- `FALLOW_BASE=d5173379 bash scripts/fallow-ci.sh` — `Fallow CI: 0 dead-code, 0 complexity, 0
  duplication introduced since d5173379 (verdict pass; 2 dead-code, 0 complexity, 0 duplication
  inherited, not counted)`. It was NOT pass on the first attempt: the first run reported **1
  duplication introduced**, a 41-line clone between `test/resolver-emission.test.ts` and this unit's
  new cases — the per-case `mkdtemp`/`mkdir`/`rm` setup — and it was REMOVED rather than suppressed:
  the file now creates ONE root at module scope and removes it in its own `afterAll`.
- **NOT run, deliberately**: the whole suite and `pnpm run typecheck:tests` (the pre-existing red of
  F2). No SQL, script, projector, viewer, foundation file or other test was touched, and
  `test/markdown-byte-identity.test.ts` was re-run, never edited.

#### (h) What a verifier must probe, and the one thing this unit does NOT do

F10 changes the COMPILE WRITE PATH, so it carries risk items 3 and 6, and it must be reviewed by an
independent verifier BEFORE it is committed — not by this implementer's reading and not by a summary
of the tests above. The probes, in the order they matter:

1. **`sourced` is set by the HANDING, not by the write.** Read `gateFinalBodies`: the `facts.set` sits
   before `rewritePage`. Then break it — move the call after `if (write === null) continue` — and watch
   `test/resolver-emission.test.ts`'s F10 case and
   `test/topology-projection.test.ts`'s tampering pair go RED on the FLAG (`false` →
   `true`), not on a count. That mutation is the whole task in one line.
2. **The source states nothing per page.** Break the log comparison in `factsOf` (e.g. compare the
   approved set against itself) and watch the volume case's in-sync run emit N facts instead of 0.
3. **The backstop did not lose its own domain.** `page.rewritten === true` became
   `page.sourced === true`; a page NOT handed must still be reconciled, and the merge/alias absences
   must stay. Delete `pageFacts`' early return and watch the double-state case's PROVENANCE assertion
   fail: the handed page's edge moves back into the backfilled population.
4. **The rejection branches.** `test/resolver-emission.test.ts`'s "emits no edge for a target the
   resolver's index does not hold" and the no-port cases assert the unchanged halves.
5. **`test/markdown-byte-identity.test.ts`** is the byte contract and was not edited; re-run it.

#### (i) The volume bound is a TEST and not a claim, in both directions — and the general lesson

**P1 — the population is now ASSERTED in the file that claims it.** The verifier's first probe:
`test/topology-projection-diff.test.ts`'s "diffs EMPTY when GENERATION types a link…" case asserted
`genesis: false`, and `false` is ALSO true for a page the run REWROTE — so that line alone could no
longer tell F10's population from a resolver write that would silently empty it. `compileCorpus` now
returns `{ result, printed }` (the capture is hoisted before the `try`, and the five `.errors` call
sites read `.result.errors`), and the case asserts the population itself:
`expect(typedRun.printed, "the resolver wrote NO page in this run").not.toContain("Resolved links in")`.
That assertion is not vacuous, and the proof is a mutation: **flipping it to `toContain` goes RED with
`expected '\n\u001b[1mWiki compile\u001b[0m\n\u0…' to contain 'Resolved links in'`**, whose diff shows
the captured text really carrying the stage's line `🔗 Resolving interlinks...` and NOT the
`Resolved links in N page(s)` the resolver prints only when it WROTE — the two strings differ, so the
case now distinguishes "the stage ran" from "the stage wrote".

**The volume-enforcement pair, both directions.** "Volume proportional to CHANGES, not to pages" is a
test now, and each direction was produced by breaking the mechanism it guards:

- **In sync, the test asserts `{ statements: 1, facts: 0, writes: 0 }`** over six handed pages — one
  statement is the emission scope's single fold, and nothing is stated per page.
- **Emptying the log's held set** (`factsOf`'s `held` replaced by an empty `Set`, a one-line mutation
  restored byte-exactly) goes **RED at `facts: 5`**: a run over an in-sync Stack states all five edges,
  which is exactly the per-page emission this task forbade. What it shows: the zero is produced by
  COMPARING, not by the ledger being empty.
- **Removing the fold memoization** (`versions: () => foldOf(...)` instead of `fold ??= foldOf(...)`,
  also restored byte-exactly) goes **RED with statements 1→7** — one fold for the run plus one per
  handed page. What it shows: the single statement is a property of the SCOPE, so a per-page fold would
  have been invisible to every count about facts and visible only here.

**The ordering proof, recorded as the general lesson of this FEATURE — not of the resolver.** Moving
`emission.facts.set` after `if (write === null) continue` produced **RED failures all on the PROVENANCE
flag and none on a count** (the verifier measured 3 on the cases that existed then; the same mutation
on the finished tree produced **5**, every one of them a `genesis: true`/`false` mismatch or a
population-membership assertion, from `genesis-emission`'s re-attribution to the pages-side tampering
pair). That is the lesson, and it is why each of this feature's gaps stayed invisible behind a green
summary **until someone looked at a flag instead of a total**:

- **T9's genesis scope**: a Stack whose log covers only what one run rewrote is fully self-consistent,
  and the diff is empty because both sides read the same tables;
- **T10's rewrite set**: a page handed back unchanged states nothing, so a generation-typed edge is
  "covered" by the net — every count agrees, and the fact's PROVENANCE is the only witness;
- **the node half**: a node the log never declared is an omission no edge diff can see;
- **and now the post-seam stages** (F11): pages edited after the seam hold edges the source cannot
  have stated, and their diffs close on the NEXT run, so a green `rows=[]` says nothing about whether
  the source spoke.

**A count cannot fail for a fact that was never considered.** That single sentence is why every probe
in (h) is a PROVENANCE or POPULATION assertion, why the byte-identity suite was re-run rather than
trusted, and why the F10 test suite had to grow new cases instead of tightening old counts: a counter
measures the facts the implementation DID consider, and the whole class of defects here lives in the
ones it did not.

**Advisory 3, recorded so a later reader is not left to wonder.** The verifier reviewed the
`genesis-emission` re-attribution and judged it **NOT a loosening**: the case states 3 facts before and
3 after, and only the provenance split moves (`observed` 1→2, `backfilled` 2→1) — a fixed total with a
fact moving from the net's column to the source's, which is precisely F10's claim, and the case's own
invariant (no stream stated twice, asserted by `streamKey`) is unchanged. No action was taken on it.

**S# covered: S7** — the acceptance criterion is now stated as the measured (ii) with a WIDER
independent population, the volume proof and the pages-side tampering pair quoted, instead of the
narrower (ii) L21 recorded — and **S6** by the same change seen from the emitter's side: the resolver
now speaks for every page it RESOLVED, which is what S6 says the emitter is. Nothing in F10 adds or
removes an event type, so the S4 record is untouched.
**F10 is EXECUTED and F7's SOURCE half is CLOSED. F7's other half — removing the establish inference
from the backstop — is REFUTED (see the fenced AMENDMENT in L21(b)) and is not a debt: the net stays,
narrowed to the post-seam population this entry enumerates as F11, UNMEASURED.**

### L23 — THE GATE OF RECORD, MEASURED ON BOTH TREES: the red is THREE NAMED PRE-EXISTING TESTS plus a SECOND, separate shape, and neither is this feature's

Boundary 3 asked for one of three things — a host-level finding with measurement, a specific config
change with numbers, or a named pre-existing flaky test with identity captured. **The answer is the
third, and it is the third because the failures have names and the names are identical on a tree this
feature never touched.** No configuration change is proposed: with the three named, one would fix
nothing.

#### (a) The command, and what makes the two trees comparable

`PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`
— the gate of record — on the feature tree (`9cd92afd`) and on a detached control checkout of
`3dd99889` (`/tmp/gate-base`, installed with `corepack pnpm install --frozen-lockfile`, store-cached).
`3dd99889` is an ancestor of both main (`33f10f28`) and this head, and `git diff --stat 3dd99889
9cd92afd` touches neither `.husky/pre-commit`, nor `tsconfig.foundation-strict.json`, nor either
failing test file. Runs were interleaved, each with its full log written to a file and `EXIT=$?`
captured on the same command line — never piped through `tail`, so no failure could be silently
dropped.

#### (b) The runs

| # | Tree | Workers | Exit | Files (pass/fail/skip) | Tests (pass/fail/skip) | Duration | `onTaskUpdate` |
|---|---|---|---|---|---|---|---|
| R1 | feature `9cd92afd` | 4 | **1** | 1316 / **2** / 4 of 1322 | 9245 / **3** / 5 of 9253 | 879.20 s | **1** |
| B1 | control `3dd99889` | 4 | **1** | 1305 / **2** / 4 of 1311 | 9163 / **3** / 5 of 9171 | 996.02 s | **1** |
| R2 | feature `9cd92afd` | 4 | **1** | 1316 / **2** / 4 of 1322 | 9245 / **3** / 5 of 9253 | 1099.34 s | **1** |
| B2 | control `3dd99889` | 4 | **1** | 1305 / **2** / 4 of 1311 | 9163 / **3** / 5 of 9171 | 871.14 s | **0** |
| L1 | feature `9cd92afd` | **2** | **1** | 1316 / **2** / 4 of 1322 | 9245 / **3** / 5 of 9253 | 1806.22 s | **0** |
| L2 | feature `9cd92afd` | **2** | **1** | 1316 / **2** / 4 of 1322 | 9245 / **3** / 5 of 9253 | 1731.64 s | **1** |

Suite-size delta, feature vs control: **+11 files, +82 tests**. `maxWorkers: 4` is the value pinned in
`vitest.config.ts`; the two `2`-worker runs passed `-- --maxWorkers=2` THROUGH turbo, so they kept the
strict-env pass-through `//#test` depends on and are comparable to the four pinned runs in environment
as well as in worker count. Duration roughly doubles at the lower count, which is what the pin's
rationale predicts.

#### (c) The three named failures, verbatim — and they are the SAME on both trees

Every "Failed Tests" section in the four pinned logs is byte-identical after stripping timing, and
`diff` of L1's set against R1's prints `IDENTICAS`. Two failing files, three assertions:

1. `scripts/pnpm-invocation.test.ts` — describe `pnpm-invocation — the hook routes through the
   resolver`, test `keeps the gate order and never invokes a bare pnpm program`:
   `AssertionError: pre-commit must end with its gate commands, in order`, expected
   `["… run fallow:ci", "… exec tsc --noEmit"]`, received
   `["… exec tsc --noEmit", "… run typecheck:foundation"]` at
   `expectGateTail scripts/pnpm-invocation.test.ts:364`.
2. `test/config-prose-rot-guard.test.ts` — describe `tsconfig alias target guard`, test
   `every tsconfig that declares compilerOptions.paths resolves all of its targets`:
   `SyntaxError: Unexpected token '/', "/**\n * The"... is not valid JSON` at
   `readRepositoryJson test/config-prose-rot-guard.test.ts:120`.
3. `test/config-prose-rot-guard.test.ts` — describe `guards are not silently vacuous`, test
   `every config guard derives a non-empty collection from the real repository`: the same
   `SyntaxError` at the same reader, call site `:245`.

**All three are behavioural assertions, not timeouts**: file durations against `testTimeout: 30_000`
were 1200-1606 ms and 249-593 ms, and there are **zero** `Test timed out` occurrences in any log.
**They are not this feature's.** They fail identically on `3dd99889`, and they were repaired by their
owner on a separate branch off main.

#### (d) The timeout is a SECOND SHAPE, never a fourth named failure

`Unhandled Error: Error: [vitest-worker]: Timeout calling "onTaskUpdate"` appears in **3 of 4 pinned
runs and 0 of the first 2-worker run**, is reported by vitest under `Unhandled Errors`, and is
attached to **no test**. It forces exit 1 on its own — proved by an earlier run with **0 failed
tests** and exit 1 — but it never adds a named failure. The distinction is the whole point: a counter
of failed tests cannot see this shape at all, which is the same lesson (h) records from the other
direction.

**What the worker-count number says, now that both counts are measured.** 3 of 4 runs at four workers
against **1 of 2 at two**, so the shape is NOT gated on the pinned count and **configuration is not the
argument**: lowering the workers did not remove it, it reappeared. The rate is also not explained by
duration, which is the competing hypothesis and it dies on the same data — the 1806.22 s run carried
**zero** occurrences while the shorter 1731.64 s run carried one, so "it fires on the slowest run" is
excluded rather than merely unproven. With N=6 (4 at four workers, 2 at two), a per-run rate around
four in six is what the runs show, but the two counts are statistically indistinguishable at these
sizes and **no causal mechanism is established**. The classification is therefore unchanged and now
measured on both sides: **a rare, intermittent, host-level worker-RPC stall that surfaces at either
worker count, is independent of the tree, and never adds a named failure — a SECOND SHAPE, never a
fourth named failure.** The 30 m cost of a 2-worker run is stated beside it (`1806.22 s` and
`1731.64 s` against `879.20 s` and `1099.34 s` at four), so nobody reaches for the lower count on the
strength of this measurement alone.

#### (e) Provenance of the three: read from ancestry, not inferred

`6a1274f1` ("feat(foundation): compile the shared bottom layer under the strict flags") added BOTH
`tsconfig.foundation-strict.json` and the `node scripts/pnpm-invocation.ts run typecheck:foundation`
line to `.husky/pre-commit`. It is an ancestor of `3dd99889`, of main `33f10f28` and of this head, and
**it is NOT an ancestor of `a75a7ae0`** — where the hook tail was still `[run fallow:ci, exec tsc
--noEmit]` and `tsconfig.foundation-strict.json` did not exist. That is the whole explanation of why
L19's baseline looked clean while this one does not: **the red was already latent, and `a75a7ae0`
predates the commit that made it fire.** Reading the ancestry is what turned a plausible story into a
fact; inferring it from run dates would have produced the wrong one.

The two mechanisms are worth keeping because both are the tidy-looking form that stopped catching
something: the hook guard pins the hook's gate TAIL rather than the presence of a bare `pnpm`, so an
appended line displaces it; and `readRepositoryJson` performs a strict `JSON.parse` over a format that
permits comments by design, so a LEGAL file is rejected by the reader rather than a path target
failing to resolve.

#### (f) What the measurement did not expect to find, and did not fix: one defect in two files

`pnpm run typecheck:tests` on this head reports, beside the pre-existing `web-error-redaction` (F2):

```
test/topology-cost-bound.test.ts(401,36): error TS2322: Type
'(statement: Parameters<DatabaseHandle["execute"]>[0]) => PgRaw<postgres.RowList<Record<string, unknown>[]>>'
is not assignable to type '<TRow extends Record<string, unknown> = Record<string, unknown>>
(statement: string | SQLWrapper) => Promise<RowList<Assume<TRow, Row>[]>>'
```

`db` comes from `createKgPostgresHarness` (`test/fixtures/kg-postgres.ts:235`). **A first reading of
this defect was WRONG and is recorded because it was wrong**: it claimed
`test/topology-reconcile-vs-projection.test.ts:554` compiles only because it carries a baseline
allowance for the same TS2322, which would have made the allowance the defect's camouflage. Reading
`test-typecheck-baseline.json` shows **no entry for that file at all**, and `tsc -p tsconfig.test.json`
reports nothing against it, so the sibling compiles CLEAN. The two files differ in one visible way:

```ts
// topology-reconcile-vs-projection.test.ts:554 — the arrow is INLINE in the typed literal
const handle: DatabaseHandle = {
  execute: (statement) => { statements += 1; return db.execute(statement as never); },
  transaction: (work) => db.transaction(work),
};

// topology-cost-bound.test.ts:401 as written — the arrow was HOISTED out of it
const execute = (statement: Parameters<DatabaseHandle["execute"]>[0]) => { … };
const handle: DatabaseHandle = { execute, transaction: (run_) => db.transaction(run_) };
```

`PgRaw<T>` extends `Promise<T>` in postgres.js's typings, so the harness does present what the
contract says it presents and nothing about it is a lie. What the hoisted form loses is the
CONTEXTUAL TYPE: the standalone `const` has an explicitly typed parameter but no annotated return, so
its return is inferred as `PgRaw<RowList<Record<string, unknown>[]>>`, and that no longer satisfies
the generic `<TRow>(statement) => Promise<RowList<Assume<TRow, Row>[]>>` the port declares. **The
defect was a lost context, not a lying source** — which is why the fix is to restore the context (the
inline arrow the proven sibling already uses) and not to widen the contract, add a cast or record an
allowance. Fixed and verified: `pnpm run typecheck:tests` now reports only the pre-existing
`web-error-redaction` (F2), and `topology-cost-bound.test.ts` is gone from the list.

**What this does not explain.** `test/genesis-emission.test.ts` was reported to carry the same TS2322
on main; on this head it does not, and it holds no hoisted `const execute` of this shape. So if that
diagnostic persists on main it is a DISTINCT site with its own lost type, and it must be diagnosed
where it appears rather than assumed to be this one. The measurement above is the only place the two
were ever treated as one defect, and that was the error.

**RETIRED, and recorded as retired rather than left as a phantom.** Merging main `5111d95d` into this
branch makes it checkable at the merged tip (`68e59014`): `test/genesis-emission.test.ts` carries
**zero** entries in `test-typecheck-baseline.json` and `tsc -p tsconfig.test.json` reports **nothing**
against it, while `pnpm run typecheck:tests` names only the pre-existing `web-error-redaction` (F2).
The diagnostic disappeared because T14's split moved the measurement it depended on out of that file —
a diagnostic retired by a SPLIT is retired, and a list that keeps naming it is a list nobody can trust
to be current.

#### (g) An operating rule that follows from (d), and not a footnote

**On this host the gate of record is not a reliable pass/fail signal while the stall is unexplained.**
A run can carry the worker-RPC timeout, finish with every test passing, and still exit 1; and a run can
carry it and exit 1 with three named failures that have nothing to do with it. So **any claim that the
gate is green must state whether the run carried the stall** — a green that does not say so might be a
stalled run that happened to finish clean, and a green nobody can re-read is not evidence. The same
obligation runs the other way for a red: name the failures and say whether the stall was present, or
the reader cannot tell a regression from a stall. This is the counter-lesson to (d) stated as an
instruction rather than a warning.

**S# covered: none, and claimed for none.** This entry is a measurement of the gate of record and of
one adjacent type defect; it changes no behaviour, no event type and no criterion. S7 stays **(ii)**
exactly as L22 states it, with F11 UNMEASURED, and F7's source half closed — nothing here reopens
either.

### L24 — F12 MEASURED (the backstop really does own it, and the mutant proves it), and F13/R1/R2: the membership was a CALLER'S set and is now ONE derivation

This entry executes the two pins the Manager ordered after the post-seam unit — **F12** (an untouched
source loses an edge when its TARGET loses membership) and **R1/R2** (the membership a post-seam
rewrite is judged against) — and it records two findings the measurements produced, **F13** and
**F14**, neither of which is fixed here.

#### (a) F12 — the mechanism was established by READING, and is now a measurement BOTH cases

The claim L22 left open: `resolvedTargets` is a membership test, so orphaning a target empties an
untouched page A's resolution without a byte of A moving, and merging B into B' does not retarget A
either. A is not handed, so the SOURCE states nothing for it; `reconcile` does, because
`reconcileFacts(request.pages, …)` is handed the WHOLE index and derives `vanished` from
`log \ index`.

`test/index-membership-f12.test.ts`, on a real Stack through the real resolution seam and the
production port. Each case states the edge in a first run, then stages the target's RETIREMENT —
the row ORPHANED, which is what makes the index drop it — and runs with the source page NOT handed
and not written:

```
[f12-orphan] A's edge to the orphaned B, newest fact: {"type":"LinkWithdrawn","genesis":true} | index=[]
[f12-orphan] projection=0 current edge(s) | index=0 | rows=[]
[f12-merge] A→B newest fact: {"type":"LinkWithdrawn","genesis":true} | projection=0 | index=0 | rows=[]
```

Asserted in the order the brief named, so a failure says WHICH claim broke: the withdrawal is in the
log (`LinkWithdrawn`, `genesis: true` — the BACKSTOP's provenance, never a rewrite's); the
projection's current edge set equals the resolver's index in BOTH directions (via the index's own
source, `createResolverPageSource`, and the same membership the emitter uses); and A's stored body is
BYTE-IDENTICAL to what it was before the run — the point of F12. The merge case additionally asserts
that A is NOT silently retargeted onto the page that absorbed B (no `A -> B'` row and none in the
index), and it stages the ORPHANED ROW beside the `ConceptMerged` fact, because the production orphan
pass does both and a case that only stated the fact would still resolve B.

**THE MUTANT, which is why this case exists.** The narrowest change that stops the withdrawal being
stated — only a VANISHED source may have its edges closed by reconciliation:

```diff
     for (const [key, edge] of folded.edges) {
       if (!edge.valid || wanted.has(key) || sourced.has(edge.fromSlug)) continue;
+      // MUTANT (F12): only a VANISHED source may have its edges closed here.
+      if (pages.some((page) => page.slug === edge.fromSlug)) continue;
```

```
[f12-orphan] A's edge to the orphaned B, newest fact: {"type":"LinkEstablished","genesis":false} | index=[]
[f12-merge] A→B newest fact: {"type":"LinkEstablished","genesis":false} | projection=0 | index=0 | rows=[]
 → A's WITHDRAWAL is in the log, and it is the backstop's, not a rewrite's:
   expected { type: 'LinkEstablished', …(1) } to deeply equal { Object (type, genesis) }
 → the log no longer holds A's edge to the merged-away B:
   expected 'LinkEstablished' not to be 'LinkEstablished'
 Test Files 1 failed | Tests 2 failed | 3 passed (5)
```

The three Pin B cases stayed GREEN under it, so the red is attributable to F12 and not to noise.
Restored byte-exactly (`sha256sum` `b4efc3a2…` before and after) and re-run for the GREEN quoted
above. **THE MERGE CASE ALSO GOES RED under the mutant, and that corrects a reading I held while
writing it:** the merge closes the PROJECTION's interval, but the log's edge stream still says
`LinkEstablished`, so the merge alone does NOT keep the log honest for A's edge. The backstop owns
both cases' statements; the merge owns only the table.

#### (b) R1 — MEASURED FIRST, and it REPRODUCED

The pre-fix set was the page SCAN listing (`page-scan-source.ts:83-91` keeps orphaned rows on
purpose) while the resolver's index drops them. Staged exactly that: a page whose `[[Gamma]]` is
repairable and a `gamma-topic` that is ORPHANED. Driven through `repairAndApplyLinks` with the
production seams. With the pre-fix membership restored as the port's derivation:

```
[r1-repair] repaired body="\n\nAlpha Topic cites [[gamma-topic|Gamma]] here.\n" | artefact=["gamma-topic"] |
  facts=[["LinkEstablished","concepts/alpha-topic -> concepts/gamma-topic",false]]
 → no edge for a target the resolver's index does not hold: expected [ [ 'LinkEstablished', …(2) ] ] to deeply equal []
```

**So R1 is a REPRODUCTION and not an inference:** a repaired link onto an orphaned slug states an
edge the index does not hold, and the topology diff then reports it — `log_not_in_index=1` on the two
F12 cases in the same run, because the test's index side went through the same defective derivation.
Four failures, every one of them a membership failure; **R2 stayed GREEN even then**, which is
part (d).

#### (c) THE FIX — one derivation, and the PORT owns it (not two sets, one per site)

The Manager's requirement forbade the site-level fix (the index's slugs at the repair site,
`pageSet.ids` at the review site): two sets that agree today are the defect one level up. The first,
PREFERRED shape was available and is what shipped — **no compile stage supplies a membership at
all**:

- **One rule, one module.** New `packages/wiki/src/compiler/index-membership.ts` states `isIndexMember`
  (a title, and not orphaned) and `indexMembershipOf` (the slugs). The resolver's index is built
  through the rule (`indexFromSource`), and its own `known` is `indexMembershipOf(titleIndex)`.
- **One source.** New `createIndexMembershipSource(db, stackId)` in `page-scan-source.ts` reads the
  SAME rows the index is built from, UNFILTERED, and narrows them through the same rule. Filtering in
  the query would have been a second copy of the rule; narrowing unfiltered rows is why a later
  WIDENING of that listing cannot change the membership.
- **The port derives it.** `PageTopologyRewrite` LOST its `known` field. `createPageTopologyEmitter`
  loads the membership itself, LAZILY and at most ONCE per emission scope, and only when a
  `rewrite`-form request arrives — so the resolver's path, which supplies its whole link set, pays
  nothing (the F10 volume case still reports `statements: 1`). `link-repair` and `link-review` no
  longer see a membership: `RepairRun.known` is gone and `applyEdits`/`writeAndState` lost the
  parameter. A site cannot supply a different set because it never has one.
- **Non-reproduction, pinned as WHY.** The mutant in (b) IS the reopen mechanism — dropping the rule
  and returning the listing — and the last case of the file pins the identity directly: over a
  corpus that CONTAINS an orphaned row, the port's membership equals the resolver source's page set
  and excludes the orphan, while the orphan is demonstrably present in the listing. A future edit to
  `page-scan-source.ts` that widened the listing therefore reopens nothing, and one that dropped the
  rule goes RED on that assertion by name.

#### (d) R2 — the verdict is "cannot differ", MEASURED under the worst membership

The review site supplied `pageSet.ids` (unfiltered), and it cannot leak an orphaned target, for a
reason that is structural rather than lucky: `wrapMention` only INSERTS a wikilink, so the after
body's link set is a superset of the before body's, and the only target it adds is the ARTICLE's own
slug — a page this run's generation wrote, which exists and is not an orphan (the orphan pass runs in
generation, before this stage, and a superseded alias is not one of the run's articles). The derived
delta is therefore `{article} \ before` and `∅`, whatever the membership says.

Pinned as its own case, and measured in BOTH membership states: a page that already links an
ORPHANED page and also holds a plain mention of the article, edited through the real review stage
with a stubbed verdict. Under the pre-fix membership the log gained exactly
`[["LinkEstablished","concepts/alpha-topic -> concepts/delta-topic",false]]` and never the orphan's
edge; under the fix it gains the same single fact. After the fix the REASON moves — the orphan is now
in NEITHER side of the delta because the port's membership excludes it — and the pin asserts the
OBSERVABLE (the article's fact present, the orphan's absent, the body's `links` still holding both)
so it survives either reason. The structural argument is recorded as the second line of defence it
now is, not the first.

#### (e) TWO FINDINGS THE MEASUREMENTS PRODUCED, reported and NOT fixed

- **F13 — an edge to a RETIRED identity lives in `wiki.pages.links` and never in the log, by design,
  and the pages-side comparison does not say so.** After the fix, the repaired body still holds
  `[[gamma-topic|Gamma]]` and `pages.links` still holds `gamma-topic`, while the log states nothing:
  the link names a page the index does not hold, so it is not an edge (S6). That is D1's declared
  split — `pages.links` is a rendered artefact, the event is the topology — but the pages-side diff
  T13/L22 use compares the log against `pages.links` filtering the FROM page only, so over a corpus
  containing such a link it would report `pages_not_in_log` forever. Either the pages-side comparison
  should narrow TARGETS through the same membership, or S7's pages half must state that a link to a
  retired identity is render-only. **Named, not fixed: it changes what a comparison asserts, which is
  the Manager's call and not this unit's.**
- **F14 — a MERGE in the same emission scope does not close its incident edges in the SCOPE's `held`
  map, so the same run's reconcile states a redundant `LinkWithdrawn`.** Measured in the F12 merge
  case: `ConceptMerged` is appended through the run's own port, the projector closes the interval,
  and the next reconcile in the SAME scope still states `LinkWithdrawn` (backfilled) because
  `stateAppended` mirrors only the two link events while `loadWikiStreamVersions` closes incident
  edges on a retirement (T13's fix). The projection is unaffected (`projection=0`, `rows=[]`); the
  LOG gains a fact that justifies nothing — T13's advisory-B class, one level down at the incremental
  state instead of the loaded fold. **Named, not fixed: it is T13's rule and needs its own pin.**

#### (f) Validation, quoted

- `corepack pnpm exec vitest related <the seven changed sources, the new test and the fixture>` —
  **Test Files 368 passed (368) · Tests 2060 passed (2060)**, after the duplication fix below.
- `corepack pnpm run lint` — `ESLint ratchet: 2543 files scanned; 550 baseline violations in 392
  files across 417 rule/file entries; no regression.` No baseline edit, no suppression, no cast, no
  `ts-expect-error`; the new rule module and the new test file are both far inside `max-lines`.
- `corepack pnpm exec tsc --noEmit` — exit **0**. `pnpm run typecheck:tests` — ONLY the pre-existing
  `packages/wiki/src/ingest/web-error-redaction.test.ts` diagnostic (F2).
- `FALLOW_BASE=d5173379 bash scripts/fallow-ci.sh` — first run reported **4 duplication introduced**
  (my new suite restated the case lifecycle, `inScope`, `stageStoredPage`/`storedRowOf` and
  `edgeFacts` that the two sibling suites already carried). REMOVED, not suppressed: new
  `test/fixtures/wiki-case.ts` owns them, and `post-seam-emission.test.ts` and
  `topology-reconcile-vs-projection.test.ts` now consume it — the same correction L22 recorded for its
  own setup. Re-run: `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d5173379
  (verdict pass; 2 dead-code, 0 complexity, 0 duplication inherited, not counted)`.
- NOT run, deliberately: the whole suite (`turbo run test`) — L23 already measured the gate of record
  on this host and its three named reds are pre-existing. Nothing in `packages/llmwiki-kg/**`,
  `packages/foundation/src/graph-events/**`, the DDL, the viewer, `.github/**` or the
  declaration-residual fields was touched.

**S# covered: S6 and S7.** S6 — "el resolvedor de enlaces … un enlace que no resolvio no es una
arista" — is now true for the three post-seam paths too, which is exactly where it was false: a
repaired mention naming a RETIRED identity is not an edge, and the membership that decides it is the
resolver's index rather than a listing a stage happened to hold. S7 — the acceptance criterion — gains
its last unmeasured mechanism: F12 is a MEASUREMENT on both cases, with the mutant as its red line, so
the criterion's index half no longer rests on a reading. S7's PAGES half gains a named limit, F13,
recorded rather than absorbed; nothing here narrows the criterion or reopens L21/L22/L23.

### L25 — F14 measured, pinned by ORDER, and the mutant proves it — then the host HOLD stops the broad run (S6, S7)

This entry executes **F14**, the finding L24(e) recorded: a merge in the SAME emission scope does not
close its incident edges in the scope's `held` state, so the same run's reconcile states a
`LinkWithdrawn` that justifies nothing. **There is no T-row for it and none is created here**: F13 and
F14 were recorded as FINDINGS, and turning one into a task is the Manager's call, not this unit's.
**The row this work would have closed is therefore named F14, and it is NOT marked done.**

#### (a) THE MEASURED FACT SEQUENCE FIRST, before any production change

The sequence was measured on the real Stack, through the real resolution seam and the production port,
with the pin's own case still unedited at HEAD's behaviour — the run below is the FIRST thing this unit
did, and its printed line is the measurement, not a reconstruction. Corpus: `alpha-topic` links
`beta-topic`; `beta-topic` merges into `vector-database`; the source is never handed again.

```
[f14-merge] the establishing run's facts: ["ConceptDeclared concepts/alpha-topic (backfilled)","ConceptDeclared concepts/beta-topic (backfilled)","ConceptDeclared concepts/vector-database (backfilled)","LinkEstablished concepts/alpha-topic -> concepts/beta-topic"]
[f14-merge] the run's facts, in order: ["ConceptMerged concepts/beta-topic","LinkWithdrawn concepts/alpha-topic -> concepts/beta-topic (backfilled)"] | log=[] | projection=[]
```

So the sequence the log actually contains for a same-scope merge, in order, is:

1. `ConceptMerged concepts/beta-topic`
2. `LinkWithdrawn concepts/alpha-topic -> concepts/beta-topic (backfilled)`

**And `log=[] | projection=[]` is why the second one is redundant rather than merely late:** the merge
already closed the interval in the projection, and the fold's own current-edge set — the answer the
emitter compares every fact decision against — holds NOTHING for this corpus. The fact is therefore a
statement about an edge the log itself does not consider current. The mechanism is exactly L24(e)'s
reading: `ConceptMerged` was appended through the run's own port, `stateAppended` mirrored only the two
link events, and `loadWikiStreamVersions`'s closure (T13's fix) was not mirrored at the incremental
state — so the withdrawal sweep, `folded.edges` in `log \ index`, still saw the edge as held.

#### (b) THE PIN — the ordered SEQUENCE, asserted, not a set and not a count

`test/index-membership-f12.test.ts`, new sixth case, *"advances the scope's held state on a
SAME-SCOPE merge, so the run states ONE fact (F14)"*. The merge and the reconcile that follows it share
ONE `createPageTopologyEmitter` instance, which is the whole case, and the assertion is the exact array:

```ts
expect(stated, "one state change advances the log STATE once: the merge, and NO redundant withdrawal")
  .toEqual(["ConceptMerged concepts/beta-topic"]);
expect(log, "the merge closed A's edge in the log's own state, so nothing is left to withdraw").toEqual([]);
expect(projected, "and the projection closed the same interval in the same state change").toEqual([]);
```

`stated` is `factSequence()` — a NEW reader in this file that returns EVERY `wiki` fact of the Stack in
`seq` order as `eventType subject`, with `(backfilled)` when `metadata.genesis` is set — sliced past the
establishing run's facts. **Order and ABSENCE are the claim**: a second withdrawal reappearing at any
position fails the array, and trading one fact for another fails it too, which a count of `LinkWithdrawn`
rows would not do. The two companion assertions keep the absence from being vacuous: `log` is the
emitter's own fold (`loadWikiStreamVersions`) and `projected` is a rebuild of `wiki.page_links`.

**RED, observed before any production change** (same case, unedited at HEAD's behaviour):

```
AssertionError: one state change advances the log STATE once: the merge, and NO redundant withdrawal: expected [ …(2) ] to deeply equal [ 'ConceptMerged concepts/beta-topic' ]
- Expected
+ Received
  [
    "ConceptMerged concepts/beta-topic",
+   "LinkWithdrawn concepts/alpha-topic -> concepts/beta-topic (backfilled)",
  ]
```

#### (c) THE FIX — one state change, one advance, and the rule is the projection's own

`closeIncidentEdges` is now stated ONCE (`topology-events.ts`, exported): close every edge the log
currently holds that is incident to a page whose identity ended, in EITHER direction, and RETURN what
was closed. The fold's `foldNodeState` calls it, so the projection's rule (`retireNode`,
`topology-projection.ts`) and the fold cannot drift; the emission scope's `markNodeState` calls the SAME
function and advances its derived per-page `held` index **from what that one call closed** — never from a
second scan, never from a second copy of the rule. That is what "the projection interval close and the
scope's `held` advance once together" means in code.

**The guard stays the fold's and the projector's: a retirement ends the edges of a node the log
CURRENTLY declares.** An identity with no interval to end closes nothing — the unconditional close is
the divergence in the other direction, and T13's third case already pins it.

#### (d) THE MUTANT — only the held advance reverted, and the pin goes RED on an ASSERTION

```diff
   const current = folded.nodes.get(key)?.current === true;
   folded.nodes.set(key, { slug, current: !retired });
-  if (input.type !== "ConceptMerged" || !current) return;
-  // The derived per-page index is advanced from WHAT WAS CLOSED, never by a second scan of its own.
-  for (const edge of closeIncidentEdges(folded.edges, slug)) {
-    folded.held.get(edge.fromSlug)?.delete(edge.toSlug);
-  }
+  // MUTANT (F14): ONLY the held advance is reverted. The fold's close — the projection's own
+  // interval close — stays in place, so nothing else about the state change moves.
+  void current;
+  void closeIncidentEdges;
```

```
[f14-merge] the run's facts, in order: ["ConceptMerged concepts/beta-topic","LinkWithdrawn concepts/alpha-topic -> concepts/beta-topic (backfilled)"] | log=[] | projection=[]
 × advances the scope's held state on a SAME-SCOPE merge, so the run states ONE fact (F14)
   → one state change advances the log STATE once: the merge, and NO redundant withdrawal: expected [ …(2) ] to deeply equal [ 'ConceptMerged concepts/beta-topic' ]
+   "LinkWithdrawn concepts/alpha-topic -> concepts/beta-topic (backfilled)",
 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 27 passed (28)
```

**It is an ASSERTION failure, not a timeout, and it is the only failure in the three files** — the F12
orphan case, the F12 merge case, the other four cases of that file and all eleven of
`test/genesis-emission.test.ts` stayed green under it, so the red is attributable to F14 and not to
noise. Restored byte-exactly afterwards (`sha256sum -c` `d05aebb9…` OK, `diff -q` identical); an earlier
mutant of the same shape was observed the same way before the fix was narrowed (see (e)).

#### (e) THE FIRST CUT WAS WRONG, it was measured, and the narrowing is recorded rather than hidden

The first version closed incident edges on BOTH retirements. That is the fold's rule, and it is the
WRONG rule at the incremental state, measured as a real regression on an existing assertion — not on a
count, and not on a timeout:

```
FAIL  test/resolver-emission.test.ts > emits no edge for a target the resolver's index does not hold
AssertionError: a target the index does not hold is not an edge: expected [] to deeply equal [ [ 'LinkWithdrawn', …(2) ] ]
- [ [ "LinkWithdrawn", "[\"concepts/alpha\",\"concepts/beta\",\"links-to\",null,null]", false ] ]
+ []
```

**Why it is a regression and not a preference:** a `ConceptDeprecated` is stated BY reconciliation, in
the same pass that decides the edges of the page it is deprecating, and those edges are decided from the
state as it stood BEFORE the deprecation (`reconcileFacts` computes every fact before anything is
appended). Its incident edges are closed by their own `LinkWithdrawn` facts — the sweep's for a page no
stage hands, the source's for a page a stage does, which is T12's two-fact rule. Closing them at the
deprecation erased the statement the pass was about to make, so a vanished page's edge went unstated.

The narrowing is therefore about WHEN the retirement reaches the log, not about which event is
"special": a `ConceptMerged` is stated by the compile's orphan pass BEFORE the resolution seam, so this
run's reconciliation and deltas read a fold that has already applied it, and the scope catching up is
the fix; a `ConceptDeprecated` arrives mid-pass and its edges are that pass's own business. Both
directions are now pinned — the merge by (b), the vanishing page by
`test/genesis-emission.test.ts`'s two-fact case and `test/resolver-emission.test.ts`'s
"emits no edge for a target the resolver's index does not hold", which the narrowing restores.

#### (f) THE TWO REGRESSIONS THE BRIEF NAMED, as last observed

- **F12 MERGE CASE — green, and it needed a RECALIBRATED MEASUREMENT that is recorded as such.** Before
  this unit it asserted `expect(newest?.type).not.toBe("LinkEstablished")` over the newest EDGE fact,
  which is a measurement of how the closure happened to be stated. With F14 fixed the merge closes the
  edge through the retirement, so the raw newest edge fact is the establishment again and the old
  assertion went RED: `the log no longer holds A's edge to the merged-away B: expected 'LinkEstablished'
  not to be 'LinkEstablished'`. The CLAIM did not move — the log does not hold the edge — so the
  measurement did: `expect(held, "the log no longer holds A's edge to the merged-away B").not.toContainEqual([wikiPageId(SOURCE), wikiPageId(TARGET)])`
  over the fold's current-edge set, printed as `[f12-merge] A→B newest edge fact: {"type":"LinkEstablished","genesis":false} | log=[] | projection=0 | index=0 | rows=[]`.
  Its other assertions are untouched (bytes unmoved, projection = index in both directions, no silent
  retarget). **What keeps it a correction and not a legalisation:** the ORPHAN case below still asserts
  the `LinkWithdrawn` BY PROVENANCE as its own claim, so the backstop's statement is still pinned where
  no retirement explains the closure.
- **ORPHAN CASE — UNCHANGED, before and after, byte for byte.**
  `[f12-orphan] A's edge to the orphaned B, newest fact: {"type":"LinkWithdrawn","genesis":true} | index=[]`
  and `[f12-orphan] projection=0 current edge(s) | index=0 | rows=[]`. The BEFORE capture is the run made
  before any production change; the AFTER capture is identical in every character, and the case passed
  in every run of this unit, including under the mutant.

#### (g) Validation — HARVESTED BEFORE A HOST-WIDE HOLD, and what is withheld

Nothing below was obtained by re-running anything after the hold. In the order observed:

1. `test/index-membership-f12.test.ts` at HEAD's behaviour, pin present, no production change —
   **`Test Files 1 failed | 5 skipped (6)`**, the measurement and RED of (a)/(b).
2. The same file after the fix, before the F12 recalibration — **`1 failed | 5 passed (6)`**, the RED of
   (f) and the GREEN of the pin: `[f14-merge] the run's facts, in order: ["ConceptMerged concepts/beta-topic"] | log=[] | projection=[]`.
3. The same file after the recalibration — **`Test Files 1 passed (1) · Tests 6 passed (6)`**.
4. `vitest related topology-emission.ts topology-events.ts test/index-membership-f12.test.ts` —
   **`Test Files 3 failed | 329 passed (332) · Tests 3 failed | 1828 passed (1831)`**. One of the three is
   the REAL regression of (e) (`test/resolver-emission.test.ts`, 155 ms, assertion). The other two are
   30-SECOND TIMEOUTS in suites this diff does not reach — `test/okf-mcp-stdio.test.ts` (31213 ms) and
   `test/viewer-query-frontmatter.test.ts` (30027 ms) — and are classified CONTENDED below.
5. After the narrowing, `test/index-membership-f12.test.ts test/resolver-emission.test.ts
   test/genesis-emission.test.ts` — **`Test Files 3 passed (3) · Tests 28 passed (28)`**.
6. The mutant of (d) over the same three files — **`Test Files 1 failed | 2 passed (3) · Tests 1 failed | 27 passed (28)`**, assertion only.
7. The topology family over the shared code — `test/topology-reconcile-vs-projection.test.ts`,
   `test/topology-node-diff.test.ts`, `test/topology-projection-diff.test.ts`,
   `test/concept-merged-emission.test.ts`, `test/topology-cost-bound.test.ts`,
   `test/post-seam-emission.test.ts`, `test/markdown-byte-identity.test.ts` and the module's own
   `topology-events.test.ts` — **`Test Files 8 passed (8) · Tests 44 passed (44)`**.

**WITHHELD AT THE TIME OF WRITING, and not to be read as passing:** the re-run of the `vitest related`
population (its first run carried two contended timeouts, so its 329/332 is not a clean statement) and
**the gate of record**, which was never started in this unit. **L26 SUPERSEDES the rest of this list,
not falsifies it:** the focus file, `tsc --noEmit`, `pnpm run lint` and `scripts/fallow-ci.sh` were
executed afterwards in window 1 and are green — and every item named here was withheld when it was
written. The unit is therefore **PARTIAL on validation breadth, COMPLETE on the mechanism and its red
line**, and the missing runs are a window the Manager owns, not a defect this entry hides.

**Trustworthy (assertion-shaped, and fast per case — 89–307 ms in every case quoted above):** (1)-(3),
(5), (6) and (7) are assertion results; the measurement of (a) is a printed sequence, not an inference.
**Contended (timeout-shaped):** the two 30-second timeouts of (4) and nothing else. No assertion in this
unit failed for a timing reason, and no timeout was ever read as evidence about this diff.

**S# covered: S6 and S7.** S6 — *"Quien emite: El resolvedor de enlaces, en el momento en que resuelve
una mencion a un destino. Ahi esta el contenido semantico: un enlace que no resolvio no es una arista.
pages.links pasa a ser proyeccion de esas resoluciones."* — is the reason a `LinkWithdrawn` for an edge
a merge already closed is not a fact anyone observed: the emitter states what IT resolved and what the
LOG holds, and the log's own state said the edge was gone. S7 — *"Criterio de aceptacion: La topologia
reconstruida tiene que ser identica a la que el resolver produce hoy, y el render de paginas tiene que
seguir dando el mismo markdown."* — is why the redundant fact matters at all: the topology was identical
before and after it, so no diff could ever have caught it; the pin is the FACT SEQUENCE, which is the
only place the difference existed. **S1-S5 and S8 are untouched, no event type, payload, table, DDL,
script, resolver or projector changed, and the S4 record (five of six produced, `SourceAttached` the
only declared-not-produced type) is unchanged with it.**

#### (h) THE RE-POINT of the F12 merge measurement, with BOTH wordings and why it moved

The recalibration in (f) is a moved measurement, and it is recorded here as a word-for-word pair so a
reader does not have to reconstruct it from a summary.

- **The OLD assertion text, replaced:** `the log no longer holds A's edge to the merged-away B`,
  measured as the newest EDGE fact on the stream, `expected 'LinkEstablished' not to be
  'LinkEstablished'` — i.e. `expect(newest?.type).not.toBe("LinkEstablished")`.
- **The NEW assertion:** the fold's current-edge set no longer holds A→B —
  `expect(held, "the log no longer holds A's edge to the merged-away B").not.toContainEqual([wikiPageId(SOURCE), wikiPageId(TARGET)])`,
  where `held` is `logEdges()`, the emitter's own fold over this Stack's log.
- **WHY the measurement had to move, said as the reason and not as the conclusion:** the merge now
  closes the edge through the RETIREMENT, so the old measurement was asking a question the fix had made
  unaskable — after the fix there is no withdrawal fact on that stream to find, because the closure
  belongs to the retirement rather than to a link fact, and no amount of looking at edge facts can see
  a closure that is not stated as one.
- **The defence is CHECKABLE, not argued.** The orphan case still pins the backstop's withdrawal BY
  PROVENANCE — `[f12-orphan] A's edge to the orphaned B, newest fact: {"type":"LinkWithdrawn","genesis":true} | index=[]`
  — in the one shape where no retirement explains the closure. That is what separates a moved
  measurement from a legalised one: the mechanism the old assertion named is still asserted, by name
  and by provenance, on the case where it is the only explanation.
- **What makes it verifiable rather than trusting:** the probe the verifier should run is *"does the
  re-pointed assertion still have teeth with the merge closure removed?"* — take the closure out of the
  FOLD (`foldNodeState`, T13's rule, which is the `log=[]` half of the new assertion) and the F12 merge
  case must go RED, because the log would then claim the edge the projection closed. **NOT run in this
  unit, and stated as unrun.** What WAS observed, and is worth keeping because it shows the two pins are
  not the same claim: under the F14 mutant of (d) the F12 merge case stayed GREEN
  (`[f12-merge] A→B newest edge fact: {"type":"LinkWithdrawn","genesis":true} | log=[] | projection=0 | index=0 | rows=[]`)
  while the F14 pin went RED. The re-pointed assertion is therefore sensitive to the FOLD's closure, and
  the ordered-sequence pin to the SCOPE's — two different halves, each with its own red line.

#### (i) THE MERGE/DEPRECATION ASYMMETRY IS A NAMED DEPENDENCY, and it is NOT settled

The asymmetry of (e) — a `ConceptMerged` closes the incident edges in the scope's state, a
`ConceptDeprecated` does not — is recorded here as an OPEN DEPENDENCY rather than as a rule this unit
settled.

- **Both directions are pinned** (`Test Files 3 passed (3) · Tests 28 passed (28)`): the merge by the
  F14 pin, the vanishing page by `test/genesis-emission.test.ts`'s two-fact case and
  `test/resolver-emission.test.ts`'s "emits no edge for a target the resolver's index does not hold".
- **What the asymmetry actually rests on is FACT ORDER, not the event type.** A merge arrives BEFORE the
  resolution seam, so the run's reconciliation and deltas read a fold that has already applied it; a
  deprecation arrives MID-PASS, and its edges are closed by their own `LinkWithdrawn` facts, decided
  from the state as it stood before the deprecation because `reconcileFacts` computes every fact before
  anything is appended.
- **THE RISK, stated explicitly: a future change to WHEN a deprecation arrives would silently make the
  asymmetry wrong while the pins stay green.** Move the deprecation's append earlier (or decide the
  edges after it), and closing its incident edges here becomes correct while the current guard becomes
  the defect — and neither the merge pin nor the vanishing-page case would say so, because both describe
  today's ordering. Any change to the ordering of emitReconcile's appends or of the resolution seam
  must re-open this asymmetry deliberately.
- **And the one reason the symmetric version is known to be WRONG rather than merely untried** — recorded
  as its own sentence because it is evidence, not preference: **my first cut closed incident edges on
  BOTH retirements, and it broke the existing assertion `a target the index does not hold is not an
  edge` in `test/resolver-emission.test.ts` — `expected [] to deeply equal [ [ 'LinkWithdrawn', …(2) ] ]`.**
  The withdrawal the pass was about to state had been erased by the deprecation's closure, so a vanished
  page's edge went unstated. That failure is what the narrowing answers, and it is the reason this
  asymmetry is carried as a dependency of the ordering above rather than as a settled invariant.

#### State of this work unit, and what is still a DEPENDENCY of closure

F14 is committed as **ONE work unit** at **`226e170e88fb486dc6012bf4f32d224fac7715c2`**, one commit on
parent `c02e77e1`, **four files**, `465 insertions / 21 deletions`, with the pre-commit hook **GREEN in
CHANGESET mode** (`fallow:ci` with `FALLOW_BASE`, then `tsc --noEmit` and `typecheck:foundation`, both
silent) — and the commit message itself DECLARES the de-duplication unexecuted, so the checkpoint claims
no run it did not have.

The de-duplication that commit carries is a code motion in the test file: the same-scope merge setup —
`stageCorpus`, the establishing run, `port.merge`, the orphaned row, and the follow-up run through the
SAME port — is EXTRACTED into ONE helper, `stageSameScopeMerge`, which **asserts nothing (zero `expect(`
calls)** and returns the observations; each case's claims stay in its own case. The caps moved DOWN: the
file from **274 to 273 code lines** against 399, the largest case from **36 to 23 raw lines** (**26 to 21
code lines**) against 39, and the F14 case from **27 to 18 raw** (**25 to 17 code**). One behavioural
delta is named rather than buried: the F12-merge case now makes ONE extra `graph_events` SELECT — the
helper's baseline read — a read that mutates nothing.

**THE DEBT IS NAMED AGAINST THE SHA, and it is three items:** commit `226e170e` carries (i) the helper
extraction — **executed at `2026-12-10T22:59-05:00` in window 1: L26 SUPERSEDES this clause, which was
TRUE WHEN WRITTEN**; (ii) the breadth run (**still owed**) beside `pnpm run lint` and `fallow:ci` under
the base convention (j) — **both executed, see L26**; and (iii) the gate of record (**still owed**). A
checkpoint carries its own limitations in its own message, and its debt is named against the SHA rather
than left to be inferred from a green hook.

**Withheld under the host-wide hold, and therefore DEPENDENCIES OF CLOSURE, NOT PASSES:** the breadth run
of the `vitest related` population (its single attempt carried two 30-second timeouts in suites this diff
does not reach, so that attempt is not a clean statement either), `tsc --noEmit`, `pnpm run lint`,
`scripts/fallow-ci.sh`, and the gate of record, which was never started in this unit. Nothing in this
document's task table is marked done on the strength of anything withheld, and **no row for F14 exists to
mark**: the finding stays a finding until the Manager decides otherwise.

#### (j) THIS WORKTREE HAS NO REMOTES, so the fallow gates ran without a base unless one was named

`git remote -v` in this worktree is **EMPTY** — `git remote | wc -l` prints `0`, and there are no remotes
of any kind, not merely no `origin`. Therefore `fallow:ci` cannot resolve `origin/main`, and on the
blocked commit attempt it printed `fatal: 'origin' does not appear to be a git repository`, warned that
it had no base to name, and compared the **WHOLE TREE** without `--changed-since` — recorded here from the
hook's own output on that attempt, as relayed by the Manager; it was **not** re-run in this unit, and this
paragraph is a record of that output and not a second measurement.

**A green or a red from that mode is a statement about the WHOLE TREE, not about the changeset.** That is
a different claim from the one the gate appears to make, and it is the same confusion that produced the
`fallow:ci` versus `fallow:kg` error one layer down: the command's name suggests a scope the run does not
have.

The consequence is recorded as the **rule for this clone**: `FALLOW_BASE` naming a **LOCAL** sha is
**MANDATORY** for the fallow gates here, not a workaround — environment variables reach pre-commit hooks,
so the base belongs in them. **The base ACTUALLY USED for `226e170e` was
`c02e77e1bbf398d816f188453226128b37ef376b`**, the full local sha of `HEAD` at commit time, and the reason
a LOCAL sha is required is unchanged: there is no remote, so no `origin/main` exists to name.

**That base was accepted, and `fallow:ci` STILL printed its vacuous-base warning** — which is a fact about
the WARNING and not about the gate: `refuse_vacuous_base` (`scripts/fallow-ci.sh:123`, git-only test at
`:132`: `merge-base(ref, HEAD)` equals `HEAD`) cannot see a dirty index, so it warned about a comparison
that was in fact not vacuous. **The warning was a FALSE ALARM ABOUT THE COMPARISON**, never a report of a
vacuous gate.

**THE COUNT IS NOW A READ, NOT AN INFERENCE, and the mechanism is two lines long.**
`scripts/fallow-ci.sh:148` runs the analyzer in JSON mode and pipes it into the checker —
`./node_modules/.bin/fallow --root . audit --format json --gate new-only -q "$@" | node scripts/check-fallow-report.mjs`
— and `scripts/check-fallow-report.mjs:77` reads it:
`const compared = count(report.changed_files_count, "changed_files_count")`. It is used at ONE place,
`:78` (`if compared === 0 -> exit 2`), while the success line at `:83-86` prints the introduced/inherited
counters and `base_ref` and **never interpolates that count** — that is the entire gap: the value is
present and validated, it is simply not printed.

The reads, one per base, command shape `fallow --root . audit --format json --gate new-only -q --no-cache
--changed-since <base>`, stdout captured under `/tmp` (the one deviation from the gate's argv is
`--no-cache`, so the probe wrote nothing into the worktree):

- Base `c02e77e1bbf398d816f188453226128b37ef376b` — the base `226e170e`'s hook used:
  **`changed_files_count = 4`**, introduced **0 dead-code / 0 complexity / 0 duplication**, verdict
  **pass**. Corroborated by git independently of fallow: `git diff --name-only c02e77e1 HEAD | wc -l` → `4`,
  and `git diff --stat` → `+465/-21`.
- Base `bc5920ff770f6e458018e4b8e2dd8a6900f529e1` — `= git merge-base main HEAD`, the standing convention
  below: **`changed_files_count = 20`**, introduced **0/0/0**, verdict **pass**. Corroborated by
  `git diff --name-only bc5920ff HEAD | wc -l` → `20`.

**So the hook's exit 0 was over FOUR compared files and not over zero:** the refusal path was never reached
because the count was non-zero, and the count is READ rather than deduced.

**NAMED FOLLOW-UP, recorded and NOT done here — this unit is not authorised to change a gate:**
`scripts/check-fallow-report.mjs:83-86` does not print the compared count. Printing it is a
ONE-INTERPOLATION change to the success line and would remove this ambiguity permanently for every future
commit.

And one property of the tool bounds what these numbers can ever mean: **`fallow audit`'s JSON carries
`changed_files_count` but NO per-file path array**, so any future need to NAME the compared files requires
`git diff --name-only <base> HEAD` alongside it.

**THE STANDING CONVENTION, DECIDED AND NOT PROPOSED, as first stated — SUPERSEDED BY L26, and not
falsified by it:** on a branch with commits ahead of `main` it DID remove the collision; it simply does not
GENERALISE, because on `main` the merge-base equals `HEAD` again and reproduces the vacuous form the
convention was introduced to remove. The final form is `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` plus a
POST-COMMIT verdict with `FALLOW_BASE=HEAD^` — L26 records it and its reasons.**

```bash
FALLOW_BASE=$(git merge-base main HEAD)
```

Three reasons, each a property of that expression rather than a preference: the base-versus-`HEAD`
collision disappears, because the merge-base cannot equal `HEAD` once the branch has commits, so the
warning cannot fire; the number becomes the BRANCH's debt against `main` instead of one unit's; and it is
STABLE across units rather than re-derived per commit. **The accepted cost is exact: it reports the WHOLE
BRANCH's changeset rather than one unit's**, so a red under it must be attributed to a unit by reading the
paths it names and never by assuming the last commit is the culprit.

**And the framing is corrected, because it changes what safety here is:** "nothing pushed" is not a
discipline this unit honoured; in this clone it is a **PHYSICAL PROPERTY** — there is nowhere to push. The
safety comes from having no remote at all, which is worth recording precisely because it will not be true
in every clone, and a later reader must not infer from this entry that a push was declined.

**THE FIRST RELEASED WINDOW WAS REFUSED BY ITS OWN HOST SELF-CHECK, not spent.** At
`2026-12-10T22:53:19-05:00` swap stood at **4092 / 4095 MB** and loadavg at **7.16 8.69 14.79**, and a gate
of record from a FOREIGN worktree (`chore-merge-kg-slice-3`, `turbo run test --filter=// -- --maxWorkers=1`)
was in flight; **nothing of this unit ran** in that window, and the numbers are recorded from the window's
own self-check as relayed by the Manager — nothing was executed to re-measure them. The window is
classified **CONTENDED**, on the same rule this feature already applies: a result obtained beside another
measurement is not evidence about this diff. **The rule the next window's self-check must use is swap
ACTIVITY, not swap OCCUPANCY**, because occupancy may be STRUCTURAL on this host — `4092 / 4095 MB` with
`loadavg` falling is not the same condition as the same occupancy while pages are moving, and only the
latter starves a spawned suite.

### L26 — F14 verification window 1 — the helper executed, the static gates green, and two measurements about workers

This entry records the first verification window F14 got after the host hold. **The helper extraction was
executed at `2026-12-10T22:59-05:00` in window 1; L25's UNEXECUTED clause is SUPERSEDED by L26, not
falsified by it** — it was TRUE WHEN WRITTEN, and this document's own rule is that a Log describes what
was true when it was written (L19(e) applies the same rule to a stale count). Nothing else about the debt
changed — the breadth population and the gate of record are still owed (f) — and nothing here is claimed
beyond what a saved log or an analyzer's own JSON shows.

**Every string this entry quotes in backticks was read back against its source file with `grep -F`, and
the count is non-zero in the source AND in this document.** The strings that came from the window's report
rather than from a saved log are marked as such in place; a named limitation beats a citation that does
not resolve.

#### (a) THE FOCUSED RUN — TRUSTWORTHY, and it discharges debt item (i)

`corepack pnpm exec vitest run test/index-membership-f12.test.ts`, exit `0`, from
`/tmp/f14-focused.log`:

```
 ✓ test/index-membership-f12.test.ts (6 tests) 363ms

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Duration  7.47s (transform 1.89s, setup 21ms, collect 3.81s, tests 363ms, environment 0ms, prepare 94ms)

EXIT_STATUS=0
```

**SIX EXECUTED AND ZERO SKIPPED**, which is the half that matters: every case of that file is behind
`it.skipIf(!reachable)`, so a `skipIf` that had flipped would have printed a green population of zero
executed cases. The two cases that run through the extracted `stageSameScopeMerge` are named by the log's
own identity lines — `CLOSES an UNTOUCHED page's edge when its TARGET is MERGED away, without retargeting it (F12)`
and `advances the scope's held state on a SAME-SCOPE merge, so the run states ONE fact (F14)` — and their
evidence lines are, byte for byte:

```
[f14-merge] the run's facts, in order: ["ConceptMerged concepts/beta-topic"] | log=[] | projection=[]
[f12-merge] A→B newest edge fact: {"type":"LinkEstablished","genesis":false} | log=[] | projection=0 | index=0 | rows=[]
```

So the F14 pin still states ONE fact in the ordered sequence with the fold's current-edge set and the
rebuilt projection both empty, and the F12 merge case still reads an empty log beside an empty projection
— through the helper, not around it.

**DEBT ITEM (i) IS DISCHARGED:** the helper extraction moves from UNEXECUTED to **executed and green**.
The one behavioural delta L25 flagged — the F12-merge case's extra `graph_events` SELECT — is inside that
green run, so it is no longer a prediction.

#### (b) THE STATIC GATES — TRUSTWORTHY, with ONE of the three re-read from a file

- `tsc --noEmit` — **no output, rc `0`** (9.54 s). Window-reported; no log was saved for it.
- `pnpm run lint` — **rc `0`**, and the ratchet is RECORDED AS REPORTED BY THE WINDOW RATHER THAN QUOTED,
  because no log of it was saved: it reported 2543 files scanned, with 550 baseline violations in 392
  files across 417 rule/file entries, and no regression. The numbers are recorded; the sentence is not
  presented as a citation, because a citation this entry cannot resolve is worse than a stated fact.
- `FALLOW_BASE=$(git merge-base main HEAD) bash scripts/fallow-ci.sh` — **rc `0`, NO vacuous-base
  warning**, the SECOND exercise of what (j) first stated, and it holds **ON A BRANCH**; the `main` case is
  exactly why that convention was then SUPERSEDED — see (f). Its analyzer JSON
  (`/tmp/f14-fallow.json`) is a READ, not an inference:

```
"verdict": "pass"
"changed_files_count": 4
"base_ref": "c02e77e1bbf398d816f188453226128b37ef376b"
"head_sha": "baf2706a"
"duplication_introduced": 0
```

The base is `c02e77e1`, `head_sha` is `baf2706a`, **four files were compared** and the introduced counters
are zero — consistent with `git diff --stat main...HEAD`, which this session observed printing 4 files, 544
insertions and 21 deletions. **That is the comparison the earlier commit's hook could only infer;
here the count is read.**

#### (c) DOES `-- --maxWorkers=N` REACH VITEST — DEFINITIVE YES, TRUSTWORTHY

It was settled by a runtime probe, not by reading turbo's documentation and not by `--dry` (`turbo 2.11.10`
does not print passthrough arguments in a dry run, which is the reason the probe was needed at
all). From `/tmp/f14-turbo-probe2.log`:

```
//:test: $ vitest run --maxWorkers=notanumber
...
//:test:  Test Files  no tests
//:test:       Tests  no tests
//:test:      Errors  1 error
//:test:    Duration  2.89s (transform 86ms, setup 0ms, collect 0ms, tests 0ms, environment 0ms, prepare 0ms)
...
//#test:  ERROR  command (/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-wiki-topology-delegated/) /home/urgosxd/.local/share/pnpm/bin/pnpm run test --maxWorkers=notanumber exited (1)
```

The echoed command proves the flag reaches `vitest run`, and the failure proves vitest CONSUMES it
(`RangeError: Invalid array length`, from the fork pool sizing itself). **ZERO TESTS RAN** — the probe
never spawned a suite to completion — and the `--help` variant printed vitest's own help. The window
reports the probe's total wall time as 4.03 s inside a 10-second timeout.

**WHAT THAT MEANS FOR THE INSTRUCTIONS, in one sentence:** turbo forwarding post-`--` arguments is
MEASURED rather than assumed, so a `-- --maxWorkers=N` instruction was MECHANICALLY CORRECT — the value
genuinely reaches vitest and genuinely lowers the cap. **What was NOT correct was the arithmetic around
it:** the cap only binds when the run has more than one file to distribute, so a one-file run cannot
demonstrate it. **The flag works; the claim about it was overstated.**

**A DURABLE REGRESSION PIN FOR THIS PASSTHROUGH WAS PROPOSED AND NOT COMMISSIONED, for three reasons:**
(a) it is outside **S6/S7**, and this feature is closing rather than opening; (b) it is SPAWN-BASED
(`execFileSync` of `turbo run test`), which adds roughly **60 s** to a gate run that is already **~23
minutes** and memory-bound on this host; and (c) the question is now ANSWERED AND RECORDED, so the durable
protection against re-litigation is the record itself. **It belongs to whoever owns the turbo and CI
surface, not to this feature.** The probe, recorded so nobody re-derives it: `turbo run test --filter=//
-- --maxWorkers=notanumber` echoed `//:test: $ vitest run --maxWorkers=notanumber` and then failed, its
last line being `pnpm run test --maxWorkers=notanumber exited (1)`, with zero tests run, in 4.03 s under a
10 s timeout; plus the cheaper `--help` form, which printed vitest's own help in **733 ms**.

#### (d) THE WORKER COUNT — MEASURED, AND ITS CEILING IS PART OF THE RESULT

Dense sampling at 0.25 s across a 7.7 s run, **19 samples**, reported by the window: the maximum observed
is **TWO** vitest processes in any one sample — `node (vitest)` plus exactly one `node (vitest 1)` — and
`node (vitest 2)` never appears. The re-run behind those numbers is in
`/tmp/f14-focused-dense.log` (`Duration  7.70s`, `Tests  6 passed (6)`, exit `0`); the sampling counts
themselves are window-reported.

**AND THE MEASUREMENT CANNOT DISTINGUISH A CAP OF 4 FROM A CAP OF 2:** this run had ONE test file, and
vitest cannot use more than one worker for one file. So the session-long "two workers" claim is not
supported by any count taken today, and it is not refuted either — it is **unsettled at this ceiling**.
Settling it needs a MULTI-FILE run, and the gate window is where it will be sampled again.

#### (e) THE WINDOW IS BRACKETED, AND ITS OPENING IS DECLARED

**THE STANDING RULE, stated here as a rule and not as an excuse: A WINDOW IS VALID WHEN IT IS BRACKETED BY
TWO CLEAN READINGS, one before and one after the run, with the gap between the FIRST FAILING read and the
OPENING read stated.** This window's bracket, every reading window-reported:

| reading | when | what it held |
| --- | --- | --- |
| first — FAILED two items | `22:58:41` | a live foreign suite from `feat-kg-event-sourced-graph`, and available memory `3998 MB` — 2 MB under the line |
| opening — CLEAN | `22:59:22` | loadavg `2.25`, available `4135 MB`, zero suite processes, `vmstat` si/so `0/0` |
| the run | inside the bracket | 7.47 s |
| closing — CLEAN | after the run | loadavg `3.03`, available `4535 MB`, zero suite processes |

The gap between the first FAILING read and the opening read is **41 seconds**.

**WHY THE RULE IS THE BRACKET AND NOT "THE FIRST READING MUST BE CLEAN":** requiring a clean FIRST read
would discard a window that had just opened, and it would fail for reasons unrelated to the run — the same
class of defect as reading swap OCCUPANCY instead of swap ACTIVITY. **A bracketed window whose opening is
DECLARED is stronger evidence than a lucky first read**, because it states what was true before and after
and leaves the judgement where it belongs, with the reader.

**Classification: TRUSTWORTHY WITH A DISCLOSED OPENING.**

#### (f) WHAT IS STILL OWED, and WHERE the tree has to be measured

**Still owed against `226e170e`:** the breadth `vitest related` population over the two changed sources,
and the gate of record. **Neither is claimed anywhere in this entry.** **PAID:** debt item (i) — the helper
extraction — and the `lint`/`fallow:ci` half of item (ii).

**AND A NEW DEPENDENCY: main has moved, so this branch can no longer fast-forward into it.** `main` is now
`2fb88073`, a DOCS-ONLY commit sitting on `c02e77e1`; the code tree is unchanged. Therefore, **BEFORE the
final gate of record, `main` must be MERGED INTO this branch and the tree re-measured** — the gate has to
measure the tree that LANDS, and it is not run against a branch that cannot land.

The fallow base for the docs commit is unchanged and was RESOLVED rather than assumed:
`git merge-base main HEAD` with `main` at `2fb88073` and `HEAD` at `baf2706a` prints
`c02e77e1bbf398d816f188453226128b37ef376b`, because main's new docs commit is not an ancestor of this
branch.

**And the convention is now CONFIRMED BY TWO INDEPENDENT BRANCHES:** the other branch hit the identical
trap — base equal to `HEAD` at pre-commit time, gate compared nothing, exit `0` — and repaired it with
`git merge-base main HEAD`, not with a bypass and not with a new base guess. **A rule exercised twice
independently is stronger evidence than a rule asserted once.**

**AND THE CONVENTION WAS THEN CORRECTED BY ITS OWN SECOND EXERCISE — this SUPERSEDES L25(j), and does not
falsify it.** `FALLOW_BASE=$(git merge-base main HEAD)` is **WRONG WHEN `HEAD` IS `main`**: on `main` the
merge-base equals `HEAD`, so fallow compares ZERO files and exits `0` WITH the warning — **the exact defect
the convention was meant to remove, reintroduced by the convention itself**. The other branch found it by
committing ON `main`; here it is recorded by reading the expression, which costs nothing and is the reason
the finding is in this entry at all.

**THE SETTLED CONVENTION, each clause with the reason it exists:**

1. **ALWAYS `export FALLOW_CI_REQUIRE_DISTINCT_BASE=1` for the fallow gates.** It is what CI already
exports, and it makes the vacuous form **REJECT instead of WARN** — **a warning is not a gate**, so the
gate must not depend on somebody reading one.
2. **THE VERDICT RUN IS POST-COMMIT, with `FALLOW_BASE=HEAD^`.** It is the only base that is never `HEAD`,
exists on a branch and on `main` alike, and measures exactly THAT COMMIT's changeset — which is what a
per-commit verdict is supposed to measure.
3. **Pre-commit on `main` is NOT a verdict**, because before the commit there is no non-vacuous base to
name. Commit, then verify with `HEAD^`.
4. **On a branch, the merge-base with `main` stays useful** for the BRANCH-LEVEL view; per-commit verdicts
use `HEAD^`.

**The invariant all four clauses serve, stated so a future convention can be judged by it instead of by how
well it reads: the base a gate resolves must be able to DIFFER from `HEAD`.** The commit that carries THIS
entry is verified POST-COMMIT (`FALLOW_BASE=HEAD^` with `FALLOW_CI_REQUIRE_DISTINCT_BASE=1`) — the first
application of the settled form — and **no result is claimed here**, because this entry is written before
that commit exists.

#### (g) TWO SIDE EFFECTS, so nobody hunts a leak that is not there

The turbo probe started a reusable pgvector container `cranky_banzai` before it failed validation, and a
third worktree's suite also started and ended its own container pair during the window. Under the
host-wide gate-arbitration rule **neither was touched** by this unit.

#### (h) THE ADOPTION REFRESH — the cache was CLEARED, and the run STARTED a new container

The stale adoption cache `.llmwiki/test-database.json` was read, confirmed UNTRACKED and gitignored
(`.gitignore:10` is `.llmwiki/`), and deleted — `rm -v` reported the removal, `.llmwiki/` kept
`build-stamp.json`, and `dist/` was untouched. The next single-file run then printed a line whose VERB is
`started pgvector/pgvector:pg16 container clever_sutherland` — **not `reused`, not `adopted`** — and its
population and cost are, from `/tmp/f14-adoption.log`:

```
 Test Files  1 passed (1)
      Tests  6 passed (6)
   Duration  9.06s (transform 2.23s, setup 21ms, collect 4.70s, tests 397ms, environment 0ms, prepare 88ms)
```

The refreshed cache now records container `clever_sutherland` with `reused` false, and the long-lived
`pensive_lalande` was NEITHER adopted NOR touched. (The cache record also carries a connection URL; this
entry does not quote it, and it quotes no credential-bearing line from any log.)

**AND THAT IS WHY THE CONFOUND IS STRUCTURAL RATHER THAN A STATE PROBLEM — the useful finding:** the suite
WRITES the cache at START, and its testcontainers/Ryuk pair REAPS the container at process exit, so a
`reused:false` entry on disk ALWAYS names a container that is already gone. That is exactly the shape of
the `cranky_banzai` entry that was called stale. Two independent probes agreed `clever_sutherland` was
already gone ~12 s after the run: `docker ps -a --filter name=clever_sutherland` returned 0 matches, and
nothing published port 33997.

**Therefore DELETING THE CACHE FIXES ONE INSTANCE, NOT THE CONDITION:** the next ordinary run recreates it,
and only a `reused:true` entry — adoption of a SURVIVING container — can leave a live target. **The durable
fix belongs to the WRITER'S scope** (reuse/hold semantics, or validating the container at resolve time),
and it is a NAMED FOLLOW-UP. **This feature did not make that fix and was not authorised to.**

**Operational consequence for the next window:** a run that starts fresh pays setup time that an adopting
run does not. Expect it, and do not read the longer duration as contention.

**THE CONTEXT, so the number is not laundered — one claim per classification.** The refresh ran with a
FOREIGN suite live in BOTH bracket readings (`feat-kg-event-sourced-graph`, root PID `1940664`, running
`pnpm exec vitest run packages/llmwiki-kg/ts/src/core/ --maxWorkers=2`). Bracket, window-reported: before
`23:05:22` loadavg `6.55`, available `3412 MiB`, swap `4089/4095`; after `23:05:56` loadavg `5.83`,
available `2951 MiB`, swap `4095/4095` **exhausted**. So the GREEN is **CONTENDED for TIMING AND
DURATION** — the 9.06 s is **not a baseline** — while the **ADOPTION IDENTITY is load-independent and
TRUSTWORTHY**: cache absent, the setup STARTED a brand-new container, `reused` false. Identity yes;
timing no.

#### (i) ADVISORY (b) — the ADOPTED container carries the label the FIXTURE says it skips

The adopted shared container `pensive_lalande` carries the label `org.testcontainers.session-id` with the
session value reported by the window as `c6d2122ffd2c`, while the comment at
`test/fixtures/testcontainers-postgres.ts:74` states the opposite in its own words — `Ryuk never sees it`
— and the rest of that comment says the reuse path skips the label the reaper filters on, so no reaper
deletes the adopted container when the run ends. **A stated invariant that the artifact contradicts.** The
failure it permits is specific: a future Ryuk from a MATCHING session reaping the shared container
MID-RUN. It is PRE-EXISTING, that session's Ryuk is gone, and it is outside this feature — **left to
whoever owns that fixture; this feature did not touch it.**

**S# covered: none new, and claimed for none.** This entry changes no behaviour, no event type and no
criterion; it EXECUTES the evidence L25 claims for **S6** and **S7**, and the pins it runs are the ones
L25(b) and L25(f) already name.

### L27 — THE GATE OF RECORD IS GREEN: the certificate, its population, and the worker count it settles (S6, S7)

This entry records the gate of record's result and the identity it certifies. It is written AFTER the
certified tree — the commit below is `aae2521b`, and this entry is not part of what was measured; the next
commit's change is this entry alone.

#### (a) THE CERTIFICATE — a sha and a tree, never a branch

- **certified commit** `aae2521b7be782132984bed36fa3dbcf48ad7195`, **tree**
  `c2afc7e4a2a56ef0322228eae086fb69c3f3b6cd`;
- **frozen main** `32b23e7418d98f741efc3c7581c8f0ff604a2c0e`, with **CONTAINMENT PROVEN**:
  `git merge-base <frozen main> <certified commit>` prints frozen main's own sha, so main is an ancestor
  of what was measured. **THE RULE THIS PROVES: the landing is a FAST-FORWARD BECAUSE CONTAINMENT WAS
  PROVEN, not because it was hoped** — and **a certificate NAMES A SHA AND A TREE, never a branch**,
  because a branch is a movable pointer and a sha is not;
- **the measured range is exactly FOUR paths**, and no fifth: `odd/tasks/wiki-event-sourced-topology.md`,
  `packages/wiki/src/dimensions/wiki/topology-emission.ts`,
  `packages/wiki/src/dimensions/wiki/topology-events.ts`, `test/index-membership-f12.test.ts` —
  **809 insertions, 21 deletions**, which this session's `git diff --stat` between the two shas reports as
  four files.

#### (b) THE GATE RESULT, from `/tmp/gate-f14.vO0fOm/gate.log`

```
 Test Files  1358 passed | 4 skipped (1362)
      Tests  9567 passed | 5 skipped (9572)
   Duration  1479.58s (transform 17.66s, setup 16.02s, collect 1367.49s, tests 1136.77s, environment 335ms, prepare 121.51s)

 Tasks:    1 successful, 1 total
Cached:    0 cached, 1 total
  Time:    24m42.655s
```

and `GATE_EXIT=0` from `exit.txt` — the exit the gate reports for itself, not an inference from silence.
The test database was a real, per-run one — the log's line begins `started pgvector/pgvector:pg16 container laughing_mirzakhani`
on database `test`. **THE LINE IS TRUNCATED AT THE CONTAINER NAME ON PURPOSE**: the rest of it carries a
connection URL, and this document quotes no credential-bearing URL from anywhere. **AND THESE TWO COUNTS ARE
UNSUPPORTED BY ARTIFACT — `/tmp/gate-f14.vO0fOm` was distilled to a 36-line summary and REMOVED, which is this
record's own retention failure (L29(g)):** they are reproducible only by re-running the full suite, and **the
next full-suite gate's log is the artifact that supersedes them**, written to the committed summary path
`docs/wiki-event-sourced-topology.md` §"What the gate of record certified" defines and cited there.

**ZERO FAILED TESTS IS THE RESULT OF A CHECK, NOT OF SILENCE:** `grep -c "FAIL " gate.log` returns **0**,
and `grep -c "Failed Tests" gate.log` returns **0**. So the green is not a summary whose failures were
scrolled past; there are none to scroll to.

#### (c) THE POPULATION AGAINST THE REFERENCE — checked, not waved through

**FILES MATCH EXACTLY:** `1362` in total, of which `1358 passed | 4 skipped`, identical to the reference
run's shape. **TESTS EXCEED BY EXACTLY ONE:** `9572` against the reference's `9571`. **AND THE EXCESS IS
ACCOUNTED FOR RATHER THAN TOLERATED:** the certified diff adds the F14 case to
`test/index-membership-f12.test.ts`, which now runs **6** tests instead of **5** — one added case, one
added test, `9572 - 9571 = 1`. **A SHORTFALL WOULD HAVE BEEN THE SIGNAL TO INVESTIGATE; an excess is the
opposite direction and it is CHECKED rather than assumed**, because "we gained one" is only good news if
somebody can name the one.

#### (d) THE WORKER-COUNT VERDICT — the cap of two BINDS, and the spike explained with its limit

From `/tmp/gate-f14.vO0fOm/samples.txt`, 291 sampled lines (the file's 292nd line is the marker
`SAMPLER_TIMEOUT elapsed=1453s`), the distribution of live vitest processes per sample is n=0: 1,
n=1: 4, n=2: 25, **n=3: 258**, n=4: 1, n=8: 2. **THE DOMINANT SHAPE IS n=3** —
`node (vitest)|node (vitest 1)|node (vitest 2)`, one main process plus exactly two workers — **in 258 of
291 samples, 88.7%** (88.4% if the timeout marker is counted in the denominator; the same measurement
against two denominators, stated so neither number is laundered).

**VERDICT: THE CAP OF TWO BINDS THROUGH TURBO'S PASSTHROUGH ON A 1362-FILE RUN.** That is the question
L26(d) said could not be answered by a one-file run, answered here by a run with 1362 files to distribute:
with more than one file available, vitest still never runs three workers.

**THE DENSEST SAMPLE IS n=8 at `2026-12-10T23:25:01-05:00`** (and again one sample later at
`23:25:06`), whose titles read
`count=8 titles=[node (vitest)|node (vitest 2)|node (vitest)|node (vitest 1)|node (vitest 2)|node (vitest 3)|node (vitest 4)|node (vitest 1)|]`
— two consecutive samples 5 s apart (`elapsed=366s`, `elapsed=371s`), so the spike is bounded by ~10 s of
sampled time and sits inside the ≤25 s bound the ruling states. **ITS EXPLANATION, WITH THE EVIDENCE
THAT SUPPORTS IT RATHER THAN WITH A STORY:** `gate.log` holds exactly ONE `RUN  v3.2.7` banner and exactly
ONE `Test Files` summary, so no second suite ran beside this gate; and the only NESTED spawns are the
suite's own file listings — `execFileSync("corepack", ["pnpm", "exec", "vitest", "list", "--filesOnly", "--json"]`
at `test/package-selection-union.test.ts:210` and the same form with `--json=${report}` at
`test/module-graph-crawl.test.ts:202` — which appear in the log as
`test/package-selection-union.test.ts (12 tests) 18220ms` and
`test/module-graph-crawl.test.ts (7 tests) 17045ms`, matching that window.

**AND THE HONEST LIMIT: a sibling worktree's agent was live at the time and cannot be excluded post-hoc**,
so the explanation above is CONSISTENT WITH the evidence and is **not offered as proof**. What the verdict
of this section rests on is the distribution (258 of 291), not the spike's explanation.

#### (e) THE HOST BRACKET, under the revised rule

Bracket **23:18:28 → 23:44:15**, every reading window-reported. The rule it applied: **CPU idle ≥ 50%
taken from the `id` column of the same 10 s `vmstat` sample** (minimum **71** before, **69** after); **swap
ACTIVITY near zero on both sides** (`si` sums **28** and **116**, `so` sums **0** and **0**); **zero
vitest, turbo or tsup processes on both sides**; and memory and swap reported, **not thresholded** —
available memory **4149 → 4305 MB**, swap occupancy **4022/4095 → 4068/4095**.

One process deliberately NOT counted as contention: **PID `3704`**, the `dist/api` process — a container
member and a long-lived service, not a suite, and never a suite.

#### (f) THE WINDOW-RULE REVISION — a durable decision, produced by two refusals

The earlier thresholds were written on **PROXIES**, and they were structurally red on this host: first swap
OCCUPANCY (`4092/4095` while the host was perfectly idle), then `loadavg` (the idle baseline here is ~4.5
against a 4.00 ceiling). Both refused a window the host was actually capable of serving.

**THE RULE NOW:** CPU idle ≥ 50% (the direct measurement `loadavg` stood in for), `si`/`so` near zero, zero
suites, memory reported and not thresholded, bracketed reads with the gap declared, and — the fallback —
**a measured 60 s idle baseline with a +1.0 delta if the `id` column is ever unreadable**.

**THE LESSON, IN THESE WORDS: BEFORE ADOPTING A THRESHOLD, MEASURE THE HEALTHY BASELINE** — inventing
`4.00` and `4000 MB` from a general sense of "quiet" is the same defect as a green whose scope excludes its
claim, committed against a NUMBER instead of against a suite.

**AND SAID PLAINLY, because a reader will otherwise count this as a third refusal: under the thresholds as
previously written, this gate was UNRUNNABLE on this host at any hour.** That was a defect in the
INSTRUMENT, not a refusal by the host.

#### (g) THE FIVE SKIPS — named, with the opt-in condition each is gated on

Matching the reference's skip COUNT is not matching its REASONS, and a skip list that agrees in number and
disagrees in reason would still look green. So the identities are named, and the arithmetic is reconciled:
**four skip SITES account for FIVE skipped tests.**

The log names the four files and their skipped counts — quoted byte-exactly from `gate.log`:

- `packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts (2 tests | 2 skipped)` — **this is the site that
  contributes TWO**: `generates a real page, caches it, and archives it` and
  `synthesizes a real description and writes it back`, both inside a `describe` gated on
  `state.skipReason !== false || process.env["AKS_TEST_GATEWAY"] !== "1"` (`pages-gateway.test.ts:65`);
- `packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts (1 test | 1 skipped)` — one test,
  `ingests a document and re-ingests it without duplicating rows`, gated on the SAME condition
  (`ingest-gateway.test.ts:27`);
- `packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts (1 test | 1 skipped)` — one test,
  `returns a structurally valid subgraph for a natural-language query`, gated on the SAME condition
  (`aks-gateway.test.ts:32`);
- `test/fixtures/hatch-worker-env-probe.test.ts (1 test | 1 skipped)` — one test, `reports its environment`,
  gated on `it.skipIf(expectation === "")` (`hatch-worker-env-probe.test.ts:59`), where `expectation` is
  that file's `LLMWIKI_TEST_HATCH_PROBE` variable, empty in an ordinary run.

**`2 + 1 + 1 + 1 = 5`, and the five matches the counted five** — so the skip list agrees in NUMBER and in
REASON, and every condition above was READ from the source rather than copied from a report. **The claim is
not that five skips were counted; the claim is these five identities with these opt-in conditions.**

#### (h) WHAT IS STILL OWED

**The breadth `vitest related` population over the two changed sources remains OWED against `226e170e`.**
With the gate green, that is the LAST item of that unit's debt: the helper execution and the `lint`/`fallow`
runs are PAID (L26).

#### (i) ONE OPERATIONAL FACT WORTH KEEPING

The run spent **1367.49 s of 1479.58 s COLLECTING** and **1136.77 s testing** — about **92%** of the wall
clock is collection, which is why this suite is sensitive to a busy host and why the bracket (e) exists at
all.

**S# covered: none new, and claimed for none.** This entry changes no behaviour and no criterion; it records
the gate that EXECUTES the evidence L25 and L26 claim for **S6** and **S7**, over a population of
`1362` files and `9572` tests.

### L28 — THE BREADTH POPULATION, MEASURED: 332 test files, 1831 tests, and the debt against `226e170e` is CLOSED

#### (a) THE MECHANICAL PROOF — tree to tree, not a sentence

```
$ git diff --name-only c2afc7e4a2a56ef0322228eae086fb69c3f3b6cd 69ea34a46173017584a0b07f0830a13edc7ee241
odd/tasks/wiki-event-sourced-topology.md
```

and the same pair's stat prints `1 file changed, 153 insertions(+)`. **IT PRINTED EXACTLY ONE PATH AND NOTHING
ELSE**, which is the whole point: **a sentence saying "the only difference is documentation" does not survive
someone else's future edit, while a tree-to-tree diff does.** This is the MECHANICAL FORM of the claim —
re-runnable by anyone, and it fails the moment a fifth path appears.

#### (b) COMMIT VERSUS TREE — one measured object named two ways

`aae2521b` is a COMMIT and `c2afc7e4` is its TREE. They are ONE MEASURED OBJECT NAMED TWO WAYS, and that
identity is exactly what a certificate has to fix, because **A TREE DOES NOT MOVE, A COMMIT DOES NOT MOVE,
AND A BRANCH DOES** — so the certificate names the sha AND the tree it gated.

Main then pointed ONE DOCUMENTATION COMMIT PAST THAT TREE: commit `f01376f2`, whose tree is `69ea34a4` (verified
here with `git cat-file -t`, which prints `tree` for that object). It is a DIFFERENT TREE and **not a different
code content** — (c) is the measurement that says so. **Reading it as two commits is the error this paragraph
exists to prevent:** there is one measured object, named by a commit and by a tree, and then carried by a
second commit whose only change is this document.

#### (c) THE SOURCES ARE BYTE-IDENTICAL TO THE CERTIFIED UNIT

`git diff --stat 226e170e HEAD -- packages/wiki/src/dimensions/wiki/topology-emission.ts
packages/wiki/src/dimensions/wiki/topology-events.ts` printed **NO OUTPUT**, and the BLOB IDS agree at both
refs: `topology-emission.ts` is `e1004c3899b4453954d2a5f1b46e6907700856d8` and `topology-events.ts` is
`a0b6a47ee6b1912c791d2abc4fecf3405f721651`, at `226e170e` and at `HEAD` alike. **Therefore a related-selection
measured on today's tree is equally valid for `226e170e`'s sources, and that is CHECKED rather than assumed.**

#### (d) THE BREADTH COUNT — a COUNT, and explicitly not a verdict

From `/tmp/f14-related.log`:

```
 Test Files  332 passed (332)
      Tests  1831 passed (1831)
   Duration  307.57s (transform 76ms, setup 4.85s, collect 687.90s, tests 343.74s, environment 93ms, prepare 33.45s)
```

**THE FILE COUNT IS `332` — A FILE COUNT, NOT A VERDICT.** The verdict was already had on the full run (L27),
and this section does not re-claim it. **BOTH COUNTS ARE UNSUPPORTED BY ARTIFACT:** they were read from
`/tmp/f14-related.log`, an ephemeral path that is nobody's evidence a session later, and they are reproducible
only by re-running that selection — a suite run, not a cheap command. **The qualifier is kept rather than
traded for the label, and THE NEXT FULL-SUITE GATE'S LOG IS THE ARTIFACT THAT WILL SUPERSEDE THEM, written to
the committed summary path `docs/wiki-event-sourced-topology.md` §"What the gate of record certified" defines
and cited there.** Zero failed, zero skipped, exit `0` (reported by the verifier; the log
states the two zeroes in its summary lines and prints no exit line of its own, so the exit is stated and not
quoted).

**NO FAILURE EXISTED, so there was NOTHING to classify as timeout-shaped or assertion-shaped** — the
classification this feature applies to every other measurement here had an empty set in this one.

**AND THE HEADROOM IS STATED IN ITS HONEST UNIT:** the slowest reported completion is `16813ms`, and it is a
FILE line — `test/dimensions/wiki-reader.test.ts (7 tests) 16813ms` — because this reporter prints per-FILE
durations and no per-test ones. Against the configured `30_000` per-test budget (`vitest.config.ts:4`) that
leaves at least 13.2 s, so the headroom is **INTACT rather than merely sufficient**.

**THE PER-FILE LINES ARE COUNTED, NOT TRUSTED:** the log holds **332** file-completion lines and **332 DISTINCT**
ones, matching the summary's total exactly — so the summary is not a number standing above an unexamined list.

**WHY THE COUNT IS WORTH HAVING EVEN THOUGH THE VERDICT IS NOT:** the full 1362-file collection already ran
(L27), so a related selection CANNOT FAIL WHERE THE FULL RUN PASSED — its verdict adds nothing. **What it adds
is the NUMBER: the two changed sources reach 332 test files**, which is a fact about the import graph that the
gate's own summary could not state, because that summary counts everything and this one counts what the change
touches.

#### (e) THE HOST BRACKET for that count, window-reported

Bracket **23:50:53 → 23:56:22** — a gap of **5m29s** containing the 307.57 s run. Before: CPU idle minimum **77**
(values 86, 87, 91, 77, 81, 79, 88, 87, 89), swap activity `si` sum **1096** with a single one-second ~1 MB
page-in blip and `so` sum **0**, zero vitest/turbo/tsup, available **4.8 Gi**, swap occupancy **4.0/4.0 Gi**
reported only. After: idle minimum **70** (92, 92, 85, 86, 70, 90, 91, 92, 93), `si`/`so` all zero, zero
suites, available **4.7 Gi**. The only `dist/api` process at either boundary was **PID `3704`**, the long-lived
container service.

**DISCLOSED: at the AFTER boundary a sibling agent's shell in an adjacent worktree was running its own bracket
probe** — a sleep/date/pgrep host check, not a suite, and **no vitest process existed at either boundary.**

#### (f) WHAT CONTENTION WOULD AND WOULD NOT INVALIDATE HERE

**WOULD:** a pass count. A timeout-shaped failure, or a test pushed past its `30_000` budget, is exactly what
load produces — and **neither occurred**: zero failures with at least 10.4 s of headroom on the slowest line.

**WOULD NOT:** the `332`-file / `1831`-test DENOMINATORS. `vitest related` selects by **STATIC IMPORT-GRAPH
analysis** — load can inflate durations, it cannot change WHICH FILES ARE SELECTED. **The count is structurally
immune to the thing the bracket exists to catch**, which is why this measurement is trustworthy even on a
shared host, and why the bracket is stated beside it rather than instead of it.

#### (g) THE DEBT AGAINST `226e170e` IS CLOSED — item by item, all paid

- (i) **the helper extraction EXECUTED** — L26, green.
- (ii) **`lint` and `fallow` under the settled convention** — L26, and the commit of this entry.
- (iii) **the gate of record, GREEN on the certified tree** — L27, `aae2521b` / tree `c2afc7e4`.
- (iv) **the breadth count, MEASURED** — this entry.

**Nothing about that unit remains owed.** The framing is unchanged and it is the point: **each debt was NAMED
AGAINST THE SHA, and it is closed AGAINST THE SHA** — not against a branch, not against a session, and not
against a summary that happened to look green.

#### (h) S#

**No S# claimed new.** This entry changes no behaviour and no criterion; it EXECUTES the evidence L25, L26 and
L27 claim for **S6** and **S7**, and adds the import-graph population (`332` files, `1831` tests) that the gate's
own summary could not name.

### L29 — THE CONTAINMENT CORRECTION, TWO INSTRUMENT DEFECTS, THE MERGE COMMIT'S VERDICT, AND THE SCOPE LEDGER

#### (a) THE CONTAINMENT CORRECTION — the fast-forward condition, stated correctly

**THE TEST, CORRECTLY STATED: a fast-forward is possible ONLY IF MAIN'S SHA IS AN ANCESTOR OF THE TIP** —
`git merge-base --is-ancestor main HEAD` exits `0` **AND** `git merge-base main HEAD` equals main's sha.
**A tip whose HISTORY merely passes through main is NOT containment, and "main is behind by N commits" is not
either** — behind-ness says nothing about whether main is an ancestor.

**THE MEASUREMENT THAT EXPOSED THE ERROR, taken before the merge and reproducible now from fixed objects**
(main `81bcfec6`, tip `182cf886`): `git merge-base main HEAD` printed
`f01376f2a91746045f284b04c520e3213074ec46`, **which is NOT main**; `git merge-base --is-ancestor main HEAD`
**exited `1`**; and the corroborating counts were `main..HEAD` = **1** and `HEAD..main` = **2**. **So it was a
DIVERGENCE, not a lag**, and `git merge --ff-only <that tip>` **would have been REFUSED by git rather than
accepted.**

**AN EARLIER REPORT DREW THE OPPOSITE CONCLUSION FROM A CORRECT NUMBER:** it measured merge-base = `f01376f2`
and read that as "main is one documentation commit behind". The number was right and the inference satisfied
**neither half** of the test — the merge-base was not main, and `--is-ancestor` was not asked. **THE RULE, IN
THE WORDS THAT FIX IT: THE FAST-FORWARD CONDITION IS "MAIN IS AN ANCESTOR OF THE TIP", NOT "THE TIP'S HISTORY
PASSES THROUGH MAIN".**

**THE REPAIR, MEASURED:** main was merged into the branch — clean, one incoming documentation file
`odd/tasks/kg-event-sourced-graph.md`, `1 file changed, 116 insertions(+)` — as merge commit
`399344977750dd6a755454970c0c8260bfe92078` with parents `182cf886` and `81bcfec6`, whose tree
`12b3b8897d7534bc1468ec51f0a93cbb24183ff0` is **IDENTICAL to the pre-amend tree `12b3b889`**, so the
Conventional-message amend changed the MESSAGE ONLY. **Post-merge proof, re-derived here:** `git merge-base
main HEAD` prints `81bcfec609214e3962105c8cc73f3f616d327930`, which IS main, and `git merge-base --is-ancestor main HEAD` exits **`0`**; the
counts are `main..HEAD` = 2 and `HEAD..main` = **0**.

**THE LANDING COMMAND, STATED AND NOT RUN:**

```bash
git -C <main worktree> merge --ff-only feat/wiki-topology-delegated
```

It is accepted by git from that measurement, and it was SEQUENCED BY THE OWNER after another branch's
irreversible capture — **not run here, and not claimed as run.**

#### (b) THE `fallow-ci.sh` LABEL DEFECT — a named instrument defect, with the standing rule

`scripts/fallow-ci.sh` renders the verdict parenthetical as `(the merge-base with ${BASE_REF})`
**UNCONDITIONALLY**, where `BASE_REF` is the value of `FALLOW_BASE`
(`BASE_REF="${FALLOW_BASE:-${BASE_REMOTE}/main}"`, line 62), and line 87 then runs
`BASE_SHA=$(git merge-base "$BASE_REF" HEAD 2>/dev/null || true)`. So the message reads **IDENTICALLY whether
the base was SUPPLIED by the caller or DERIVED as a merge-base** — an instrument whose output describes a
different computation than the one the caller chose.

**THE STANDING RULE, IN THESE WORDS: every fallow verdict written into any record states which form was used —
"base <sha> (supplied via FALLOW_BASE)" or "base <sha> (computed as merge-base with X)". And NEVER quote the
`(the merge-base with X)` parenthetical as evidence of how the base was chosen.**

It goes on the follow-up list as a **NAMED DEFECT**, out of scope for this feature and **NOT fixed here**.

#### (c) A SECOND GATE GAP FOUND WHILE CERTIFYING THE MERGE — merge commits are not vetted

Git dispatches `pre-merge-commit` for merge commits, and **this repository has NO such hook**: `git config
core.hooksPath` prints `.husky`, and `.husky` contains `commit-msg`, `lib`, `pre-commit` and `pre-push` —
**no `pre-merge-commit` and no `post-merge`** (verified by listing the directory). Therefore `fallow:ci`,
`tsc --noEmit` and `typecheck:foundation` **DO NOT VET A MERGE COMMIT AT ALL** — the gates that ran on this
merge's amend ran ONLY because the amend itself triggered `pre-commit`.

**Why it matters:** a merge is where two histories COMBINE, and it was the one commit shape on this branch that
no gate inspected. Named defect, out of scope, **not fixed here** — and phrased as the class the day kept
producing: **a check that appears to cover a step and does not.**

#### (d) THE MERGE COMMIT'S OWN CHANGESET VERDICT — in the settled form, with the corrected wording

**base `182cf88695f70b97cf8a9ae07bf5495fff288c06`, SUPPLIED VIA `FALLOW_BASE`** — and **NOT** computed as a
merge-base for this verdict, stated explicitly because (b) proves the printed parenthetical cannot tell them
apart. **Verdict pass, 0 dead-code / 0 complexity / 0 duplication introduced, NO vacuous warning, exit `0`.**

**The count is a READ from the analyzer's own JSON:** `changed_files_count` = **1**, verdict pass, `head_sha`
`39934497` — REPORTED BY THE VERIFIER for this run, since its JSON was not kept in a file this entry can grep.
**Git agrees independently and is greppable:** `git diff --name-only 182cf886 39934497` prints exactly
`odd/tasks/kg-event-sourced-graph.md`, and the stat is `1 file changed, 116 insertions(+)`. **So the merge
commit's delta against its FIRST PARENT is one incoming documentation file — counted by the tool and confirmed
by git.**

#### (e) WHY THE BASE FOR THE L28 CERTIFICATE COMMIT WAS `HEAD^` — the convention working as designed

At that moment `git merge-base main HEAD` resolved to `f01376f2`, which **IS `HEAD^`** (verified: the parent of
`182cf886` is `f01376f2`) — and it **WOULD HAVE BEEN `HEAD` ITSELF had main not advanced past the tip.** So the
merge-base form was the VACUOUS one there, and `HEAD^` was correct **BY CONSTRUCTION** — a base that by
definition differs from the commit being created — **rather than by habit.** That is the convention doing what
it was written for.

#### (f) THE SCOPE LEDGER FOR THIS FEATURE — and the deferral stated so it cannot be read as an omission

**REMAINING IN THIS DELIVERY:**

- **F13's pages-side diff narrowing**, through `packages/wiki/src/compiler/index-membership.ts` — **Option A as
  ruled**: narrow only the TARGET set, **never the source population**, with per-run exclusion counts reported,
  and **the pin that narrowing the SOURCE population is a RED and not an edit**;
- **the widened-population S7 obstruction test at the RUN BOUNDARY**, including **the mutant that disconnects
  reconcile and must go RED**;
- **the reduced close-out** — T15's `Commit` cell, and the `docs/README.md` row;
- **the independent fresh verifier**, with a verdict per `S#` and **the two named F14 probes** — a reference
  that was a PLACEHOLDER when this ledger was written and is corrected immediately below.

**THE LEDGER'S LAST OBLIGATION WAS A REFERENCE WITH NO REFERENT, and the defect is the LEDGER'S rather than
the probes'.** "The two named F14 probes" reads as an obligation and was, at the moment it was written, a
PLACEHOLDER — **and a placeholder is discharged by whoever reads it most charitably.** The ledger's sentence is
rewritten here to say what it MEANS, in its own list shape:

- **THE PIN — the held-advance case.** `test/index-membership-f12.test.ts`'s sixth case, *"advances the scope's
  held state on a SAME-SCOPE merge, so the run states ONE fact (F14)"*, whose MUTANT reverts only the held
  advance and goes **RED on the held-advance assertion** — *"one state change advances the log STATE once: the
  merge, and NO redundant withdrawal"* — with the other twenty-seven tests of the three files still green, so
  the red is attributable to F14 rather than to noise. **Carried by `L25(b)`–`L25(d)`** (this document), whose
  `L25(d)` quotes the mutant diff and the failure block; the pin's focused GREEN — 6/6, with the evidence line
  accounted for — is **`L26(a)`**.
- **THE REVERT — byte-exact, proved by DIGEST rather than by a green.** The mutated file restored and checked
  with `sha256sum -c` (**`d05aebb9…` OK**) and `diff -q` identical, so what a later reader re-checks is a
  digest and not a suite result. **Carried by `L25(d)`.**

**AND THIS DEFINITION IS A CROSS-REFERENCE WRITTEN AFTER THE FACT — NOT a specification that existed when the
ledger was written.** The label stays attached to it, because the next reader has to know the ledger was vague
before it was specific: a definition quietly inserted would make the original defect invisible.

**THE RULE THAT CAME OUT OF IT: EVERY OBLIGATION NAMES ITS REFERENT OR SAYS IT IS UNSPECIFIED.** An obligation
whose referent does not exist is not an obligation; it is a statement waiting to be read generously. **And the
reason this one was not discharged by fabrication is a single act of restraint:** the independent verifier
REFUSED TO INVENT the two probes and reported that the ledger never defined them. **A different verifier would
have invented two plausible probes, marked them satisfied, and left a ledger that LOOKED complete** — the same
class as a green over a population nothing measured, arriving through a document instead of through a tool.

**DEFERRED, AND IT IS A USER CONSTRAINT RATHER THAN A CHOICE: THE WIKI FLIP** — moving the readers onto
`wiki.page_links` and leaving `wiki.pages.links` as the compiler's artefact. **The delivery is phases 1-2 only,
and that was fixed at the start.** It is therefore **THE FIRST OBLIGATION OF THE NEXT WIKI FEATURE**, and the
byte-identity re-proof through a new read path **MOVES WITH THE FLIP**, because it has no read path to run
through until the flip exists.

#### (g) THE EVIDENCE CLEANUP — recorded so the durable part is known to be durable

The gate's scratch directory was distilled to a single summary file and then **REMOVED** (this session confirms
`/tmp/gate-f14.vO0fOm` no longer exists), because **the durable part — the summary block, the five-line history,
the sample histogram and the densest sample — is already quoted here in L27.** The distilled file carries **36
lines**, and a credential-pattern grep over it returns **0** (password, connection-URL, secret and token
patterns). **Nothing was removed from the RECORD by removing the directory** — the directory was scratch and the
record is the quotes.

#### (h) S#

**No S# claimed new.** This entry changes no behaviour and no criterion; it records a CORRECTION, two NAMED
INSTRUMENT DEFECTS, one MERGE COMMIT's verdict, and the SCOPE LEDGER — the evidence L25-L28 claim for **S6** and
**S7** is unchanged by any of it.

### L30 — THE LANDING, the corrected acceptance criterion, and the qualification the tree diff exposed

#### (a) THE LANDING

Main was fast-forwarded from `81bcfec609214e3962105c8cc73f3f616d327930` to
`1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1` with `git -C <main worktree> merge --ff-only 1c0a64df…`. **The
command's output, REPORTED BY THE OWNER — it was run in main's worktree, which this worktree's agent may not
read:**

```
Updating 81bcfec6..1c0a64df
Fast-forward
 odd/tasks/wiki-event-sourced-topology.md | 225 +++++++++++++++++++++++++++++++
 1 file changed, 225 insertions(+)
```

**The same statement, measured here as a TREE diff and therefore greppable:** `git diff --stat` between the
pre-fast-forward main tree `a662c398988323f948ed6ff353c38123613d3d4e` and the landed tree
`609c03811c6e1e284e0fdf653ddb17a8e2bd5eac` prints `1 file changed, 225
insertions(+)` — one path, and the count is the one the fast-forward printed.

**CONTAINMENT WAS READ AT EXECUTION TIME AND NOT RECALLED, and it is re-derivable now from fixed objects:**
`merge-base(main, HEAD)` equalled main's sha `81bcfec6` **AND** `git merge-base --is-ancestor main HEAD` exited
**`0`** — **both PASS** (proven here as `merge-base(81bcfec6, 1c0a64df)` = `81bcfec6`, `--is-ancestor` exit
`0`). Main's worktree was verified clean immediately before the command and was clean after (reported), and
**the reflog records a `Fast-forward` and NOT a merge commit**, in its own words:
`main@{0}: merge 1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1: Fast-forward`.

**Main's post-landing identity:** sha `1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1`, tree
`609c03811c6e1e284e0fdf653ddb17a8e2bd5eac`.

#### (b) THE TREE DIFF CAUGHT A TOO-NARROW CRITERION — the correction, not just the result

The acceptance criterion stated for this diff was **"the feature document and nothing else"**. The
measurement printed **TWO** paths — `--name-status` gives both status `M`:

```
odd/tasks/kg-event-sourced-graph.md
odd/tasks/wiki-event-sourced-topology.md
```

with 116 and 378 insertions — `2 files changed, 494 insertions(+)`, and **0 deletions**.

**THE TOO-NARROW CRITERION WAS MINE, AND THE WIDER READING IS CORRECT: the criterion that matters is
"DOCUMENTATION ONLY", not "the feature document only".** The second path is fully attributed and not a stray:
it came from main at `c224e379` (another feature's L50 entry) and was **ALREADY ON MAIN at `81bcfec6`** before
the merge that carried it — verified by `git cat-file -e 81bcfec6:odd/tasks/kg-event-sourced-graph.md`, which
succeeds. So the landing itself carried exactly one file, proven by the cross-check in (a): pre-fast-forward
main's tree `a662c398` differs from the landed tree `609c0381` in ONLY
`odd/tasks/wiki-event-sourced-topology.md`, which is exactly the 225 insertions the fast-forward printed.

#### (c) THE QUALIFICATION THIS EXPOSES IN THE CERTIFICATE — stated precisely, not softened

The gate ran on `aae2521b`, which had merged main at `32b23e74`. Main then advanced to `81bcfec6`, whose
`c224e379` brought `odd/tasks/kg-event-sourced-graph.md` in. **THEREFORE THE LANDED TREE CONTAINS ONE
DOCUMENTATION FILE THE GATE DID NOT MEASURE.**

**Two sentences are available and only ONE of them is true:**

- **TRUE:** *"THE GATE MEASURED THE TREE OF `aae2521b`, AND THE LANDING DIFFERS FROM IT IN DOCUMENTATION ONLY."*
- **FALSE:** *"the gate measured the landed tree."*

**Only the first is true**, and the difference is two documentation paths in total, one of them pre-existing on
main.

**WHAT MAKES THE UNMEASURED FILE ACCEPTABLE IS POLICY, NOT SIZE: this repository's own rule is that
DOCUMENTATION IS CONSULT-ONLY AND GATES NOTHING.** If that extra file had been a **test, a config or a build
path**, the same small diff would have been a **RED** no matter how few lines it carried. So the qualification
is **safe because of POLICY, and not because the change was small** — and the distinction is stated because the
next reader will otherwise apply this precedent to a code file and be wrong to.

Three checkable reasons, then: it is **documentation only** (the gated-to-landed tree diff holds **0 non-`.md`
paths**); it was **authored on another branch that gated it there**; and the **tree diff proves no code, test,
config or build path differs** between the gated tree `c2afc7e4` and the landed tree `609c0381`.

#### (d) THE PRE-COMMIT BASE RULE, proved by refusal

Setting `FALLOW_BASE` to `HEAD` is **DETERMINISTICALLY IMPOSSIBLE PRE-COMMIT** under
`FALLOW_CI_REQUIRE_DISTINCT_BASE=1`, because `refuse_vacuous_base` computes `merge-base(HEAD, HEAD)`, which is
`HEAD`. **Proved by execution, not by argument** — `FALLOW_BASE=HEAD` exits **`2`**, from
`/tmp/l29-item6-proof.log`:

```
Fallow CI: refusing to run — 1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1 already contains everything this checkout has (merge-base(1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1, HEAD) is HEAD, 1c0a64dfbf6a3e1b62b434c8830582ae41e6b3b1), so the gate compared nothing and a pass would be a statement about nothing. Point FALLOW_BASE at a base that is not HEAD, or check out the branch you meant to gate.
```

**THE RULE: PRE-COMMIT THE BASE MUST BE AN ANCESTOR OF `HEAD` (`HEAD^` or earlier), NEVER `HEAD` ITSELF; the
post-commit verdict uses `HEAD^`.** This was a **THIRD INSTANCE OF ONE CLASS** — an instruction specifying a
value that cannot hold in the state it was issued for — **the same class as thresholds written on proxies.**

**And the asymmetry it produced for the commit that carries L29, measured:** the HOOK gated base `182cf886`
(`HEAD^`) — a **two-file** changeset, the merge plus that document, `2 files changed, 236 insertions(+)` — while
the POST-COMMIT verdict gated base `39934497`, that commit's own parent, and its changeset was **that document
alone**, `1 file changed, 120 insertions(+)`. **So the hook's set is a STRICT SUPERSET, and the narrower one is
the verdict quoted** — `/tmp/l29-postcommit-audit.json` reads `"verdict": "pass"`,
`"changed_files_count": 1`, `"base_ref": "399344977750dd6a755454970c0c8260bfe92078"`,
`"head_sha": "1c0a64df"`, with `"dead_code_introduced": 0` and the complexity and duplication counters zero
beside it.

#### (e) EVERY VERDICT IN THIS ENTRY CARRIES ITS BASE FORM

Applying L29(b)'s standing rule in words, for each verdict mentioned here: **the base was SUPPLIED via
`FALLOW_BASE` and NOT computed as a merge-base**, and the script's `(the merge-base with X)` parenthetical is a
**LABEL**, never evidence of how the base was chosen. That holds for the hook's run (base `182cf886`) and for
the post-commit verdict (base `39934497`) alike — both supplied, neither derived.

#### (f) THE LANDING RULE THAT WILL RECUR

At the moment of this landing **the branch tip EQUALS main (`1c0a64df`)**, so the next commit makes the branch
a **STRICT DESCENDANT** of main and landing it is a plain fast-forward with **no merge** (`1c0a64df..main` is
empty — verified: count `0`). **That stops being true the moment main moves again.**

**THE RULE, IN THESE WORDS: BEFORE EVERY LANDING, READ MAIN'S SHA AND TEST ANCESTRY — if main is an ancestor
of the tip, fast-forward; if not, merge main into the branch first. NEVER ASSUME THE STATE YOU HAD AT THE LAST
LANDING.** It is the durable form of the **three containment errors this branch produced**: a lag misread as
containment, a containment test that was ancestry-in-the-wrong-direction, and the same number read again after
main had moved.

#### (g) S#

**No S# claimed new.** This entry records a LANDING, a CORRECTED CRITERION, one QUALIFICATION and one BASE
RULE; it changes no behaviour and no criterion, and the evidence L25-L29 claim for **S6** and **S7** is
unchanged by it.

### L31 — F13 EXECUTED AS INSTRUMENTATION: ONE pages-side comparison, the THREE DEBTS this checkpoint carries, and the split named at 391 instead of at 400

#### (a) WHAT WAS BUILT — one comparison, and the two copies it replaced

**F13 is now a repair with a single implementation, and it has NOT been executed once.** The Manager's
ruling was **Option 1**: a NEW surface, `test/fixtures/wiki-topology-diff.ts`, holding the ONE exported
comparison. The alternatives were refused on evidence, and the reasons are recorded because they will be
asked again: putting it in `packages/wiki/src/compiler/index-membership.ts` was refused as **an export
whose only callers are tests** — production code with no production caller, which is the defect the
dead-code gate exists to flag, and `index-membership.ts` holds the membership RULE into which a SQL
comparison does not belong; exporting it from one `*.test.ts` and importing it into the other was refused
because **importing a test module executes its top-level `await createKgPostgresHarness(...)` and
re-registers its cases inside the importer**, which would make both suites' populations lie; extending
`test/fixtures/wiki-case.ts` was second best, not wrong — a file whose name says what it holds is worth
one new path.

**WHAT THE NEW FILE IS.** `comparePagesTopology` plus its value types (`TopologyEdge`,
`TopologyDifference`, `PagesSideTopology`, `TargetNarrowing`, `TopologyComparison`, `ComparisonRequest`).
It reads the read model through `listStoredPagesUnfiltered` — the SAME listing the resolver's index and
the emitter's membership are derived from — instead of a second query, so it states no SQL at all; it
derives the membership by calling **`indexMembershipOf`** over the pages-side candidates, orphans
INCLUDED, because a retired identity is exactly what the rule has to see in order to exclude it; it
narrows **TARGETS ONLY** (`membership.has(asSlug(target))`), and the page that states a link is filtered
by `orphaned` alone and never by the membership; and it **RETURNS the excluded edges and their count**, so
every caller prints a number the implementation produced instead of recounting it. It imports nothing from
any `*.test.ts` and nothing with import-time side effects: `@repo/foundation` types, the membership module,
the page store's listing, the identity module's directory constant and the `Page` type.

**WHAT WAS DELETED, and this is the part that can regress.** Suite A's raw-SQL `EXCEPT` query
(`topologyDiff`) and its totals query (`topologyTotals`) are GONE; suite B's `pageEdges()` and
`pagesDiff()` are GONE. Neither suite reads `wiki.pages.links` any more, and no test asserts on a query
string or on another module's source text — which is what makes a refactor of the comparison a GREEN
rather than a false RED. What stays per suite is the half that genuinely differs: suite A still reads its
LOG side from `wiki.page_links`, the projection's own table, and suite B still reads its log side from the
fold the emitter works from. Both suites now print the **existing** `[topology-diff]` idiom extended with
`targets_excluded=…` and `excluded=[…]` in the same key order — extended, not competed with.

**Still no production file.** `index-membership.ts` is UNCHANGED at 11 code lines, no SQL, schema, viewer
or emitter was touched, and the change carries no item-3 contract change. Code-line counts, comments
excluded, house cap 400 per file: new fixture **94** (longest function 21), suite A **382 → 362**, suite B
**346 → 391**, where the 391 includes the compensating assertion this entry closes in (e).

#### (b) THE THREE DEBTS, NAMED SEPARATELY — this is a checkpoint and not a green

- **RED UNOBSERVED.**
- **GREEN UNOBSERVED.**
- **MUTATION RED UNOBSERVED** — the source-narrowing mutant of (d) was never run.

Three separate debts rather than one, because each answers a different question and only the third can
catch the edit this unit exists to forbid.

**TWO DIFFERENT CLAIMS, AND ONLY THE FIRST IS TRUE OF THIS COMMIT.** The `pre-commit` hook DOES verify
types and duplication: `tsc --noEmit`, `typecheck:foundation` and `fallow:ci` all run on it. **NOTHING
VERIFIED BEHAVIOUR** — not one of those gates executes a test, so a commit that passes the hook says the
change compiles and adds no dead code or duplication, and says NOTHING about whether the narrowing
narrows targets, whether the exclusion count is right, or whether the pin's sets are the sets the
function returns. **The commit is the owner's and was not made here, so no hook output is quoted in this
entry; what is stated is the hook's SCOPE.**

#### (c) THE REFUSAL THAT PRODUCED THE DEBTS — the numbers, so no later reader assumes a window was never asked for

Two host readings **24 seconds apart** on the implementing host, each one `vmstat 1 10` sample (since-boot
row excluded) plus `pgrep -af 'vitest|turbo|tsup'` and `free -m`:

- **idle minimum 36, then 37**, against a floor of **50** — **BOTH FAIL**;
- **`so` sum 0 and 0** — both pass;
- **`si` sums 60 and 104**, both inside the 200 limit — both pass;
- **FIVE foreign `vitest` processes on BOTH readings** — a long-lived parent plus four workers — against a
  requirement of ZERO, so **both FAIL**.

**The reading is the arbiter and it refused.** Nothing was run: no focused suite, no gate of record, no
build; nothing was retried and no narrower command was substituted. A refusal is a valid outcome, and the
checkpoint exists because the alternative — running into a host that four workers own — would have been a
measurement of the host rather than of the change.

#### (d) THE MUTATION, WRITTEN DOWN HERE SO IT SURVIVES ANY LOST HANDOFF

The forbidden edit — narrowing the SOURCE population, i.e. the LOG side, instead of the target set —
inside `comparePagesTopology`, before the return. It becomes:

```diff
   const log = ordered(request.logEdges);
-  return { pages, log, differences: differencesOf(pages.edges, log) };
+  const narrowed = log.filter(([from, to]) => membership.has(asSlug(from)) && membership.has(asSlug(to)));
+  return { pages, log: narrowed, differences: differencesOf(pages.edges, narrowed) };
```

**THE TWO ASSERTIONS IT MUST BREAK**, both in the F13 pin cases of `test/topology-reconcile.test.ts`, and
neither of them a count of anything:

1. `expect(narrowed.log, "the log side is the population the projection is checked against")` — the log
   side LOSES the stale edge and returns ONE row where the corpus holds two;
2. `expect(narrowed.differences, …)` — becomes `[]` where the corpus states one `log_not_in_pages` row.

If the mutant leaves both GREEN, the pin is a spelling and the repair is not pinned. **REVERT PROOF:**
`sha256sum test/fixtures/wiki-topology-diff.ts` must print the SAME digest before the mutation and after
the restore, plus `git diff` on that file printing nothing — **BYTE-FOR-BYTE, not "the tests are green
again".** The digest of the file as it stands in this change is
`e4910e622ab7a3236ef583eea7d60d07211b6706b4b237192804ac5fb53d3ae3`.

#### (e) THE COVERAGE ENUMERATION — what the two deleted queries asserted, and where each assertion lives NOW

SURVIVED, and where:

- **both diff directions** (`log_not_in_pages`, `pages_not_in_log`) — `differencesOf` in the one fixture,
  asserted by suite A's `expectEmptyDiff`, by suite B's `intact`/`broken`/`healed` comparisons and by the
  F13 pin.
- **per-corpus emptiness** across the corpora that already existed (single compile, after ADD, after
  REMOVE, replay/rebuild, genesis-only, generation-typed, generation-dropped) — unchanged, and reaching
  the shared implementation.
- **both edge counts** — `pages.links` before narrowing and the log's current rows — asserted as a pair by
  suite A's `expect({ pagesEdges, logEdges })` and printed by both suites.
- **target narrowing as a VALUE** — the pin asserts the SET the function returns WITH the rule and
  WITHOUT it (`[[source, member]]` against `[[source, member], [source, phantom], [source, stale]]`), the
  excluded edges by name, and the membership array itself.
- **the log side never narrowed** — the pin's `narrowed.log` assertion, which is the red line of (d).

GONE, each as a decision rather than an omission:

- **GONE-1 and GONE-2 — the pages-side from-filter (`page_directory = 'concepts'`, `orphaned = false`)
  and the qualified-target passthrough: GONE BUT PRE-EXISTING.** The same two rules existed in the deleted SQL
  with **no corpus exercising either** — an orphaned page was never staged beside the pages side, and no
  stored link target was ever already-qualified — so this is an UNCOVERED rule that moved into
  TypeScript, not coverage that was lost. **Settle instruction:** stage (i) an orphaned `concepts` page
  that HOLDS a link and assert its edge is absent from `pages.edges`, (ii) a page in another directory
  holding a link and assert the same, and (iii) a target stored ALREADY qualified (`concepts/x`) and
  assert the prefix is not applied twice.
- **GONE-3 — the raw-SQL-versus-store read of `wiki.pages.links`: GONE, ADVISORY.** The deleted code selected
  `links` through `unnest(p.links)`; the fixture reads it through `listStoredPagesUnfiltered`, so the
  page store's own mapping is now the SOLE reader in both suites — a mapping that dropped or reshaped a
  link would move both sides of the comparison the same way. **What would settle it:** one case that
  reads the same row BOTH ways — the store's `links` and a raw `unnest(p.links)` — and asserts the two
  edge sets equal, placed where a stored link is known to exist.
- **Suite B counting EVERY link before the narrowing: CLOSED BY THIS ENTRY, in (A) as the owner numbered
  it.** `pageEdges()` counted every link, so a phantom that never reached the log could not pass silently;
  after the consolidation `pagesSideDiff()` narrows by default while suite B asserted only
  `differences === []`, which a phantom satisfies by being excluded. The compensating assertion now sits
  beside the intact comparison, in the file's own voice: `expect(intact.pages.excluded, "no link here
  names a retired identity, so the narrowing removed nothing")`. That assertion is the standing red line
  for the latent F13 shape in suite B, and it moved the file to **391 code lines**.
- **GONE-4 — the two INDEPENDENT READERS becoming one: A DESIGN PROPERTY LOST ON PURPOSE, and THE
  RESIDUAL IS A PARTITION OF ONE GAP rather than a list of losses.** A SQL `EXCEPT` and an in-memory set
  difference were two ways of computing the same pages side, and their agreement was a cross-check: a
  defect inside `comparePagesTopology` is now invisible to BOTH suites at once, where before it would
  have shown up as two suites disagreeing. That is the price of one implementation, and it is stated here
  rather than discovered later. **"A defect is invisible" is too wide to act on, so the residual is
  partitioned by WHAT one reader leaves unobservable:** (a) **the MAPPING** — the page store's
  row-to-`Page` conversion, which both sides of both suites now share — covered by **GONE-3**'s raw read
  of the same row both ways; and (b) **the `asPageId` PREFIXING and the ORPHAN FILTER inside the
  function** — covered by **GONE-1**'s and **GONE-2**'s settle cases. **After all three, what remains
  genuinely uncovered is ONLY the narrowing logic itself, which the pin already tests**: targets only,
  never the log side, with the excluded edges returned by name. So the four items above are NOT a list of
  losses but **a partition of ONE gap**, and **the three cases are written in this unit**, in
  `test/topology-comparison-coverage.test.ts`, whose header states the same partition from the test side.
  **One stage is pinned as a REFUSAL rather than as an absent edge:** GONE-1's other-directory stage
  (`page_directory` other than `concepts`) cannot be staged at all — `wiki.pages` admits one category —
  so the case asserts the database's `23514` and the unchanged pages side, because an absent edge over a
  row the schema will not hold would assert nothing.
  What still holds the comparison honest is unchanged and is now wider: neither side is computed by the
  suite that asserts it — the read model comes from the store, the membership from the rule module, each
  suite's log side from its own independent reader — and GONE-3's case gives the read model a second
  reader of its own.

#### (f) THE NAMED SPLIT FOR FILE B — decided at 391, not chosen by the linter at 400

`test/topology-reconcile-vs-projection.test.ts` was at **391 code lines** with **9 lines of headroom**,
fewer than the 15 this record treats as room to work. **So the NEXT case did not go into that file**, and the
split has since happened: it split BY CONCERN — PROJECTION versus RECONCILE — the assignment was named then:

- **PROJECTION** (what the log folds and writes into `wiki.page_links` / `wiki.page_nodes`):
  "rebuilds the projection BYTE-IDENTICALLY twice over a log that holds a merge" — the rows, instants
  included; and "closes a merge's incident edges ONLY where the projector does, and the fold agrees in
  both directions" — `retireNode`'s condition, against the emitter's fold.
- **RECONCILE** (what the emitter appends to the log, or correctly declines to append): "states NOTHING on
  the reconcile AFTER a merge, because the merge already closed its edges"; "RE-ESTABLISHES an edge fact
  DELETED from the log, which is exactly the tampering a healed diff hides"; "states only the DIFFERENCE
  for every page it is HANDED: 0 facts in sync, 1 fact for one change (F10)"; "heals a fact DELETED from
  the log on a page it was HANDED and did NOT rewrite, and the SOURCE states it (F10)"; and "narrows the
  TARGET set only, and never the population the projection is checked against (F13)" — the pages-side pair
  belongs here because both cases ask what the emitter's answer must be, not what the tables hold.
- The shared rig moves with whatever needs it: `RETIRED` and `stageRetirementCorpus` follow the F13 pin.

**The split is NOT executed in this entry** — no file was created, renamed or shrunk here, and nothing was
moved. It is a decision with a trigger: the next case that has to be added to that concern.

#### (g) S#

**No S# claimed new.** S7 — "La topologia reconstruida tiene que ser identica a la que el resolvedor
produce hoy" — is the criterion this unit serves, and its PAGES half is now REPAIRED BY CONSTRUCTION while
its evidence remains **OWED**: the three debts of (b) are the whole of what stands between the repair and
an observation. Nothing here narrows the criterion, and nothing in it reopens L21-L30.

### L32 — THE CLOSE-OUT: the four `pending close-out` cells resolved to the commits that HOLD them, the drift rule MEASURED at today's figures, the blob a name-only diff cannot see, and the two populations that had to be reconciled in writing

This entry closes the documentation-shaped remainder of this feature. It writes the engineering record
this feature never had (`docs/wiki-event-sourced-topology.md`, with its row in `docs/README.md`), resolves
the four `Commit` cells that still read `pending close-out`, and states the drift rule the record's
certificate is judged by. **No suite, no build and no gate ran in this unit** — it is documentation only,
and the last run this feature has is the one L27 quotes.

#### (a) THE FOUR ROWS, each resolved from the REPOSITORY and not from memory

Each commit was found by subject, then CROSS-CHECKED against the row's own description and the files and
tests the commit's diff carries. All four answered **(a) a commit holds it**; none needed the
open-with-a-named-condition form, and none was written without that check. **`pending close-out` survives
on NO row of this table** — 4 cells changed, 4 occurrences removed.

| Row | Commit | What ties that commit to that row |
| --- | --- | --- |
| T12 | `7fa417e7` "feat(wiki): project the node half of the wiki topology, and retire vanished nodes" | The row's build is in its diff and nowhere else: NEW `migration_wiki_page_nodes.sql` (83 lines), its statement-for-statement mirror at the END of `schema.sql` (67 changed lines), both `scripts/apply-schemas.sh` registrations (15), the node fold and the conditional `retireNode` close in `topology-projection.ts` (173 changed lines), the sweep in `topology-emission.ts` (122 changed lines), NEW `test/topology-node-diff.test.ts` (543 lines), a node-row assertion in `test/topology-projection-diff.test.ts`, and the two CORRECTED assertions in `test/genesis-emission.test.ts` and `test/resolver-emission.test.ts` the row records as a correction rather than a legalisation. The later `575a0db7` re-declares a returned node (F9) and is a different claim, not this row's build. |
| T13 | `9d2d79b5` "fix(wiki): stop the reconcile fold seeing merge-closed edges as held" | The row names one fix and one test file, and the commit is both: NEW `test/topology-reconcile-vs-projection.test.ts` (334 lines) and `topology-events.ts` (119 changed lines) carrying the node state folded beside the edge state in the same single pass, with `retireNode`'s CONDITIONAL close mirrored. |
| T14 | `68619418` "test(wiki): measure what the reconcile backstop costs, and record the bound" | The row names `test/topology-cost-bound.test.ts` and the split under the 400-line rule; the commit CREATES that file (473 lines) and MOVES the measurement out of `test/genesis-emission.test.ts` (155 changed lines there). The adjacent `681aa877` restores the contextual type the hoisted `execute` lost (L23(f)) and is not this row. |
| T15 | `c02e77e1` "fix(wiki): derive ONE index membership, and prove the backstop owns F12" | Every element the row names is in the diff: NEW `packages/wiki/src/compiler/index-membership.ts` (62 lines), `PageTopologyRewrite` losing `known` with `topology-emission.ts` deriving it lazily (77 changed lines there), `link-repair.ts` / `link-review.ts` / `trust/page-apply.ts` no longer passing one, `page-scan-source.ts` gaining `createIndexMembershipSource`, `resolver.ts` routed through the rule, and NEW `test/index-membership-f12.test.ts` (340 lines) with the shared `test/fixtures/wiki-case.ts`. |

**A RECORD FULL OF CITATIONS IS ONLY AS GOOD AS SOMEONE RE-RESOLVING THEM AT WRITE TIME**, because a
citation nobody re-reads is a claim about a tree the writer no longer holds, and the document cannot say
whether its own numbers were RE-READ or INHERITED. **The ship step for this close-out did exactly that
before committing:** the four task commits were re-resolved WITH THEIR SUBJECTS (`7fa417e7` "feat(wiki):
project the node half of the wiki topology, and retire vanished nodes", `9d2d79b5` "fix(wiki): stop the
reconcile fold seeing merge-closed edges as held", `68619418` "test(wiki): measure what the reconcile
backstop costs, and record the bound", `c02e77e1` "fix(wiki): derive ONE index membership, and prove the
backstop owns F12"), **both trees** were re-read (`aae2521b`'s `c2afc7e4` and `f7ac34cb`'s `e2eaf6ab`)
with **the two-`.md` diff** between them re-run under clause 3 of (b), **both blob shas** were re-resolved
(`odd/tasks/kg-event-sourced-graph.md` `0c505aa2` → `a3d4fca4` and this document `5247ba47` →
`52ca69b4`), and **`packages/wiki/src/compiler/resolver.ts:249`** was opened to confirm it is the
`isIndexMember` filter inside `indexFromSource` — the citation (d) rests on — and not a line that had
since moved. **The citations are checkable by anyone holding the repository; the STEP is not**, which is
the reason the step is recorded rather than assumed: **before committing a record of citations,
re-resolve every one of them, and say that you did.**

#### (b) THE DRIFT RULE — three clauses, and a count that is BOOKKEEPING and never evidence

**THE THREE CLAUSES:**

1. **A gate-of-record claim NAMES A SHA AND A TREE.** Never a branch: a branch is a movable pointer, a sha
   and a tree are not.
2. **A citation NAMES THE SHA AND THE TREE it was read at**, so the claim can be compared against the state
   a later reader is actually holding.
3. **THE INVALIDATION TEST IS THE TREE DIFF BETWEEN THE TWO TREES**, and **any non-`.md` path invalidates**
   the claim. Not the commit count, not "main has not moved", not a subject line.

**TODAY'S FIGURES, read and not recalled:** measured `aae2521b`
(`aae2521b7be782132984bed36fa3dbcf48ad7195`) / tree `c2afc7e4`
(`c2afc7e4a2a56ef0322228eae086fb69c3f3b6cd`); cited against `f7ac34cb`
(`f7ac34cb084822508ccdf1b40d8cc8dec040861e`) / tree `e2eaf6ab`
(`e2eaf6ab2a53804148a6e0138190480babaf9fdf`); `git diff --name-only c2afc7e4 e2eaf6ab` prints **2 paths,
BOTH `.md`**, non-`.md` count **0**. **The claim is VALID and NO RE-GATE IS REQUIRED.**

**THE COMMIT COUNT IS BOOKKEEPING, AND IT IS STATED AS "SINCE THE GATED COMMIT `aae2521b`", NEVER "SINCE
THE GATED `main`"** — because `main` is precisely the pointer clause 1 refuses, and because "since main"
would silently re-scope itself every time main moves. Today `git rev-list --first-parent --no-merges
--count aae2521b..HEAD` prints **5** (the all-commits count, merges included, is **8**). Both are
bookkeeping: a count can say how much happened and **cannot** say whether the measured tree still describes
the cited one — only clause 3 can, and it answers VALID.

#### (c) THE BLOB REFINEMENT — what a name-only diff cannot see, and this sentence can

The two `.md` paths of (b) are `odd/tasks/kg-event-sourced-graph.md` and
`odd/tasks/wiki-event-sourced-topology.md`. **The cited tree does not contain an EXTRA documentation file:
it contains a NEWER BLOB of one it already had.** `odd/tasks/kg-event-sourced-graph.md` is blob `0c505aa2`
in the gated tree and blob `a3d4fca4` after it — present in BOTH, newer content in the second — and the
feature document itself is `5247ba47` → `52ca69b4`. **A name-only diff prints the same path whether a file
was ADDED or MODIFIED**, which is how L30(c)'s "one documentation file the gate did not measure" reads as
an addition where the objects say a revision. Both readings leave the certificate VALID, and they are not
the same claim, so the record states the one the objects support.

#### (d) THE TWO POPULATIONS — the apparent contradiction, closed in the terms that produce it

`isIndexMember` applied at **`packages/wiki/src/compiler/resolver.ts:249`**
(`.filter((page) => isIndexMember({ slug: page.slug, title: page.title }))` inside `indexFromSource`) DOES
narrow a source population in production. **F13 forbids narrowing the source population.** Both are true,
and they are true together because they answer **different questions**:

- **WHICH PAGES ARE CANDIDATES FOR EDGE RESOLUTION** — the resolver's question. Narrowing the source HERE
  is **CORRECT AND NECESSARY**, and `resolver.ts:249` is cited as exactly that: a mention naming a retired
  identity resolves to nothing, and S6 says an unresolved mention is not an edge.
- **WHICH POPULATION THE PROJECTION IS CHECKED AGAINST** — the comparison's question. Narrowing the source
  HERE is a **DEFECT**: a log still holding an edge to an identity retired afterwards would leave BOTH
  sides at once, and the disagreement the comparison exists to find would be the one it could not see.
  That is why the F13 repair narrows TARGETS ONLY, returns what it excluded, and takes the LOG side
  exactly as the caller read it.

**So the rule is about the QUESTION and not about the set**, and the sentence to keep is: the same
narrowing is correct where it decides who can be resolved, and a defect where it decides who can be
compared.

#### (e) NOTHING FROM THIS BRANCH REACHES `main` UNTIL THE THREE DEBTS CLOSE — two independent reasons

**THE RULE: the tip does not land while L31(b)'s three debts are open** — RED unobserved, GREEN unobserved,
and the source-narrowing mutation RED unobserved.

1. **`main` would then carry an UNEXECUTED refactor of two test suites.** `bc764650` replaces two suites'
   readings of `wiki.pages.links` with one shared implementation, and **this repository's rule is that a
   task is not complete on a partial run.** A behaviour that was never executed against its own suite is
   exactly the shape that rule refuses.
2. **A NON-`.md` commit shipped to `main` INVALIDATES the gate-of-record claim under clause 3 of the
   drift rule in (b).** `bc764650` touches `.ts` files, so landing it would leave `main`'s green a
   statement about a tree it never measured — the one thing L27's certificate may not become.

**TWO INDEPENDENT REASONS THAT AGREE IS EVIDENCE THE RULE IS RIGHT RATHER THAN CONVENIENT:** neither was
derived from the other, they descend from different rules (completeness of a run, validity of a
certificate), and they forbid the same action.

**THE CURRENT STATE, measured:** `main` is `f7ac34cb` and stays there — **the last state whose
gate-of-record claim is valid**, because its tree `e2eaf6ab` differs from the gated tree `c2afc7e4` in
`.md` paths only. The branch is one commit ahead and none behind (`git rev-list --left-right --count
main...HEAD` prints `0	1`), and that one commit is `bc764650`.

#### (f) THE RECORD THAT NEVER EXISTED, and the index row that is no longer dangling

**This close-out writes `docs/wiki-event-sourced-topology.md`, the engineering record this feature never
had, and adds its row to `docs/README.md`.** The feature had reached a state where every claim lived in
this document and no record existed to be consulted — which is why the row could not be added earlier and
was carried as owed in L29(f). It is owed no longer: the record states the identity decision, the two
projection tables and what owns each, the reconcile backstop and where it stops, the certificate and its
qualification, the coverage the consolidation traded away, the two instrument defects, and the deferred
flip.

**The index is made CHECKABLE rather than tidy:** the record states the row count, the record count and
their equality, and carries the command that exits non-zero when they diverge — because two numbers that
agree today are not a bijection, and a command that fails on divergence is.

#### (g) S#

**No S# claimed new.** This entry changes no behaviour, no event type, no criterion and no gate. S7's pages
half remains REPAIRED BY CONSTRUCTION WITH ITS EVIDENCE OWED, exactly as L31(g) states it, and F13's three
debts are unchanged by anything here: this entry writes about them, it does not discharge them.

### L33 — THE MESSAGE THAT ASSERTED A PROPERTY THE TREE DID NOT HAVE, the gate that happened to read the tree instead, and the waiver that would have made the claim a misstatement

This entry records a **SEQUENCE** and the two rules it earned. It changes no behaviour, no event type, no
criterion and no gate; **no suite, no build and no gate ran in this unit.** What it adds is the part of the
split that a commit message cannot carry, and the reason that message is kept exactly as written.

#### (a) THE FALSE MESSAGE, and why it belongs HERE rather than in the commit

**The commit message for the split asserted that the shared setup was "hoisted once into
`test/fixtures/topology-window-suite.ts` rather than duplicated" — AND THAT WAS FALSE AT THE MOMENT IT WAS
WRITTEN.** The fixture hoisted the **corpora** and left the **twelve-line vitest lifecycle copied verbatim
into both new files**, `test/topology-projection.test.ts` and `test/topology-reconcile.test.ts`. The claim
was about the artifact, and it was made in the artifact's own description. The artifact did not have the
property.

**THE SEQUENCE, in order, because the order is the whole of it:**

1. The message was written, and it named a hoist that had been performed for the corpora only.
2. **`fallow:ci` then reported 1 duplication introduced**, and the hook refused the commit — **at gate ONE
   of `.husky/pre-commit`, under `sh -e`, so `tsc --noEmit` and `typecheck:foundation` were never reached**
   rather than passed, exactly as the hook-sequence rule in `docs/wiki-event-sourced-topology.md` requires
   every citation of this hook to say.
3. The lifecycle was hoisted **for real**: the fixture's factory now installs the calling file's own
   `beforeEach` and `afterAll` while that file is still being collected
   (`test/fixtures/topology-window-suite.ts`), and both split files import it from there.
4. **That made the message TRUE RATHER THAN MERELY UNUSED.** The message file was therefore **deliberately
   kept and reused unchanged** — not rewritten to describe the repaired tree, and not discarded because of
   the tree it had described. **The paragraph is honest in the commit that carries it, and the two sentences
   between writing and landing are recorded here**, because a commit message states its own commit's claim
   and has no room for the sequence that made the claim true.

**THE KIND OF ERROR, named because it is NOT the day's other kind.** Every other false instrument this
feature recorded described a **COMPUTATION**: a gate that compared zero files, a print that named the wrong
assertion, a count whose population was unstated. **THIS ONE WAS A COMMIT MESSAGE ASSERTING A PROPERTY THE
TREE DID NOT HAVE — a claim about the artifact, made in the artifact's own description.** The instrument
here is prose, and prose about an artifact is falsifiable by the artifact.

#### (b) THE ACCIDENT: a gate read the TREE and never the MESSAGE, and that is not a designed capability

**THE ONLY REASON THAT CLAIM DID NOT LAND IS THAT A GATE READ THE TREE INSTEAD OF THE MESSAGE.** `fallow:ci`
runs on the **STAGED TREE** — `scripts/fallow-ci.sh` runs `fallow --root . audit --gate new-only` over the
changeset's file CONTENT — so it measured the duplication the message denied. The message itself was never
read by anything: `.husky/commit-msg` takes `$1` and **ignores it deliberately** ("the verdict depends on
the wiring, not on what is being committed"), and `.husky/pre-commit` runs `fallow:ci`, `tsc --noEmit` and
`typecheck:foundation`, none of which opens a commit message. **So no gate in this repository checks a commit
message at all, and the gate that caught the false claim was not looking for it.**

**STATED PLAINLY: THIS IS NOT A DESIGNED CAPABILITY BUT AN ACCIDENT OF WHAT `fallow:ci` HAPPENS TO RUN
OVER.** It caught what no prose review, **no hook that reads a commit message** and no amount of care could
have caught — the
divergence between what a message said about the tree and what the tree was — and it caught that as a side
effect of measuring duplication over the files the changeset touches.

**RULE: WHEN SOMETHING THAT GOOD HAPPENS BY ACCIDENT, THE RECORD SAYS IT WAS AN ACCIDENT, SO THAT SOMEBODY
EVENTUALLY MAKES IT DELIBERATE.** A record that describes an accident as a mechanism teaches the next reader
to rely on something nothing guarantees; then the accident stops happening and nobody knows a check was
lost.

#### (c) THE SUPPRESSION RULE: a suppression comment is a waiver of the finding, not a fix

**A SUPPRESSION COMMENT IS A WAIVER OF THE FINDING, NOT A FIX.** The instance: **`fallow` offered
`suppress-line` for the twelve duplicated lines**, and taking it would have left the tree exactly as it was
while the message went on asserting the hoist — which would have made the claim a **MISSTATEMENT rather than
an error.** An error is corrected by the hoist; a misstatement is protected by the waiver. **It belongs to
the same family as the type-check baseline**, where an allowance added to absorb an inherited red would
defeat the one file whose purpose is to record allowances DELIBERATELY — and to the same rule that says **a
green obtained by quieting the gate is a green about the gate.**

#### (d) S#

**No S# claimed new.** This entry changes no behaviour, no event type, no criterion and no gate, and it fixes
nothing: the hoist, the message and the refused commit are as they stand. It records a sequence and two
rules, and its only operative sentences are about reading evidence — a message is not a measurement of the
tree, and a waiver is not a fix.

## S7: obstructed, and what instrumentation scope means for it

This section writes down what stands between S7 and a demonstration. It adds no requirement and re-scopes no
spec. S7's wording below is the spec's, quoted and not restated.

### 1. S7, verbatim — quoted as the spec it is

> **S7 Criterio de aceptacion** (`## Specs`, this document)
>
> Criterio de aceptacion: La topologia reconstruida tiene que ser identica a la que el resolvedor produce hoy, y el render de paginas tiene que seguir dando el mismo markdown.

Nothing here summarizes it, narrows it or rewrites it. S1-S6 and S8 stand exactly as written, and D1-D6 are
untouched.

### 2. THE OBSTRUCTION, stated concretely

S7 is two clauses, and they stand in two different states of evidence. **The markdown clause is observed, and
the topology clause is now PARTLY observed: the comparison ran, and its own report of the mutation that names
the rule was MISATTRIBUTED. What the remainder needs is a state no run of this feature can produce — a
production reader — and that part cannot be observed at feature scope at all.**

**PART (a): THE OBSTRUCTION THAT REMAINS, AND IT IS NOW MEASURED RATHER THAN ASSUMED — the instrument HAS
RUN, and what it cannot do is REPORT the rule it names.** That instrument is `comparePagesTopology`
(`test/fixtures/wiki-topology-diff.ts:238`), and it executed at branch tip `89190a2a` on a database the harness
STARTED and whose SCHEMA IT REPLAYED: `[test-database] started pgvector/pgvector:pg16 container
determined_goldwasser on postgres://…/test; … schema replayed`. **GREEN observed:
`test/topology-comparison-coverage.test.ts` 3/3 passed** — CASE 1, the store's mapping and the raw column state
the same edges read BOTH ways; CASE 2, the orphaned-page rule plus the SQLSTATE `23514` refusal; CASE 3, the
qualified-target passthrough. **RED observed on the cross-check:** a one-line reshape of the store mapping
(`[from, asPageId(target)]` → `[from, target]`) reddened CASE 1 with *"the store's mapping and the raw column
state the SAME edges, so a mapping that dropped or reshaped a link moves one side and not the other"*, **and
reddened CASES 2 and 3 with it — 3 failed of 3.** So the cross-check bites, and its mutation is **not isolated
to CASE 1.**

**THE SOURCE-NARROWING MUTATION FIRED AND WAS MISATTRIBUTED — a deficit of the REPORT and not of the pin,
recorded as the state AT `89190a2a`, BEFORE THE SPLIT.** On the then-single
`test/topology-reconcile-vs-projection.test.ts` it produced **1 failed / 6 passed**, and the failing assertion
was `unnarrowed.differences` at **:694** — evaluated BEFORE `narrowed.differences` (**:699**) and `narrowed.log`
(**:701**) — so vitest aborted there and **NEVER REACHED the two named pins.** **The pin was real even though
it could not report, measured through the suite's own print:** under the mutation `narrowed.log` was ONE edge
and `rows=[]`; after the byte-exact revert `log` was TWO edges and `rows` one `log_not_in_pages` row.

**THE SPLIT HAS LANDED AND THE SHADOWING IS STRUCTURALLY GONE — `9e8aff4774b79060cb96a31ae1311ade2c97c7bf`,
tree `ee514a5cbd900c5703573db04677b9d5a67baa0f`.** The three assertions now live in DIFFERENT FILES, verified
by opening them at that tree: `unnarrowed.differences` at **`test/topology-projection.test.ts:218`**,
`narrowed.log` at **`test/topology-reconcile.test.ts:231`** and `narrowed.differences` at
**`test/topology-reconcile.test.ts:249`**. **And the split is proved by the MUTATION rather than by the file
move:** under the exact same log-narrowing mutation the reconcile file gave **2 failed / 3 passed** and the
projection file **1 failed / 4 passed** — the two named pins failing in their OWN cases with their OWN
messages, and `unnarrowed.differences` a THIRD, INDEPENDENT failure instead of the shadow that swallowed them.
**The revert is
proved as a DIGEST rather than as a green:** `sha256sum test/fixtures/wiki-topology-diff.ts` =
`e4910e622ab7a3236ef583eea7d60d07211b6706b4b237192804ac5fb53d3ae3`, `git status --porcelain` empty and
`git diff --stat` empty; post-revert `test/index-membership-f12.test.ts` is 6/6 and
`test/topology-reconcile-vs-projection.test.ts` is 7/7 — **THE STATE AT `ee16794e`, in a file DELETED at
`9e8aff47` whose two halves now hold 5 cases each (`test/topology-projection.test.ts`,
`test/topology-reconcile.test.ts`); kept as a record of a past state.** **And ONE MEASUREMENT OF NOTHING,
named as the class it
is:** `test/index-membership-f12.test.ts` was 6/6 GREEN UNDER the mutation **because it does not import
`comparePagesTopology` at all** — so the suite assignment, and not the tool, produced a green about nothing.

**PART (b): THE PART NO RUN CAN CLOSE — the unavailable property is a state in which the reconstruction is
what a reader reads.** The engineering record states it in one paragraph: *"the wiki dimension has no production pages-side comparison, and will not
have one until the flip. Nothing reads `wiki.page_links` or `wiki.page_nodes` in production; `buildGraphData`
(`packages/wiki/src/viewer/graph.ts:95`) still reads `wiki.pages.links`; and the byte-identity proof of the
markdown cannot be re-run through a new read path because that path does not exist yet. The edge and node
diffs that ARE certified compare the log against the resolver's index, and the pages side against
`wiki.pages.links` **inside tests**"* (`docs/wiki-event-sourced-topology.md` §"What is certified and what is
NOT").

**So the demonstration S7's topology clause asks for needs a state no run of this feature can produce, and
the reason is a missing READER rather than a missing measurement.** In phases 1-2 the reconstruction has no
production consumer at all: every comparison of it against "lo que el resolvedor produce hoy" is performed by
a test, on a corpus the test staged, inside the test's own transaction. The only run in which the equivalence
is observed *through the path production uses* — the render and the comparison both reading the
reconstruction — is a run after the flip, and the flip is excluded by S2's scope as a **user constraint fixed
at the start**: *"Moving the readers onto `wiki.page_links` … is the flip, and it is not in this delivery …
It is therefore the first obligation of the next wiki feature"* (`docs/wiki-event-sourced-topology.md`
§"What is deferred, and why: the flip"). **A state no run can produce is not a gap a worker can close by
running more.**

The record says the same thing in its own final section, and this section does not improve on the wording, it
only names why: *"the pages-side comparison is repaired and **has run once, over one file, with its
source-narrowing pins still unreported**; and the acceptance criterion's pages half is therefore OBSERVED AT
INSTRUMENTATION SCOPE and not satisfied as a property of production"*
(`docs/wiki-event-sourced-topology.md` §"What this record does not claim").

### 3. THE RE-SHAPING: what instrumentation scope changes about the S7 claim

**Instrumentation scope moves the claim from "S7 is proven" to "S7 is exercised, over named populations, by
named instruments, with named exclusions — and its own run observed ONCE, in one file, with the rule it names
left unreported".** What follows is the whole of what can and cannot be asserted at that scope, and nothing
outside it.

**What CAN be asserted today, each traceable to a checkpoint:**

- **The diff between the log and the resolver's index is EMPTY IN BOTH DIRECTIONS across every measured
  population** — single compile, after ADD, after REMOVE, replay/rebuild, genesis-only, generation-typed,
  generation-dropped (T4's row, this document).
- **The node half is measured with the same anti-join shape**, both directions empty with the population
  printed, after `ConceptDeprecated` gained a producer (T12/L17, with the before and after lines quoted:
  `index=2 node(s), page_nodes=3 … | log_not_in_index=1` then `index=2 … page_nodes=2 … | log_not_in_index=0 |
  index_not_in_log=0 | rows=[]`).
- **A tampered fact HEALS, quoted in both suites** — the edge fact deleted from the log and re-stated by the
  next reconcile, and the node fact likewise (`L22(c)`).
- **The markdown clause holds on real bytes**: `test/markdown-byte-identity.test.ts`, both halves, "3/3 pages,
  1466 bytes each, `differing=0`" and "1377 bytes each, `differing=0`" (T5/L16).
- **The coverage checkpoints, as a ledger rather than a feeling**: the four deleted queries and where each
  assertion lives now, the SURVIVED list, and the GONE items with the instruction that would settle each
  (`L31(e)`; the same ledger is in `docs/wiki-event-sourced-topology.md` §"What is certified and what is
  NOT"), with `test/topology-comparison-coverage.test.ts` stating the same partition from the test side —
  "the four items above are NOT a list of losses but **a partition of ONE gap**".

**What therefore CANNOT be asserted, stated as four separations rather than as one hedge:**

1. **NOT that the rule the mutation names was OBSERVED to fail — until `9e8aff47`, and it is observed now.**
   The instrument ran and its cross-check bites (subsection 2 above), and at `89190a2a` the SOURCE-NARROWING
   mutation's red named `unnarrowed.differences` at `:694`, **the assertion that does not name the rule**, so
   the two pins never reported. **The split landed at `9e8aff47` (tree `ee514a5c`) and the same mutation now
   reddens each pin inside its own file — reconcile 2 failed / 3 passed, projection 1 failed / 4 passed — so
   THIS separation no longer holds and is kept as the state it described.** **The measurement of nothing still
   stands as the standard:** `test/index-membership-f12.test.ts`
   was 6/6 GREEN UNDER the mutation **and does not import `comparePagesTopology` at all** — *"6/6 green UNDER
   THE MUTATION WAS A MEASUREMENT OF NOTHING"* (`docs/wiki-event-sourced-topology.md` §"The window's evidence
   dies with the worktree, and the rules it earned"). **A green from a suite that cannot see the change is not
   a measurement, and a red on a neighbouring assertion is not a report about the rule.**
2. **NOT that an empty diff proves the source is complete.** This is the feature's own sentence, current at
   `L22(a)`: *"an empty diff over them proves the pipeline is consistent and NOT that the emitter is
   complete"*. S7 is met INDEPENDENTLY over the HANDED page set and **BY CONSTRUCTION** over the pages no
   stage hands the resolver — F11, still **UNMEASURED**.
3. **NOT that every link is inside the comparison.** F13's target narrowing excludes links naming retired
   identities by construction and reports what it excluded, so an empty result is empty **over narrowed
   targets**; and the pages-side from-filter and the qualified-target passthrough are **UNCOVERED rules that
   moved** (GONE-1/GONE-2), with settle instructions named and not staged.
4. **NOT that anything reads the reconstruction.** No production consumer exists
   (`docs/wiki-event-sourced-topology.md` §"What is certified and what is NOT"), so the equivalence is never
   observed outside a test.

**THE DISTINCTION THE WHOLE RECORD TURNS ON, in one sentence each.** *The rule is exercised* — a code path
that implements the comparison runs over a corpus, and its instrument is the same one the checkpoint cites.
*The rule is proven* — that comparison was observed, on a named population, **to be able to fail**: the
mutation that breaks it goes RED on the case that names the rule, the state is restored byte-exactly, and the
provenance or population assertion is what moved rather than a total. **S7 at instrumentation scope may claim
the first. Since `9e8aff47` the second's refusal has moved: every clause of it is met at instrumentation scope,
and what remains is the one state no run can produce — the equivalence observed through the path production
reads** — and the record
already knows why a total cannot stand in for it: *"A count cannot fail for a fact that was never considered"*
(`L22(i)`, this document).

**APPLIED TO THE WINDOW'S OWN RESULT, the definition yields a precise verdict rather than a mood.** The
source-narrowing mutation **DID fire**, the population is **named** (the corpus the suite stages), and the
restore was **byte-exact** (the digest above); **THE THIRD CLAUSE FAILED AT `89190a2a`** — the red named
`:694`, the assertion that does not name the rule — **AND IT IS SATISFIED AT `9e8aff47`**, where each pin fails
on its own message in its own file. **So S7 is EXERCISED AND NOT PROVEN, and what is still missing is neither a
clause of the definition nor a run: it is the PRODUCTION READER the equivalence would have to be observed
through.**

**ONE REASON S7 IS UNPROVEN, and it is a SCOPE LIMIT rather than a defect.**

1. **THE ABSENT PRODUCTION CONSUMER.** `buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) still reads
   `wiki.pages.links` and the flip is out of scope, so nothing READS the reconstruction at instrumentation
   scope. **NO RUN CLOSES IT**; it is the honest scope limit, and the flip removes it in a later feature.

**THE SHADOWING IS NO LONGER ONE OF THEM, and that is the good news of `9e8aff47` (tree `ee514a5c`):** the
split by concern landed, the three assertions now live in different files — `unnarrowed.differences` at
`test/topology-projection.test.ts:218`, `narrowed.log` at `test/topology-reconcile.test.ts:231`,
`narrowed.differences` at `test/topology-reconcile.test.ts:249` — and **the mutation PROVED the independence
rather than assuming it:** reconcile **2 failed / 3 passed**, projection **1 failed / 4 passed**, each pin
failing on its own message and `unnarrowed.differences` a third, independent failure instead of a shadow.
**So the definition's third clause is satisfied at instrumentation scope, and what is left is the state no run
can produce.**

### 4. WHAT WOULD UNBLOCK IT

**EXECUTING THE THREE RUNS IS DONE, AND SO IS THE SPLIT.** RED, GREEN and the source-narrowing mutation all
ran, their numbers are in subsection 2, and the revert is proved by digest; **the SPLIT BY CONCERN named at 391
of 399 non-comment lines (`L31(f)`) LANDED at `9e8aff47` (tree `ee514a5c`)** — projection out of the reconcile
suite, so each pin is its own case and no neighbouring assertion can abort it: one case move and the rig that
travels with it, no new requirement, no production change, no schema, no event type. **THE SMALLEST REMAINING
STEP IS NOT A WORKER'S, because nothing left inside this feature closes the last reason** — the reason is a
missing READER, and a reader is the flip.

**The split belonged to THIS feature and it was delivered here.** It was the last of the debts `L32(e)` names,
and the residual the `Risk: item 6` on `bc764650` carries — *"what discharges it is the commit that lands the
window's evidence, so UNTIL THAT COMMIT EXISTS THE RISK LINE STANDS UNRESOLVED"*
(`docs/wiki-event-sourced-topology.md` §"What is certified and what is NOT"): the evidence exists and is
quoted, the two pins that were unreported above are OBSERVED, and **what remains inside it is the commit
itself**, which is the owner's. **It is NOT the KG landing's:**
nothing in this obstruction is KG's. The only KG contact in this feature is `public.graph_events`, consumed
and never modified (feature header, D1), and the KG branch's own contract move — the retirement write walking
into the projector — is a different tree's obligation, stated as such in
`docs/wiki-event-sourced-topology.md` §"What the failing test encodes, and whose change it is".

**The second lock is the ONLY lock left, and it is not this feature's.** The strongest reading of S7 —
identical *through the path production reads*, with the render reading the reconstruction — needs the flip, which is
*"the first obligation of the next wiki feature"*
(`docs/wiki-event-sourced-topology.md` §"What is deferred, and why: the flip"), together with the four
things that section names a flip would need: F13's remaining debt closed and its narrowing accepted as the rule,
F11's population measured, F7's provenance-and-cadence question answered, and the viewer moved off
`pages.links` (F1). **So the honest split is: the split by concern HAS moved S7's topology clause from a
TWO-REASON debt to a ONE-REASON debt inside this feature, the one reason left is the absent production reader,
and the clause's strongest reading stays obstructed until the flip, in a later feature.**

### 5. Status

**Status: S7 stands OBSTRUCTED — instrumentation scope, not feature scope: ALL THREE of the debts `L31(b)`
named are DISCHARGED (RED and GREEN observed, with the revert proved by digest; and the source-narrowing
mutation's red now NAMES THE RULE it tests, because the split by concern landed at `9e8aff47`, tree
`ee514a5c`). EXACTLY ONE reason is left, and it is a SCOPE LIMIT rather than a fixable defect: THE ABSENT
PRODUCTION READER — `buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) still reads `wiki.pages.links`,
and no run of this feature closes that.**
