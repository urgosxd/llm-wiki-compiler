# Phase 3 — fenced-block KG entities: one entity per block, identity derived, NO schema change

Branch `docs/fenced-block-kg-entities-spec`, base `main` @ `de729b4b`. Phase 3 only: make a captured fenced block reachable in the knowledge graph as an entity of its own kind, with an identity derived from the block's own key, attached to the page that holds it, and dying with its source — adding no column, no foreign key, no constraint and no migration.
Phase 1 (capture) is `odd/tasks/block-capture.md`; phase 2 (search) is `odd/tasks/fenced-block-search.md`. This document reopens neither. Every S below is frozen and quoted verbatim, and every evidence line is cited at the position **re-verified** on this branch — the brief's citations were re-opened one by one and the results are in L2.

## Specs

**S1 — the kind.**

```
S1  A block becomes a KG entity of kind `code` or `diagram`; the kind is the fence's kind,
    already captured in wiki.fenced_blocks.kind.
```

The column exists and is already closed to two values: `packages/wiki/src/dimensions/wiki/schema.sql:404` — `kind text not null default 'code'` — with `constraint valid_block_kind check (kind in ('code', 'diagram'))` at `packages/wiki/src/dimensions/wiki/schema.sql:421` and the classification rule described at `:400-403` (a `mermaid` fence is a diagram, everything else is code). Nothing is captured here; S1 reads what phase 1 already stored.

The KG side stores a kind in `ontology_entities.type`: `packages/llmwiki-kg/db/schema.sql:140` — `type text not null`. No constraint and no index on that table names `type`: the only `type` inside a constraint in the whole KG schema is on the *relationship* table (`unique_edge_per_stack unique (stack_id, from_entity_id, to_entity_id, type)` at `packages/llmwiki-kg/db/schema.sql:203`) and `valid_trigger_type` at `:337` on `backfeed_queue`. So `type` accepts any label, including `code` and `diagram` — **the column is not the obstacle**.

**The obstacle is the ontology allowlist, and it is not a rejection at INSERT.** Verified end to end:

1. A Stack with no declaration of its own is enforced against the default, resolved at the one boundary that knows a Stack exists: `packages/wiki/src/dimensions/kg/index.ts:424` — `return readStackOntology(stored) ?? defaultOntology();` (consumed at `:974`, `const ontology = await resolveOntology(options)`).
2. The default declares sixteen entity types and **neither `CODE` nor `DIAGRAM`** — `packages/llmwiki-kg/ts/src/core/default_ontology.ts:81-98`: `COMPANY, PERSON, ORGANIZATION, TEAM, ROLE, PRODUCT, TECHNOLOGY, SYSTEM, PROCESS, DOCUMENT, REQUIREMENT, DECISION, CONCEPT, EVENT, LOCATION, TIME`. The list is deliberate and documented (`:64-80`), and the vocabulary is advertised to the extraction model in the tool schema (`:14-19`).
3. An endpoint whose type is undeclared produces the reason `UNKNOWN_ENTITY_TYPE` at `packages/llmwiki-kg/ts/src/core/ontology.ts:599-601`, and the per-endpoint class at `:705-708` keeps the node as `{ verdict: "rejected", reason: "UNKNOWN_ENTITY_TYPE" }` rather than dropping it.
4. That verdict is **written**, not thrown: `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:320-322` binds `ontology_verdict`, `ontology_rejection_reason` and `ontology_offending_type`, defaulting the verdict to `'accepted'`. The row is constrained to be self-consistent — `packages/llmwiki-kg/db/schema.sql:488-489`, `check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not null))` — and the vocabulary of the reason is closed at `:483-486`.

**Therefore the exact answer to "what must be declared":** the row is *storable* without declaring anything (it lands as `ontology_verdict = 'rejected'`, and `packages/llmwiki-kg/ts/src/core/aks_serializers.ts:170` renders such a row as refused, `if (row.ontology_verdict !== "rejected") return ACCEPTED_CLASSIFICATION;`); the row is *accepted into the graph* only when `CODE` and `DIAGRAM` appear in the entity allowlist the boundary applies — i.e. in `DEFAULT_ENTITY_TYPES` (`default_ontology.ts:81`) for an unconfigured Stack, or in `stacks.type_catalog` / `stacks.ontology` for a configured one. The cheapest correct move is the default list, because it is code, not data, and it is **not a schema change**.

**And the spelling is UPPER CASE, on both sides — the membership check itself does not fold.** The predicate is `packages/llmwiki-kg/ts/src/core/ontology.ts:551-558`, and its comparison is literal:

```
556:   if (required.includes(type)) return true;
557:   return ancestorsOf(ontology, type).some((ancestor) => required.includes(ancestor));
```

No `toUpperCase`, no `toLowerCase`, no title-casing and no normalisation runs inside it — `Array.prototype.includes` is exact equality. Case folding happens to the **inputs**, before they arrive: a declaration's entries pass through `readTypeNameArray` (`ontology.ts:302-314`) → `requireName` (`packages/llmwiki-kg/ts/src/core/ontology-declaration.ts:74-79`) → `normalizeType` (`:50-52`, `return raw.trim().replaceAll(" ", "_").toUpperCase();`), and a model emission passes through `normalizeEntityType` (`packages/llmwiki-kg/ts/src/core/graph-parse.ts:44-46`, the identical body, called at `:228` for `subjectType`, `:234` for `objectType` and `:267` for standalone entities) or `normalizeType` (`packages/llmwiki-kg/ts/src/core/open-admission.ts:128`, `:134`). That is why the sixteen existing types are all upper case: the stored `type` column has never held anything else.

**Consequence for phase 3, and it is the trap S1 exists to close:** a fence's `kind` is lower case (`packages/wiki/src/dimensions/wiki/schema.sql:404`, `:421`) and phase 3's own writer does **not** travel through the parser, so nothing folds it. `consolidateEntityRows` binds the type verbatim — `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:315`, `${entity.type}` — the trigger copies `type` into `proposed_type` without touching it (`packages/llmwiki-kg/db/schema.sql:584`, `if new.proposed_type is null then new.proposed_type := new.type; end if;`), and no constraint normalises it (`type text not null`, `:140`). A row written with `code` would therefore be compared literally against `CODE` at `ontology.ts:556` and land `rejected` again — the exact silent failure declaring `CODE` was meant to remove. Phase 3 must fold the fence's kind through the **same exported** `normalizeType` (`ontology.ts:50`) before the write, so the stored spelling is `CODE`/`DIAGRAM`. If it does not, the split is silent twice over: `ontology_offending_type` is unconstrained free text — only the *reason* vocabulary is closed (`packages/llmwiki-kg/db/schema.sql:483-486`) and `:488-489` is the verdict/reason equivalence — so the CHECK would not catch `code`; and the type-composition linter groups the stored strings verbatim (`packages/llmwiki-kg/ts/src/core/lint/type-composition-axis.ts:124-129`, `select type, count(*)::int … group by type`), so `code` and `CODE` would be counted as two types, while the read path's type filter compares literally in SQL (`packages/llmwiki-kg/ts/src/core/graph_read.ts:333-338`, `type = ${type}` / `canonical_type = ${type}`). Data precedent for the upper-case spelling: the fixtures store `"SYSTEM"`, `"SYSTEM"`, `"CONCEPT"` (`packages/llmwiki-kg/ts/src/routes/pages-harness.ts:273`, `:276`, `:279`) and the parser test pins `"knowledge area"` → `"KNOWLEDGE_AREA"` (`packages/llmwiki-kg/ts/src/core/extraction-graph.test.ts:57-71`).

**S2 — the identity.**

```
S2  Its identity is DERIVED and DETERMINISTIC from the block's own identity
    (stack, source, content_hash, occurrence) -- never from a model's title, never from the
    page slug, which the compile renames freely and writes no alias for.
```

The block's own identity is already a database fact: `constraint unique_fenced_block_per_source unique (stack_id, source_identity, content_hash, occurrence)` at `packages/wiki/src/dimensions/wiki/schema.sql:425-426`, with `content_hash` defined as `SHA-256 (hex) of block` at `:379-381`, `occurrence integer not null` at `:385` with `check (occurrence >= 1)` at `:415`, and `source_identity text not null` at `:377`. No column of that table names a page — the column list runs `:367-413` and the key `:425-426` — which is the physically enforced form of "the page is an ATTRIBUTE".

The entity's identity mechanism is a **trigger default, not a generated column**: `packages/llmwiki-kg/db/schema.sql:610` — `alter table ontology_entities alter column identity_key set not null` — with `unique_identity_per_stack unique (stack_id, identity_key)` at `:524-525`, filled by `create or replace function kg_entity_identity_key()` at `:581-590`, whose derivation is `:586` — `new.identity_key := lower(btrim(new.name));` — and which fires only when the caller supplied nothing (`:585`, `if new.identity_key is null or btrim(new.identity_key) = '' then`), because a pipeline that computes an identity always wins (`:574-578`). The bare form is fixed by contract elsewhere too: `packages/llmwiki-kg/ts/src/core/identity/key.ts:63-65` — `storedNameKey(name)` returns `name.trim().toLowerCase()` — and `:7-16` states why deviating from `lower(btrim(name))` would fork a second identity.

On the path that exists, **no caller supplies a key**: `packages/wiki/src/dimensions/kg/index.ts:1006-1011` builds the handle from `entities: extraction.entities`, `:570` hands them to `consolidateEntityRows`, and `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:318` binds `entity.identityKey ?? null`. So on the wiki→KG path the entity's identity **is** `lower(btrim(name))` — the name is the identity, which is why the naming task comes first.

The slug is not usable as identity, and this is verified rather than assumed:

- A page's identity is `primary key (stack_id, page_directory, slug)` at `packages/wiki/src/dimensions/wiki/schema.sql:111`, and a slug is `slugify(concept.concept)` — the *model's* concept label — at `packages/wiki/src/compiler/extraction-merge.ts:45` and `:140`. A recompile that names the concept differently yields a different slug for the same page's content.
- The compile writes no alias for a *page* rename. `wiki.pages.aliases` (`schema.sql:102-106`, "The merged-away names that resolve to this page") is populated from the concept-identity stage — `packages/wiki/src/compiler/identity-stage.ts:59-68` (`aliasesBySlug`, "Persisted into that page's frontmatter `aliases`") and `:163` `foldedNamesByGroupSlug(decisions)` — i.e. it records names folded onto a surviving slug, not the previous slug of a renamed page. A block row that stored the slug would therefore be pointing at a string the next compile is free to change with no record.

**S3 — the death.**

```
S3  The block entity dies with its source in the same transaction as its page (inherits S3/S6
    of the search phase).
```

The inherited rule is `odd/tasks/fenced-block-search.md` §Specs S3 ("blocks die with their source in the same transaction as its pages") and §Specs S6 ("retraction is transactional by construction"); neither is restated here.

The routine already exists, takes the caller's handle, and must not be re-implemented: `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:933-944` — `forgetDocumentRows(tx: Database, stackId: string, source: string)` — running `retireRelationshipsOnlySupportedBy` (`:938`), `retireGraphRowsOnlySupportedBy` (`:939`) and then `delete from stack_documents … where storage_path = source` (`:940-943`). The entity half is `packages/llmwiki-kg/ts/src/core/source-forget.ts:134-143` — `retireGraphRowsOnlySupportedBy(tx, stackId, source)` — whose predicate at `:78-88` retires an entity only when **no document with a different `storage_path` supports it**.

That predicate is what makes S3 land for free, and it is the second load-bearing argument for a source-namespaced name: `consolidateEntityRows` records the contributing document for every entity it writes — `packages/llmwiki-kg/ts/src/core/graph-support.ts:78-90`, `recordContribution` inserting into `entity_source_documents` on conflict do nothing — so a block entity derived from one source is single-supported by construction and the existing retirement reaches it with no new sweep.

The transaction is also verified, and it is **two transactions today**:

- The retraction path deletes graph rows inside one transaction — `packages/api/src/host/api-source-retraction.ts:341` `await db.transaction((tx) => attemptRemoval(tx, request));` — calling `:479` `forgetDocumentRows(forgetHandle(tx), …)` and `:485` `markSourceRetracted(tx, …)` on that handle.
- The page half is a **different** transaction: `packages/wiki/src/dimensions/wiki/page-store.ts:476-491` `deleteStoredPage(… callerTx?)` deletes `wiki.pages` (`:484-488`), joined to the page batch by `packages/wiki/src/dimensions/wiki/page-write-sink.ts:113-119` via `activePageBatchTransaction()`.

So "the same transaction as its page" means the **page-removal batch's** handle, and the entity delete must be handed that handle rather than opening its own. Where the retraction path is the one in flight, the graph delete already commits with that source's mark (`:479`, `:485`) and the page follows in the reconcile compile.

**S4 — no schema change.**

```
S4  NO schema change: no new column, no new FK, no constraint edit, no migration.
```

Every column S1-S3 touches already exists on `de729b4b`: `type` (`packages/llmwiki-kg/db/schema.sql:140`), `identity_key` (`:395`, made `NOT NULL` at `:610`), the trigger that fills it (`:581-590`, `:604-605`), `entity_pages.entity_name` (`:237`), and `entity_source_documents` (`:215-220`). The uniqueness rule is the one already enforced (`:524-525`), and the class columns are already constrained (`:480-489`).

`properties jsonb` is **still never written by production code**: the column is `properties jsonb default '{}'::jsonb` at `packages/llmwiki-kg/db/schema.sql:147`; the two production entity inserts are `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:308-325` and `packages/llmwiki-kg/ts/src/core/consolidation.ts:175-183`, and neither names it — the second says so in words at `consolidation.ts:165-167` ("`properties` is never written … so absorbed entities keep the column default `{}`"). A search for `set properties` / `properties =` in non-test, non-harness KG sources returns no write. The files that DO write it are test harnesses — `packages/llmwiki-kg/ts/src/routes/pages-harness.ts:268-271`, `packages/llmwiki-kg/ts/src/routes/aks-harness.ts:327-330` — which is why a phase-3 writer must not start: the read path projects `properties.kg_classification` itself (`packages/llmwiki-kg/ts/src/routes/aks/context.ts:296-300`), so a stored map would be a second author of the same key. Phase 3 stores nothing there.

The only declaration phase 3 adds is a **code-level default** (`default_ontology.ts:81`), which is not DDL.

**S5 — the parent link.**

```
S5  The parent link is `entity_pages` to the page that holds the block -- an existing table.
```

The table, verified whole: `packages/llmwiki-kg/db/schema.sql:234-243`

```
create table if not exists entity_pages (
    entity_id uuid primary key references ontology_entities(id) on delete cascade,
    stack_id uuid not null references stacks(id) on delete cascade,
    entity_name text not null,
    markdown text not null,
    graph_version text not null,
    source_type text not null default 'compiled',
    generated_at timestamptz not null default now(),
    generated_by_model text
);
```
plus `create index if not exists idx_pages_stack on entity_pages(stack_id)` at `:245`.

**Three facts about it decide how S5 can be implemented, and one of them corrects the brief's phrasing:**

1. **The link is by NAME, not by foreign key.** There is no column referencing `wiki.pages` and no FK to it — the "page" is `entity_name text not null` (`:237`) and the cached body is `markdown text not null` (`:238`). So "attached to the page that holds the block" is a *string* equality (the wiki page's slug), not referential integrity: deleting a `wiki.pages` row does **nothing** to this table.
2. **It dies only through the entity.** The single cascade that can remove the row is `entity_id … on delete cascade` (`:235`). This is exactly why S3 is the right instrument and why S5 needs no extra delete: retire the entity, and the parent link goes with it.
3. **It is written lazily, by a read, not by ingest.** The only writer is `storePage` at `packages/llmwiki-kg/ts/src/core/page/cache.ts:101-121` — an `insert … on conflict (entity_id) do update` (`:114-119`) that overwrites `markdown`, `graph_version`, `generated_at`, `generated_by_model` **and `entity_name`** — reached only through `getOrGeneratePage(tx: Database, entityId: string)` at `packages/llmwiki-kg/ts/src/core/page/cache.ts:136-139`, exported at `packages/llmwiki-kg/ts/src/core/page_generator.ts:79` and called only from the HTTP page routes: `packages/llmwiki-kg/ts/src/routes/pages/all-pages.ts:50` and `packages/llmwiki-kg/ts/src/routes/pages/one-page.ts:133`. It is **not** reachable from the ingest/commit path, which writes only the document row, the entities, the edges and the chunk-hash ledger (`packages/wiki/src/dimensions/kg/index.ts:559-598`).

Consequence, stated so it is not discovered later: writing the parent link at ingest means inserting this row ourselves with `entity_name` = the holding page's slug and `markdown` = the block's verbatim bytes, and the on-demand generator **will later replace that row** on conflict. The overwrite is the pin, not a footnote.

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2 | Writer | **THE NAME, FIRST — it IS the identity.** One pure function derives a block entity's name from `(source_identity, content_hash, occurrence)` only, so the trigger's `lower(btrim(name))` (`packages/llmwiki-kg/db/schema.sql:585-586`) is byte-identical to the name itself and the stored `identity_key` (`:524-525`) is the block's key plus nothing. Shape: `block#s<sha256hex(source_identity)>.<content_hash>.<occurrence>` — lowercase hex and `.`/`#` only, so `lower(btrim(·))` is the identity function on it; no length limit exists to respect (`name text not null`, `:139`; no `char_length` in the KG schema at all), so both hashes go in **full (64 hex each) rather than truncated**, because a truncated key turns "two blocks are two entities" from a proof into a probability whose failure mode is two blocks silently merged into one row. `#` is the repository's own anchor separator (`packages/llmwiki-kg/ts/src/core/identity/key.ts:49`) and its presence makes `isDisambiguatedIdentityKey` true (`:122-124`), so no name-folding match can ever merge a model mention onto a block entity; the prefix `s` keeps the key out of the legacy `#<uuid>` split namespace (`:36-42`). **Kind is deliberately NOT in the name**: `kind` is not in the block's key (`packages/wiki/src/dimensions/wiki/schema.sql:425-426`) and `type` is in no entity constraint (`packages/llmwiki-kg/db/schema.sql:140`, `:203`), so putting it in the name would give one block two identities the day a fence is reclassified. Pins: same block in → same name out across two recompiles; a page rename changes no name (no slug in the input); a source moving changes the name only through `source_identity`; a content change is a new name (`occurrence` and `content_hash` both move). **Risk item 1** — a shipped wrong scheme writes rows whose repair is a DELETE of graph rows that `entity_source_documents`, `ontology_relationships` and `entity_pages` now point at (`packages/llmwiki-kg/db/schema.sql:215-220`, `:185-186`, `:235`), and deletion is the only repair because the constraint cannot be relaxed in place (**S4**). **Risk item 3** — the name format becomes the identity key every later reader matches on. | pending |
| T2 | S1 | Writer | Declare `CODE` and `DIAGRAM` — **upper case, and it has to be both sides** — in the entity allowlist the boundary applies: `DEFAULT_ENTITY_TYPES` (`packages/llmwiki-kg/ts/src/core/default_ontology.ts:81-98`), resolved at `packages/wiki/src/dimensions/kg/index.ts:424`. The membership test does **not** fold case (`packages/llmwiki-kg/ts/src/core/ontology.ts:556`, `if (required.includes(type)) return true;`) — folding is applied to the declaration (`normalizeType`, `packages/llmwiki-kg/ts/src/core/ontology-declaration.ts:50-52`) and to parser emissions (`normalizeEntityType`, `packages/llmwiki-kg/ts/src/core/graph-parse.ts:44-46`), and phase 3's writer is the one caller that reaches `consolidateEntityRows` without passing the parser, so it must fold the fence's lower-case `kind` (`packages/wiki/src/dimensions/wiki/schema.sql:404`, `:421`) through that same exported `normalizeType` (`ontology.ts:50`) before binding it: the stored value must be `CODE`/`DIAGRAM`, never `code`/`diagram`, or the row is refused at `:556` exactly as before. No DDL (**S4**): the vocabulary is code. Pin three directions, and assert the first two **through the real boundary that resolves the ontology** — the `resolveOntology` step at `packages/wiki/src/dimensions/kg/index.ts:424` / `:974` — not around it by handing `parseTripletsWithOntology` a literal ontology: a `code`-kind fence lands `ontology_verdict = 'accepted'`, a `diagram`-kind fence lands `ontology_verdict = 'accepted'`, and every one of the sixteen existing types still classifies exactly as before. **Risk item 3** — the default vocabulary is a consumed contract: it is advertised to the extraction model in the tool schema (`default_ontology.ts:14-19`) and pinned by the ontology tests, so widening it changes what every unconfigured Stack is told it may emit. | pending |
| T3 | S1, S2, S5 | Writer | The creation path: for each `wiki.fenced_blocks` row of the page's source, create the entity **through the one consolidation pass that already exists** — `consolidateEntityRows(tx, stackId, documentId, extracted)` (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:363-368`), reached from `packages/wiki/src/dimensions/kg/index.ts:570` — never a second `insert into ontology_entities`. Reuse buys three invariants for free: the trigger-derived identity (`:585-586`), the `entity_source_documents` contribution that makes the block single-source-supported (`packages/llmwiki-kg/ts/src/core/graph-support.ts:78-90`), and the class columns. The parent link (S5) is the existing row shape, `entity_name` = the holding page's slug, `markdown` = the block's verbatim bytes, `graph_version` = the entity's own hash (`packages/llmwiki-kg/ts/src/core/page/graph-version.ts`); do NOT write `properties` (**S4**). Pin that a later `getOrGeneratePage` does not silently replace the row's `entity_name` (`packages/llmwiki-kg/ts/src/core/page/cache.ts:114-119`). **Risk item 1** — it creates the durable rows T1 and T4 have to be able to unwind, and the same write can half-land. | pending |
| T4 | S3 | Writer | The death: hand the page-removal batch's handle to the routine that already exists — `forgetDocumentRows` (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:933-944`) with its entity half `retireGraphRowsOnlySupportedBy` (`packages/llmwiki-kg/ts/src/core/source-forget.ts:134-143`, predicate `:78-88`) — instead of writing a sweep. Join the transaction the page dies in: `deleteStoredPage` (`packages/wiki/src/dimensions/wiki/page-store.ts:476-491`) with `activePageBatchTransaction()` (`packages/wiki/src/dimensions/wiki/page-write-sink.ts:113-119`), which is a DIFFERENT transaction from the retraction path's (`packages/api/src/host/api-source-retraction.ts:341`, `:479`, `:485`). Pin all three effects: the entity row is gone, its `entity_pages` row is gone only by the `:235` cascade, and an entity another source still supports survives (`source-forget.ts:80-87`). **Risk item 1** — destructive deletion path: an over-broad predicate deletes graph rows a live source still supports. | pending |
| T5 | S4 | Lead | The no-schema-change audit, as a measurement rather than a promise: the KG DDL is byte-identical to `de729b4b` (no new column, no FK, no constraint edit, no new migration file, nothing added to the schema-apply list), `properties` is still written by no production path (`document-consolidation.ts:308-325`, `consolidation.ts:175-183`, and the only writers are harnesses), and `identity_key` is either left to the trigger (`schema.sql:585-586`) or supplied byte-identically to it (`packages/llmwiki-kg/ts/src/core/identity/key.ts:63-65`). **Risk: none** — it adds no behaviour; its whole content is a diff and a grep over a tree that phase 3 does not change, so there is no effect to be hard to detect or hard to undo. | pending |

## Log

**L1 — the user's request, verbatim, typo included.**

```
continua con la phase 3
```

**L2 — the decision already taken, recorded and NOT reopened; its citations were re-verified here, and they hold.** The decision, verbatim:

```
The recon found `unique (stack_id, identity_key)` with `identity_key = lower(btrim(name))`
at packages/llmwiki-kg/db/schema.sql:524-525 and :586, and `type` appears in NO constraint.
So a `code` entity named X cannot coexist with concept X in the same stack: phase 3 cannot
create its rows at all until identity is resolvable.

CHOSEN: a derived, namespaced, deterministic name -- ZERO schema change. A name is DATA;
a bad naming scheme is repairable later without touching a constraint that existing rows
depend on. Rejected: adding kind to the identity key (DDL on identity, hard to undo).

The parent is NOT invented either: `entity_pages` already links an entity to a page
(schema.sql:234-243). Phase 1 already decided the container IS a wiki.pages row, so
"child of the ontology item" becomes "block entity attached to the page that holds it".
NO parent column, NO new FK, NO migration.
```

Those citations are the **recon's**; each was re-opened on this branch and the numbers below are the ones actually read:

- `packages/llmwiki-kg/db/schema.sql:524-525` — confirmed exact. `:524` is `alter table ontology_entities add constraint unique_identity_per_stack`, `:525` is `unique (stack_id, identity_key);`.
- `packages/llmwiki-kg/db/schema.sql:586` — confirmed exact: `new.identity_key := lower(btrim(new.name));`.
- "`type` appears in NO constraint" — confirmed for `ontology_entities`: no check, no unique and no index names its `type` column (`:140`); the only `type` in a constraint is the relationship-table one at `:203` and `valid_trigger_type` at `:337`. Nuance worth keeping: the row is *not* refused by any constraint; it is stored with `ontology_verdict = 'rejected'` (`:480-489`), which is what "cannot coexist" actually looks like at the database.
- `entity_pages` at `packages/llmwiki-kg/db/schema.sql:234-243` — confirmed exact.

**Corrections found while re-verifying, adopted in the S above and not silently dropped:**

1. `unique (stack_id, name)` (`constraint unique_name_per_stack`, `packages/llmwiki-kg/db/schema.sql:172`) is **dropped** later in the same file — `:522`, `alter table ontology_entities drop constraint if exists unique_name_per_stack;` — so the identity rule really is `unique (stack_id, identity_key)` alone, and only the non-unique index `idx_entities_stack_name` (`:526`) is left on the spelling. The reasoning of L2 stands; the mechanism is one constraint, not two.
2. `identity_key` is **application/trigger-filled, not a generated column** (`:581-590`, `:604-605`), and a caller-supplied key wins (`:585`, `:574-578`). That is what lets T1 claim the name *is* the identity on the wiki→KG path (`packages/wiki/src/dimensions/kg/index.ts:570` → `document-consolidation.ts:318` supplies none), while leaving the door open for a future caller that computes one.
3. `entity_pages` links an entity to a page by **name** (`entity_name text not null`, `:237`), not by foreign key, and there is no FK to `wiki.pages` anywhere in the KG schema (verified: the only `wiki.` mentions in `packages/llmwiki-kg/db/schema.sql` are prose at `:729` and `:739`). S5 is therefore satisfiable with zero DDL, but it is *not* referential integrity, and the row is written lazily by the page routes, not by ingest (S5, fact 3). Phase 3 must own that overwrite rather than assume it away.
4. "an entity of that type is stored REJECTED … a SILENT rejection" is right about the outcome and needs one word of precision: nothing throws and nothing refuses the INSERT; the caller-supplied class lands the row as `rejected` with reason `UNKNOWN_ENTITY_TYPE` (`document-consolidation.ts:320-322`, `ontology.ts:599-601`), and a read surfaces it as refused (`aks_serializers.ts:170`). The silence is the absence of an error, not the absence of a row.
5. The membership test compares the type **literally**, so folding has to happen on the caller's side and the declaration alone buys nothing: `isEntityTypeAllowed` is `packages/llmwiki-kg/ts/src/core/ontology.ts:551-558` and its comparison is `required.includes(type)` at `:556` — no `toUpperCase`, no `toLowerCase`, no title-casing, no normalisation of any kind, because `Array.prototype.includes` is exact equality (the only other comparison on that line's neighbour, `:557`, inherits the same exactness through `ancestorsOf`). Declaring `CODE` and then writing a lower-case `code` therefore **satisfies the declaration and still lands the row `rejected` with reason `UNKNOWN_ENTITY_TYPE`** (`:599-601` produces the reason, `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:320-322` writes it): the membership test never folds, so the declaration is met and the row is refused anyway. Folding exists, but it is applied **elsewhere — to the inputs, never to the comparison**: to a declaration through `normalizeType` (`packages/llmwiki-kg/ts/src/core/ontology-declaration.ts:50-52`, `return raw.trim().replaceAll(" ", "_").toUpperCase();`, re-exported at `packages/llmwiki-kg/ts/src/core/ontology.ts:50` so the package keeps one label rule rather than two) and to parser emissions through `normalizeEntityType` (`packages/llmwiki-kg/ts/src/core/graph-parse.ts:44-46`, the identical body). So a caller that reaches the writer **without passing the parser** — which is exactly phase 3's writer — must fold through that same exported `normalizeType` before binding the type; no path inside the writer will do it for it. This is the most dangerous of the five, because declaring the type makes the work **look done**: every pin that existed before the writer is written still passes, and every row the writer produces is silently stored `rejected` — a success signal that is the failure. It is recorded in S1's evidence (the `:556` reading above) and in T2 (the requirement to pin both directions through `resolveOntology`), which is exactly why a future implementer reading only this list would not find it: this list is where corrections are looked for, and the most dangerous one was filed in the spec instead.
