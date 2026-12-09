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

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S19 | Writer | This document: the header, Specs S1-S19 verbatim, the task rows and the Boundaries section | pending close-out |
| T2 | S5, S8, S11 | Writer | The merge-rule table as code plus tests that observe EVERY rule through today's write path, before anything is rewritten: `greatest(confidence)` on edges, the description that wins by confidence, the node `+0.05` per new contribution capped at 1.0, the node description-longer-wins rule, `ACCEPTED_WINS_SET` verdict precedence (an acceptance is never downgraded, a stored rejection is upgraded, the first refusal keeps its reason), and the first predicate surviving a collision | pending close-out (done: 16 cases green, 6 rules mutation-pinned — L3) |
| T3 | S4, S10 | Writer | Identity leaves the trigger: the command layer derives `identity_key`, `NodeDeclared` fixes it, and nothing recalculates it. The test proves a rename keeps the same identity and the same stream, and does not fork it | pending close-out |
| T4 | S2, S3, S5 | Writer | The KG event vocabulary — the nine event types, their payloads and their stream keys — and the pure projector `apply(state, event)` implementing the table T2 pinned, driven in tests by the SAME table, plus a replay-determinism test | pending close-out |
| T5 | S2, S3, S6, S12 | Writer | Shadow emission: the current write path keeps its SQL and additionally appends the events in the same transaction; no read path changes and the live reads keep working while both write paths run | pending close-out |
| T6 | S7, S14, S16 | Writer | The shadow projection and its evidence: rebuild from the log into `pg_temp` tables, `EXCEPT` in both directions empty against the live tables, and replay-twice byte-identical | pending close-out |
| T7 | S6, S9, S13, S15 | Writer | The flip: commands emit, the projector is the only writer, the old write path is deleted. Gated on T6's evidence being in this document's Log | pending close-out |
| T8 | S6 | Writer | Checkpoints, for derived projections only | pending close-out |
| T9 | S1, S18, S19 | Writer | The engineering record under `docs/` and its row in `docs/README.md` | pending close-out |

## Boundaries

Lead decisions that bind every task. They narrow observation scope; they do not relax any
Spec above.

B1. **The shadow-diff population is the document-extraction write path.** `EXCEPT` is measured
on a corpus where these are the only writers: `core/document-consolidation.ts`
(`consolidateEntityRows`, `consolidateRelationshipRowsDetailed`, `registerDocumentRow`,
`forgetDocumentRows`), `core/graph-support.ts`'s attribution inserts, and
`core/source-forget.ts`'s retirement. Every other writer in the tree —
`routes/ingest/persist-classification.ts`, `routes/reclassify/*`,
`routes/synthesize/description.ts`, backfeed approval — writes KV rows the log does not carry
yet, so it is outside the population and named as a follow-up. A diff over a corpus those paths
also wrote would be red for a reason the log never claimed to answer, and that is stated here
instead of being discovered as a failure.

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
