# kg event-sourced graph

The KG's graph is built from `graph_events` as its source of truth, with
`ontology_entities` and `ontology_relationships` (plus their attribution tables) as a
rebuildable projection. The shared event store already exists and is merged at `a75a7ae0`;
this feature is its first real consumer and does not modify that contract.

## Specs

S1. Objetivo, verbatim:
> Que el grafo KG se construya desde graph_events como fuente de verdad, con ontology_entities y ontology_relationships como proyección reconstruible.

S2. Alcance, verbatim:
> Dentro: entidades, relaciones tipadas, atribución a documentos (entity_source_documents, relationship_source_documents), y el veredicto de ontología por nodo. Fuera: stacks, catálogo de tipos, kg_evidence (es procedencia derivada, no hecho de dominio) y kg_contradiction_findings (es resultado calculado — un finding se regenera, no se registra como hecho permanente).

S3. Eventos, verbatim:
> NodeDeclared (nodo; fija identity_key, nombre, tipo, properties, procedencia) · NodeCorroborated (nodo; otra fuente confirma: confidence entrante, candidato de descripción) · NodeRenamed (nodo; no cambia identidad) · NodeTypeClassified / NodeTypeRejected (nodo; veredicto de ontología) · NodeRetired (nodo; cierra vigencia) · EdgeDeclared (arista; (from, to, type, polarity, modality) completo) · EdgeCorroborated (arista) · EdgeRetired (arista) · DocumentAttached (nodo o arista; para que la atribución a fuentes sea reconstruible). Re-tipar una arista = EdgeDeclared en un stream nuevo + EdgeRetired en el viejo. Dos eventos, nunca un update.

S4. Identidad — bloqueante duro, verbatim:
> identity_key se deriva hoy por trigger de lower(btrim(name)) (db/schema.sql:585-593), un campo mutable. Con eso, renombrar bifurca el stream. Antes de emitir el primer evento: la derivación sale del trigger y pasa a la capa de comandos, NodeDeclared la fija, y nada la recalcula.

S5. El problema real, verbatim:
> el write path actual decide leyendo la tabla — findExistingEntity consulta para decidir qué escribir, y ACCEPTED_WINS_SET resuelve conflictos con greatest(confidence) como expresión SQL dentro del upsert (document-consolidation.ts:295, :444-549). Bajo ES la regla se muda al proyector: el comando lee la proyección para decidir qué evento emitir, pero la regla de fusión (greatest de confidence, descripción que gana por confidence, precedencia de veredictos) pasa a ser una función pura de (estado, evento). document-consolidation.ts no se envuelve: se reescribe, y esa tabla de reglas hay que extraerla y fijarla con tests antes de tocar nada.

S6. Orden de migración, verbatim:
> 1. Emisión en sombra — el write path actual sigue igual y además appendea eventos; los reads no cambian. 2. Proyección sombra + diff ← criterio de aceptación. 3. Flip — el proyector es el único escritor, los comandos emiten, se borra el write path viejo. 4. Checkpoints sólo para proyecciones derivadas.

S7. Criterio de aceptación, verbatim:
> la proyección sombra, reconstruida desde el log, tiene que ser idéntica a las tablas vivas — mismo conjunto de entidades, mismas aristas, misma atribución, mismos confidence. Un EXCEPT en las dos direcciones que devuelva vacío. Sin ese diff no hay evidencia de que el log sea fiel. Segundo criterio, más fuerte: replay dos veces debe dar el mismo resultado. Si el proyector depende del estado de la tabla, la segunda pasada difiere.

S8. Riesgos declarados, verbatim:
> reescritura de document-consolidation.ts con reglas semánticas (items 3 y 6 — cambia contratos de escritura que otros caminos consumen, y un error en la regla de fusión no lo detecta ningún test actual). Un solo escritor de la proyección: dos escritores es corrupción silenciosa.

S9. Binding rule 1, verbatim from the assignment:
> The phase order above is MANDATORY. Do not begin the flip before the shadow-primera projection diff is empty in both directions and replay-twice is byte-identical. A flip on any other basis is out of bounds.

S10. Binding rule 2, verbatim:
> The identity blocker comes first. Prove with a test that a rename does not fork the stream, before any event is emitted.

S11. Binding rule 3, verbatim:
> Extract the merge-rule table (greatest confidence, description-wins, verdict precedence, ACCEPTED_WINS_SET) and pin it with tests against the CURRENT behaviour BEFORE rewriting. Each rule gets a test that fails if the rule changes. Do not rewrite document-consolidation.ts against unstated rules.

S12. Binding rule 4, verbatim:
> The shadow projection must not disturb the live read path. Live reads keep working while both write paths run.

S13. Binding rule 5, verbatim:
> Exactly one writer per projection after the flip. Two writers is out of bounds.

S14. Binding rule 6, verbatim:
> Relaciones tipadas: re-typing an edge is EdgeDeclared on a NEW stream plus EdgeRetired on the old one. Never a mutation, never an upsert.

S15. Binding rule 7, verbatim:
> Do not touch the shared contract under packages/foundation/src/graph-events/ and do not change graph_events DDL. If you find a concrete defect there, STOP and report it to the manager with the measurement.

S16. Binding rule 8, verbatim:
> New tables get RLS and registration in scripts/apply-schemas.sh REQUIRED_TENANT_TABLES. Never add a table that --check cannot see.

S17. Binding rule 9, verbatim:
> pnpm run typecheck:tests is red on a PRE-EXISTING wiki diagnostic (packages/wiki/src/ingest/web-error-redaction.test.ts). It is not yours. Do not fix it, do not touch test-typecheck-baseline.json.

S18. Binding rule 10, verbatim:
> Do NOT push, do NOT merge to main, do NOT delete branches. Integration is the manager's call.

S19. Binding rule 11, verbatim:
> Report with evidence only: quote real command output, name which S# each task covered, and say plainly what you did not run or could not verify. Never claim a check you did not observe. If a phase cannot meet its criterion, stop and report rather than redefining the criterion.

S20. Vocabulary extension, ruled by the Manager, verbatim:
> DECISION: extend the vocabulary. The exclusion option is REJECTED, permanently.
>
> Why, and it is the same principle I applied to the wiki feature hours ago: a projection that is not authoritative for half its writers is not a projection, it is a partial transcript with a green next to it. Excluding five writers would mean the log tells the truth about some facts and silence about others, and no reader could tell which is which from the log alone. I rejected a scoped criterion for the wiki and I am not accepting one here.
>
> The inventory you found is the real scope of "one writer", and one of its members is disqualifying by design, not by taste: source-forget DELETEs. Under an append-only log a deletion that leaves no trace cannot be replayed, so that writer cannot coexist with the criterion at all. It must become a fact.
>
> Two rules for this extension:
> - This is a spec change, so it is recorded as such: append the new S# to the feature document with a Log entry stating that the vocabulary was extended because one writer deletes and four state facts the original nine kinds cannot express, and that the manager ruled the extension rather than excluding the writers. Do not rewrite S1-S19.
> - Forget is a fact about validity, never erasure. Nothing in this feature may hard-delete a node, an edge, an attribution row or an event.

S20a. The vocabulary is extended, not narrowed: every writer of `ontology_entities` / `ontology_relationships` must state its fact, and no writer may be excluded from the projection to make the criterion reachable.

S20b. **S7 is unchanged.** The shadow diff must be empty across ALL five writers once they emit. A diff that is empty only over a subset is not S7 met.

S20c. **Forget is a fact about validity, never erasure.** No statement in this feature may hard-delete a node, an edge, an attribution row or an event.

S20d. A new event kind is minted only where the fact genuinely differs from every existing kind; a fact that an existing kind already states reuses that kind rather than gaining a synonym.

S20e. `packages/foundation/src/graph-events/` is out of bounds: if a gate can only pass by changing it, STOP and report to the Manager (`typecheck:kg`'s two red diagnostics are the Manager's to fix on `main`).

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S19 | Writer | This document: the header, Specs S1-S19 verbatim, the task rows and the Boundaries section | f27dc3e8 |
| T2 | S5, S8, S11 | Writer | The merge-rule table as code plus tests that observe EVERY rule through today's write path, before anything is rewritten: `greatest(confidence)` on edges, the description that wins by confidence, the node `+0.05` per new contribution capped at 1.0, the node description-longer-wins rule, `ACCEPTED_WINS_SET` verdict precedence (an acceptance is never downgraded, a stored rejection is upgraded, the first refusal keeps its reason), and the first predicate surviving a collision | d4f020c4 (done: 16 cases green, 6 rules mutation-pinned — L3) |
| T3 | S4, S10 | Writer | Identity leaves the trigger: the command layer derives `identity_key`, `NodeDeclared` fixes it, and nothing recalculates it. The test proves a rename keeps the same identity and the same stream, and does not fork it | 02030ea3 (done: fork refused on both tables, 8/8 green + DB-measured key parity, casing class pinned — L4-L6) |
| T4 | S2, S3, S5 | Writer | The KG event vocabulary — the nine event types, their payloads and their stream keys — and the pure projector `apply(state, event)` implementing the table T2 pinned, driven in tests by the SAME table, plus a replay-determinism test | 13738558 (done: all 16 pinned cases fold to their expectation, R1-R6 each red under a naive fold, replay byte-identical and version-idempotent — L7; the one `typecheck:kg` diagnostic this feature introduced is fixed, the gate is now per-task — L8) |
| T5 | S2, S3, S6, S12 | Writer | Shadow emission: the current write path keeps its SQL and additionally appends the events in the same transaction; no read path changes and the live reads keep working while both write paths run | 139e0fe2 (done: emission landed and 19 new cases green, `kg-events/` 121/121, gate 1 is 182 files / 1416 tests / 0 failed, and the independent verifier returned NO BLOCKER with all eight claims confirmed; its one requested probe — the seed read across a committed stream — is added and mutation-pinned; two advisories handed to T6/T9 — L9-L11) |
| T6 | S7, S14, S16 | Writer | The shadow projection and its evidence: rebuild from the log into `pg_temp` tables, `EXCEPT` in both directions empty against the live tables, and replay-twice byte-identical | 06f3095b (done: `EXCEPT` 0/0 on all four B2 surfaces and replay-twice byte-identical over a 48-event corpus in `pg_temp`, with the comparator proven able to fail per surface and no production file touched — L12) |
| T7 | S6, S9, S13, S15 | Writer | The flip: commands emit, the projector is the only writer, the old write path is deleted. Gated on T6's evidence being in this document's Log | superseded by T12 (S20 ruling, L16) — blocked state closed; the work is T12 |
| T8 | S6 | Writer | Checkpoints, for derived projections only | pending — ordering (S6 phase 4 follows T12, and is not blocked on a vocabulary decision) |
| T9 | S1, S18, S19 | Writer | The engineering record under `docs/`, plus its index row only if an engineering-records table exists — it does not on this branch (L13) | this commit (docs-only close-out; done: `docs/kg-event-sourced-graph.md` written, 4 citation files re-pointed digits-only, B1 reconciled, two measurement probes added after the verifier's blocker, seven gates quoted  — L13-L15) |
| T10 | S20a, S20d | Writer | Writer inventory closure: for each of the five writers of the two tables, name the fact it establishes and the event kind that states it — reusing an existing kind where the fact already fits, minting one only where it genuinely differs; the resulting mapping is a section of this document and the payload types it needs land in `kg-events/` | pending close-out (done: the mapping is `## Writer inventory`, four kinds minted and three hypotheses refused by measurement, 31 new cases green and 8 mutants each restored byte-for-byte — L17) |
| T11 | S20c, S20b | Writer | Forget, not delete: `core/source-forget.ts` becomes a fact (a Forgotten event whose projection closes validity and keeps the row and its attribution), and the DELETE disappears from the projection writers (T10 measured that NodeRetired/EdgeRetired already state this fact — S20d reuse, L18; no Forgotten kind is minted) | pending |
| T12 | S6, S7, S9, S13 | Writer | The flip, unblocked by S20: all five writers emit, the projector becomes the only writer, the old write path is deleted, and the shadow diff is empty across every writer — S7 unmodified | pending |

## Boundaries

Lead decisions that bind every task. They narrow observation scope; they do not relax any
Spec above.

B1. **The shadow-diff population is the document-extraction write path.** `EXCEPT` is measured
on a corpus where these are the only writers: `core/document-consolidation.ts`
(`consolidateEntityRows`, `consolidateRelationshipRowsDetailed`, `registerDocumentRow`) and
`core/graph-support.ts`'s attribution inserts. **The forget path is excluded** (`forgetDocumentRows`,
`core/source-forget.ts`), measured in L9 item 3: it DELETEs rows, while `NodeRetired`/`EdgeRetired`
close validity and leave the subject marked, so a hard delete has no event in S3's vocabulary and a
retirement emitted there would state a fact that is not what happened. Every other writer in the tree —
`routes/ingest/persist-classification.ts`, `routes/reclassify/*`,
`routes/synthesize/description.ts`, backfeed approval — writes KV rows the log does not carry
yet, so it is outside the population and named as a follow-up. A diff over a corpus those paths
also wrote would be red for a reason the log never claimed to answer, and that is stated here
instead of being discovered as a failure.

B1 (amended by S20b, L16). **The population is every writer; the list above is its census, not the
limit of the criterion.** S20b governs this Boundary: the population is every writer of
`ontology_entities` / `ontology_relationships`, and B1's list is the census of them rather than the
scope of `EXCEPT` — so `forgetDocumentRows` / `core/source-forget.ts` is INSIDE the population now
that S20c makes the forget a fact instead of a DELETE, and a diff that is empty only over the
document-extraction path is not S7 met.

B2. **The compared surface is the identity the log can derive, not the row's uuid.** `id` is
database-owned and cannot be rebuilt, which is exactly why the second acceptance criterion
exists. Nodes are keyed on `identity_key`; edges on
`(from identity_key, to identity_key, type, polarity, modality)`; attribution on
`(identity_key, document source_hash)`. Compared columns: nodes — `name`, `type`, `description`,
`confidence`, `ontology_verdict`, `ontology_rejection_reason`, `ontology_offending_type`;
edges — `predicate`, `description`, `confidence`, `ontology_verdict`,
`ontology_rejection_reason`, `ontology_offending_type`. Excluded, with the reason: `created_at`,
`updated_at`, `extracted_at`, `last_seen_at` are the clock; `verified`, `proposed_type`,
`classification_state`, `extracted_by_model`, `source_kind`, `pipeline` are outside S2's Alcance.

B3. **The shadow projection is a projection value materialized into `pg_temp` tables**, created
inside the caller's transaction. No permanent table is added by T5 or T6, so no RLS policy and no
`REQUIRED_TENANT_TABLES` entry is owed. A task that concludes it needs a permanent table stops
and reports instead of adding DDL.

B4. **Phase order is a gate, not a preference (S9).** T7 does not start until T6's `EXCEPT`
(both directions empty) and replay-twice evidence are recorded in this document's Log.

## Writer inventory

S20a's mapping, measured statement by statement: every file in `packages/llmwiki-kg/ts/src` that
writes `ontology_entities` or `ontology_relationships`, the fact its statements establish, and the
event kind that states it. The population is not a list somebody remembered — it is
`kg-events/writer-scan.ts`'s scan, the same one `verdict-writers.test.ts` pins, and the mapping is
`kg-events/writer-inventory.ts`, which `writer-inventory.test.ts` compares against that scan, against
the vocabulary's own union and against this table. "Existing" means S3's vocabulary already stated
the fact and S20d reuses it; "new" means no existing kind states it, and the row says why in one
sentence. The columns quoted are the ones each statement binds, minus the clock (`now()`,
`last_seen_at`, `updated_at`, `jev_classified_at`, `classification_updated_at`).

| Writer — the statement it runs (the columns it writes) | The fact it establishes | Kind that states it | Existing or new |
| --- | --- | --- | --- |
| `core/document-consolidation.ts` — the INSERT and the `on conflict … do update set` of both tables (`consolidateEntityRows`, `consolidateRelationshipRowsDetailed`, `registerDocumentRow`) plus `core/graph-support.ts`'s attribution inserts | One document asserts a node and an edge: its declaration, its contribution, its ontology class, and that this document is a source of both | `NodeDeclared`, `NodeCorroborated`, `NodeTypeClassified`, `NodeTypeRejected`, `EdgeDeclared`, `EdgeCorroborated`, `DocumentAttached` | existing — the seven kinds of S3, and the only writer that emits them today (T5) |
| `core/consolidation.ts` — `insertEntity`: `insert into ontology_entities (stack_id, name, type, description, confidence, verified, source_kind, pipeline) values (…, true, 'backfeed', 'human-review')` | An approved proposal DECLARES a node: its name, type, description, confidence and review markers, with no source document behind it | `NodeDeclared` with `documentId: null` and `provenance` | existing kind, extended payload — the fact is a declaration, so S20d reuses the declaration rather than minting a synonym for it |
| `core/consolidation.ts` — `updateEntity`: `update ontology_entities set confidence = min(1.0, existing + 0.1), description = <candidate if non-empty and strictly longer>, verified = true …` | A reviewed proposal CONFIRMS an existing node: the confidence moves by `0.1` on every approval, the longer description wins, the row is marked verified | `NodeApproved` | **new** — `NodeCorroborated` carries R3's `+0.05` gated on a document that has not yet contributed; a different constant with a different gate is a second rule, and S5 forbids two rules inside one kind |
| `core/consolidation.ts` — `absorbRelationship`, INSERT arm: `insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type, description, confidence, verified, source_kind, pipeline)` | An approved proposal DECLARES an edge slot, with its predicate as `type` and the review markers | `EdgeDeclared` with `documentId: null` and `provenance` | existing kind, extended payload |
| `core/consolidation.ts` — `absorbRelationship`, `on conflict (stack_id, from_entity_id, to_entity_id, type, polarity, modality) do update set confidence = greatest(stored, excluded), verified = true, description = case when excluded.confidence > stored.confidence then excluded.description else stored.description end` | A reviewed proposal CONFIRMS an edge slot that already exists | `EdgeCorroborated` with `documentId: null` and `provenance` | existing — the merge is `greatest(confidence)` plus "the description follows a strictly higher confidence", which is R1 and R2 character for character. `EdgeApproved` is REFUSED: a synonym for a fact an existing kind already states |
| `routes/synthesize/description.ts` — `writeDescription`: `update ontology_entities set description = $1, updated_at = now()` | A compiled description REPLACED the stored one. No source document, no confidence, no length comparison | `NodeDescriptionSynthesized` | **new** — R4's candidate competes by length and `NodeCorroborated` carries a contributing document; this write competes with nothing and wins whatever it replaced |
| `routes/ingest/persist-classification.ts` — `applyEntityDecision`: `update ontology_entities set classification_state, canonical_type, support_state, jev_choice, jev_confidence, jev_top_probability, jev_model, catalog_version, classifier_version …` | The catalog recorded its decision about a node, on its own axis | `NodeClassificationRecorded` | **new** — `classification_state` is not `ontology_verdict`, and no kind carries any of these columns (measured again as `verdict-writers.test.ts` cases (d) and (e)) |
| `routes/ingest/persist-classification.ts` — `applyRelationDecision`: the same column set plus `compatibility`, addressed by `from_entity_id`, `to_entity_id` and `identity_key` | The catalog recorded its decision about one edge slot, including its endpoint compatibility | `EdgeClassificationRecorded` | **new** — the edge's column set is the node's PLUS `compatibility`, and the two statements address different records, which is why these are two kinds rather than one carrying a subject kind |
| `core/source-forget.ts` — `retireGraphRowsOnlySupportedBy`: `delete from ontology_entities entity where <supported only by this source>` and `retireRelationshipsOnlySupportedBy`: `delete from ontology_relationships edge where …` | The source that ALONE supported these subjects is gone: their validity closes, and per S20c the rows, their attribution and their history stay. `retired_at` is the mark (`db/migration_kg_retirement.sql`), and `retirementClause()` already filters every read on `retired_at is null` | `NodeRetired`, `EdgeRetired` | existing — closing validity IS the fact S3 gives these two kinds. `NodeForgotten` / `EdgeForgotten` are REFUSED: the retirement migration records that there is no `retired_reason` column because the cause is the retraction's own record, so a `Forgotten` kind would restate the same fact. T11 replaces the DELETE with these two events; this task declares them and wires nothing |

**What the mapping decides, in one place.** Four kinds were minted — `NodeApproved`,
`NodeDescriptionSynthesized`, `NodeClassificationRecorded`, `EdgeClassificationRecorded` — and three
hypotheses were refuted by measurement rather than by preference. `EdgeApproved` is refused because
the backfeed edge arm's merge IS R1 and R2; the approval differs from a document's assertion in its
provenance, which is a payload field (`documentId: null` plus `provenance`), not a rule.
`NodeForgotten` / `EdgeForgotten` are refused because the forget closes validity, which
`NodeRetired` / `EdgeRetired` already state, and the migration's own header settles that no reason
column is needed beside them. And `EdgeTypeClassified` / `EdgeTypeRejected` are refused: **no writer
of an edge verdict exists outside `core/document-consolidation.ts`**, and that one carries the edge's
class inside `EdgeDeclared` / `EdgeCorroborated` (T4's payload field, asserted by
`verdict-writers.test.ts` case (c): of the five production writers, only
`core/document-consolidation.ts` names any of `ontology_verdict`, `ontology_rejection_reason` or
`ontology_offending_type` in a write statement). Minting an edge verdict kind would therefore create
a kind with no producer for a fact the log already states — the synonym S20d forbids. If a future
writer ever refuses an edge on its own, that writer contradicts this paragraph and the inventory test
is where it shows up.

**What the log does not carry, stated rather than discovered.** The clock columns are excluded by
B2's own list, and so are `verified`, `source_kind`, `pipeline`, `classification_state` and the rest
of the catalog family: the first three are carried by `provenance` on the payloads whose writers
state them (and the projection holds them, so the flip can write the column), while the catalog
family is carried by the two classification kinds for the same reason even though B2 does not
compare it. What no payload carries is `id` and the four clocks, because none of them is a fact.

## Log

L1. Original request, verbatim:
> Objetivo: Que el grafo KG se construya desde graph_events como fuente de verdad, con ontology_entities y ontology_relationships como proyección reconstruible.
>
> Alcance — Dentro: entidades, relaciones tipadas, atribución a documentos (entity_source_documents, relationship_source_documents), y el veredicto de ontología por nodo. Fuera: stacks, catálogo de tipos, kg_evidence (es procedencia derivada, no hecho de dominio) y kg_contradiction_findings (es resultado calculado — un finding se regenera, no se registra como hecho permanente).
>
> Eventos: NodeDeclared (nodo; fija identity_key, nombre, tipo, properties, procedencia) · NodeCorroborated (nodo; otra fuente confirma: confidence entrante, candidato de descripción) · NodeRenamed (nodo; no cambia identidad) · NodeTypeClassified / NodeTypeRejected (nodo; veredicto de ontología) · NodeRetired (nodo; cierra vigencia) · EdgeDeclared (arista; (from, to, type, polarity, modality) completo) · EdgeCorroborated (arista) · EdgeRetired (arista) · DocumentAttached (nodo o arista; para que la atribución a fuentes sea reconstruible). Re-tipar una arista = EdgeDeclared en un stream nuevo + EdgeRetired en el viejo. Dos eventos, nunca un update.
>
> Identidad — bloqueante duro: identity_key se deriva hoy por trigger de lower(btrim(name)) (db/schema.sql:585-593), un campo mutable. Con eso, renombrar bifurca el stream. Antes de emitir el primer evento: la derivación sale del trigger y pasa a la capa de comandos, NodeDeclared la fija, y nada la recalcula.
>
> El problema real: el write path actual decide leyendo la tabla — findExistingEntity consulta para decidir qué escribir, y ACCEPTED_WINS_SET resuelve conflictos con greatest(confidence) como expresión SQL dentro del upsert (document-consolidation.ts:295, :444-549). Bajo ES la regla se muda al proyector: el comando lee la proyección para decidir qué evento emitir, pero la regla de fusión (greatest de confidence, descripción que gana por confidence, precedencia de veredictos) pasa a ser una función pura de (estado, evento). document-consolidation.ts no se envuelve: se reescribe, y esa tabla de reglas hay que extraerla y fijarla con tests antes de tocar nada.
>
> Orden de migración: 1. Emisión en sombra — el write path actual sigue igual y además appendea eventos; los reads no cambian. 2. Proyección sombra + diff ← criterio de aceptación. 3. Flip — el proyector es el único escritor, los comandos emiten, se borra el write path viejo. 4. Checkpoints sólo para proyecciones derivadas.
>
> Criterio de aceptación: la proyección sombra, reconstruida desde el log, tiene que ser idéntica a las tablas vivas — mismo conjunto de entidades, mismas aristas, misma atribución, mismos confidence. Un EXCEPT en las dos direcciones que devuelva vacío. Sin ese diff no hay evidencia de que el log sea fiel. Segundo criterio, más fuerte: replay dos veces debe dar el mismo resultado. Si el proyector depende del estado de la tabla, la segunda pasada difiere.
>
> Riesgos declarados: reescritura de document-consolidation.ts con reglas semánticas (items 3 y 6 — cambia contratos de escritura que otros caminos consumen, y un error en la regla de fusión no lo detecta ningún test actual). Un solo escritor de la proyección: dos escritores es corrupción silenciosa.

L2. Binding rules 1-11 of the assignment, recorded as S9-S19 verbatim above, including the
mandatory phase order, the identity blocker's priority, and the pre-existing
`typecheck:tests` red that is not this feature's.

L3. **T2 done: the merge-rule table is pinned against the behaviour that exists now** (S5, S8,
S11). No production behaviour and no production rule changed: `document-consolidation.ts` is
byte-identical to HEAD (`git diff --stat` empty, `git status --short` shows only the three new
files). The table is DATA in `packages/llmwiki-kg/ts/src/core/kg-merge-rule-cases.ts` (one case =
one WHOLE projection, on the columns the log must rebuild), observed only through
`registerDocumentRow` → `consolidateEntityRows` → `consolidateRelationshipRowsDetailed`, and pinned
by `kg-merge-rules-entities.test.ts` (R3, R4, R5-node: 10 cases) and
`kg-merge-rules-relationships.test.ts` (R1, R2, R5-edge, R6: 6 cases). The table is imported by
T4's projector tests as-is, which is why the module provisions no database at import time.

Every rule is pinned by MUTATION, not by a passing assertion. One minimal mutation applied to
`document-consolidation.ts`, the rule's own tests run by name, the failing assertion quoted, then
the file restored byte-for-byte (verified each time):

- **R1** `greatest(stored, excluded)` → `excluded.confidence`: red
  `R1 — the edge confidence is the greater of the stored and the incoming one`, expected
  `confidence: 0.9`, received `0.3`.
- **R2** description case `>` → `>=`: red
  `R2 — the description is replaced only by a STRICTLY higher confidence`, expected
  `"stronger words"`, received `"equal words"`.
- **R3** `ENTITY_CONFIDENCE_BUMP` `0.05` → `0.06`: red
  `R3 — a second document bumps the node confidence by 0.05`, expected `confidence: 0.75`,
  received `0.76` (it also reds the other node cases, whose whole-projection expectation carries
the bumped confidence — expected, not a defect: every node case needs a NEW contribution for
`updateEntity` to run at all).
- **R4** `length > length` → `>=`: red `R4 — an equal-length description loses to the stored one`,
  expected `"aaaaa"`, received `"bbbbb"`.
- **R5** two fragments, so two mutations. (a) `staysAdmitted` `or` → `and`: red
  `R5 — a stored node acceptance survives a later refusal` (the UPDATE is refused by
  `ontology_rejection_reason_requires_rejected`: params `rejected` with a NULL reason) and
  `R5 — a stored node refusal is upgraded when a later ingest admits the identity` (row stays
  rejected). (b) `ACCEPTED_WINS_SET` `or` → `and` in all three cases: red
  `R5 — a stored edge acceptance survives a later refusal` (same CHECK violation) and
  `R5 — a stored edge refusal is upgraded…`; the two-refusals case stays green under this
  mutation by construction (`rejected and rejected` is still `rejected`), which is stated instead
  of being papered over — it is pinned against the *precedence* rule, not against this mutation.
- **R6** `predicate = excluded.predicate` added to the `do update set`: red
  `R6 — two predicates folding onto one slot keep the first, and report the absorbed one`,
  expected `predicate: "deja sin efecto"`, received `"deja_sin_efecto"`.

Gates observed: both new files 16/16 green; the five neighbouring suites 31/31 green;
`tsc --noEmit` clean; `typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` diagnostic (the new files add none —
verified by injecting a deliberate error into the table module, which the ratchet reported against
that file, and then removing it); `lint` ratchet 2453 files, no regression; `fallow:ci` against
`d5173379` pass, with the caveat that `--changed-since` reads git, so the three UNTRACKED new
files were not part of that comparison — the gate becomes meaningful for them at the commit.

One rule-reading worth carrying into T4: through this write path `ConsolidationEntity.description`
is declared `string` while the column is nullable, so R4's "a stored NULL reads as `""`" facet is
reached through the one documented cast in `kg-merge-rule-cases.ts`. In the projector's
`(state, event)` the state's description is nullable by construction, so the facet is unguarded
there — the pinned expectation is that a corroboration of a NULL description leaves `""`.

L4. **T3 done: identity leaves the trigger** (S4, S10). Slice boundary, so the hook's warning is
answered in the document: T1+T2 are slice 1 (`f27dc3e8` + `d4f020c4`), and **T3 starts slice 2**.

The RED came first, through the public write path (`registerDocumentRow` → `consolidateEntityRows` →
`consolidateRelationshipRowsDetailed`, then a `select`), and it measured the fork exactly: one UPDATE
naming `name` and clearing `identity_key` was ADMITTED and left the row with its `id` intact while its
key changed — `{ refusal: undefined, row: { name: "Billing Service (v2)", identity_key: "billing
service (v2)" } }` against the expectation `identity_key: "billing service"`; the edge case forked the
same way (`predicate`/`identity_key` both `requires at least`). Two of five cases red, the three
PRESERVE cases green.

The change: in `db/schema.sql`, `fill_identity_key` now fires `before insert` only on BOTH tables, and
a new `identity_key_is_fixed` trigger (function `kg_identity_key_is_fixed`) refuses any UPDATE whose
`identity_key` IS DISTINCT FROM the stored one, with a message that says identity is fixed at
declaration. `before update of identity_key` rather than a plain `before update`: a value can only move
if the statement names the column, and the confidence-bump and `retired_at` paths then pay nothing.
The predicate stays `is distinct from`, so the writers that rewrite the whole row with the key it
already holds are untouched — pinned by its own case. In `core/document-consolidation.ts` the insert
binding is now one expression, `declaredIdentityKey(entity)`: a supplied key verbatim, an absent or
blank one through `deriveIdentityKey`, so the document path never reaches the trigger's default. No
merge rule moved, and `kg-merge-rules-*test.ts` is byte-untouched and green. The backfills at
`schema.sql:433-450` stay ABOVE the guard block and their ordering is documented in place.

GREEN, in one file, in order: a name-only rename keeps `id` AND `identity_key`; `nodeStreamKey` of the
key is byte-identical before and after the rename and provably NOT the key the rename would have
forged; the key-clearing rename is refused on `ontology_entities` AND on `ontology_relationships` with
the row unchanged; and a same-key rewrite is admitted. Focused file 5/5; the seven named suites 87/87;
`tsc --noEmit` clean; `typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (this file adds none); `lint` ratchet 2454 files,
no regression; `fallow:ci` against `d5173379` pass, with the same caveat L3 records — `--changed-since`
reads git, so the UNTRACKED test file was not part of that comparison.

DDL convergence, MEASURED on a throwaway `pgvector/pgvector:pg16` container that was seeded with the
OLD `schema.sql` (catalogue quoted both old triggers as `BEFORE INSERT OR UPDATE OF ...`) plus three
rows: `apply-schemas.sh` pass 1 exit 0, pass 2 exit 0 with **0 ERROR lines**, `--check` green
(`policies: 48`, `469 declared columns all present`), and the catalogue then showed
`fill_identity_key BEFORE INSERT` plus `identity_key_is_fixed BEFORE UPDATE OF identity_key` on both
tables, with the seeded keys unchanged. On that converged database a key-changing UPDATE raised
`refusing to change identity_key on ontology_entities: identity is fixed at declaration ...` and left
the row alone, while a same-key rewrite reported `UPDATE 1`. Container removed afterwards.

One hazard found and reported rather than worked around: `db/migration_open_kg_classification.sql` is
NOT in `apply-schemas.sh`'s `SCHEMA_FILES`, and its own mirror RE-CREATES the old
`fill_identity_key ... BEFORE INSERT OR UPDATE OF name, identity_key` trigger. Measured: applying it by
hand after the guard reverted both trigger definitions (0 ERROR lines, keys untouched, because its
identity backfills match no rows — the column is already NOT NULL and the uniqueness constraints leave
nothing for the collision pass), and the fork was STILL refused, because the guard rather than the
trigger is what enforces; one `schema.sql` pass restored INSERT-only. The stale mirror is outside T3's
edit surfaces and is left as a follow-up.

L5. **T3 correction round: the negative cases now pin the GUARD, and the derived key now IS the
trigger's** (S4, S10). The verifier returned no blocker and measured two defects in L4's work; both
are closed here with a measured proof, and one of the fixes changed a test's meaning.

**A — the null-only cases were pinned by `not null`, not by the rule.** With the guard reduced to
`if new.identity_key is null then raise`, the shipped cases 3 and 4 still failed — on `null value in
column "identity_key"` — so the guard could be gutted while the suite stayed green, and
`set identity_key = 'forged key'` (a NON-NULL move) was admitted unseen. Three cases added to
`identity-immutability.test.ts`: a node update moving the key to another NON-NULL value is refused, an
edge update doing the same is refused, and an edge update rewriting its OWN key is admitted (the
anti-over-restriction pin, which must keep passing). Proof, by mutation: the guard's predicate was
changed to `if new.identity_key is null then`, the new cases run by name, and BOTH went red with the
forged identity PUBLISHED — `expected { refusal: undefined, row: { identity_key: "forged key" } } to
deeply equal { refusal: StringMatching /identity is fixed at declaration/, row: { identity_key:
"requires" } }` (node case: `"billing service"` → `"forged key"`). Under the same mutation the two
null-clearing cases still passed 2/2, which is exactly the masking being closed. `schema.sql` was then
restored byte-for-byte: worktree file sha `cb5fb07bed316a620be3a50e9ca50ff947f7f7fe` equals both the
staged-blob sha and the pre-mutation file sha, the cached diff sha is unchanged
(`b2c834b9fc2ed55d3ac76575d7ce873385e90b8d`), and `git diff packages/llmwiki-kg/db/schema.sql` is
empty.

That RED exposed a defect in the TEST, not just in the mutation: `expectRefused` used to receive the
row read as an eagerly started promise, so the read raced the write it was supposed to observe and
reported the old row — under the neutered guard a corrupted row still read as unchanged. The helper
now takes a thunk and reads AFTER the statement settles, and all four refusal cases go through it. A
green assertion that cannot see the corruption it exists to catch is worth stating: this file's
earlier 5/5 was true about the shipped guard and blind to a gutted one.

**B — the derivation was not the trigger's, and this unit introduced the divergence.** `key.ts` folded
the bare key with JavaScript `trim()`, which strips every Unicode whitespace character, while the
database's `btrim()` strips the ASCII space only: `<NBSP>Acme<NBSP>` derived `acme` here and
`<NBSP>acme<NBSP>` in the trigger. With `Acme` stored, a key-less writer (the in-process
`packages/wiki/src/dimensions/kg/index.ts` path, before it was given one) therefore collided with
`unique_identity_per_stack` where the trigger path inserted a distinct row, and
`findExistingEntity`'s `lower(name)` predicate does not rescue it because `lower` does not strip
spaces. `storedNameKey` now trims exactly what `btrim` trims — ASCII spaces, both ends, nothing else —
and keeps internal runs verbatim; `normalizeCatalogName` and the context/id anchor folding are
untouched, since that is a different documented rule.

The parity is now MEASURED, not claimed: `identity-key-parity.test.ts` asks PostgreSQL for
`select lower(btrim(n)) from unnest($1::text[])` over a 13-member corpus (ordinary name, spaces on both
ends, spaces only, empty, leading only, trailing only, TAB, NBSP, newline+CR, internal double space,
internal tab, punctuation, `Über Straße`) and compares UTF-8 hex, listing every disagreement at once.
All 13 agree. Measured corpus output (hex, straight from the suite database):
`\tAcme\t`→`0961636d6509`, `<NBSP>Acme<NBSP>`→`c2a061636d65c2a0`, `  Acme`→`61636d65`,
`Ada  Lovelace`→`61646120206c6f76656c616365`, `Ada\tLovelace`→`616461096c6f76656c616365`,
`Über Straße`→`c3bc6265722073747261c39f65`. Residual limitation, kept OUT of the equality corpus and
recorded in that file's header: Unicode CASING is implemented by two different functions. Measured on
this suite's database (`datcollate = en_US.utf8`), `lower('οΣ')` is `cebfcf83` (`ο` + U+03C3) while
`'οΣ'.toLowerCase()` is `cebfcf82` (`ο` + U+03C2, the final form), so a name whose lowercase mapping is
context-sensitive can derive two keys. The claim is also collation-relative: it covers the trim rule
exactly, and casing for the corpus under `en_US.utf8`. Closing the casing gap is a schema decision
(derive in SQL only), not a test.

Gates: `identity/` 53/53 across 6 files (immutability 8/8, parity 5/5); the neighbours named in this
round — the six merge-rule/consolidation suites plus all 37 `routes/ingest/` files — 43 files, 219
tests, all green, so no suite encoded the old trimming; `tsc --noEmit` clean; `typecheck:tests` red
ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts`; `lint` ratchet 2455
files, no regression; `fallow:ci` against `d5173379` pass (same git-based caveat: the untracked test
files are not part of that comparison). No DDL convergence re-measurement was needed — this round did
not change the guard's DDL — and no commit was made.

L6. **T3 final round: the casing exception is pinned as a decision and stated as a CLASS** (S4, S10).
The re-verifier reproduced L5 and returned **no blocker**: it mutated the guard itself and confirmed
that only the two forged-key cases go red, and its own probes confirmed the `btrim` trim parity and the
removed 23505 regression. It asked for two changes, both made here, with no production behaviour
touched.

1. The probe it wrote is now a case in `identity-key-parity.test.ts`, verbatim, in its own describe
   ("the casing class this file does NOT claim parity for"): `deriveIdentityKey({name: "İstanbul"})` is
   pinned to `69cc877374616e62756c` and pinned NOT to be `"istanbul"`. Both hex values were re-measured
   here before being kept, because the quotation yields to the measurement: JS
   `"İstanbul".toLowerCase()` = `69cc877374616e62756c` (`i` + U+0307 + `stanbul`, 9 code units) and this
   suite's database (`datcollate = en_US.utf8`) `lower('İstanbul')` = `697374616e62756c` (`istanbul`,
   8). They match exactly. The same run re-confirmed the sigma member: `lower('οΣ')` = `cebfcf83`.
2. The residual is rewritten as a class in BOTH headers (`key.ts` and the parity file), not as one
   example: what is excluded is Unicode casing in general — PostgreSQL's `lower()` is collation-bound
   and one-to-one, JavaScript's `toLowerCase()` applies SpecialCasing — with two measured members,
   Greek final sigma (`οΣ`: U+03C2 here vs U+03C3 there) and U+0130 (`İstanbul`: `i` + U+0307 here vs
   `istanbul` there, so the keys differ even by length). Both headers keep the honest closing sentence:
   closing the class means deriving in SQL only, a schema decision recorded as a follow-up, not a patch
   in this task. The U+0130 case is what makes the paragraph self-correcting — closing the class turns
   it red deliberately instead of leaving the header quietly false.

Gates: `identity/` 54/54 across 6 files (parity 6/6 now, immutability 8/8 unchanged); `lint` ratchet
2455 files, no regression. `git status --short` shows only this unit's surfaces (`schema.sql`,
`document-consolidation.ts`, `identity-immutability.test.ts`, `identity-key-parity.test.ts`, `key.ts`,
this document); nothing was staged, committed or pushed here. No DDL convergence re-measurement was
owed: the guard's DDL did not change in this round either.

L7. **T4 done: the vocabulary and the pure fold, measured on T2's own table** (S2, S3, S5). No
production behaviour changed and nothing emits or reads events yet: the tracked diff is ONE file,
`kg-merge-rule-cases.ts`, and it is **39 insertions, 0 deletions** — `git diff` removes not one
existing line, so no pinned observation or expectation moved. `document-consolidation.ts`,
`packages/foundation/src/graph-events/`, `schema.sql` and every baseline are byte-untouched.

The new surface lives in `packages/llmwiki-kg/ts/src/core/kg-events/`, split by reason to change:
`vocabulary.ts` (the ten payload types — nine event names, with `NodeTypeClassified`/`NodeTypeRejected`
as two), `streams.ts` (the stream a body belongs to, DERIVED from the body through the shared
`nodeStreamKey`/`edgeStreamKey`), `envelope.ts` (the one builder, whose `eventType`, `streamKind`,
`streamKey` and `jobId` all come from the payload or its metadata), `state.ts` (the projection and why
attribution and contribution are two sets), `merges.ts` (R1-R6 as pure functions), `folds.ts` (one
function per event), `projector.ts` (`name: "kg-graph"`, `initialState`, `apply` with the version
watermark), `canonical.ts` (B2's compared surface and the deliberate serializer), plus `fixtures.ts`
and `case-events.ts` as the bridge from the table. Largest file 201 code lines, and every function is inside the 39-line house cap the lint ratchet
enforces.

The RED was real, in the order the task asked for: four suites could not resolve `./fixtures.js`
(`Test Files 4 failed (4) / Tests no tests`), and then — with the vocabulary, the folds and the
dispatch written but the six rules left naive — 28 of 102 tests failed and named each rule:
`R1 … expected 0.3 to be 0.9`; `R2 … a weaker assertion never replaces it → expected 'weaker words'
to be 'first words'` and `an EQUAL confidence keeps it → expected 'equal words' to be 'stronger
words'`; `R3 … a second document bumps it by 0.05 → expected 0.7 to be 0.75`, `the bump stops at 1.0
→ expected 0.99 to be 1`, `the INCOMING confidence … never used as the new value → expected 0.7 to be
0.75`; `R4 … an equal-length candidate loses → expected 'bbbbb' to be 'aaaaa'`; `R5 node … a stored
acceptance survives a later refusal → expected 'rejected' to be 'accepted'` and `two refusals keep
the FIRST refusal's reason → expected 'ALIEN_TWO' to be 'ALIEN_ONE'`; `R5 edge … expected
'OBJECT_TYPE_NOT_IN_RANGE' to be 'SUBJECT_TYPE_NOT_IN_DOMAIN'`; `R6 … a second EDGE DECLARATION on
one slot is refused → expected 'deja_sin_efecto' to be 'deja sin efecto'`; idempotence `expected
{ …(3) } to be { …(3) }` and the older-event case on its canonical bytes. GREEN: `kg-events/` 102/102
across 4 files (case table 17 — 16 cases plus its own coverage guard, per-rule 19, replay 54,
vocabulary 12), and with the two merge-rule suites 118/118 across 6 files.

**The one structural finding against S3, and how it was carried without changing a pinned case.** The
vocabulary as specified cannot express TWO facts the Spec's own rules require, and both are payload
fields rather than new event types: (a) the DECLARATION carries the declaring document's ontology
class, because a first document's refusal must not be pre-empted by `ACCEPTED_WINS_SET` — without it
the pinned case `a stored node refusal is upgraded when a later ingest admits the identity` would end
with the refused type instead of `COMPANY`; and (b) the EDGE events carry the class of the assertion
they state, because S3 defines verdict events for NODES only while R5 applies to both tables and B2's
compared surface includes the edges' verdict columns — with no edge verdict event, an edge refusal is
a fact the log cannot carry at all, and the three `R5` edge cases would be inexpressible. Making the
vocabulary symmetric (`EdgeTypeClassified`/`EdgeTypeRejected`) is a Spec change and is reported, not
made. Every one of the 16 cases folds to its pinned expectation, so nothing was papered over: the
collision list R6's case states is the ONE thing the projection does not carry, and that is by design
— an absorbed predicate is what the write path REPORTS (S43), while the projection keeps the surviving
predicate, which is R6's observable.

Two decisions worth carrying forward. **R3's gate is a CONTRIBUTION set, not the attribution set:**
the write path attaches (`recordContribution`) and then bumps, so an emitter that mirrors that order
emits `DocumentAttached` before `NodeCorroborated`; with one shared set that corroboration would read
as a replay and the node would never gain its 0.05 — a divergence with no error anywhere, only a
different number. Order-independence is therefore built in, not hoped for. **`NodeCorroborated`'s
confidence is carried and never assigned:** R3 is `min(1.0, stored + 0.05)`, so a passing assertion
pins that a corroboration cannot downgrade a node, and the field stays in the log as the fact the
source stated.

The projector's suites provision NO database: `eventsFor(case)` derives each case's events from what
the case already states (first assertion = declaration, later assertions = corroboration + verdict,
the document LABEL = the document id), and the fold is compared with `normalizeObserved(expectedOf(
case))` — the same `expectedOf` the two write-path suites compare raw, so "the fold reproduces the
case" and "the write path produced the case" are two observations of one expectation. The direct
fold-vs-live-rows comparison on B2's surface is T6's shadow diff; `normalizeObserved` and
`keyedGraphOf` are the two halves it needs and both exist now.

Gates: `tsc --noEmit` exit 0; `typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (my files add none — measured by reading the
ratchet's own per-file report); `lint` ratchet 2470 files, no regression after one measured fix (a
46-line test body became two module-level payload lists); `fallow:ci` against `d5173379` pass, with L3's
standing caveat — `--changed-since` reads git, so the new directory's files, still UNTRACKED, were not
part of that comparison. Run additionally and NOT in the task's contract: `pnpm run typecheck:kg`, the
only gate that type-checks this package under its own `exactOptionalPropertyTypes`/
`noUncheckedIndexedAccess` config. It is red on three PRE-EXISTING diagnostics — `foundation/
src/graph-events/event-store.ts:452`, `foundation/src/graph-events/replay.ts:200`, and the
`ontologyOffendingType: state.offending ?? undefined` line of `kg-merge-rule-cases.ts` (byte-identical
to HEAD's line 375) — and green on every new file after one defect it caught in this slice (an unused
`edgeKeyOf` import). No commit was made.

L8. **T4 correction: the one `typecheck:kg` diagnostic this branch introduced is gone, and that gate is
now part of the per-task gate set** (S5's file surface; no behaviour change). The Lead ran
`pnpm run typecheck:kg` — a gate T2's verification list did not name, which is why the defect survived —
and it exited 1 with three diagnostics. Two are BRANCH-LOCAL, and L18 corrects the attribution this
entry first wrote: `packages/foundation/src/graph-events/event-store.ts:452` (TS2375) and
`replay.ts:200` (TS2379) occur because this branch imports value symbols from
`@repo/foundation/graph-events` (`kg-events/streams.ts:28`), which brings foundation's files into the
**kg** TypeScript program for the first time, while `packages/llmwiki-kg/ts/tsconfig.json` sets
`exactOptionalPropertyTypes` and the root program does not — the pass through the root program is what
hid them. `main` at `a75a7ae0` is GREEN on that gate (`693 files checked; 0 diagnostics baselined
across 0 entries; no regression`, exit 0); the fix is upstream on `fix/foundation-typecheck-kg`, which
also adds a strict check so the class cannot recur; and `git diff a75a7ae0 --stat --
packages/foundation/` is EMPTY, so S15 keeps that package out of bounds and they are reported here
rather than fixed. They are real, correctly located, and a defect in the shared contract's compile
coverage, not in this feature's work. The third was OURS TOUCHING T2's FILE rather than this task's:
`packages/llmwiki-kg/ts/src/core/kg-merge-rule-cases.ts:411 TS2375 … ontologyOffendingType: string |
undefined … not assignable to 'OntologyClassification' with 'exactOptionalPropertyTypes: true'`,
produced by `classOf`'s `ontologyOffendingType: state.offending ?? undefined`. The same expression was
already at HEAD (`d4f020c4`, line 375 there), so it predates T4 as well — T2 introduced it, and this
task happened to be the one holding that file when the gate was finally run.

The fix is ONE line becoming a conditional spread, which is the idiom this tree already uses for an
absent optional property (`wiki/src/dimensions/kg/reader.ts:78`, `routes/ingest/router.ts:196`):
`...(state.offending === null ? {} : { ontologyOffendingType: state.offending })`. Not a widened type
and not a loosened compiler option, because neither is a fix: the column is genuinely absent, and
`exactOptionalPropertyTypes` is what keeps an absent key from being an `undefined` value that a later
`JSON.stringify` or `Object.keys` would report as present. Behaviour is identical — every consumer
reads it through `?? null` (`document-consolidation.ts:342`, `:670`), so a null offending type still
binds SQL NULL. Measured: `typecheck:kg` now exits 1 with EXACTLY those two BRANCH-LOCAL foundation
diagnostics (`grep -c 'exceeds baseline'` → 2, `kg-merge-rule-cases` → 0, `kg-events` → 0) — the pair
this branch's `@repo/foundation/graph-events` import puts into the kg program under its
`exactOptionalPropertyTypes`, with `main` green at `a75a7ae0` and the fix upstream on
`fix/foundation-typecheck-kg`, which also adds a strict check so the class cannot recur — which is
as green as S15 permits; the suite is unchanged at 118/118 across 6 files; `lint` ratchet 2470 files,
no regression. `git status --short` shows only this feature's three surfaces. No commit.

Standing consequence, recorded so it is not re-learned: **`pnpm run typecheck:kg` is part of this
feature's per-task gate from T5 on**, alongside `tsc --noEmit` (which does NOT cover the kg package —
its root `include` is wiki/api/foundation only) and `typecheck:tests`. Its two remaining diagnostics are
BRANCH-LOCAL, not `main`'s — produced by this branch's `@repo/foundation/graph-events` import under
the kg program's `exactOptionalPropertyTypes`, with `main` green at `a75a7ae0` (L18) and the fix
upstream on `fix/foundation-typecheck-kg`, which also adds a strict check so the class cannot recur —
and out of scope under S15; every new file must contribute zero.

L9. **T5 implemented: the writes keep their SQL and state their facts beside it — and ONE shared gate
is red for a reason outside this task's surfaces** (S2, S3, S6, S12). No read path changed, nothing
was committed, and `packages/foundation/src/graph-events/`, `graph_events` DDL, `schema.sql`, both
baselines and every other task's row are byte-untouched (`git status --short` lists exactly the
surfaces below).

**What the write path now does.** Every statement below is unchanged; each write additionally appends
its events on the caller's `tx`, so a rolled-back ingest leaves neither rows nor log (S8). The
mapping realised: `insertEntity` → `NodeDeclared` + the class the INSERT bound + `DocumentAttached`
(the verdict is a real `NodeTypeClassified`/`NodeTypeRejected`, and the attachment follows it);
`updateEntity` on a NEW contribution → `DocumentAttached` + `NodeCorroborated` + the class the UPDATE
bound; a REPLAY (`recordContribution` false) → nothing, because no statement ran; a free edge slot →
`EdgeDeclared` + `DocumentAttached`; a collision → `EdgeCorroborated` + `DocumentAttached` only when
the support row is new; `recordRelationshipSupport` now reports whether its insert inserted
(`returning relationship_id`, the way `recordContribution` already did) and stays fail-closed.

**Four findings the mapping forced, each carried rather than papered over.**

1. **"When a class was decided" cannot mean "when the caller supplied one".** Every statement binds
   `ontologyVerdict ?? "accepted"`, so all three class columns move on EVERY write. Emitting a verdict
   only when the caller classified would diverge the first time a non-classifying writer (the
   in-process compiler path) followed a refusing one: `ACCEPTED_WINS_SET` upgrades the row and the
   fold would keep it refused — no error anywhere, only a different class. The verdict event is
   therefore stated on every node write, and `decidedClass` reads absence as `ACCEPTED_CLASS`.
2. **Edges carry their class, nodes get a verdict event** — exactly L7's reading: no edge verdict
   event exists, so `EdgeDeclared`/`EdgeCorroborated` state `class` and the vocabulary is unchanged
   (no new event names).
3. **The forget path emits NOTHING, and T6's population therefore excludes it.** `forgetDocumentRows`
   and `core/source-forget.ts` (B1) DELETE rows, while `NodeRetired`/`EdgeRetired` mean "closes
   validity" — the subject stays, marked. A hard delete has no event in this vocabulary, so emitting
   a retirement from the forget path would state a fact that is not what happened. This is stated in
   `document-consolidation.ts`'s header, and reconciling B1 is the Lead's at close-out: T6's `EXCEPT`
   corpus must not include the forget path.
4. **A relationship pass with no document in scope states nothing.** Every edge event names the
   document that stated the assertion and the vocabulary has no form for an unknown one, so a caller
   that holds no document (a backfeed, a repair — outside B1's population by the Lead's own
   decision) writes its rows and logs nothing. Stated in the header and at `stateEdge`.

**Versioning inside the transaction.** `EventStore.append` joins the caller's `tx`, but the store's
reads run on the handle the STORE was built over — in production the pool — which cannot see this
transaction's uncommitted appends, so a version derived from them would state `1` twice.
`kg-events/emitter.ts` therefore owns the caller's `tx` and a `Map<stream, nextVersion>`, and seeds a
stream's first version for THIS transaction with `coalesce(max(stream_version), 0) + 1` **read on the
same `tx`** (which is what makes a fresh emitter per call correct). Nothing catches: a
`ConcurrencyError` propagates untouched and takes the transaction with it.

**The structural consequence of the house cap.** `document-consolidation.ts` sat at EXACTLY 399 code
lines, so the emission half could not live there. It lives in one new module,
`kg-events/consolidation-emissions.ts`, which owns `declaredIdentityKey` and `incomingIdentityKey`
(the two values both the SQL binding and the events must state — one definition, so the log's stream
and the row's key cannot disagree) plus `stateEntity`, `endpointKeys` and `stateEdge`. The write path
imports it as `kgEvents` and keeps three call sites; the file is now 398 code lines.

**RED, quoted, in order.** With the three new suites written and nothing emitted: `Cannot find module
'./emissions.js' imported from …/emissions.test.ts`, `Cannot find module './emitter.js' imported from
…/shadow-emission-harness.ts`, and — the one that states the claim — `Test Files 3 failed | 4 passed
(7) / Tests 102 passed (102)`, i.e. T4's four suites green and the parity suite unable to load. After
the builders and the write path existed, three real failures remained and every one was the test's
own defect, not the emitter's: `expected { verdict: 'accepted', …(2) } to deeply equal undefined`
(`ACCEPTED_CLASS` imported from the wrong module), and
`EventAppendError: the transaction carries no app.stack_id binding` from
`repeatVersionOne`'s own transaction, which never bound its Stack. GREEN: `kg-events/` **118/118
across 7 files** — T4's 102 plus 16 new (parity 7, transaction 4, emissions 5).

**Transaction and conflict evidence, both measured rather than asserted.** One transaction:
`countsOf` is `{ entities: 2, edges: 1, events: 8 }` with nothing failing, and a refused support
insert (a document id that does not exist, refused by
`relationship_source_documents_document_id_fkey`) is SQLSTATE `23503` with `{ entities: 0, edges: 0,
events: 0 }` afterwards — the control case is what stops the assertion being true for the wrong
reason. Conflicts: INSIDE one transaction the store refuses a repeated version as `EventAppendError`
`version-gap` (expected 2, actual 1) **before** the constraint is reached, because its chain check
reads through the caller's `tx`; the raw `23505` path is only reachable across two transactions, so
that is where `ConcurrencyError` is measured — two `pg_stat_activity`-staged transactions on one
stream raise `ConcurrencyError` (`name`, `streamKey`, `streamVersion 1`, `sqlState "23505"`, no `code`
of its own) and the log holds exactly the winner's event. The task's phrasing ("two appends of the
same stream version in one transaction, the second must raise the typed error") is therefore
half-right: in one transaction the store's own chain check fires first, and it is typed too.

**THE ONE RED GATE, and why it is not fixed here.** `health/reextraction-timestamps.test.ts` (3 cases)
fails with `EventAppendError: the transaction carries no app.stack_id binding`. Its `runPass` hands
the **pool handle** (`createDatabase(client)` over `withClient`'s `max: 1` pool) to
`registerDocumentRow`/`consolidateEntityRows`/`consolidateRelationshipRows`, whose contract is a
transaction ("a pass runs on its own connection, so its statements commit in their own transactions").
`set_config(..., true)` is transaction-local, so on a pool handle the binding dies with each
statement's implicit transaction, and until T5 nothing read it back — the emitter now must. This is a
CALLER-CONTRACT violation, not a merge rule or projection change: every assertion in that file still
holds if its single pass runs in one `db.transaction(...)`, and the test's subject (the clock advances
BETWEEN passes) is preserved because the passes stay separate transactions. That file is an EXISTING
test and T5's surfaces allow new test files only ("if one must change, report why instead"), so it is
reported rather than edited — it is the one check this task could not close. The other two failures in
that command are INHERITED from T3: `health/served-prose-citations.test.ts` pins `db/schema.sql` LINE
numbers, and the statement it wants at `db/schema.sql:703` (`alter table stack_documents add column if
not exists superseded_at timestamptz;`) was at 703 at `a75a7ae0` and is at 764 now, because T3's guard
block is +69 lines in a file this task never touched (`git diff a75a7ae0 -- db/schema.sql` = 69
insertions, 8 deletions, all T3's).

**Gates, every one of them run on the final tree.** `vitest run …/core/` → `Test Files 2 failed | 179
passed (181)`, `Tests 5 failed | 1408 passed (1413)` — the five named above and nothing else.
`vitest run …/routes/ingest/` → 37 files, 177 tests, all green. `tsc --noEmit` exit 0.
`typecheck:kg` exit 1 with EXACTLY the two BRANCH-LOCAL foundation diagnostics
(`event-store.ts:452`, `replay.ts:200` — the pair this branch's `@repo/foundation/graph-events`
import puts in the kg program under its `exactOptionalPropertyTypes`; `main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18) and zero from any file this task wrote.
`typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts`. `lint` ratchet **2477 files, no regression**
(two measured fixes on the way: a 493-code-line `document-consolidation.ts` and a 132-line `describe`
callback became `it.skipIf` cases). `fallow:ci` against `d5173379` pass — 0 dead-code, 0 complexity, 0
duplication introduced — with L3's standing caveat: `--changed-since` reads git, so this task's six
UNTRACKED new files were not part of that comparison.

L10. **T5 gate repair: this task's regression fixed, T3's moved citations re-pointed, and BOTH
surfaces the authorization missed are named here** (S2, S3, S6, S12). Nothing was committed and no
served WORD changed anywhere: every edit below is a code-target re-point, verified line by line
against `db/schema.sql` at write time.

**Repair A — T5's regression, in `core/health/reextraction-timestamps.test.ts`.** `runPass` handed
the POOL handle to `registerDocumentRow`/`consolidateEntityRows`/`consolidateRelationshipRows`, whose
contract is the caller's transaction. `set_config('app.stack_id', ..., true)` is transaction-local, so
on a pooled handle the binding dies with each statement's implicit transaction and the emitter's
append — the first thing in that path to READ the binding back — raised
`EventAppendError: the transaction carries no app.stack_id binding` in 3 cases. The three calls are
now wrapped in ONE `db.transaction(...)` per pass and the document id is returned from it. **No
assertion changed**: 3/3 green. The suite's subject survives because the PASSES stay separate
transactions, so `now()` is one instant for a pass and still advances between passes — which is the
distinction the docstring now states instead of the old "statements commit in their own
transactions".

**Repair B — T3's line shift, 7 anchors and their two served strings, digits only.** T3's guard block
is +61 lines in `db/schema.sql`, so everything at or after the `kg_evidence` block moved and nothing
below it did. Measured and re-pointed, each new line read and carrying the fact its anchor names:
`:619`→`:680` (`create table if not exists kg_evidence (`), `:624`→`:685` (`document_id uuid not null
references stack_documents(id) on delete cascade,`), `:640`→`:701` (`or (char_start is not null …
char_end > char_start))`), `:703`→`:764` (`alter table stack_documents add column if not exists
superseded_at timestamptz;`), `:708`→`:769` (`alter table ontology_relationships add column if not
exists superseded_reason text;`), `:713`→`:774` and `:714`→`:775` (`idx_docs_current` /
`idx_rels_current`). The served citations moved with them: `619-640`→`680-701` and `624`→`685` in
`core/health/staleness.ts` and `core/health/report.ts`, `703-708`→`764-769`, `713-714`→`774-775` in
both, and `tableOf(624)`→`tableOf(685)` plus the 7 anchors in `served-prose-citations.test.ts`. A
word-level diff of all five files after the change is EMPTY once the citation numbers are normalized,
which is how "digits only" is a measurement and not a promise.

**The anti-tautology copies, and why this had to be a paired act.** Re-pointing a served string broke
9 tests in TWO files, and every one of them was the pin doing its job: this repository copies each
served string VERBATIM into its tests precisely so that editing the string without editing the copy
fails. So `core/health/staleness.test.ts` (`PINNED_REASON`, the `toContain("document_id,
db/schema.sql:…")` clause, `DESIGNATION_CITATION`, `CURRENT_ROW_INDEXES`, two doc citations),
`core/health/report-scope-truth.test.ts` (`EVIDENCE_CITATION`, the clause pin, `DESIGNATION_CITATION`,
the `619-641` partial copy, three doc citations) and `routes/stack-graph-health.test.ts`
(`PINNED_SCOPE_STATEMENT`) were re-pointed in the SAME act, digits only. The pins were NOT made to
read the module constant: a pin that reads the constant agrees with any edit and is worth nothing,
which is exactly what the copies exist to prevent.

**Gate-coverage finding, recorded so it is not re-learned.** `routes/stack-graph-health.test.ts` is in
NONE of this feature's seven gate commands — gate 1 runs `src/core/`, gate 2 runs `src/routes/ingest/`
— so it held a stale verbatim copy of `HEALTH_SCOPE_STATEMENT` and stayed invisible until it was run
by name. It is now green (7/7) and was proven that way explicitly, but the gap is real: a served
string's pins are spread across `src/core/health/` and `src/routes/`, and no single gate covers both.
The next task that re-points a served string must run the route suites too.

**Handed to T9 (measured, NOT edited here).** `core/lint/axis-identity.ts`'s `DUPLICATE_ENTITY_REASON`
cites four lines that were ALREADY stale at the branch base, so this is not T3's shift:
`db/schema.sql:519-521` (homonym comment) → `526-528`; `:524-525` (`unique_identity_per_stack`) →
`531-532`; `:550-559` (the `lower(btrim(name))`-when-empty derivation) → `607-608`, and at base
`:550-559` was the polarity/modality add-column block with the derivation ~35 lines further down;
`:572-574` (the `fill_identity_key` trigger) → `626-627`, and at base `:572-574` was
`unique_edge_identity_per_stack` with the trigger ~30 lines further down. It is additionally
INCOMPLETE because the trigger is now `before insert` only: an UPDATE that clears the key is refused
by the `identity_key_is_fixed` guard instead of filled, so "whenever a writer leaves it empty" needs
to become "whenever an INSERT leaves it empty". No gate covers those citations; their only pin is the
verbatim copy in `core/lint/duplicate-entity-axis.test.ts`, whose header requires the pair to be
edited as one act — a fourth file this task's surfaces did not include, so BOTH are untouched.
One more pre-existing stale citation, found while mapping and left alone because it is outside the
re-point map the Lead supplied: `db/schema.sql:605` for the `candidate_kind` CHECK, in
`core/health/staleness.ts:12` (as a bare `:605`) and `core/health/report-scope-truth.test.ts:12`.
That CHECK is `constraint valid_evidence_candidate_kind …` at `:697` now — verified, reported, not
guessed into either file.

Gates on the final tree, every one run and quoted: `vitest run …/core/` → **181 files, 1413 tests,
0 failed** (the run that was `2 failed | 179 passed`); `vitest run …/routes/ingest/` → 37 files, 177
tests green; `vitest run …/routes/stack-graph-health.test.ts` by name → 7/7 green; `tsc --noEmit` exit
0; `typecheck:kg` exit 1 with EXACTLY the two BRANCH-LOCAL foundation diagnostics
(`event-store.ts:452`, `replay.ts:200` — this branch's own `@repo/foundation/graph-events` import
under the kg `exactOptionalPropertyTypes`; `main` green at `a75a7ae0`, fix upstream on
`fix/foundation-typecheck-kg`, L18); `typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts`; `lint` ratchet 2477 files, no regression;
`fallow:ci` against `d5173379` pass (0 dead-code, 0 complexity, 0 duplication introduced), with L3's
standing caveat that `--changed-since` reads git and this task's six new kg-events files are still
UNTRACKED. My independent anchor checker over the final tree reports `anchors=31 stale=0`.

L11. **T5 verified by the independent verifier with no blocker, plus the one probe it asked for: the
seed read now has an observer** (S6, S8). Nothing was committed; the only file this round added is
`kg-events/emitter-versions.test.ts`, and the emitter was not touched to make it pass.

**The verifier's verdict.** No blocker, and eight claims confirmed independently: no statement was
removed from `document-consolidation.ts`; no read path reads `graph_events`; the mapping holds when the
PUBLIC path is driven (not the emitter); one rolled-back transaction leaves an identical digest for
both the rows and the log; the loser of a race gets the typed `ConcurrencyError`; the seed read was
measured continuing a stream `1,2` then `3` in a NEW transaction; the citation repairs are digits-only
by a word-level diff; and the forget path stays silent. It also checked the one thing I could not
argue from the outside — that the projector is NOT order-dominated by the write path's
`DocumentAttached`-before-`NodeCorroborated` order — and confirmed it is not.

**The gap the verifier found, and the probe that closes it.** Every case this feature had pinned
stream versions INSIDE one ingestion, where the emitter's in-memory map answers every version after
the first. Delete the seed read and ALL of them stay green. `emitter-versions.test.ts` adds exactly
three cases over the existing `shadow-emission-harness.ts`, each comparing WHOLE
`[eventType, streamKind, streamKey, streamVersion]` tuples so a wrong version on the right event type
(and the right version on the wrong stream) cannot pass:
1. two events on one stream in ONE transaction are `1` then `2`;
2. a stream committed at `1..2` continues at `3` in a NEW transaction — the seed read, and the case
   that catches a per-transaction map seeded from `1` instead of the log;
3. two streams seeded in one transaction interleave as `[1,1,2,2]`, which pins that the map is keyed
   by STREAM and not by position.

**The mutation, which is the only honest RED available here.** The behaviour already existed, so there
was no new-behaviour RED to invent; the meaningful one is the mutant. `seededVersion`'s
`return rows[0]?.next_version ?? 1;` was replaced with `return 1;` — a map seeded from 1 — and the
three cases ran: `Tests 1 failed | 2 passed (3)`, the failure being exactly case 2 and exacting the
seed: `EventAppendError: stream "["alpha"]" is at version 1 where the next event must be version 3; a
stream is a sequence, so a version is never skipped or repeated` (`expectedVersion: 3`,
`actualVersion: 1`). Cases 1 and 3 stayed GREEN under the mutant, which is the measurement that makes
this file necessary rather than decorative: inside one transaction the map alone is enough, so only
the cross-transaction case can see the seed. The file was restored from a byte copy and verified:
sha256 `561484f6…0ff2c84` before and after, zero `MUTATION` markers left, line 135 back to
`return rows[0]?.next_version ?? 1;`, and the probe green again 3/3.

**Two advisories the verifier raised, recorded for T6 and T9 rather than fixed here.**
1. **The `real`-vs-float64 confidence trap, for T6's `EXCEPT`.** `ontology_entities.confidence` and
   `ontology_relationships.confidence` are `real` (float4), while the fold's confidence arithmetic is
   float64. Measured: a stored `0.44999998807907104` reads back as `0.45` folded, so a shadow diff
   that compares raw doubles will be RED for a non-defect. T6 must round the compared confidence to
   the column's own precision (or cast the fold's value through `real`) and say so — otherwise the
   acceptance criterion reports a projection that is correct as broken.
2. **A raw `23505` a realistic concurrent ingest still hits, unchanged by this unit.** Two ingests of
   one identity race on `unique_identity_per_stack` BEFORE any event is appended, so the loser fails
   with the driver's own `23505` on `ontology_entities` rather than with `ConcurrencyError`. That is
   the pre-existing write path, not something T5 introduced or fixed: the typed `ConcurrencyError` is
   real but NARROW — it covers a race on a stream version, not the entity-row uniqueness race that
   dominates real concurrency. T9's record must not describe the typed error as the general outcome of
   a concurrent ingest.

Gates, quoted from the final tree: `vitest run …/kg-events/` → **8 files, 121 tests, all green**
(118 before this file, 3 new); `vitest run …/core/` → **182 files, 1416 tests, 0 failed**; `lint` →
`2478 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no
regression`.

L12. **T6 done: the log reproduces the tables — `EXCEPT` empty in both directions, replay twice
byte-identical** (S7, S14, S16). Nothing was relaxed to reach green and no production file was
touched: `git diff` over `kg-events/emitter.ts`, `folds.ts`, `merges.ts`, `projector.ts`, `state.ts`,
`core/document-consolidation.ts`, `db/schema.sql` and `packages/foundation/` is EMPTY, so the corpus
exposed no emitter defect and no projector defect to fix. The tracked diff is ONE file — four dead
identifiers removed from `emitter-versions.test.ts` (see the T5 leftover below) — plus two new files
in `kg-events/`.

**The measurement.** `kg-events/shadow-diff.ts` is the harness, `shadow-diff.test.ts` the suite. One
transaction per measurement: read the Stack's `kg` log through the store, fold with
`kgGraphProjector` from `initialKgState()`, materialize the projection into four `pg_temp` tables
(`on commit drop`, so B3/S16 owe no RLS policy and no `REQUIRED_TENANT_TABLES` entry), then `EXCEPT`
in BOTH directions on B2's four surfaces — nodes keyed on `identity_key`, edges on
`(from identity_key, to identity_key, type, polarity, modality)`, attribution on
`(identity_key, document source_hash)`. Compared columns are B2's exactly; `id`, the four clock
columns, `verified`, `proposed_type`, `classification_state`, `extracted_by_model`, `source_kind` and
`pipeline` are excluded. A document id that names no row keeps an `unknown-document:<id>` key, so it
appears as a difference instead of vanishing into a join. **Confidence is compared through `real` on
both sides** — the temp column is declared `real`, the live column is cast `::real` — which is L11's
advisory 1 answered without rounding by hand, dropping the column or widening the table.

**The corpus** (deterministic, B1's population only: `registerDocumentRow` →
`consolidateEntityRows` → `consolidateRelationshipRowsDetailed`; four documents, no clock, no random
value):
- `origin` — Alpha, Beta, Gamma (a description), Acme refused (`ALIEN` / `UNKNOWN_ENTITY_TYPE`), Zed
  refused (`BLOB`), plus two edges Alpha→Beta: `RELATES_TO` ("relates to") and `DEJA_SIN_EFECTO`
  ("deja sin efecto").
- `corroborator` — a second source for Alpha (LONGER description, R4) and Beta; Gamma restated with
  no description; Acme ADMITTED as `COMPANY` (refused→accepted, R5); Zed refused AGAIN with another
  reason and type (the first refusal keeps its reason, R5); the `RELATES_TO` edge at 0.9 under a
  different predicate (R1, R2 and the R6 collision) and the `DEJA_SIN_EFECTO` edge likewise.
- `replayed` — `origin` re-stated: the same label is the same `stack_documents` row, so the entity
  pass records no contribution, **no node event and no bump**, and exactly the two `EdgeCorroborated`
  events the edge upsert makes.
- `retyped` — Alpha/Beta again plus `OPPOSES` between them: a DIFFERENT `type`, therefore a NEW
  stream by stream identity (S14), never an update.

Measured inventory, pinned as constants: **48 events, 5 nodes, 3 edges, 12 node attributions, 5 edge
attributions**.

**The evidence, printed by the suite** (`vitest run …/kg-events/`):

```
shadow-diff: events=48 nodes=5 edges=3 entity-attribution=12 edge-attribution=5
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true
```

Eight zeros on four surfaces. **Replay twice** (S7's stronger criterion): the same 48-event log
folded twice from `initialKgState()` is byte-identical through `canonicalJson`, the result is not the
empty state, a fold RESUMED from the midpoint lands on the same bytes, and the midpoint prefix alone
does NOT — so the assertion is about continuing a fold, not about two empty states agreeing.

**The comparison can fail, per surface** — committed as a case, not a one-off injection.
`oneTamperedSubject` moves one node's confidence by `0.01`, appends `" tampered"` to one edge's
predicate, and drops one attribution from each side; the suite asserts the diff reports exactly that:

```
shadow-diff: events=48 nodes=5 edges=3 entity-attribution=11 edge-attribution=4
nodes: log-not-in-table=1 table-not-in-log=1
  … confidence=0.81 …
  … confidence=0.8 …
edges: log-not-in-table=1 table-not-in-log=1
  … predicate="relates to tampered" …
  … predicate="relates to" …
entity-attribution: log-not-in-table=0 table-not-in-log=1
edge-attribution: log-not-in-table=0 table-not-in-log=1
shadow-diff: empty=false
```

**RED, quoted, first run.** The suite's first execution failed 4 of 6 cases, and every failure was
the harness's or the corpus's — not the measurement's: `TypeError: (0 , initialKgState) is not a
function` (imported from `projector.js`, which does not publish it), `expected 41 to be 45`, and
`expected [] to deeply equal [ …(2) ]`. The wrong count and the empty collision list were ONE corpus
defect: `corroborator` never re-stated `Beta`, and the edge pass SKIPS an assertion whose endpoint
the extraction did not emit (`if (fromId === undefined || toId === undefined) continue`), so both of
that document's edges — and their support rows — were dropped silently. `Beta` was added and the
measured count corrected to 48. Two facts worth carrying: an edge naming an unknown endpoint is
dropped by the public write path without a word, and the expectation was wrong rather than the
projection.

**A T5 leftover this task's gate caught (L8's precedent applied).** `pnpm run typecheck:kg` reported
FIVE diagnostics on the tree as handed over: the two BRANCH-LOCAL foundation ones
(`event-store.ts:452`, `replay.ts:200` — this branch's `@repo/foundation/graph-events` import under
the kg `exactOptionalPropertyTypes`; `main` green at `a75a7ae0` and the fix upstream on
`fix/foundation-typecheck-kg`, which also adds a strict check against the class; S15 keeps the package
out of bounds; L18) and TWO from `kg-events/emitter-versions.test.ts` — `createClient` and
`ALPHA_NODE` declared and never read (TS6133), introduced by T5's last round, which ran vitest but not
this gate. L8 already ruled that whichever task holds the file when the gate runs owns the fixture,
so three dead identifiers were removed here (two in that file, and my own `createClient` in
`shadow-diff.ts`): 1 insertion, 4 deletions, zero behaviour change, suite re-run green. Gate 5 now
exits 1 with EXACTLY the two BRANCH-LOCAL foundation diagnostics (this branch's import under the kg
`exactOptionalPropertyTypes`; `main` green at `a75a7ae0`, fix upstream on
`fix/foundation-typecheck-kg`, L18) — as green as S15 permits.

**Excluded from the corpus, and why** (B1, L9 item 3): the forget path (`forgetDocumentRows`,
`core/source-forget.ts`) DELETES rows while `NodeRetired`/`EdgeRetired` mean "closes validity", so the
vocabulary cannot carry a hard delete and those writers are outside the compared population;
`routes/ingest/persist-classification.ts`, `routes/reclassify/*`, `routes/synthesize/description.ts`
and backfeed approval write KV rows the log does not carry yet, also outside B1 and named as the
follow-up. A relationship pass holding NO document states nothing, so it is not in the corpus either.

**Gates, every one run on the final tree**: `vitest run …/kg-events/` → 9 files, 127 tests, 0 failed;
`vitest run …/core/` → 183 files, 1422 tests, 0 failed; `vitest run …/routes/` (the WHOLE tree, per
L10's coverage lesson) → 102 passed | 3 skipped files, 614 passed | 4 skipped tests, 0 failed;
`tsc --noEmit` exit 0; `typecheck:kg` exit 1 with exactly the two BRANCH-LOCAL foundation diagnostics
this branch's import creates under the kg `exactOptionalPropertyTypes` (`main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18);
`typecheck:tests` red ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts`
(S17); `lint` ratchet 2480 files, no regression; `fallow:ci` against `d5173379` pass — 0 dead-code, 0
complexity, 0 duplication introduced, with L3's standing caveat that `--changed-since` reads git and
this task's two files are still UNTRACKED. No commit was made; T6's row stays `pending close-out`.

**T7 is unblocked on S9's terms**: both `EXCEPT` directions empty on all four B2 surfaces and replay
twice byte-identical, measured above.

L13. **T9 done: the engineering record, the citation repairs T10 handed over, and B1 reconciled with
what L9 measured** (S1, S18, S19). No behaviour changed: the diff is one new `.md` file, four files
whose ONLY changed bytes are citation digits, and this document. `docs/README.md`, every source under
`packages/foundation/`, `db/schema.sql`, both baselines and every other task's row are byte-untouched
(`git status --short` below). Nothing pushed, nothing merged, no branch deleted (S18), and every gate
below was run on this tree and quoted (S19).

**The record: `docs/kg-event-sourced-graph.md` (new; 252 lines after L15's follow-up-5 clause, 244
after L14's correction round, 218 as first written).** Written in the voice of its
sibling — plain repo-facing `.md`, claims stated as measurements, limits named as limits — and it
does NOT restate `docs/graph-event-store.md`: it points at that page for the store's two time axes,
stream-encoder and barriers and records only the KG dimension's own state. Its seven sections answer
the seven things the Lead asked for, in order: (1) what exists now — shadow-phase emission, the SQL
path unchanged with the events appended on the caller's `tx`, the nine-event vocabulary, the pure
`kgGraphProjector` (`name: "kg-graph"`), and the emitter's per-transaction version seeding with the
mutant that proves it; (2) reads still answer from `ontology_entities`/`ontology_relationships` and
the log has ONE consumer, a measurement in a test; (3) the acceptance criterion quoted as the suite
prints it — eight zeros on four surfaces, replay-twice byte-identical including a mid-log resume,
and the `1/1`, `1/1`, `0/1`, `0/1` non-vacuity case — with the corpus stated as one Stack and four
documents, deterministic and not a fuzz, and B2's excluded columns stated as invisible to the diff;
(4) the `real`-against-float64 caveat with `0.44999998807907104` live against `0.45` folded and the
`::real` cast on both sides, stated as a red a reader can produce by omitting the cast; (5) the two
vocabulary gaps and why the answer was payload fields, with `EdgeTypeClassified`/`EdgeTypeRejected`
named as an unauthorized Spec change; (6) why the flip is not in this branch — S13's one-writer rule
against the five PRODUCTION writers, two of whose facts the vocabulary cannot state, one of which is
a coverage gap instead, and S7's scope stated as B1's population. **That sixth row group was WRONG as
first written and L14 corrects it**: it claimed `routes/ingest/persist-classification.ts` writes the
verdict columns, and it does not. (7) six named follow-ups, each one sentence and checkable.

**The index row, and the table that is not there.** `docs/graph-event-store.md`'s follow-up 1 says
`docs/README.md` "carries the engineering-records table this file belongs in". MEASURED: it does not.
`docs/README.md` on this tree is 66 lines of workflow prose — `When docs must change`, `Where changes
belong`, two numbered checklists — with no table at all and no `| \`file\` |` row anywhere. So NO row
was added and NO table was invented: creating one is a decision about that file, not a citation
repair, and it is recorded as the new record's follow-up 6 rather than taken here. The sibling's
follow-up 1 is therefore stale about the table's existence, which is reported rather than edited
(that file is outside this task's surfaces).

**The citation repairs, digits only, every anchor read before its number was written.** Four files,
and each new number was opened in `db/schema.sql` at write time rather than taken from the handoff:
`core/lint/axis-identity.ts` — `519-521`→`526-528` (the homonym comment, read at 526-528),
`524-525`→`531-532` (`alter table … add constraint unique_identity_per_stack` at 531 with
`unique (stack_id, identity_key);` at 532), `572-574`→`626-627` (`create trigger fill_identity_key
before insert` at 626, its `on ontology_entities …` at 627), `550-559`→`607-608` (the
`if new.identity_key is null or btrim(new.identity_key) = '' then` guard at 607 and
`new.identity_key := lower(btrim(new.name));` at 608). Its verbatim pin in
`core/lint/duplicate-entity-axis.test.ts` moved in the SAME act, as its header demands, including the
`toContain("db/schema.sql:519-521")` clause. And the two bare `:605` citations for the
`candidate_kind` CHECK — `core/health/staleness.ts:12` and `core/health/report-scope-truth.test.ts:12`
— are now `:697`, which is `constraint valid_evidence_candidate_kind check (candidate_kind in
('entity', 'relationship')),`. "Digits only" is measured, not promised: normalizing every digit run to
`N` and sha256-ing the WHOLE file gives an identical digest before and after for all four
(`1203dea346c45217`, `f6307e1e07653a7a`, `21231ca5771dd639`, `759b20c07db73302`), and `git diff -U0`
shows no changed line that is not a citation.

Each re-pointed sentence was checked for TRUTH, not just numbering, and every one still holds: the
homonym comment is the deliberate-fix record 526-528 names; the constraint at 531-532 is the one that
refuses the second row; 607-608 is the derivation the sentence describes; 697 is the CHECK.
**One nuance is recorded in the record and NOT reworded into the served string** (rewording a served
string is outside this task's authority): the `fill_identity_key` trigger is `before insert` only now,
and an UPDATE that changes or clears `identity_key` is refused by `identity_key_is_fixed`
(`schema.sql:665-669`) instead of filled, so "whenever a writer leaves it empty" is exact for an
INSERT and silent about an UPDATE. The claim the sentence exists to support — two entities whose
names differ only by case or surrounding whitespace cannot both exist in one Stack — is unaffected.

**Four MORE places carry the same four stale anchors, and they are outside this task's surfaces
so they are reported and untouched**: `core/lint/duplicate-entity-axis.ts:9-10` (`524-525`,
`572-574`), `testing/kg-axis-suite.ts:26` (`572-574`), `core/identity/block-entity-name.ts:8`
(`524-525`, `:610`) and `docs/kg-mcp.md:207` (`519-521`). They are comments rather than served
strings, so no pin fails on them and nothing was red; all four are named in the record's follow-up 5
with their measured current locations, so the re-point is a one-line-each follow-up instead of a
rediscovery.

**B1 reconciled with L9, exactly one edit.** `forgetDocumentRows` and `core/source-forget.ts` are
removed from the population's writer list and the exclusion is stated in the section's own voice with
its reason: the forget path DELETEs, `NodeRetired`/`EdgeRetired` close validity and leave the subject
marked, so a hard delete has no event in S3's vocabulary and a retirement there would state a fact
that is not what happened. No Spec, no other task row and no other Boundary changed.

**TDD: not applicable, and stated rather than routed around.** This task changes no behaviour: it adds
a record and changes citation digits in a doc comment and a served string. The one test-visible
surface — the verbatim pin that exists precisely so a served-string edit cannot pass silently — was
edited with its string and observed green along with the served-prose pins. No test was invented to
pretend at a RED.

**Gates, every one run on this tree** (T9's contract, in order): `vitest run …/core/` → **183 files,
1422 tests, 0 failed**; `vitest run …/routes/` (the WHOLE tree, per L10) → **102 passed | 3 skipped
files, 614 passed | 4 skipped tests, 0 failed**; focused first, `vitest run` on the two repaired
surfaces + `core/health/` → 13 files, 118 tests, 0 failed; `tsc --noEmit` exit 0; `typecheck:kg` exit
1 with EXACTLY the two BRANCH-LOCAL foundation diagnostics this branch's import creates under the kg
`exactOptionalPropertyTypes` (`event-store.ts:452`, `replay.ts:200`; `main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18) and zero from any file this task touched;
`typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet **2480 files, no
regression**; `fallow:ci` against `d5173379` pass — 0 dead-code, 0 complexity, 0 duplication
introduced — with L3's standing caveat that `--changed-since` reads git, so the new UNTRACKED `.md`
is outside that comparison (the four tracked `.ts` files are inside it). No commit was made; T9's row
stays `pending close-out`.

L14. **T9 correction round: the verifier's blocker was real, so the flip row group is now MEASURED,
and two probes pin what prose got wrong** (S1; S7's scope; S13's record; S18, S19 unchanged). The
diff is one record, one comment line, two new test files and this entry: no production behaviour, no
gate relaxed, nothing staged, committed, pushed or merged.

**The blocker, reproduced before it was accepted.** `docs/kg-event-sourced-graph.md` said
`routes/ingest/persist-classification.ts` writes "the verdict columns, re-judging after the fact" and
needs "an edge verdict event". Its ONLY two writes are `:200-215` (`update ontology_entities set
classification_state, canonical_type, support_state, jev_choice, jev_confidence, jev_top_probability,
jev_model, catalog_version, classifier_version, jev_classified_at, classification_updated_at`) and
`:241-252` (the same set plus `compatibility`, on `ontology_relationships`), and neither names
`ontology_verdict`, `ontology_rejection_reason` or `ontology_offending_type`. A production scan of
all 349 non-test/source files finds `core/document-consolidation.ts` as the only file whose write
statements name a verdict column at all, and that one states the edge's class on the edge event
itself — the payload field L7 already carries. So the row asserted the opposite of the tree: the
edge-verdict gap is exercised by NOBODY, while the classification columns the writer really rewrites
are carried by NO event and are outside B2's surface anyway. The correction is a
words-plus-assertions change, not a wording change.

**What the record now says, and what it now claims.** The flip table was rewritten column by column
against each file it names (`document-consolidation.ts` rows + verdict columns + the only emitter;
`consolidation.ts:150,175,228` confidence/description with no document; `synthesize/description.ts:193`
a source-less description; `persist-classification.ts:200-215,241-252` the classification columns,
labelled a COVERAGE gap; `source-forget.ts` composed by `forgetDocumentRows` a hard DELETE). The
"three facts" sentence became: two present-tense VOCABULARY gaps that block the flip, one COVERAGE
gap, plus the hard DELETE carried by follow-up 1. **S7's scope is now stated as the deliverable**:
"S7 is not met over this table's population; it is met over B1's population" — in the header's second
sentence, again at the head of the criterion section, and again in the flip section, instead of a
retrofitted "the log can carry it" caveat. `kg-events/vocabulary.ts:8`'s comment now reads
"`graph_events` IS TO BECOME the source of truth … today the tables are", because the present tense
was false. Follow-up 1 gained the fact the verifier asked for: **`EdgeRetired` has no producer
anywhere**, so S14's pair is emitted one half at a time — re-typing opens the new stream correctly
and never closes the old one.

**`kg-events/shadow-diff-boundary.test.ts` (new, 1 case, green).** Ingests two nodes through the
existing shadow driver, calls `forgetDocumentRows(tx, stackId, "kg-shadow/<stack>/origin.md")`, and
prints what it measured: `shadow-diff: events=6 nodes=2 edges=0 entity-attribution=2
edge-attribution=0`, `nodes: log-not-in-table=2 table-not-in-log=0`, `entity-attribution:
log-not-in-table=2 table-not-in-log=0`, `shadow-diff: empty=false`. Asserted: entities `2 → 0`, the
log's LENGTH unchanged, the event TYPES unchanged, zero events ending in `Retired`, `empty === false`
and `nodes.logNotInTable.count === 2`. Its header states its purpose: it stays green until the
vocabulary gains a delete event and is the alarm on the day the log starts carrying the forget path.

**`kg-events/verdict-writers.test.ts` (new, 5 cases, green).** Scans `packages/llmwiki-kg/ts/src`
and pins: (a) the PRODUCTION writer set — `consolidation.ts`, `document-consolidation.ts`,
`source-forget.ts`, `persist-classification.ts`, `synthesize/description.ts` — with non-vacuity
(> 300 files scanned, writer set non-empty); (b) the six `*-harness.ts` files the suffix rule
excludes FROM THE WRITER SET, pinned by name so the exclusion is not a hole (21 harness files exist;
six write these tables — `health-harness.ts`, `aks-harness.ts`, `prune-harness.ts`,
`pages-harness.ts`, `quarantine-harness.ts`, `schema-open-classification-harness.ts` — and two of
them mention `ontology_verdict`, which is exactly why the claim is scoped to production); (c) no
production file but `core/document-consolidation.ts` names any of the three verdict columns in a
write statement; (d) `persist-classification.ts`'s two statements name `classification_state` and
NONE of the three verdict columns — the blocker's claim, now an assertion; (e) `vocabulary.ts`
declares no field for a classification column, which is the coverage gap measured rather than
described.

**Both probes proven able to fail, by two mutations, each restored byte-for-byte.** (1) Remove
`core/consolidation.ts` from `PRODUCTION_WRITERS`: red on exactly that case,
`expected [ 'core/consolidation.ts', …(4) ] to deeply equal [ …(4) ]`. (2) Invert case (d) to assert
the classification statements DO contain `ontology_verdict` — the blocker's original claim: red on
exactly that case, `expected 'update ontology_entities\n    set cla…' to contain 'ontology_verdict'`.
The file's sha256 is `9e5841a3…8fd59a` before and after both mutations, and the suite is green again
5/5. No other case moved under either mutant.

**Gates, every one run on this tree**: `vitest run …/core/` → **185 files, 1428 tests, 0 failed** (was
183/1422: the two new files, 6 cases); `vitest run …/routes/` (whole tree) → **102 passed | 3 skipped
files, 614 passed | 4 skipped tests, 0 failed**; `tsc --noEmit` exit 0; `typecheck:kg` exit 1 with
EXACTLY the two BRANCH-LOCAL foundation diagnostics this branch's import creates under the kg
`exactOptionalPropertyTypes` (`event-store.ts:452`, `replay.ts:200`; `main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18) and zero from anything this round touched;
`typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet **2482 files, no
regression**; `fallow:ci` against `d5173379` pass — 0 dead-code, 0 complexity, 0 duplication
introduced. No commit was made; T9's row stays `pending close-out`.

L15. **T9 close-out: every commit cell carries its real SHA, T7 and T8 state why they carry none,
and the verdicts are recorded with what is NOT verified** (S18, S19; the record itself is S1). Docs
only: this entry, the Tasks table's Commit cells, and one clause in the record's follow-up 5. No
source, no probe, no Spec, no Boundary and no task row's Work, Specs or Route cell changed — `awk`
over the Specs, Route and Work columns before and after reports them IDENTICAL, and the only rows
that differ are the Commit cells.

**The Commit column, filled from `git log a75a7ae0..HEAD` in order and nothing else.** T1 `f27dc3e8`
(docs(odd): add the kg-event-sourced-graph feature document), T2 `d4f020c4` (test(kg): pin the graph
merge rules against the current write path), T3 `02030ea3` (fix(kg): fix the identity key at
declaration and derive it in one place), T4 `13738558` (feat(kg): add the KG event vocabulary and the
pure graph projector), T5 `139e0fe2` (feat(kg): emit KG events beside the current write path), T6
`06f3095b` (test(kg): measure the shadow projection against the live tables). **T9 is `this commit`**
— it is the docs-only close-out, no SHA for it can exist before it is made, and that form is
sanctioned for exactly this case; no SHA was invented. **T7 is `blocked — no commit`** with S13's
reason recorded in the cell: one writer per projection against four other writers whose facts S3's
vocabulary cannot state (a source-less description, source-less backfeed corroboration, a hard
DELETE, and the classification columns no event carries). **T8 is `pending — ordering`**: S6's phase 4
follows the flip and is NOT blocked on a vocabulary decision, and the cell says so; nothing else in
this document implies otherwise, and no row was restructured.

**The verdict history, as it happened.** T3: two rounds, both findings closed by reproducing them
first (the negative cases were pinned by `not null` rather than by the guard; the derivation trimmed
Unicode whitespace where `btrim` trims ASCII spaces), verdict `no blocker` in both re-checks. T5:
`no blocker` on eight independently confirmed claims, with the one concurrency finding NARROWED by
measurement — the typed `ConcurrencyError` covers a race on a stream version, while the entity-row
`23505` race a realistic concurrent ingest hits is pre-existing and unchanged. The whole-feature pass
returned **`blocker`** on ONE false row of the record's flip table
(`routes/ingest/persist-classification.ts` does not write the verdict columns); the row group was
retracted and measured in `docs/kg-event-sourced-graph.md:182-186` and the two probes were added, and
the re-check then returned **`no blocker`** — the feature verdict is `no blocker` on the second pass,
which is a correction observed, not a first-time pass.

**What is NOT verified, stated exactly.** (a) `pnpm run typecheck:tests` is RED on
`packages/wiki/src/ingest/web-error-redaction.test.ts` — pre-existing, not this feature's (S17), and
`test-typecheck-baseline.json` was never touched; the ratchet's per-file report attributes no
diagnostic to anything this feature wrote. (b) `pnpm run typecheck:kg` EXITS 1 on two diagnostics that
are BRANCH-LOCAL, not `main`'s — `packages/foundation/src/graph-events/event-store.ts:452` (TS2375)
and `replay.ts:200` (TS2379). The mechanism is this branch's own import: `kg-events/streams.ts:28`
imports value symbols from `@repo/foundation/graph-events`, which brings foundation's files into the
kg program for the first time, and that program sets `exactOptionalPropertyTypes` where the root one
does not — the root pass is what hid them. `main` at `a75a7ae0` is GREEN on that gate (`693 files
checked; 0 diagnostics baselined across 0 entries; no regression`, exit 0), `git diff a75a7ae0 --
packages/foundation/` is empty and S15 keeps that package out of bounds, and the fix is upstream on
`fix/foundation-typecheck-kg`, which also adds a strict check so the class cannot recur; L18 records
the correction and the measurement. **That gate must therefore be read as a diagnostic LIST, never as
an exit code**: green means "exactly those two branch-local diagnostics, and zero from our files",
which is what every round above reports. (c) `fallow:ci` compares via `--changed-since` against git, so
brand-new
UNTRACKED files are outside its comparison until they are committed — which is why each task's entry
says which files the gate could and could not see at the time.

**The verifier's four remaining advisories, recorded as LIMITS and not as defects.** (1) The
writer-scan regex in `kg-events/verdict-writers.test.ts` matches unqualified table names, so a
`public.`-qualified write would not be seen; no such writer exists today, so the record's claim holds
and the probe's guarantee is "every writer is spelled like today's five" — now written into the
record's follow-up 5, where a future reader will meet it (2) The `core/consolidation.ts` row in the
flip table omits `updated_at` from its column list: cosmetic, and the row's claim does not rest on it.
(3) `EdgeRetired` has no producer anywhere, so S14's second half is unproduced — follow-up 1.
(4) Four `db/schema.sql` anchors remain stale outside this task's surfaces — follow-up 5.

**The feature head before this close-out is `06f3095b`, and this entry's commit is `this commit`.**
L14's closing sentence ("T9's row stays `pending close-out`") described the tree at that moment and is
superseded here; the row now reads `this commit`.

L16. **The vocabulary is extended by the Manager's ruling, so S20 is appended, T7 is superseded by T12,
and B1's population becomes every writer** (S20a-S20e; S7 unchanged; S1-S19 not rewritten). Docs only:
this entry, S20, three appended task rows, the T7 and T8 Commit cells and one B1 amendment paragraph.
No source, no
test, no `docs/`, no baseline and no earlier Spec line was touched — `git diff` removes exactly the two
task rows edited in place and no line at all from `## Specs`, which is quoted in the handoff.

**The ruling, as the reason for the change.** The vocabulary was extended because one writer deletes and
four state facts the original nine kinds cannot express, and the Manager ruled the extension rather than
excluding the writers; the exclusion option is REJECTED, permanently, on the principle that a projection
which is not authoritative for half its writers is not a projection but a partial transcript with a green
next to it. The ruling is quoted verbatim as S20 above, and the requirements it binds are S20a-S20e in
this document's own voice.

**The measured inventory that forced it** (L12/L13; the five writers of the two tables):

- `core/document-consolidation.ts` — emits today, and is the tree's only emitter.
- `core/consolidation.ts` — backfeed: insert plus update of `confidence`, `description`, `verified`,
  `last_seen_at`, `updated_at`, with no document in scope.
- `routes/ingest/persist-classification.ts` — the classification columns, and NO verdict column
  (L14's blocker, measured as `verdict-writers.test.ts` case (d)).
- `routes/synthesize/description.ts` — `set description, updated_at`: a source-less description.
- `core/source-forget.ts` — `delete from ontology_entities` / `ontology_relationships`.

**What that inventory means for the boundary.** Excluding these writers is now permanently rejected, so
B1's population statement is superseded in scope by S20b: the population is every writer, and B1's list is
the census of them rather than the limit of the criterion. The alarm L14 added must therefore fire before
the flip can walk past it — `kg-events/shadow-diff-boundary.test.ts` (green today, `empty=false`,
`nodes.logNotInTable=2` after a forget) must go RED before the flip can excuse the boundary — and when the
log carries the forget and the other three writers the boundary must DISAPPEAR, not move. A boundary that
relocates itself writer by writer is the scoped criterion the Manager rejected.

**What did not change.** S7 is unchanged: the diff must be empty across ALL five writers once they emit,
and a diff that is empty only over a subset is not S7 met. S1-S19 are not rewritten — not one line of them
changed, and `git diff` is quoted as the proof rather than offered as a promise. `packages/foundation/`
stays untouched: its two `typecheck:kg` diagnostics (`event-store.ts:452`, `replay.ts:200`) are
BRANCH-LOCAL under this branch's import and are not a red `main` — `main` at `a75a7ae0` is green on
that gate and the fix is the Manager's own on `fix/foundation-typecheck-kg` (L18) — and a task that
could only pass a gate by changing that package stops and reports (S15, S20e).

**Rows.** T7 reads `superseded by T12 (S20 ruling, L16) — blocked state closed; the work is T12`, with no
SHA, because its work did not happen as T7. T8 keeps `pending — ordering` and now says S6's phase 4
follows T12. T10, T11 and T12 are appended: the writer inventory closure, forget-as-fact, and the flip
that S20 unblocks.

**TDD: not applicable, and stated rather than routed around.** This entry changes no behaviour, adds no
assertion and touches no test: it is a Spec append plus three task rows plus a Boundary amendment, and
inventing a RED for it would be lifecycle theatre. Nothing was committed; the head stays `0638d341` and
this document is the only changed file.

L17. **T10 done: the writer inventory is a mapping, and the mapping is machine-checked** (S20a, S20d;
S5 honoured in every refusal). Diff: ten tracked files inside `core/kg-events/` plus this document,
and five new files there. **No writer was touched and no emission was wired** — `git status --short`
names nothing under `core/document-consolidation.ts`, `core/consolidation.ts`, `core/source-forget.ts`,
`routes/ingest/persist-classification.ts` or `routes/synthesize/description.ts`, and
`packages/foundation/` is byte-untouched (S20e). T11 makes the forget speak and T12 the rest; this
task only declares the vocabulary.

**The five writers, read before a word was written about them, and what the measurement forced.** The
statements and column lists are quoted in the `## Writer inventory` table above; the decisions they
forced are:

- **`core/consolidation.ts`'s `updateEntity`** computes `Math.min(1.0, Number(existing.confidence) +
  0.1)` with `ENTITY_CONFIDENCE_BUMP = 0.1` and runs it on EVERY absorption, while R3 is `+0.05`
  gated on a document that has not contributed. A different constant with a different gate is a second
  rule, so `NodeApproved` is minted rather than smuggled into `NodeCorroborated`.
- **`core/consolidation.ts`'s `absorbRelationship`** `on conflict … do update set confidence =
  greatest(stored, excluded), description = case when excluded.confidence > stored.confidence then
  excluded.description else stored.description end` is R1 and R2 character for character, so
  `EdgeCorroborated` states it and `EdgeApproved` is REFUSED. The approval differs in its PROVENANCE,
  which is a payload field: `documentId: null` plus `provenance`.
- **Both backfeed INSERT arms** write `verified`, `source_kind = 'backfeed'`, `pipeline =
  'human-review'` and name no document, so they reuse `NodeDeclared` / `EdgeDeclared` with
  `documentId: null` and `provenance`. `documentId` therefore became `string | null` on the two
  declarations and on `EdgeCorroborated`; `NodeCorroborated` KEEPS `string`, because no writer states a
  node corroboration with no document and a nullable field would have invited a rule nobody has.
- **`routes/synthesize/description.ts`'s `set description = $1, updated_at = now()`** has no document,
  no confidence and no length comparison, so it is `NodeDescriptionSynthesized` and must not compete
  by length as R4's candidate does.
- **`routes/ingest/persist-classification.ts`'s two `apply*Decision` statements** write the catalog
  columns and no verdict column (L14's blocker, re-measured), so they are
  `NodeClassificationRecorded` / `EdgeClassificationRecorded`; the edge one is separate because its
  column set adds `compatibility` and because the two statements address different records.
- **`core/source-forget.ts`'s two DELETEs** state that the source which ALONE supported these subjects
  is gone, which is closing VALIDITY — `NodeRetired` / `EdgeRetired`, reused. `NodeForgotten` /
  `EdgeForgotten` are REFUSED, and the reason is quoted rather than invented:
  `db/migration_kg_retirement.sql` says "There is no `retired_reason` column … a retirement's cause is
  a source identity the retraction already records in its own row", and the same file names
  `retired_at is null` as "the deciding predicate". `retirementClause()` (`core/retirement-filter.ts`)
  is that fragment, and `grep -rl retirementClause` finds it spliced into 25 production files, so the
  mark IS the projection's validity and the reading the brief asked to confirm is confirmed.
- **Edge verdicts are closed explicitly.** Of the five production writers, only
  `core/document-consolidation.ts` names `ontology_verdict`, `ontology_rejection_reason` or
  `ontology_offending_type` in a write statement (T9's case (c), still green), and that one carries the
  edge's class inside `EdgeDeclared` / `EdgeCorroborated`. No `EdgeTypeClassified` /
  `EdgeTypeRejected` is minted: the fact is already stated, and a kind with no producer for a stated
  fact is the synonym S20d forbids.

**What the projection gained, and the limit that is stated instead of hidden.** `KgNodeState` and
`KgEdgeState` each hold `provenance` and `classification`, the folds write them and `canonical.ts`
includes them (so replay determinism covers them), while `keyedGraphOf` does NOT — B2's compared
surface excludes those columns. That is a limit of the criterion, not of the state: once the projector
is the only writer, a column the state does not hold is a column a rebuild cannot write.

**The machine check, which is what makes this a mapping rather than a paragraph.**
`writer-inventory.ts` holds the mapping as data and `writer-inventory.test.ts` compares it four ways:
against `writer-scan.ts`'s production scan (a sixth writer reds it), against the vocabulary's own union
through `KG_EVENT_SAMPLES` — a mapped type, so a kind added to `KgEventPayload` without a sample does
not compile — against a pinned list of UNPRODUCED kinds (`NodeRenamed`, which no writer produces), and
against this document's table. The scan moved to `writer-scan.ts` and `verdict-writers.test.ts` imports
it, so the two suites cannot disagree about what a writer is; every assertion there is unchanged except
the one case below.

**RED, quoted, first run.** Two new suites written before any payload existed:

```
 FAIL  …/folds-writers.test.ts > the new kinds name the stream of their own subject > a node fact…
TypeError: (0 , approvedNode) is not a function
 Test Files  2 failed (2)
      Tests  20 failed | 4 passed (24)
```
```
Error: Cannot find module './writer-inventory.js' imported from '…/writer-inventory.test.ts'
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN after the implementation: `vitest run …/kg-events/` → **13 files, 164 tests, 0 failed**. The
first GREEN attempt was 3 of 31 red, both causes mine and both arithmetic rather than rule: the
double-precision expectation for two stacked `+0.1` bumps, and fixtures that did not pass the review
markers they were asserting. Both were fixed in the tests, not in the rule.

**Eight mutations, one per minted kind and one per refusal, each restored byte-for-byte (sha256 quoted
before → after by the script):**

- M1 `APPROVAL_CONFIDENCE_BUMP` `0.1` → `0.05`: `expected 0.75 to be 0.7999999999999999`.
- M2 `NodeDescriptionSynthesized` made conditional on length (R4 smuggled in): `expected 'a long
  extraction description' to be 'short'`.
- M3 `NodeApproved` stops recording the markers: `expected null to deeply equal { verified: true, …(2) }`.
- M4 `NodeClassificationRecorded` records nothing: `expected undefined to be 'classified'`.
- M5 `EdgeClassificationRecorded` records nothing: `expected undefined to be 'classified'`.
- M6 `EdgeCorroborated` attributes a member for a `null` document: `expected [ 'no-document' ] to
  deeply equal []`.
- M7 one inventory writer renamed: `expected [ Array(5) ] to deeply equal [ 'core/consolidation.ts', …(4) ]`.
- M8 one minted kind dropped from the inventory: `expected [ 'DocumentAttached', …(12) ] to deeply
  equal [ 'DocumentAttached', …(13) ]` — the completeness check, not a sentence.

**One case changed hands, and its header says so.** `verdict-writers.test.ts` case (e) used to assert
that `vocabulary.ts` declares no field for a classification column — the coverage gap, pinned so the
record could not stay quietly wrong. T10 closes that gap, so the case now pins the closure (the two
kinds and `compatibility`). The alarm fired in the other direction, which is what it was built for.

**Gates, every one run on this tree**: `vitest run …/kg-events/` → **13 files, 164 tests, 0 failed**;
`vitest run …/core/` → **187 files, 1459 tests, 0 failed** (was 185/1428: the two new suites, 31
cases); `vitest run …/routes/` (the whole tree) → **102 passed | 3 skipped files, 614 passed | 4
skipped tests, 0 failed**; `tsc --noEmit` exit 0; `typecheck:kg` exit 1 with EXACTLY the two
BRANCH-LOCAL foundation diagnostics this branch's import creates under the kg
`exactOptionalPropertyTypes` (`event-store.ts:452`, `replay.ts:200`; `main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18) and zero from anything this task
touched — the first run DID red two of mine (`'approvedNodeConfidence' is declared but its value is
never read` in `folds.ts`, an unused `join` import in the inventory suite), both removed rather than
baselined; `typecheck:tests` red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet **2487 files, no
regression** (one `max-lines-per-function` violation in the new suite was split, not suppressed);
`fallow:ci` against `d5173379` pass — 0 dead-code, 0 complexity, 0 duplication introduced, with L3's
standing caveat that `--changed-since` reads git and the five new files are still UNTRACKED, and the
additional one that `.fallowrc.json` ignores `packages/llmwiki-kg/**` entirely.

**What is NOT verified, stated exactly.** (a) Nothing emits the four new kinds yet, so the shadow diff
over the five writers is still red for the four non-document writers: S7 is NOT met by this task and
was not claimed — T12 is where it is measured. (b) `kg-events/shadow-diff-boundary.test.ts` stays green
with `empty=false` and `nodes.logNotInTable=2` after a forget, which is the alarm L14 built and the
state T11 must turn over. (c) B2's compared surface does not include `provenance` or any
classification column, so the diff cannot measure the projection's fidelity for them — replay
determinism can, and does. (d) `EdgeRetired` now has a producer in the doctrine (T11) but still none
in the code, exactly as L14's follow-up 1 says.

Nothing was committed: the head stays `8ece6443`, `packages/foundation/` and every other task's row are
byte-untouched, and T10's row says `pending close-out`.

L18. **The `typecheck:kg` attribution is corrected: the two diagnostics are BRANCH-LOCAL, `main` is green
at `a75a7ae0`, and the fix is a named upstream branch** (S20e's gate note; S19's evidence-only rule; no
Spec, no source, no test). Docs only: twelve places in this Log plus one in L16 that named `main` as
the fix's home without using the word, the T11 Work cell's parenthetical, one section in
`docs/kg-event-sourced-graph.md` (which never mentioned this gate at all) and one clause in its
follow-up 1. Nothing committed — the head stays `4bbfce02` — and this task owns no T# row, so no
Commit cell changed and T11's row stays `pending` because its work has not happened.

**What was wrong.** This document called the two diagnostics `main`'s — pre-existing, and therefore
not this branch's to fix — on the evidence that `git diff a75a7ae0 -- packages/foundation/` is empty.
The Manager measured the opposite and the measurement governs: on `main` at `a75a7ae0`, `node
scripts/kg-typecheck.ts` prints `693 files checked; 0 diagnostics baselined across 0 entries; no
regression` and exits 0. `main` is not red on this gate and never was.

**The mechanism, now stated in every one of those places.** `packages/llmwiki-kg/ts/src/core/kg-events/
streams.ts:28` imports VALUE symbols from `@repo/foundation/graph-events`, which brings foundation's
files into the **kg** TypeScript program for the first time; `packages/llmwiki-kg/ts/tsconfig.json`
sets `exactOptionalPropertyTypes` where the root program does not, so the stricter program reports
`event-store.ts:452` (TS2375) and `replay.ts:200` (TS2379). The pass through the root program is what
hid them. They are real, correctly located, and a defect in the shared contract's **compile
coverage**, not in this feature's work; the fix is upstream on `fix/foundation-typecheck-kg`, which
also adds a strict check so the class cannot recur, and the branch expects to merge `main` once it
lands. `packages/foundation/` stays out of bounds under S20e.

**Observed here, in the direction the Manager measured** (S19). `PATH=…v24.21.0… node
scripts/kg-typecheck.ts` on this tree exits 1 with exactly those two lines, each reading `1 exceeds
baseline 0`, and `kg-typecheck-baseline.json` is byte-identical to `a75a7ae0`'s with `"counts": {}` —
so nothing on this branch baselined them either. `git diff a75a7ae0 --stat --
packages/llmwiki-kg/ts/tsconfig.json` is empty and no `@ts-expect-error` was added anywhere under
`kg-events/`: no cast, no suppression and no tsconfig change was used to get past these two, which is
why the gate stays red instead of being made quiet.

**The search, and the one survivor.** A case-insensitive search for the word this entry removes now
returns exactly one line, `626`: T5's two `health/served-prose-citations.test.ts` failures are
attributed to T3, because T3's guard block moved `db/schema.sql` line numbers. That is a different
claim about a different subject — a test anchor shifted by T3 in a file T3 edited — and it is left
exactly as it is. Every mention of the two foundation diagnostics now reads `branch-local`.

**S20e is a Spec and was NOT rewritten, deliberately.** It still says `typecheck:kg`'s two red
diagnostics "are the Manager's to fix on `main`", which is true about WHO fixes the gate and faces the
wrong way only about WHERE: the fix lands on `main` through `fix/foundation-typecheck-kg`. Rewriting a
Spec is outside this task's authority (the closure authorization says so in those words), so the
parenthetical is reported here rather than edited; if the Lead wants it to name the fix branch, that is
a Spec edit and the Lead's to make.

**The record, `docs/kg-event-sourced-graph.md`.** New section, "The typecheck:kg gate, and why it
is red here", stating the red, the mechanism above, `main`'s green measurement quoted, that
`packages/foundation/` is untouched per S20e, that no cast / no `@ts-expect-error` / no tsconfig change
was used, and that the branch merges `main` once the fix lands. Follow-up 1 gained its one clause:
T11 gives `NodeRetired` / `EdgeRetired` a producer through the forget path, so the gap a reader meets
there is scheduled rather than permanent (and the retirement closes an old stream when the source that
alone supported it is forgotten, not at the moment of the re-typing).

**The T11 cell, appended and not rewritten.** The Work text stands; the parenthetical records that T10
measured `NodeRetired` / `EdgeRetired` already state the fact, so S20d reuses them and no `Forgotten`
kind is minted — the ruling's reuse rule governing over its naming example. L17 already says this
(`NodeForgotten` / `EdgeForgotten` are REFUSED, quoted from `db/migration_kg_retirement.sql`), so no
sentence was added there.

**TDD: not applicable.** Prose only: no behaviour, no assertion, no test surface is touched by this
entry. The one checkable claim — the gate's current output — was OBSERVED rather than asserted, and
quoted above. Gate run for this task: `pnpm run lint` (see the handoff); no test suite was run, because
two Markdown files cannot change a test outcome and the task's verification contract named none.
