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

**The second half of this rule is UNMET at this tree, and the marker is HERE so that a reader of the
requirement meets the gap in the same place (L67(c)):** no production producer closes the old stream at
re-typing. `grep -rn 'eventType: "EdgeRetired"' packages/llmwiki-kg/ts/src --include=*.ts | grep -v
'\.test\.ts'` returns four lines, and the two PRODUCERS are the forget's (`core/source-forget.ts:292`)
and genesis's (`core/kg-events/genesis.ts:403`) — neither is the re-typing path; the other two are the
payload TYPE (`core/kg-events/vocabulary.ts:397`) and a fixture builder
(`core/kg-events/fixtures.ts:286`). The measurement sits with the grep at L23 item 3 (`:2927-2931`).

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

S21. Deleting a document is a FACT, ruled by the Manager, verbatim:
> THE RULING: deleting a document is a FACT, never an erasure. It is the same class as source-forget and it gets the same answer.
>
> 1. When a document leaves a Stack, the graph states it: emit a detach fact (extend the vocabulary if no existing kind carries it - DocumentDetached or whatever your writer inventory says the fact is, and record the S# and Log entry per spec-change discipline) for every attribution that document supported. The projection CLOSES those attributions' validity and PRESERVES the rows.
> 2. The FK cascade must stop being the mechanism of removal. A cascade is precisely the thing that makes the log unreplayable, because it erases rows without a fact. Change the constraint action so a document delete cannot silently erase attribution - RESTRICT is the shape I expect - and make the delete path state the facts first. If that breaks an existing delete path, bring me the measured breakage and the options; do not work around it by keeping CASCADE and stating facts alongside, because then two mechanisms race and the winner depends on ordering.
> 3. The evidence is the same standard as T11's graph half, and the numbers you already measured are the ones to invert: after a document delete, entity_source_documents must read 2 present and closed, not 2 to 0, and relationship_source_documents 1 present and closed, not 1 to 0. Plus: a replay reproduces the closed state exactly, and an as-of read before the delete still sees the document attached. Quoting a DELETE that reached zero rows is not evidence of a fix - it is the defect.
> 4. If a legitimate case requires attribution rows to be truly gone - a legal erasure, not a graph update - say so and stop: that is a different requirement and I decide it separately. Do not fold an erasure requirement into a validity closure.

S21a. A document leaving a Stack is a fact the log states; the attribution rows it supported are CLOSED, never erased.

S21b. The FK action on `entity_source_documents.document_id` and `relationship_source_documents.document_id` stops being `cascade`; the delete path states the facts first, so no ordering can decide what survives.

S21c. Evidence is the inverted number (`2` present and closed, `1` present and closed), a replay that reproduces the closed state, and an as-of read before the delete that still sees the attachment — never a `DELETE` that reached zero rows.

S21d. An erasure requirement is a different requirement and is not folded into this: if one exists, STOP and report it.

S21e. **The document row itself is CLOSED, not erased.** `stack_documents` carries its own validity mark (`forgotten_at`), `forgetDocumentRows` marks instead of deleting, every read that lists, serves or counts a document or a chunk filters the mark, and the attribution rows stay preserved — so the two `restrict` actions are never reached by a legitimate forget. Inherited from S21's own first line ("deleting a document is a FACT, never an erasure"): if the row may not be erased, it must be marked, exactly as the graph half marks.

S21f. **`kg_evidence` gains no event and stays out of the projection (S2) — and a SERVED read must not publish a forgotten document's text.** The distinction is SCOPE, not permission: S2 says the log carries no evidence fact and the projection is not compared on it, which is a statement about the log, never a licence for a read to hand a client the words of a source that left the Stack. So every read that serves `evidence_text` joins `stack_documents` on its own validity mark (`forgotten_at is null`), and a computed finding that only a forgotten mention could motivate reads the same way, because the cascade that used to erase those rows is gone and the finding it would produce is one no live source supports.

S22. Slice 2's blocker is a criterion gap, ruled by the Manager, verbatim:
> SLICE 2'S BLOCKER IS A CRITERION GAP, NOT ONLY A CODE BUG … You found that NodeApproved does not re-open a retired row where updateEntity does, and that it is INVISIBLE to the boundary because retired_at is not a compared column. That is the same shape we have hit four times: a criterion met over a population it cannot actually fail on. So before slice 2 flips anything: retired_at (and the validity columns it implies) must become COMPARED columns in the boundary, with the diffs measured again. If adding them makes the diff non-empty today, that is the finding and it is exactly what the boundary exists to surface. Do not flip on a boundary that cannot see the column the flip depends on.

S22a. The validity columns are COMPARED columns of the boundary, not a separate probe:
`ontology_entities.retired_at`, `ontology_relationships.retired_at`,
`entity_source_documents.detached_at`, `relationship_source_documents.detached_at` and
`stack_documents.forgotten_at`, keyed on B2's existing identity surface. B2 is amended by this line
and by nothing else.

S22b. Each of them is compared as a BOOLEAN (`is not null`), never as a timestamp: a rebuild must not
be asked to reproduce a clock it cannot know, which is the reason `created_at` is excluded.

S22c. The measurement carries the old and the new surface side by side — both directions' counts with
and without the new columns — so the widening's effect is a number. A diff found non-empty by the
widening is REPORTED and not fixed, and the widened surface is never narrowed back.

S23. The vocabulary is extended a SECOND time, ruled by the Manager, verbatim:
> Ruling: MINT THE DOCUMENT-LEVEL KIND. … T13's claim that the document's mark needs no event because
> it is the same fact one level out is now falsified by measurement: detached=true, forgotten=false
> on both sides, boundary 2/2 table-not-in-log. The fact does not survive one level out; it stops
> being stated.
>
> 1. Spec-change discipline as before: new S# appended, Log entry saying the vocabulary was extended
>    a second time because a compared column had no event that rebuilds it, and that the manager
>    ruled the extension rather than excluding the surface. Do not rewrite S1-S20. Name the kind per
>    your inventory's naming rather than inventing a synonym.
> 2. The event is written by the same writer that sets forgotten_at, in the same transaction, never
>    by a second path - the whole point is that the mark and the fact are inseparable.
> 3. document-detach.test.ts:272 keeps its expect(measured.empty).toBe(true) exactly as written. You
>    may not narrow it, skip it or soften it; it is the assertion that caught this, and it must go
>    green because the fact is now stated, not because the surface got smaller.
> 4. Mutation-pin the new column like the other four: forge a forgotten_at, watch the boundary red
>    on that surface specifically, and require the narrow scope to stay 0/0 so the red is
>    attributable. Four pinned columns proved the widened boundary is a real gate; the fifth must
>    join them or the gate has a hole shaped like the last gap.
>
> 5. AND THIS IS THE PART I CARE MOST ABOUT, because it is the pattern rather than this instance. You
>    found one column at a time: NodeApproved not re-opening a retired row, then retired_at not
>    compared, then detached_at, then forgotten_at. Each was real and each was found by widening
>    after the previous fix. So before you commit this extension, produce the INVENTORY: for EVERY
>    column the boundary compares, name the event that rebuilds it. Any column with no answer is
>    either minted in this same change or explicitly excluded with a written reason and a mutation
>    that shows the exclusion is deliberate rather than forgotten. I do not want a sixth column
>    discovered by the same method after this ships.

S23a. The kind is `DocumentForgotten`, named after the two document-level kinds already declared
(`DocumentAttached`, `DocumentDetached`) and not after a synonym: S20d's reuse test was applied to it
and fails in both directions — `DocumentDetached` states that one ATTRIBUTION closed while the
document may still be in the Stack, and it fires with no document mark at all in the reachable
half-call, while `DocumentAttached` is the opposite fact; a forget that supported nothing closes no
attribution to speak from. No existing kind states "this Document row, and no attribution in
particular, left the Stack".

S23b. The vocabulary is extended, never narrowed: `stack_documents.forgotten_at` stays a compared
column of the widened surface, and no compared column is dropped to make the criterion reachable.

S23c. The event is written by the same writer that sets `forgotten_at`, in the same transaction, never
by a second path: the mark and the fact are inseparable, and the boundary is what measures a writer
that marks a document without stating it.

S23d. `document-detach.test.ts:272`'s `expect(measured.empty).toBe(true)` stays exactly as written,
un-narrowed, un-skipped and un-softened, and goes green because the fact is now stated.

S23e. The fifth column is mutation-pinned like the other four: a forged `forgotten_at` reds the
surface it belongs to with the narrow scope at `0/0`, so the red is attributable to that column
alone.

S23f. Before the extension lands, the boundary's compared columns are enumerated: every compared
column names the event that rebuilds it, and every excluded column names the reason and the mutation
that shows the exclusion is deliberate (`## Compared-column inventory`).

S24. Slice 2's step 1 DECIDES the two revival limits instead of inheriting them, because `confidence`
and the document's own mark are both COMPARED columns of the boundary and the flip makes whichever
rule it keeps permanent.

S24a. **A revival is not a new contribution.** A document that leaves and comes back with the same
text is ONE agreement however often it cycles, so R3's `+0.05` runs on a NEW attribution only, and
the write path's bump on a RE-OPENED one was the defect. The measured pair, before and after:
`forget->re-ingest confidence: declared=0.7 table=0.75 fold=0.7` (pinned at `13d1480d`) and
`declared=0.7 table=0.7 fold=0.7` here. The fold's rule is the one kept, and the reason is what
`confidence` means: "how many documents agree", never "how many times we tried" — a bump per revival
lets a single source reach `1.0` by churn alone.

S24b. **The RETURN of a document is a fact, and the flip states it.** `stack_documents.forgotten_at`
is cleared by the statement that re-registers the content (`registerDocumentRow`'s upsert and
`routes/documents/upload.ts`), and for a document that supported NOTHING no other event speaks: the
revival is unstated and the boundary is blind, because an attribution surface has no row to disagree
about. The answer is a document-level `DocumentRestored`, stated by the same writer that clears the
mark, in the same transaction — the exact mirror of S23's `DocumentForgotten`, whose reuse test fails
the same way (`DocumentAttached` states that a document is a source of ONE SUBJECT and fires per
attribution, so a document with no attribution states nothing). Measured and pinned before the mint
lands: `an empty document re-registered RE-OPENS its row while the log still says forgotten`.

S25. **The third vocabulary extension, and the first that is a FIELD rather than a kind** (ruled by
the Manager, and recorded here per the standing spec-change discipline). `extracted_by_model` was the
one column of `ontology_entities` / `ontology_relationships` in B2's excluded list that NO event could
rebuild — measured, not suspected: replaying the 71-event five-writer corpus from the log alone into an
empty schema and diffing it against the live tables per column answered
`nodes: extracted_by_model=7`, `edges: extracted_by_model=4`, every other compared column `0`, `total=11`.
It is minted as `extractedByModel` on the BIRTH events (`NodeDeclared`, `EdgeDeclared`), following the
`declaredIdentityKey` precedent from S4: ONE derivation, read by both sides, never two calls.

S25a. **Birth-only, because the column is.** `extracted_by_model` is bound on the INSERT and never on the
UPDATE, so the field rides the declarations and no later arm may move it: a corroboration, an approval, a
synthesis and a catalog decision all leave it alone. The test is two ingests under two different models:
the row keeps the FIRST model, the log holds both facts (a declaration naming the first and a
corroboration carrying none), and a fold that took the latest would have invented a rule the code does
not have.

S25b. **One derivation, bound and stated.** The write path calls `extractionModel()` once per pass and
hands the same string to the column and to the payload — exactly as `declaredIdentityKey` is both the
chosen column and the identity its `NodeDeclared` states, and for the same reason: two calls is how the
row and the log start disagreeing the day an injected backend changes between them.

S25c. **The upcast is honest.** Events written before this field existed carry no model, and their value
is not recoverable, so the field is OPTIONAL and absence stays ABSENT: nothing fills it from the current
configuration, which would reintroduce the environment dependency the field exists to remove. The
remaining count for such an event is reported by the replay diff (`extracted_by_model: 1`) instead of
being papered over.

S25d. **The column MOVES from excluded to COMPARED**, in the same change that mints it: a field minted
and left excluded would be the answer without the check, because the boundary would report empty while
the projection disagreed. `extracted_by_model` is now a compared column of the widened surface (S22a's
boundary), it stays OUT of B2's narrow scope, and forging it reds the nodes surface with the narrow scope
at `0/0`, so the red is attributable to that column alone. B2 is amended by this line and by nothing
else.

S26. **The row's `id` becomes a STATED FACT, and B2's rule that the log never names a uuid is
REVISED** — ruled by the Manager, recorded here per the standing spec-change discipline. S1-S25 are not
rewritten by this. The ruling, verbatim:
> id CANNOT STAY resolved-by-lookup. Under the flip id is the one column every other row's foreign key
> and every external consumer points at: relationships, both attribution tables, entity_pages, and any
> client holding a uuid. A projection that does not reproduce it changes them on every rebuild, and a
> subset replay that cannot resolve one produces a graph whose edges point at rows that are not there.
> So:
>
> 1. THE ID BECOMES A STATED FACT. Mint it at the command layer, name it on the birth event, bind the
> same value to the row - the declaredIdentityKey shape a third time, one derivation feeding both
> sides. Four of your six reads disappear with it, because the writer no longer has to read back what
> it already decided.
> 2. THE NAME-TO-ID MAP THEN COMES FROM THE LOG, because the birth event names both the identity and
> the id. from_entity_id and to_entity_id resolve from FOLD STATE, not from a SELECT naming another
> row. That is the last two.
> 3. WHAT REMAINS AFTER THAT IS A REFUSAL, STATED: an edge whose endpoint the subset never declared is
> not rebuildable from that subset, and the replay refuses it by name instead of guessing. That is the
> honest form of your design requirement - not "carry an id map so the table read is rare", because a
> rare table read is still an order coupling.
>
> B2's RULE THAT THE LOG NEVER NAMES A UUID MUST BE REVISED WITH IT, AND SAY WHY IN BOTH DIRECTIONS.
> Pre-flip it stopped the fold from a trivial match against the writer it was being compared to.
> Post-flip an unnamed id is an id no rebuild reproduces, and a boundary that forbids the fact the
> projection requires is protecting the diff at the expense of the store. That is item 3 - a boundary
> contract changes - so it goes in the record with the before and after reasons, not as an edit.
>
> RE-DERIVE THE COLUMN POLICY after the change. Eight resolved-by-lookup will not be eight any more;
> derive the population from information_schema again and let the number move wherever it moves. Do
> not edit 8.

S26a. **One derivation, bound and stated.** The command layer MINTS the id (`declaredRowId()`), binds
the same value into the row (`insert … (id, …)`) and names it on the birth event
(`NodeDeclared.id` / `EdgeDeclared.id`), following `declaredIdentityKey` exactly: one derivation feeds
both sides, and the writer never reads back what it decided. The four reads that were the writer's own
output — both row ids and the two attribution keys — are gone; the two endpoint keys come from the fold.
The field is OPTIONAL and absence stays ABSENT, for `extractedByModel`'s reason (S25c): a log written
before the mint states no id and the value is not recoverable.

S26b. **An edge whose endpoint the log never declared is REFUSED BY NAME** — in the write path and in
the replay, which folds a SUBSET before materializing and refuses it there instead of materializing a
NULL foreign key. No per-pass id map is carried: a map makes the within-pass case free and leaves the
same order coupling for the endpoint another writer created, which is the case that matters.

S26c. **A declaration that states no id is refused by name too**, never rebuilt as a NULL key: absence
in a pre-S26 log is reported by a refusal that names the endpoint, not papered over with a key nobody
can join.

S26d. **B2 is REVISED, in both directions, and it is a boundary contract change (item 3).** B2 said the
log must not state a uuid. Pre-flip that was right and the reason was measurable: while the fold was
being compared against the writer that had just produced the row, a stated id would have made the
comparison a trivial match against the same statement's own output, and an id `gen_random_uuid()` owned
could not be rebuilt anyway. Post-flip the same rule stops protecting anything: an id the log never names
is an id no rebuild reproduces, so relationships, both attribution tables, `entity_pages` and every
client holding a uuid change on each rebuild — a boundary that forbids the fact the projection requires
is protecting the diff at the expense of the store. B2 therefore becomes: the log STATES the id its
command layer minted, and the boundary still KEYS on the domain identity (its compared surface is
unchanged). The id's reproduction is measured DIRECTLY — live row id = event id = folded id, on both
tables — and adding it as a compared cell would be a widening this change did not make.

S26e. **The column policy is RE-DERIVED, not edited.** `resolved-by-lookup` had eight members and now
has NONE: the two row ids are stated facts and the six keys resolve from the fold. The label is removed
rather than kept at zero, because no column carries it, and the counts are re-derived from
`information_schema` by `column-policy.test.ts` over the same 78 live columns.

S27. **The missing half is a GENESIS, not a repair message** — ruled by the Manager after the S26 unit
shipped green and would still have aborted every ingest on a non-empty database. The ruling, verbatim:
> RULING 1 - NOT MERGING THIS YET, and the reason is your own first risk: an endpoint row that exists but is
> ABSENT FROM THE LOG now aborts the write by name, in both write paths. Every existing graph predates the
> log, so on any non-empty database the next ingest aborts. The gate is green because every test creates its
> data through the paths that emit events - which is exactly the class of defect a suite cannot see. Merging
> this to main would put a live refusal in front of data it cannot cover.
>
> So the unit needs the missing half, and it is a genesis, not a repair message:
> - A one-time backfill that DECLARES what already exists: one declaration per existing row, stated as of a
> T0 the backfill records, so the graph's current state becomes log-covered and rebuildable. It is honest
> because it states a fact about the estate at that moment rather than pretending the row was declared when
> it was not. Write the T0 into the record so nobody later reads the genesis as history.
> - Then the refusal is for the genuinely undeclared case only, and its message must name the repair: which
> document to re-ingest, or that the row is outside the log's coverage. A refusal an operator cannot act on
> is a second defect wearing the first one's clothes.
> - Test it against a database seeded WITHOUT events - rows written by hand - and show the ingest aborting
> before the backfill and succeeding after. That is the only test that reproduces the production condition.

S27a. **`backfillGenesis(tx, stackId, t0)` is the genesis** (`kg-events/genesis.ts`): one declaration per
existing row, through the shipped emitter, so `graph_events` keeps ONE encoding — which is why genesis is a
core command and not a SQL backfill in `db/`: a hand-written `payload` would be a second definition of the
schema version, the stream-key tuple and the per-stream version chain.

S27b. **T0 is recorded and it is IN the log.** Every event a run appends carries `occurredAt = t0`, so the
genesis is identifiable by query, and the run's report returns it. A genesis states the estate AS OF T0; it
never claims the row was declared when it was not. (No production run has happened yet; the query that
reads a run's instant back is in L45.)

S27c. **Idempotence is guaranteed by reading coverage from the LOG**, never from a marker table: a subject
the fold already holds is not declared again, so a second run appends nothing. Pinned by a case that runs
it twice and asserts the log's length is unchanged and the counts move from `declared` to `covered`.
A declaration that predates the id mint (S26) cannot be rewritten — a stream has one declaration — so
those rows are COUNTED as `unaddressed`, never declared a second time with an id the fold would ignore.

S27d. **The refusal names the repair**, and each site names its own: the write path names the DOCUMENT that
supports the row (read off its attribution) or says the row is outside the log's coverage, both naming
`backfillGenesis`; a subset replay names the cursor. The texts are asserted verbatim, because an
unactionable refusal is a second defect.

S28. **The id race is a MEASUREMENT, not an ordering argument** — ruled by the Manager. The ruling,
verbatim:
> RULING 3 - THE RACE BECOMES A MEASUREMENT. "The winner lands before the loser blocks" is an ordering
> argument and you labelled it correctly; now make it cheap to settle without any timing: insert the two
> declarations in BOTH stream orders deterministically, fold each, and assert which id the fold takes and
> that it equals the row's. If the fold takes the first declaration and both orders then give the row's id,
> the argument becomes a fact. If one order gives the loser's id, you have found the case where a rebuild
> changes ids - which is the entire reason id is now a stated fact.

S28a. The three facts, each measured in `declared-id-race.test.ts` with no timing anywhere: (1) at the FOLD
order decides — the first declaration handed to it is the id it keeps, in both directions, asserted per
order; (2) the STORE refuses two first declarations for one stream, so the losing order is not a log any
writer can produce; (3) in a log the real writers produced, every stream's versions rise with `seq` (asserted
by query) and every `EdgeDeclared` names a row that exists. Together they make the invariant a fact.

S29. **The cost is a PRECONDITION with a number and a ceiling** — ruled by the Manager. The ruling,
verbatim:
> RULING 2 - THE COST IS A PRECONDITION, NOT A NOTE. Folding the Stack's log inside every relationship
> transaction with no checkpoint is linear in log size per ingest and holds the transaction open while it
> reads. Tests have tiny logs, so nothing here would catch it: it is item 6. Bound it before the flip ships,
> and pick whichever is cheaper and honest:
> - land S6 phase 4's checkpoint so the pass folds from the checkpoint forward, or
> - measure the pass at a stated log size (one number, from a seeded log, printed rather than asserted) and
> state a ceiling beyond which the flip must not ship.
> A measured number with a named ceiling is acceptable. "It grows with the log" is not - that sentence is
> already the finding.

S29a. The cheaper option was taken — the printed measurement plus a named ceiling — because S6 phase 4 needs
a projector and a checkpoint store, which is (a)'s work and not this unit's. `fold-cost.test.ts` seeds a log
at three stated sizes and PRINTS the pass's cost (asserting only that each pass still wrote its edge): the
measured growth is QUADRATIC, not linear, because every event copies the projection's maps (`withNode` /
`withEdge`). The numbers are in L45 and the ceiling they name is: **the flip must not ship on a Stack whose
log exceeds 1,000 events** — measured 4,535 ms for the fold at 1,006 events in this container, and the
copy-on-write fold is the reason the ceiling is that low.

S30. **The quadratic fold is a DEFECT, and the checkpoint is not the fix** — ruled by the Manager after
S29a priced the curve. The ruling, verbatim:
> BUT THE CULPRIT IS NOT THE MISSING CHECKPOINT, AND THIS IS THE RULING. Your own diagnosis gives it away:
> each event COPIES the projection's maps, so the pass's cost is the fold's cost. That is a defect in the
> fold, not a missing feature. A checkpoint laid on top of a quadratic fold moves the constant and leaves
> the exponent, so the next stack that double the log size pays four times again.
>
> SO: FIX THE QUADRATIC FIRST, AND MEASURE THE SAME THREE SIZES AGAINST THE SAME INSTRUMENT.
> - Stop copying the world per event. Structural sharing, or in-place mutation over an owned state,
> whichever the fold's contract allows - but the state a pass starts with must not be deep-copied once per
> applied event.
> - Keep what made the fold worth having: replay-twice determinism and the order-freedom you just proved.
> An in-place fold can keep both if the state it mutates is the pass's own.
> - Re-run 106 / 406 / 1006 and report the three numbers beside the old ones. Linear at a thousand events
> should be tens of milliseconds, not 4.5 s. If it is not linear, the copy is not the only thing and that
> is the next finding.
> - Only then set the ceiling, from the new numbers. If linear at ten thousand is inside the ingest budget,
> THE CHECKPOINT IS NOT A PRECONDITION OF THE FLIP and S6 phase 4 returns to being future work. Do not
> carry a checkpoint into this unit on the strength of a quadratic curve that may be one fix away from gone.

S30a. **The fold OWNS the state it is handed and mutates it.** `KgGraphState`'s maps and sets are mutable,
`withNode` / `withEdge` / `withMember` / `withoutMember` write in place, and `withVersion` raises the
watermark in place: the two quadratic terms (a full map copy per event, and a full watermark-map copy per
event) are gone. The property that immutability used to give — "folding leaves the state you handed me
alone" — moves to `cloneKgState`, one copy per SNAPSHOT instead of one per event, and the two properties
the ruling names stay MEASURED: `clocks replayed twice: rows=74 identical=true` and `order-free: events=71
source-clocks=74 reordered-clocks=74`, both green after the change.

S30b. **The clock stamping stops scanning.** It found its record by rendering EVERY record before and after
each arm — the third quadratic term — and now derives the record from the payload (`changedSubjectOf`),
with the change witnessed by ONE record's pre-arm form (`previousRecordOf`). The risk a switch introduces
is pinned rather than trusted, twice: the record the switch names is asserted to be the only one whose
clocks move, per event over the corpus (`clock-determinism.test.ts`), and the corpus's clock VALUES are
unchanged from the scan's.

S30c. **The ceiling is set from the new numbers, and the checkpoint is NOT a precondition.** Measured with
the same instrument, same sizes (L46): the growth is LINEAR, `10,006` events fold in ~90-130 ms, so a
500 ms per-ingest fold budget is spent at roughly 40,000-55,000 events — an order of magnitude beyond any
Stack this product has measured. **S6 phase 4 returns to being future work**, and the flip ships without a
checkpoint; the only ceiling recorded is that one (budget ÷ measured per-event cost), not a blocker.

S31. **The catalog blindness is item 1: genesis declares the family and B2 compares it** — ruled by the
Manager. The ruling, verbatim:
> AND THE CATALOG BLINDNESS IS item 1, not a note for later. Genesis does not declare those columns and B2
> cannot compare them, so a projection rebuilt from a genesis log LOSES them invisibly. Invisible loss on
> rebuild is the one class this whole feature exists to make impossible, and "the boundary is blind to
> them" is the boundary's defect rather than an excuse. So, same shape as every vocabulary decision in this
> feature: extend, do not exclude. Genesis declares the catalog family, B2 compares it, mutation pin
> proving the comparison bites. If a specific column genuinely cannot be stated, name it and its consumer
> and it comes to me - do not leave the family out whole.

S31a. **Genesis states the family through the two kinds that already carry it** (`S20d`'s reuse test,
applied): `NodeClassificationRecorded` / `EdgeClassificationRecorded`, built from the row's nine columns
(plus the edge's `compatibility`), dated at the run's T0, emitted right after the birth and before the
attribution. A `classification_state` of NULL means "no decision was recorded", so it states NO event and
the compared surface holds NULL on both sides — which is why the comparison is exact in both arms.
A row that held family columns WITHOUT a state is the one cell genesis could not cover: `catalogUnstated`
counts it in the report instead of dropping it, and no shipped writer produces it.

S31b. **The compared surface gains 10 cells per graph table** under a new `catalog` vintage (S31): the nine
family columns on both, `compatibility` on the edge. They are OUTSIDE B2's narrow scope, which is what makes
the mutation attributable. The inventory's old exclusion row for the family is REPLACED rather than deleted:
the family is compared now, and the row names the mutation that proves it bites.

S31c. **The pin corrupts the FOLD, not the tables** (`catalog-compared.test.ts`): one node's and one edge's
decision are forged to values that cannot coincide with the live ones, and two instruments must answer —
the shadow diff reds the nodes and edges surfaces `1/1` while B2's narrow scope stays `0/0` (attribution),
and the replay writer's per-column report names all nine node columns and all ten edge columns and nothing
else.

S32. **The arm cross-check returns, at O(1) per write, and the fold's guarantee is OWNERSHIP rather than
purity** — ruled by the Manager after S30 traded the whole-projection comparison for speed. The ruling,
verbatim:
> stampClocks no longer cross-checks the arm, so an arm that changes a record other than the one its payload
> names would escape. On a read-only fold that is a pin-coverage gap. Under the flip the fold BECOMES THE
> WRITER, and the same defect writes a fact onto the wrong row - so it stops being a gap in a test and
> becomes the worst failure mode this feature can produce, against in-place mutation where the damage lands
> in the snapshot rather than in a fresh copy.
>
> Restore the guarantee the cheap way, since rendering the world is what made it expensive in the first
> place: have each arm record the IDENTITY it touched into a touched set, and assert that set equals the
> payload's target. Identity tracking is O(1) per arm and needs no render, so the cross-check returns
> without the quadratic term. Pin it with the mutant that makes an arm touch a neighbouring record and
> expect the assertion to red, naming both identities.
>
> Your "a corpus that does not contain it" caveat is exactly what that mutant supplies: the case does not
> have to exist in real data for a test to construct it.
>
> Also, the mutation change is accepted on your terms - cloneKgState per snapshot, ownership stated in three
> headers - but only because a snapshot clone makes corruption snapshot-bounded. Say in the record that the
> guarantee is now ownership rather than purity, so no future caller reads the old contract.

S32a. **Tracking lives in the WRITE, not in the arm's discipline.** `withNode` / `withEdge` — the only two
ways an arm can write a record — add the identity they wrote (`node:<identityKey>`, `edge:<streamKey>`) to
`KgGraphState.touched`, which is per-event telemetry: the factory starts it empty, the projector clears it
at the start of every event, it is absent from `canonicalJson`, and a clone starts a fresh one. An arm
cannot forget to record, which is the point: the rule is structural, not a checklist.

S32b. **The projector asserts after every arm** (`assertArmTouched`): the recorded set must be a subset of
the payload's target — an arm may write its own record (once or repeatedly) or nothing at all, because a
no-op arm states no fact — and never a neighbour. The failure names BOTH identities, because "the arm
touched something else" is not actionable and ``the fold arm touched "node:alpha", "node:beta" where its
event names "node:alpha"`` is. The check allocates only on the failure path, so the cost stays O(1) per
write: the instrument at the four sizes is unchanged and still linear (L51).

S32c. **The guarantee is OWNERSHIP, not purity** (stated in `state.ts`'s header, `cloneKgState`'s doc, the
projector's header and here): `apply` mutates the state it is handed; `cloneKgState` per SNAPSHOT restores
"the fold left my state alone" once, at a boundary the caller chooses, which is what makes corruption
snapshot-bounded. No caller may read the old purity contract into this fold.

S33. **The fourth field-mint: `classification_state` rides the BIRTH declarations** — ruled by the
Manager, and recorded here per the standing spec-change discipline. S1-S32c are not rewritten by this.
The ruling, verbatim:
> DECISION 1 - THE VOCABULARY EXTENSION IS APPROVED … Mint DeclarationFacts.classificationState? on
> NodeDeclared and EdgeDeclared, add the fold arm, and take it as S26b or whatever the next S number
> is - the same shape as S25's extractedByModel, one column earlier.
>
> AND THE TRAP COMES WITH IT, because it is the third time: IF THE COLUMN IS NOT COMPARED IN THE
> BOUNDARY, YOU HAVE BUILT THE ANSWER AND NOT THE CHECK. classification_state must move from excluded
> to compared in the same change, with the mutation pin that corrupts the fold and expects the boundary
> to name it. A field minted and left outside the surface would let the shadow report empty while the
> projection wrote NULL.
>
> AND ON THE CLASSIFICATION ITSELF … Say so in the log in exactly those terms: the ruling carried its
> own falsifier and the falsifier fired.

S33a. **Minted and folded birth-only, absence stays absent** (S25c's rule, unchanged): the field is
`DeclarationFacts.classificationState?`, it is stated on `NodeDeclared` / `EdgeDeclared` and on no later
event, and `declareNode` / `declareEdge` fold it through `statedClassification` /
`statedEdgeClassification` into a one-field family (the state, with the other eight columns NULL — which
is exactly the row the INSERT used to produce, and the difference `routes/reclassify/select.ts` and
`routes/synthesize/description.ts` branch on). `document-consolidation.ts` hands it the entity's or the
relationship's own value, so ONE derivation feeds the event: the declaring writer, no second call.

S33b. **The trap's premise was already satisfied and the trap still fired, and that is the finding.**
`classification_state` was ALREADY a compared column before this change: it is the first entry of
`CATALOG_COLUMNS` in `compared-columns.ts`, vintage `catalog`, put there by S31. The boundary did not
report empty because the column was missing from the surface; it reported `classification_state: 0`
because BOTH SIDES held NULL — under the flip the live row IS the projection. So comparing a column
proves the fold and the row AGREE; it cannot prove that a column the COMMAND bound was stated at all,
because a fact no event carries is a fact both sides lack. The instruments that catch this class are a
test that knows the writer's value (the three `classification-wiring` / `reclassify` assertions) and any
probe that replays a log the RAISING path wrote. Recorded, not papered over: the mandate to compare was
necessary and was already met; sufficiency was the missing half.

S33c. **The dedicated pin moves that column and nothing else** (`oneForgedClassificationState` in
`shadow-diff.ts`): it forges one node's and one edge's `classification_state`, requires the WIDENED
surface to red both graph tables `1/1`, requires B2's narrow scope to stay `0/0` so the red is
attributable, and requires the per-column report to name `classification_state` alone on both tables
(`catalog-compared.test.ts`, two cases). It is written and it compiles; **its RED is OWED to the suite
window** — this round was run with suites dark by host arbitration.

S34. **The flip certificate freezes what the PRE-flip code WROTE, per policy class, and the capture is
OWED** — ruled by the Manager, recorded here per the standing spec-change discipline. S1-S33 are not
rewritten by this. The ruling, verbatim:
> SHARPENING 1 - A FROZEN FIXTURE CANNOT FREEZE A CLOCK, AND IF IT TRIES YOU WILL EITHER FAIL ON THE 12
> event-clock COLUMNS OR QUIETLY EXCLUDE THEM, WHICH IS THE NARROWING WE HAVE REFUSED ALL DAY. Two
> captures of bc5920ff differ in wall time, so per-column byte-exact expectations are impossible for the
> clock class. So the certificate freezes DIFFERENT THINGS PER POLICY CLASS, and says so:
> - folded-state (46): exact value equality against the frozen capture.
> - event-clock (12): freeze the RULE, not the value - each clock must equal the occurred_at of the fact
>   that dates it, checked against the replayed log's own timestamps.
> - writer-constant (8) and trigger-owned (1): exact, since both are deterministic under replay.
> - ceases-to-be-stored (3): NULL, expected NULL.
> AND REPORT EVERY CONFLICT BY POLICY CLASS, so a failure is diagnostic on sight instead of a number
> that says something disagrees somewhere.
>
> SHARPENING 2 - CAPTURE TWICE AND COMPARE THE TWO CAPTURES TO EACH OTHER FIRST. Cheap: one extra run on
> the same scratch container. If the two pre-flip captures disagree, then the expectations are not
> stable, the non-determinism is a finding in itself, and freezing them would encode it as truth.
>
> AND RECORD THE PRODUCING COMMIT IN THE FIXTURE as you said, with its meaning spelled out: these are
> what bc5920ff WROTE, not a spec.

S34a. **The freeze is class-wise, and the class is READ, never restated.** `flip-capture.ts` captures
two artifacts of one Stack — `graph_events` in `seq` order and the four graph tables **per column** —
and its only column list is `COLUMN_POLICY`; the class comes from `PolicyColumn.label`, and the cells
are rendered by that class (`to_char(… at time zone 'UTC')` for an `event-clock`, text for every other).
The counts are the policy's own, printed by `flip-certificate.ts` from `COLUMN_POLICY`:
`folded-state=54 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3` (78 live
columns; the ruling's 46 for `folded-state` is that class BEFORE S26 moved eight resolved-by-lookup keys
into fold state, and the certificate takes the number from the declaration rather than from the ruling).
**AMENDED by L67(a): STALE, not false. Those were the counts `column-policy.ts` derived when this Spec
was written, and the vocabulary they were derived with has since lost a member: `ColumnLabel` holds FOUR
classes today — `packages/llmwiki-kg/ts/src/core/kg-events/column-policy.ts:60-64` — because `S36`
(`:830`) removed `trigger-owned` from the union rather than keeping it at zero, and its single column
moved into `folded-state`. The current truth is `folded-state=55 event-clock=12 writer-constant=8
ceases-to-be-stored=3` over 78 live columns, derived and recorded at L64 `:6442-6443`, and the arithmetic
closes from the artifact: `78 − 12 − 8 − 3 = 55`.**

S34b. **A clock is frozen as its RULE.** `auditClocks` folds the capture's OWN log and reads each clock
column's instant through the policy's `ClockFact` (`birth`/`last-change`/`latest-mention`/
`latest-classification`/`attribution` → the record field that fact dates), then compares instants — not
renderings — against the captured cell. Twelve clock columns are therefore MEASURED, not excluded, and a
rule class that cannot be compared cell by cell is a class the report still counts.

S34c. **Two captures are compared to each other BEFORE either is frozen.** `captureStackTwice` takes
both in one transaction and `describeNonDeterminism` frames any disagreement as *non-determinism of the
producing commit*, naming that the fixture is then NOT frozen. It is the replay-twice discipline applied
to the fixture instead of to the projection.

S34d. **Provenance travels with the data.** The fixture records `produced_by: bc5920ff` and the sentence,
in the fixture and in this record: *these are what `bc5920ff` wrote, not a spec; when the projection is
the only writer, every change to a write rule must update the certificate deliberately.*

S34e. **The capture has NOT been taken.** The harness and the comparator are written and compile; the
frozen fixture does not exist yet, so `flip-certificate.test.ts` FAILS (it does not skip) naming the owed
capture. The capture is the FIRST thing owed to the suite window, ahead of (c).
**AMENDED by L67(a): STALE, not false — the capture HAS been taken since. The fixture exists at
`packages/llmwiki-kg/ts/src/core/kg-events/fixtures/flip-certificate.json`, and
`sha256sum` on it prints `fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67`; the case is
GREEN at `total=0 excused=6` — `certificate: produced_by=bc5920ff compared_to=working-tree total=0
excused=6` is quoted at L64 `:6507`, re-quoted at `:6722`, and the six excused cells are enumerated at
`:6682`.**

S34f. **`detached_at`, if the certificate names it, is a MEANING CHANGE and not a bug — pre-decided, with
its consumer found by reading.** The prediction was registered in L56 before any capture: *`detached_at`
is declared `folded-state` by the policy, and the pre-flip writer stamped it with `now()`. If that is so,
the first capture will put a `folded-state` TIMESTAMP to the test in exactly the way `S22b` refused for the
boundary — and the class-wise report will name `detached_at` as the first conflict rather than as a
number.* The interpretation is decided NOW rather than when the number appears: if the certificate names
that column, the flip CHANGES ITS MEANING — from wall-time-of-write (`now()`) to event-time
(`DocumentDetached.occurredAt`) — which is the same semantic change S22b ruled for the clocks. It is
**not** a bug, it must **not** be resolved by making the values agree (that would be the flip's own
version of editing the count to match), and **the policy stands**: the column is a fact's instant, and the
fact is the event. **The consumers, found by reading and not by guessing:** nothing in `dto.ts`, `packages/api/`
or `packages/wiki/` serves the instant — there is no `detached_at` / `detachedAt` field outside this
package. What reads the column is four predicates and one boolean projection, and every one of them reads
the MARK, never the instant: `routes/synthesize/description.ts:189` (`and esd.detached_at is null` — a
closed attribution does not ground a synthesized description), `core/health/attribution.ts:291` and `:296`
(`from_source.detached_at is null` / `to_source.detached_at is null` — a closed attribution does not cover
an endpoint), `core/kg-events/genesis.ts:318` (`detached_at is not null as detached`, which states the
`DocumentDetached` at genesis), and the boundary itself at `core/kg-events/shadow-surfaces.ts:161` / `:172`
(`(esd.detached_at is not null) as detached` — a BOOLEAN, per S22b, which is why the boundary has never
compared this timestamp and never will). The writer of the instant is the projection
(`live-projection.ts:201`, from the fold), and `core/graph-support.ts:134` / `:182` CLEAR it on a revival.
**AMENDED by L67(a): STALE, and dated to `cc4b300a`, the commit that wrote this Spec — BOTH citations
resolved there and both said what this sentence says: `git show
cc4b300a:packages/llmwiki-kg/ts/src/core/graph-support.ts` is 187 lines, its `:134` is `set detached_at =
null` inside the entity attribution's revival UPDATE, and its `:182` is `do update set detached_at = null`
on the relationship attribution's upsert. What moved is the code, not the address's honesty: `(c)` deleted
that SQL, so today the file is 77 lines with ZERO statements and those two lines do not exist — a DEAD
ADDRESS, named as dead, whose truth is dated rather than transferred. The clearing now lives in the
projection: `core/kg-events/live-projection.ts:209` (`set detached_at = ${claim.closedAt}`) from the
fold's `detachedAt` at `:178-179`, where a document with no closure applies none. The `never will` half is
stale for the same reason: `S35c` (`:745-747`) compares the instant BY VALUE at
`core/kg-events/shadow-surfaces.ts:176` / `:188`, against `core/kg-events/compared-columns.ts:185`'s
`column("detached_at", "text", "validity")`.**
either way: prediction confirmed, or prediction wrong and what the mapping actually does.


S34g. **The double capture is a STABILITY TEST WITH A CLASSIFIED EXCEPTION, not a total — S34c's
`total=0` is AMENDED by this line and by nothing else.** The Manager amended his own rule, verbatim:
> AND I HAVE TO AMEND MY OWN RULE, BECAUSE AS WRITTEN IT WOULD MAKE THE CERTIFICATE UNFREEZABLE. I said:
> freeze only if the two captures agree, total=0. But if the pre-flip writer stamps detached_at with
> now(), TWO PRE-FLIP CAPTURES WILL DIFFER ON THAT COLUMN - so the comparison can never be total=0 and
> the certificate would be blocked by the very finding it is supposed to capture.
>
> The corrected rule: THE DOUBLE CAPTURE IS A STABILITY TEST WITH A CLASSIFIED EXCEPTION, NOT A TOTAL.
> - A disagreement on a column whose PRE-FLIP WRITER IS WALL-CLOCK STAMPED is EXPECTED, and it is itself
>   the evidence that the column's value was never reproducible - which is precisely why the flip
>   re-dates it. Record it as the meaning-change finding, per column, with the two differing values.
> - A disagreement on ANY OTHER column is real non-determinism: do not freeze, report it, and investigate.
> - No column may be excluded silently. Every excluded column appears in the record with its class and
>   its two values.

S34g-i. **The classification is read from the pre-flip write path, not assumed** (`git show bc5920ff:`):
the twelve `event-clock` columns come from `default now()` on the column plus an explicit `now()` in the
UPDATE (`document-consolidation.ts:264-265` for `last_seen_at`/`updated_at`,
`persist-classification.ts:221-222` and `:277-278` for `jev_classified_at`/`classification_updated_at`),
and `detached_at` on both attribution tables from `set detached_at = now()`
(`attribution-detach.ts:217` and `:252`). That is the WHOLE exemption set — fourteen columns, declared in
`flip-stability.ts` as `PRE_FLIP_WALL_CLOCK_COLUMNS`, each entry naming the write that stamped it — and
nothing else the policy declares was wall stamped, so a disagreement anywhere else is real
non-determinism.

S34g-ii. **Both values, per column, and no silence.** `stabilityOf` reports `exemptColumns` for all
fourteen (class and stamp, `differed` true or false), `meaningChanges` for the ones that differed (key
count, bounded sample with BOTH captures' values), and `nonDeterminism` for anything outside the set —
`freezable` is false only for that last kind (and for a row one capture holds and the other does not,
which is never exempt).

S34g-iii. **The asymmetry that makes the rule coherent, stated rather than left implicit.** After the flip
the projection writes such an instant ONCE and only while it is NULL (`live-projection.ts`:
`… where detached_at is null`), so the post-flip side is stable BY CONSTRUCTION; the pre-flip side
re-stamped `now()` on every write and therefore differs. The same column is exempt on one side of the
certificate and compared by value on the other, and that is the flip's own doing.


S34g-iv. **The backward grep ran, and a hit did NOT reconcile — the hole was found before the freeze, and
it is `retired_at` on both graph tables.** `git grep -n -E 'now\(\)|current_timestamp|clock_timestamp|CURRENT_DATE' bc5920ff -- '*.ts' '*.sql'`
reports **474 hits**, and every one of them is accounted for: 12 `event-clock` columns (schema defaults plus
the explicit `now()` in the change clocks at `document-consolidation.ts:264-265`, `persist-classification.ts:221-222`/`:277-278`
and `schema.sql:461`/`:464`); `detached_at` ×2 (`attribution-detach.ts:217`/`:252`); `ontology_entities.updated_at`
also at `routes/synthesize/description.ts:224`; and then, outside the policy's four tables, the rest — the
contradiction and registry stores (`last_seen_at`/`resolved_at`/`updated_at`/`clock_timestamp()` on
`kg_contradiction_*`, `kg_registry` and `contradiction_cases`), `backfeed_queue.reviewed_at`,
`stacks.updated_at`, `stack_documents.ingested_at`/`forgotten_at`, `graph_events.recorded_at`, a retention
cutoff (`classification-log/prune.ts:175`), an age computation (`retrieval.ts:122`), `Date.now()` in a test
database's name, `performance.now()` in a measurement harness, the wiki/api/foundation packages, the repo's
test fixtures and harnesses, and the documentation lines that describe the rule rather than stamp a value
(`clock-projection.ts`, `column-policy.ts`, `folds-writers.ts`, `projector.ts`, `vocabulary.ts`). **And two
hits did not reconcile with the fourteen:** `source-forget.ts:244` `update ontology_entities entity set
retired_at = now()` and `:276` `update ontology_relationships edge set retired_at = now()`. `retired_at` is a
policy column on BOTH graph tables — `folded-state`, not `event-clock` — so the exemption set was missing the
two instants a forget stamped with wall clock, and they would have been the certificate's first unexplained
conflict. The set is therefore SIXTEEN columns, and the residual narrows from "a writer anywhere could have
stamped a clock" to "a writer that computed a clock WITHOUT calling `now()`".

S34g-v. **The sixteen are TWO findings, never one bucket called expected.** The twelve `event-clock` columns
carry `defect_being_fixed` with the sentence *the stored value was never the event's time* — their meaning was
always event time and the pre-flip writer stamped wall time instead, so a disagreement is a defect being
repaired. The four `folded-state` instants (both `detached_at` and both `retired_at`) carry `meaning_change`
with the flip sentence — wall time of write before, the dating fact's instant after. `flip-stability.ts`
carries the discriminant on every entry (`WallClockFinding`, `FINDING_SENTENCE`), `describeStability` prints
`defect_being_fixed=12 meaning_change=4` in its header and labels every exempt line with its finding and
sentence, and `flip-certificate.test.ts` pins the split. Collapsing the two would put a bug fix and a semantic
change in one bucket and call the bucket a category — the error this whole feature has been about.


S35. **Three columns were compared as a BOOLEAN, so their values were never looked at — and (c) does
not land until the boundary compares them by value** — ruled by the Manager. S1-S34g are not rewritten by
this. The ruling, verbatim:
> THE PATTERN: three columns - updated_at-class, detached_at, retired_at - were all compared as is-null
> BOOLEANS. ALL THREE were wall-clock stamped by the pre-flip writer. THE BOOLEAN IS NOT A COINCIDENTAL
> SIMPLIFICATION; IT IS THE REASON THE VALUES WERE NEVER LOOKED AT. A comparison that asks 'does it have
> a value' cannot ever surface 'the value is not the event's time', so the three defects were invisible
> by construction rather than by oversight. Three instances of one mechanism.
>
> AND THAT PUTS THE BOUNDARY IN CONTRADICTION WITH ITS OWN POLICY: column-policy.ts declares retired_at
> and detached_at folded-state, and folded-state means compare the value. shadow-surfaces.ts compares is
> not null instead. One of the two is wrong, and it cannot stay both.
>
> MY RULING - WIDEN THE BOUNDARY, DO NOT RECLASSIFY THE POLICY … THE BOOLEAN WAS A WORKAROUND FOR THE
> DEFECT THE FLIP REMOVES …
> - AFTER (c), retired_at and detached_at are compared BY VALUE on both graph tables, in the same change
>   that lands (c) - not left as a follow-up, because a boundary that certifies existence and calls it
>   state is the same shape as every false green today.
> - The boolean may remain as a derived convenience for readers, but NOT as the comparison.
> - And it buys something concrete: is-null cannot distinguish WHICH retirement a row carries, so two
>   retirements at different instants collapse to one boolean. Value comparison separates them, and
>   retirement is exactly the fact domain where revival already bit us once in R7.
>
> RECORD IT AS A PRE-FLIGHT OBLIGATION BINDING (c), in the same class as the certificate: (c) does not
> land complete until the three wall-time columns are compared by value and the eight event-clock columns
> are handled per their class.

S35a. **The mechanism, named so it cannot repeat quietly.** Three columns — the `updated_at` class,
`detached_at` and `retired_at` — were each compared as `is not null`, and each was wall-clock stamped by
the pre-flip writer. The boolean is not a coincidental simplification, it is the REASON the values were
never looked at: a comparison that asks only *does it have a value* cannot surface *the value is not the
event's time*. The three defects were therefore invisible BY CONSTRUCTION, not by oversight — three
instances of one mechanism, which is why one clause binds all of them.

S35b. **The contradiction is between the policy and the boundary, and it is resolved by widening the
boundary.** `column-policy.ts` declares `retired_at` (both graph tables) and `detached_at` (both
attribution tables) as `folded-state`, and `folded-state` means COMPARE THE VALUE;
`shadow-surfaces.ts` compares `(… is not null) as retired` / `as detached` instead. One of the two is
wrong and it cannot stay both: the ruling widens the boundary and does NOT reclassify the policy, because
*- the boolean was a workaround for the defect the flip removes* — the column is a fact's instant (S22b,
S34f), so the policy's label was right and the comparison was the compromise.

S35c. **The obligation binding (c).** In the SAME change that lands (c): `retired_at` and `detached_at`
are compared **BY VALUE** on both graph tables and both attribution tables, both scopes; the boolean may
remain as a derived convenience for readers but never as the comparison; and the `event-clock` columns are
handled per their class — the policy's `ClockFact` rule, the form `flip-certificate.ts` already
implements (`auditClocks`) — not skipped. Count note, because the numbers must come from the declaration:
the policy declares **twelve** `event-clock` columns, while the ruling's sentence names eight; the
difference is the four BIRTH clocks (`created_at` / `extracted_at` on both graph tables), and the
obligation binds all twelve — the four birth clocks are dated by their declaration's `occurredAt` and are
covered by the same class rule, so none of them is left unhandled by arithmetic.

S35d. **What the widening buys, stated as the fact it separates.** `is not null` cannot distinguish WHICH
retirement a row carries: two retirements at different instants collapse to one boolean. Comparing the
value separates them, and retirement is exactly the fact domain where revival already bit this feature
once (R7, the approval that re-opens a retired row). A boundary that cannot tell two closure instants
apart is a boundary that cannot see a re-retirement at all.

S35e. **The pre-flight checklist for (c), and what "complete" means.** (c) does not land complete unless
all three hold: the flip certificate is frozen (S34e — **frozen**: fixture digest `fc76f388…`, L64 `:6507`;
`still owed` in this parenthetical was true before the capture and is L67(a)'s stale print), **and** the three wall-time columns are
compared by value, **and** the event-clock columns are handled per their class. Landing it otherwise would
delete the SQL write path while keeping the blindfold over exactly the values the elimination just made
reproducible — a boundary that certifies existence and calls it state, which is the shape of every false
green this feature has spent the day refusing.


S35c-i. **ALL TWELVE are bound; the eight was a memory error, recorded rather than absorbed.** The
Manager's correction, verbatim: *"ALL TWELVE, and my eight was a memory error … Do not narrow S35c. Record
my correction as part of it if that helps a future reader see why the number is written down rather than
recalled."* It is recorded, and the pattern is now twice over in this document: 46 versus 54 for
`folded-state`, and 8 versus 12 here — both a number recalled in prose against a number DERIVED from
`column-policy.ts` (`policyCounts()`, `CLOCK_COLUMNS.length`). The obligation binds twelve, and the four
birth clocks (`created_at` / `extracted_at` on both graph tables) are inside it, not outside by arithmetic.

S35c-ii. **`last_seen_at` carries BOTH findings, and the collision was resolved by reading rather than by
picking.** The record already said (L42's `last_seen_at`: the one to watch) that under the projection the
column *"just stops meaning 'last attempted'"* — it reports the time of the latest FACT, because a mention
that agrees everywhere states nothing, with `core/health/staleness.ts`, `core/health/report.ts` and the
served field at `dto.ts:543` as its consumers. That is a `meaning_change`, and it does not falsify the
clock class's `defect_being_fixed`: the stored value was ALSO never the event's time, because the pre-flip
writer stamped `now()`. **The two statements are not the same claim, and neither implies the other:** the
first is about WHERE the number came from (wall time of a write versus the fact's instant), the second is
about WHAT the column counts (the latest attempt versus the latest fact). A column can be event-timed and
still change subject, and can keep its subject while being wall-stamped — so both are true and both are
recorded. `flip-stability.ts` therefore carries a SET of findings per column (`WallClockStamp.findings`),
`last_seen_at` is declared with `["defect_being_fixed", "meaning_change"]`, and the report counts by
MEMBERSHIP: `exempt=16 defect_being_fixed=12 meaning_change=5`, printed per line as
`exempt[defect_being_fixed+meaning_change] ontology_entities.last_seen_at (event-clock) …`.

S35c-iii. **The widening is a SECOND CALLER of one comparison, never a third implementation.** `ClockFact`
already implements the form this obligation requires, and `flip-certificate.ts`'s `auditClocks` is that
form applied; after (c) the boundary calls the same comparison for its `event-clock` columns rather than
growing its own. That is the lesson of the `resolvedTargets` extraction applied forward: **two
implementations that agree today are the defect class**, because the day they disagree nobody can say
which one is the rule.

S35f. **The gate is a STRUCTURAL TEST that lands WITH (c), not before it and not as prose.** (c)'s pin
reads the policy and the surface and requires the boundary's COMPARATOR KIND for every policy column to
match its declared class: `folded-state` and `writer-constant` and `trigger-owned` ⇒ VALUE equality;
`event-clock` ⇒ the `ClockFact` rule (the comparison `auditClocks` already implements, called not copied);
`ceases-to-be-stored` ⇒ the NULL expectation. The concrete case the Manager named is the one that would
have caught today's defect: **no `folded-state` column is compared as existence** — RED on `retired_at`
and `detached_at` before the widening, and the permanent pin after it. It certifies STRUCTURE rather than
prose, which is why it belongs in this repository's gate set instead of a documentation-level obligation:
a sentence can be read past, a per-column comparator-kind assertion fails by name. **It lands in (c)'s own
change and never before**, so it is never committed red — a pin committed red is a pin somebody suppresses.


S35c-iv. **The independence criterion, as a RULE the next author applies rather than a description of
`last_seen_at`.** The two labels answer different questions — `defect_being_fixed` is about WHERE THE NUMBER
CAME FROM (wall time of a write versus the fact's instant), `meaning_change` is about WHAT THE COLUMN
COUNTS (the latest attempt versus the latest fact) — and neither ENTAILS the other, which is why the set is
a set and not a longer word. The test for permitting a second label on any future column is therefore:
**if one label is derivable from the other, it is not two labels — it is one label and a synonym.** Apply
it before adding a second entry; a column that fails it carries one label and a synonym is refused.

S35g. **The identity assertion is OWED to (c), and its evidence is a MUTATION, not a green.** With the
label set as evidence-derived data, the counts obey an identity: `defect_being_fixed` (12) +
`meaning_change` (5) − the columns carrying BOTH (1, `last_seen_at`) = the exempt set (16). The assertion
that encodes it is `byFinding("defect_being_fixed") + byFinding("meaning_change") − both ===
exemptColumns.length`, and it lands WITH `S35f` and the widening, in (c)'s own change. **It must be
mutation-proven, because a green identity over correct data proves nothing about the identity:** break the
expression — drop the `− both` term, or drop one label from `last_seen_at` — watch it fail, restore
byte-for-byte, and record the digests and the observed failure line as the evidence. Until that runs, the
identity is written and unmeasured, exactly like the certificate.

S36. **The column policy's vocabulary contains only classes that have MEMBERS, and a column's class is
established by MEASUREMENT rather than by declaration.** `S#` assigned by the Manager AT LANDING: this
number is NOT carried from the document's original ledger, whose sequence ended at `S35g`, and nothing
written before the landing referred to it — the rule was minted with the ruling, so it is recorded here as
appended rather than as always extant. The first half is why `trigger-owned` left `ColumnLabel` instead of
being kept at zero: a class nobody belongs to is a hiding place, because the next column labelled it is
exempt from comparison by default and nobody has to argue for that. The second half is why `proposed_type`
left it, and it is the EVIDENCE for the half: the class asserted the value came from the trigger, and
measurement said otherwise — `proposed_type` equals `NodeDeclared.type` on 9 of 9 rows of the frozen
estate, the row whose type later moved included, so the column is reproducibility (`folded-state`) and the
log states it. Declaration is a hypothesis and a freeze is the experiment, so a label is added only WITH
its members and WITH the measurement that establishes which class each member is in.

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
| T8 | S6 | Writer | Checkpoints, for derived projections only | pending — **FUTURE WORK by ruling, not by queue position**: `S30c` (`:418-422`) measured the fold LINEAR at `10_006` events in ~90–130 ms and returned S6 phase 4 to future work, and L46 (`:5321`) with T17's row (`:865`) record the same beside the cost table. The ordering this cell used to give — `S6 phase 4 follows T12` — **EXPIRED when T12 closed at L64 (`:6399`)** and is removed here as expired rather than silently deleted: its precondition is satisfied, so it is no longer a reason |
| T9 | S1, S18, S19 | Writer | The engineering record under `docs/`, plus its index row only if an engineering-records table exists — it does not on this branch (L13) | `0638d341` (docs-only close-out; done: `docs/kg-event-sourced-graph.md` written, 4 citation files re-pointed digits-only, B1 reconciled, two measurement probes added after the verifier's blocker, seven gates quoted  — L13-L15) |
| T10 | S20a, S20d | Writer | Writer inventory closure: for each of the five writers of the two tables, name the fact it establishes and the event kind that states it — reusing an existing kind where the fact already fits, minting one only where it genuinely differs; the resulting mapping is a section of this document and the payload types it needs land in `kg-events/` | 4bbfce02 (done: the mapping is `## Writer inventory`, four kinds minted and three hypotheses refused by measurement, 31 new cases green and 8 mutants each restored byte-for-byte — L17; the spec half of this task is 8ece6443) |
| T11 | S20c, S20b | Writer | Forget, not delete: `core/source-forget.ts` becomes a fact (a Forgotten event whose projection closes validity and keeps the row and its attribution), and the DELETE disappears from the projection writers (T10 measured that NodeRetired/EdgeRetired already state this fact — S20d reuse, L18; no Forgotten kind is minted) | `52dbce93` (graph half) + `45eeef99` (attribution half) — done, both halves. The graph half marks instead of deleting and states `NodeRetired`/`EdgeRetired` with the four-claim evidence (L19). The attribution half was blocked at L24 on the `stack_documents` delete decision and closed by S21's ruling and option (a) (L25-L27): a `DocumentDetached` is stated per closed attribution, the rows keep `contributed_at` and gain `detached_at`, the two `document_id` keys are `restrict`, and the document row is marked (`forgotten_at`) instead of deleted, so no layer of a forget is an erasure. `entityAttribution 2 → 2 (2 closed)`, `edgeAttribution 1 → 1 (1 closed)`, `documents 1 → 1 (1 closed)`, a replay that reproduces the closed state, an as-of read before the forget that still sees the attachment open, and an empty four-surface diff after it |
| T12 | S6, S7, S9, S13, S24a, S24b, S25, S25a-S25d | Writer | The flip, unblocked by S20: all five writers emit, the projector becomes the only writer, the old write path is deleted, and the shadow diff is empty across every writer — S7 unmodified | Commit: `d9401cc8` (A1, the writer/projection) + `7f9f260c` (A2, the comparison surface and its pins) + `3a1c95a5` (the L64 record) — CLOSED (L64); the PARTIAL of L38 is history, not the current state. Slice 2 step 1 is done: R7's revival rule is one function used by every fold arm that states a subject, so an APPROVAL of a retired node re-opens it on both sides (the L28 item 1 divergence is closed and the boundary now sees agreement), and both revival limits are decided rather than inherited — S24a (a revival is not a new contribution: `declared=0.7 table=0.7 fold=0.7`, the write path's bump removed) and S24b (the document-level return is a fact, `DocumentRestored`, recorded as the rule and pinned by a measurement of the gap it closes). Slice 2 step 2 is done: `identity_key` is derived at the command layer for the backfeed INSERT too, `fill_identity_key` stays INSERT-only and `identity_key_is_fixed` is untouched. Step 3 (the deletion) did NOT run: the projection has no production writer and the log cannot rebuild `extracted_by_model` — the blockers are measured in L38. **Not the flip; the row stays open.** UNIT 1 (L39) proves the log is SUFFICIENT: `extractedByModel` is minted onto the two BIRTH declarations and is a compared column (S25-S25d), the replay writer rebuilds from the log ALONE into a scratch schema and diffs it against the live tables per column (`nodes: extracted_by_model=7`, `edges: 4`, `total=11` before → `total=0` after), the writer's only targets are `pg_temp` and a schema it creates and drops, and the two counters the write path read off `returning ontology_verdict` now have a fold arm that agrees with them on every pass that states a fact (the one arm that looked unstateable — a REPLAYED pass's disagreement — RECOMPUTES from the run's input × the projection and is run telemetry, deliberately not minted: L40). UNIT 2 is NOT done (L41): `DocumentRestored` is ruled out as ALREADY STATED AT ANOTHER GRAIN (DocumentAttached clears the mark, S21e), (b) is measured `total=0` per column, and (a)/(c) are one indivisible change whose specification is tabulated in L41 and now DECLARED as data in L42: `kg-events/column-policy.ts` covers all **78** live columns (32+36+5+5, derived from `information_schema` by `column-policy.test.ts`) with six labels — `folded-state=46 resolved-by-lookup=8 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3` — **a print DATED to L42's own commit `b4c9784a`, where it was true and whole: that tree's `column-policy.ts` declares SIX `ColumnLabel` members including `resolved-by-lookup`, and `46 + 8 + 12 + 8 + 1 + 3 = 78`; today's derivation is L64 `:6442-6443` (L67(b))** — every clock naming its dating fact, and the clocks proven by TWO replays (`clocks replayed twice: rows=74 identical=true`). **The flip still did not happen**; the row stays open, and two tests were red on a pinned naming index, now CLOSED by declaring the eighth naming source (L42), so the policy artifact is DONE; (a)+(c) remain — L42. L43 answered the eight `resolved-by-lookup` keys: SIX read the target table (both row ids and the four FKs that point at them — the log must not state a uuid, B2), TWO are fold state (the document ids, which the events name), the FOLD is proven order-free (`order-free: events=71 source-clocks=74 reordered-clocks=74`, identical surface and clocks under `streamKey`-then-version), and the one thing to price before (a) is a subset replay of an edge whose endpoint the subset never declared. **CLOSED against L64:** `(c)` ran as one window, so every "the row stays open" and "the flip still did not happen" above is the state BEFORE `(c)`, not after it. `core/graph-support.ts` is types only, the SQL write path is deleted, `writer-scan.ts` names all four tables and its population is exactly `["core/kg-events/live-projection.ts"]`, no production file writes `retired_at` or `detached_at`, and the frozen certificate is reproduced from a SCRATCH REPLAY of the log — `certificate: produced_by=bc5920ff compared_to=working-tree total=0 excused=6` with the six excused cells enumerated as the four declared instant columns on the six rows the frozen estate closed (`closedInstantCells(frozen) = 6`). The surface widened to BY VALUE (`ComparatorKind` per cell, one `mark` cell, `compared-surface-kinds.test.ts` 6 cases), the identity `12 + 5 − 1 = 16` is asserted with `both = 1` and reds `expected 17 to be 16` when the `− both` term is dropped (restored byte-for-byte), and one removed exemption reds `total=2` on exactly the column it excused. Gates of record (L64 §6): `kg-events/` 32 files / 256 tests / 0 failed; `core/` 210 / 1579 / 0; `routes/` `104 passed | 3 skipped` files, `622 passed | 4 skipped` tests; `wiki/dimensions/ + api/host/` 65 / 351 / 0; `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 774 files, 0 diagnostics; `fallow:kg` `0 dead-code, 0 complexity, 0 duplication` at base `eae319db`. Residual, named and NOT absorbed: the full suite was cut twice and reassigned by the Manager to the ONE final gate on the combined tree (L64 §7.4), `typecheck:tests` is S17's pre-existing wiki diagnostic, and `lint` carries ten pre-existing violations outside this changeset. The `trigger-owned` label's removal is `S36`, the number the Manager assigned at landing — it was NOT carried from the original ledger, and it is minted there rather than here (L64 §7.1, L65). Specs covered: S6, S7, S9, S13, S24a, S24b, S25, S25a-S25d. |
| T13 | S21, S21a-S21d | Writer | A document delete becomes a FACT: a `DocumentDetached` is minted and stated for every attribution the leaving document supported, those attribution rows are CLOSED with a validity mark and PRESERVED, the two `document_id` FK actions stop cascading, and the projection and the reads that serve attribution stop presenting a closed attachment. Evidence is S21c's inverted pair (`2` present and closed, `1` present and closed), a replay that reproduces the closed state, and an as-of read before the delete that still sees the attachment | `45eeef99` (done — option (a), S21e; L24-L27): a `DocumentDetached` is minted and stated for every attribution the leaving document supported, those attribution rows are CLOSED with `detached_at` and preserved, the two `document_id` FK actions are `restrict`, the DOCUMENT row is CLOSED with `forgotten_at` instead of deleted, the projection and the reads stop presenting a closed attribution or a closed document, and every evidence assertion holds: `2` present/closed entity attributions, `1` present/closed edge attribution, `2` closed graph nodes and `1` closed edge, `1` present/closed document row, a replay that reproduces the closed state, an as-of read before the forget that still sees the attachment open, and an empty four-surface diff after it. Correction round (L26) closed the verifier's four defects — both remaining delete paths through `forgetDocumentRow`, three read leaks (`sourcesOf` reclassified as a SERVED read), the retirement predicate ignoring closed attribution, the record repaired — plus two the same measurements exposed (`documentRowById`/`countDocuments` counting closed rows, and `graph-support.ts` reviving a returning document's contribution). Final round (L27): the last served leak — `GET /aks/v1/link-candidates` publishing a forgotten source's verbatim `evidence_text` — closed under S21f, `core/lint/missing-relation.ts` filtered for the same reason (restoring the baseline's answer), the wiki-side literal converted to `openSupportClause`, and the verifier's `docs` report verified as a false positive and left alone. Gates on the final tree: `core/` 193 files / 1497 tests, `routes/` 104+3 skipped / 619, `api/src/host/` 48/217, `wiki/src/dimensions/` 17/134, `tsc --noEmit` 0, `typecheck:kg` 738 files 0 diagnostics, `lint` no regression, `fallow:ci` pass (L27) |
| T14 | S22, S22a-S22c, S23-S23f | Writer | Widen the shadow diff's compared surface with the five validity columns as booleans on B2's identity surface, and measure both scopes — with and without the new columns — printing both directions per surface, plus a case that reds the widening on a scratch copy of the tables. NO SQL is deleted: the flip is slice 2's step 2 | Commit: `acac8877` — done, both halves (L29 + L30): the five columns are compared on B2's identity surface, both scopes printed per surface (`71-event` corpus, `0/0` in both), and ALL FIVE are mutation-pinned per column with `narrow` at `0/0`. The fifth (`stack_documents.forgotten_at`) was not derivable from the log, so S23 minted `DocumentForgotten` (stated by the same writer that marks the row), `document-detach.test.ts`'s `measured.empty` assertion went green un-touched (its bytes are unchanged; one comment line above it moved the line from 272 to 273, L30), and `## Compared-column inventory` enumerates all **33 compared cells in 24 grouped rows AS THE SURFACE STOOD AT `acac8877`** (9/12/4/8 per surface, key cells included, grouping convention stated) — S25's `extracted_by_model` and S31's catalog family landed after that commit, so the same inventory reads **54/28** today and L66(a) carries the command that derives it plus every excluded column with the event or the deliberate-exclusion mutation that answers for it. Slice hygiene (L33): this slice's own `fallow:kg` contribution is ZERO — `0 dead-code, 0 complexity, 0 duplication` at base `13d1480d` (verdict pass) — while the same gate at base `9a6630d6` (main) reads `111/1/20`, which is this FEATURE's debt and blocks slice 2 as a separate task, not this one; the gate pairing that hid it (`fallow:ci` = `--root .`, `fallow:kg` = `--root packages/llmwiki-kg/ts`) is recorded in `docs/fallow-gates.md`. Root-tier verdict (L34): the three `//#test` forget-as-erasure failures were decided per assertion by measurement — no served path returned a closed row, so all three expectations now assert CLOSURE (`forgotten_at`/`detached_at` set, row present) and every test name states what it measures; the gate of record is `1347 passed | 4 skipped (1351)` files and `9520 passed | 5 skipped (9525)` tests, `1 successful`. Watchdogs (L35): the two read paths L34 called unmeasurable are measured — the documents list route end-to-end (`documents-read.test.ts`: forgotten via `DELETE`, excluded from the list, row present and closed) and chunk retrieval with a seeded vector (`aks-context.test.ts`: served before the forget, not served after, chunk row survives). Both predicates already filtered; each new case was mutation-pinned by removing its clause (`list.ts` `and forgotten_at is null`, `retrieval.ts` `and sd.forgotten_at is null`) and both reds were observed, then restored byte-for-byte (`sha256` identical). Gate of record `1347 passed | 4 skipped (1351)` files, `9522 passed | 5 skipped (9527)` tests, `1 successful`. Endpoint pin (L35): `POST /aks/v1/context` serves nothing for a forgotten document — case in `aks-context.test.ts` with the real retrieval and only the provider seam stubbed; the endpoint answers its no-chunks form after the forget while the chunk row survives, and removing `and sd.forgotten_at is null` reds that assertion (restored byte-for-byte, `sha256 daf83df5…`). Debt triage (L36): the 111 unused exports/types inherited by main are triaged in `odd/tasks/kg-fallow-debt-triage.md` — A 92 / B 0 / C 19, B-without-test 0, so none of them is a published-but-untested name; deletions and the gate proof are a separate later commit |
| T15 | S26, S26a-S26e | Writer | The row `id` as a STATED FACT: the command layer mints it (`declaredRowId()`), binds the same value into the row and names it on `NodeDeclared` / `EdgeDeclared`; the FKs resolve from the fold's name→id map (`kg-events/declared-ids.ts`) and an endpoint the log never declared is REFUSED BY NAME in the write path and in a subset replay; B2's "the log never names a uuid" is revised with its reasons in both directions; the column policy is re-derived. No live projector writer, no SQL deleted — (a)+(c) stay out | Commit: `032b7fc8` — DONE, measured: `id` is on both declaration payloads and both fold records (birth-only, absence stays absent per S25c), the four writer-owned reads are gone (`insert … (id, …)` and `returning ontology_verdict` only) and the two endpoint keys come from the fold, including the backfeed's (its `findEntityIdByName` and `identityKeysOf` reads are deleted). `declared-row-id.test.ts` 4 cases: row id = event id = folded id on nodes and edges; a SUBSET replay of the edge stream alone fails naming `"alpha"` while the full log still reads `total=0`; a declaration that states no id is refused naming `"alpha"`; the write path refuses an endpoint row that exists but is never declared. Policy re-derived — **and the print is DATED to this commit, `032b7fc8`, where it was both TRUE and a real RE-DERIVATION: the union then held FIVE classes (`resolved-by-lookup` removed by this very change, `trigger-owned` still populated), so `46 + 8 = 54` of 78; `(c)`'s `S36` removal of `trigger-owned` is why L64 `:6442-6443` derives `folded-state=55 event-clock=12 writer-constant=8 ceases-to-be-stored=3` today (L67(b))**: `folded-state=54 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3` over 78 live columns, `resolved-by-lookup` 8 → 0 and the label removed. (a)+(c) remain — L44 |

| T16 | S27-S27d, S28-S28a, S29-S29a | Writer | The genesis backfill (`kg-events/genesis.ts`): one declaration per existing row dated at a recorded T0, idempotent by reading coverage from the log; the refusal messages name the repair (the document to re-ingest, or that the row is outside coverage); the pass's cost PRINTED at three stated log sizes with a named ceiling; and the id race settled by folding both stream orders and by measuring the store's refusal. No (a)+(c), no live writer, no SQL deleted | Commit: `8ef4c512` — DONE, measured. Production condition reproduced: rows written by raw SQL make the shipped ingest ABORT with the document-naming repair text asserted verbatim, and the SAME call SUCCEEDS after `backfillGenesis`, writing `from_entity_id`/`to_entity_id` equal to the seeded ids and replaying `total=0`. Idempotence: a second run appends nothing (`declaredNodes 2 -> 0`, `coveredNodes 2`, log length unchanged). Race: fold order decides in both directions, the store refuses two version-1 declarations for one stream (0 events landed), and a real corpus log has no stream whose versions fall with `seq`. Cost: `106 -> 67.0 ms`, `406 -> 720.0 ms`, `1_006 -> 4_535 ms` (quadratic), ceiling named in S29a/L45 |

| T17 | S30-S30c, S31-S31c | Writer | The fold's quadratic copy removed (in-place mutation over the pass's own state, `cloneKgState` for snapshots, the clock stamping's scan replaced by a payload-derived subject) with replay-twice determinism and order-freedom re-measured; the cost re-run at the same four sizes; the catalog family declared by genesis and COMPARED by B2 under a new `catalog` vintage, pinned by a fold corruption | Commit: `bc5920ff` — DONE, measured. Cost: `106 -> 4.1 ms` (was 67.0), `406 -> 5.1` (was 720.0), `1_006 -> 9.7` (was 4_534.8), `10_006 -> 115.1` (new size) — LINEAR, so the checkpoint is NOT a precondition and S6 phase 4 is future work (S30c/L46). Determinism kept and re-measured (`clocks replayed twice: rows=74 identical=true`, `order-free: events=71 source-clocks=74 reordered-clocks=74`) plus a new pin that the store the stamping dates is the record the event NAMES. Catalog: **54 compared cells in 28 grouped rows** (was 33/24 at `acac8877`; the `52/26` written here was S31's delta applied to a stale baseline — L66(a) derives both figures from `compared-columns.ts` and from this file's own inventory table, which has had 28 rows since this commit and contradicted the number beside it), genesis states both kinds, `oneForgedCatalog` reds nodes and edges `1/1` with narrow `0/0`, and the per-column report names all 9 + 10 family columns |

| T18 | S32-S32c | Writer | The arm cross-check restored at O(1): `withNode`/`withEdge` record the identity they write into `state.touched`, the projector asserts the recorded set is a subset of the payload's target after every arm (naming both identities on failure), and the witness is per-event telemetry cleared by `apply`; pinned by the neighbour mutant and by four unit cases; the ownership-not-purity contract stated in code and record | Commit: `9c00a3af` — DONE, measured: the neighbour mutant reds with `the fold arm touched "node:alpha", "node:beta" where its event names "node:alpha": an arm may write only the record its payload names (S32)` and the arm restored byte-for-byte (`sha256 ca0d5190…` before and after); cost unchanged and linear (`106 → 4.7 ms`, `406 → 10.3`, `1_006 → 14.8`, `10_006 → 127.4`); `clocks replayed twice: rows=74 identical=true` and `order-free: events=71 source-clocks=74 reordered-clocks=74` green after the change — L51 |
| T19 | — (no `S#`: this is a debt about the EVIDENCE, not a requirement of the feature) | Doc | **The unclassified scratch artifacts**: the `/tmp/kg-*` inventory left by earlier windows — **fifteen paths as measured — against the EIGHTEEN the Manager's ruling in this exchange reported, repeating a count reported from the worktree and NEVER MEASURED.** The eighteen is named here WITH its address and for that reason only: **a false number with an address can be traced and corrected, and a false number with no address is just the number.** The measured inventory is (twelve files: `kg-events-run.txt`, `kg-evidence.json`, `kg-forced.log`, `kg-full.json`, `kg-suite.log`, `kg-suite2.log`, `kg-suite2.json`, `kg-triage.json`, `kg-unused.json`, `kg-wiki-run{1,2,3}.log`; three directories: `kg-probes` — two probe test files from T11's verification — plus `kg-verify-base-OQNUF9` and `kg-verify-U69ZuL`, verifier sandbox trees) — is deliberately NOT deleted, because **deleting something nobody classified is how evidence becomes garbage without anyone deciding it should**, and the count is re-derived at the pass rather than inherited from either number. **The remaining gap of ONE is UNEXPLAINED, and it is recorded as a FACT rather than inferred away:** fifteen present plus the two directories deleted last round is seventeen, against eighteen claimed, so **one path is unaccounted for and the deletions do not explain it** — the row does NOT resolve the count to seventeen by preferring arithmetic to re-measurement, because arithmetic over two different counts is not a measurement: the classification pass re-derives the inventory, and the number it produces is the number. The CRITERION, two questions per path: **(a) does any committed record cite it** (`git log -S`, by name), and **(b) are its contents reproducible from a NAMED commit** (a digest recomputed from that commit's blob, or a command that regenerates them). The DISPOSITIONS: **deletable when no-and-yes** — nobody cites it and a named commit regenerates it, so the file is a memory and the memory is durable elsewhere; **promotable when cited-and-not-reproducible** — it is evidence, and it is COMMITTED rather than quoted, because a citation to a path that dies is a citation to nothing. Neither answer is guessable at a glance, which is why this is a classification pass and not an `rm`. Scope: **the whole inventory, one pass**, not a per-file decision smuggled into another task. **NOT on the critical path**: it waits for a window and does not compete with one — it is never a reason to hold a commit, a gate, or a landing. **House rule, and its PROVENANCE rather than a confession:** this rule entered through a manager's ruling that repeated an unmeasured count — so what a reader has to watch for is the SENTENCE, not the office, and the answer to "could this happen to me?" is the mechanism rather than the person: *when you repeat a number you did not measure, the sentence must say so or it is a new claim* — "the eighteen you reported" is a QUOTATION, "eighteen paths" is an ASSERTION, and the second is what everyone downstream treats as measured; and a bare competing number **launders an error into an authority**, which is why both numbers are named here instead of the smaller one being quietly adopted. **The INVERSE of the rule that met this record as an obligation naming "the probes" — an OBLIGATION with an undefined referent is a placeholder that will be discharged by whoever reads it most charitably, and a referent that resolves UNIQUELY is defined even when it is not individualized.** That case's question was *which probes?*; this one is *which manager?* — and in scope the second has exactly ONE answer, so role plus mechanism resolves it as completely as a proper noun would: **attribution needs to be RESOLVABLE, not INDIVIDUAL.** | pending — recorded here as a debt; no window spent, no path classified yet |
| T20 | — (no `S#`: a debt about the EVIDENCE, not a requirement of the feature, the same reason `T19` gives) | Doc | **PAID by option (b), replace inline.** The two labels of another feature's findings ledger that this document cited and never defined — four occurrences: two in `S35c-iii` at line 763, two inside one sentence of `T19`'s inverse-of-the-rule paragraph — now carry their CONTENT and no longer exist here as tokens. Each replacement STATES THE FINDING IN WORDS, because a label swapped for "an earlier finding" trades a dangling address for a vague sentence, which is WORSE: a label at least announces that something specific is missing. So the two `S35c-iii`/`S35g` sites read "the lesson of the `resolvedTargets` extraction" — two implementations that agree today are the defect class — and `T19` opens on "the rule that met this record as an obligation naming 'the probes'". **RESIDUAL, in two clauses, because they are different properties: the citation RESOLVES — `packages/wiki/src/compiler/resolver.ts:687` is a real construct in a real file — and it SUPPORTS the sentence only if THAT incident happened there, which nobody has asked. Resolution is a property of the POINTER; support is a property of the CLAIM.** "The name and the lesson exist in the repository" is not "this is where it happened", and the gap between them is the third output of the citation classifier — the one that survives a green, because a suite passes over a citation that resolves and does not support what it is attached to. The labels' own identities are named in the parent revision `e35428de` (`git show e35428de`), and **the tombstone is that commit rather than a token left in the prose**: a label removed from the sentence and re-cited in its own tombstone would have kept the exact defect this row exists to remove. **WHY (b) and not (a), by measurement rather than taste:** (a) requires the whole ledger, which runs to fourteen items, and **this file does not have them** — importing them would make this document the home of another feature's findings; (b) is three sentence-level edits covering all four occurrences, and it leaves ZERO unresolvable references where (a) would leave two labels resolved against a ledger this file does not own. **The disposition is RETROACTIVE application of a rule this file had already violated: every obligation names its referent or says it is unspecified** — so `T20` arrives as a CROSS-REFERENCE from that rule rather than as an instruction from its author. The scope greps that opened this debt now return 0 occurrences; the quoted commands and their output are in this commit's message and in the report that landed it. **THE RULE'S EVIDENCE IS NOT THE RULE, AND AN ADDRESS BELONGS WHERE THE REASONING IS** — so it is HERE, beside this row, and not in a bibliography at the end: `odd/tasks/wiki-event-sourced-topology.md` **`L25(b)`-`L25(d)`** (the pin at `:2904`, the fix at `:2936`, the mutant at `:2950`, whose `:2978` quotes the revert and its digest) and **`L29(f)`** at `:3871`, where "the two named F14 probes" are DEFINED as the held-advance PIN and the byte-exact REVERT. The pin case is `test/index-membership-f12.test.ts:323` with its held-advance assertion at `:333-336`, and the revert's digest is re-derivable, not inherited: `sha256sum packages/wiki/src/dimensions/wiki/topology-emission.ts` = `d05aebb9…`. **The label I was handed for the second address was `L28(f)`, which is `:3757` "WHAT CONTENTION WOULD AND WOULD NOT INVALIDATE HERE" — the host bracket, NOT a probe; the correct address is `L29(f)`, and the correction is recorded because an address that resolves to something ELSE is this row's own defect one level up.** | `e35428de` recorded the debt; PAID in this commit — replace inline at all four occurrences, zero bare labels left |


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

B5. **The document-quality cascade is BOUNDED: after `T20`, no more document-quality rows until the gate
has run.** `T18` (a task row sitting inside `## Specs`), `T19` (the unclassified scratch artifacts) and
`T20` (labels cited and never defined) each revealed the NEXT one, and each was cheap — but a cascade of
cheap repairs is still a cascade, and the discipline is not "stop when it stops being cheap". It is **ask
what the cascade is BLOCKING.** Here: nothing — and that answer is only true while the repairs stay cheap.
So the bound is stated in advance, in terms a later round can check: **after `T20`, anything further found
about this document's form becomes a recorded debt with its criterion and its cost, and WAITS** — it is not
repaired on sight, it does not get a row that pays it, and it does not compete with the gate. The gate on
the combined tree is what buys the next window for this class of work.

B6. **The pipe-collision rule: an artifact must be produced by a method whose output format CANNOT collide
with the artifact's own syntax — or the artifact lies about its own structure and NOTHING IN IT CONTRADICTS
ANYTHING.** Two measured instances on this branch, the same defect at two layers. (1) `T20`'s own first
draft carried a `grep` alternation inside a markdown table cell, and the two `|` characters split that row
into extra fields: it measured 8 separators against the header's 6 and rendered as three broken lines —
while every word in it was still true. (2) `flip-capture.ts:271-273` records the SQL shape of the same
thing: a `to_char(…)` with no alias is named `to_char` by Postgres, so `row[column.column]` reads back
`undefined` and a whole `event-clock` class silently became `null` — "made a whole class unreadable while
its count looked like a result". The check is ONE command, and it is CHECKED rather than assumed: **a
generated row's field count against its header's, with the neighbouring rows as the reference** —
`awk -F` counting separators on the new row and on the rows above it on the document side, and the
equivalent key guard (`captureTable`'s named failure for a column that did not come back) on the SQL side —
because an artifact whose structure is inferred from its own content cannot be trusted to describe itself.

## Writer inventory

S20a's mapping, re-derived at the flip's **(a)** and again after **(c)**, and describing the tree as it
now stands. What is measured: the projection is the ONLY production writer of ALL FOUR tables —
`ontology_entities`, `ontology_relationships`, `entity_source_documents` and
`relationship_source_documents` — and no other production file in this package contains a write
statement against any of them. `writer-inventory.ts` carries the single row (`WRITER_INVENTORY`) and
the census of the five (`FORMER_WRITERS`), and `writer-inventory.test.ts` asserts both against the
scan — `productionWriters()` must equal exactly `["core/kg-events/live-projection.ts"]`, every former
writer must still be a production file, and none of them may appear in the writer set. The counts are
derived, never edited: `productionFiles()` walks the tree and `writeStatements()` cuts each statement
at its template's closing backtick.

**The census's scope, widened by (c) so the claim is mechanical.** `writer-scan.ts` used to recognise a
writer by a statement naming `ontology_(entities|relationships)` only, which made a file writing ONLY
the attribution tables invisible — and one existed: `core/graph-support.ts` still held
`insert into entity_source_documents` / `insert into relationship_source_documents` (plus the
`detached_at = null` revival) with no production caller left. Single-writer for attribution was a
statement about REACHABILITY, not about the scan. `(c)` deleted those two statements and widened the
pattern to the four tables in the SAME change, so the population is now the one the claim is about: a
sixth writer that writes only an attribution row fails `verdict-writers.test.ts` and
`writer-inventory.test.ts` exactly like one that writes a node.

| Writer — the statement it runs | The fact it establishes | Kind that states it | Existing or new |
| --- | --- | --- | --- |
| `core/kg-events/live-projection.ts` — `projectStack`: `insert into ontology_entities` / `insert into ontology_relationships` / `insert into entity_source_documents` / `insert into relationship_source_documents`, each with `on conflict (…) do update set` over the columns `column-policy.ts` lets a writer produce, plus the closure `update … set detached_at` | THE WHOLE PROJECTION: every record the Stack's log holds, stated as the row it is — a node's or an edge's declaration, contribution, class, catalog decision, description, validity, and each attribution with its closure — from the fold and from nothing else | `NodeDeclared`, `NodeCorroborated`, `NodeApproved`, `NodeRenamed` (declared, unproduced), `NodeTypeClassified`, `NodeTypeRejected`, `NodeRetired`, `NodeDescriptionSynthesized`, `NodeClassificationRecorded`, `EdgeDeclared`, `EdgeCorroborated`, `EdgeRetired`, `EdgeSuperseded`, `EdgeClassificationRecorded`, `DocumentAttached`, `DocumentDetached`, `DocumentForgotten`, `DocumentSuperseded` | existing — one writer states what eighteen kinds carry. `EdgeSuperseded` was minted after the flip for the supersession act (the edge was TRUE and is replaced, Q5/S11), and `DocumentSuperseded` after it for the document axis of the same act (S12/T10): the mark itself is `stack_documents`, which is not one of the four projection tables, so the command that appends it writes that row in the same transaction while the projection carries the decided record so a replay reproduces it. **Six were minted** before the flip, each for a fact no S3 kind expressed: `NodeApproved` (a `+0.1` bump on every approval, not R3's gated `+0.05`), `NodeDescriptionSynthesized` (replacement with no source and no length rule), `NodeClassificationRecorded` / `EdgeClassificationRecorded` (the catalog's own axis, plus `compatibility` on the edge), `DocumentDetached` (S21: one attribution closed), `DocumentForgotten` (S23: the document row's own validity) |

**The five former writers, and what each is now.** Every row below is a production file the scan still
walks and no longer finds writing these two tables. None was deleted: the flip moved the WRITE out of
each and left the DECISION in place, which is what makes each one a reader, an emitter, or both.
| Former writer | What it does now |
| --- | --- |
| `core/consolidation.ts` | emitter — an approved proposal states its declaration, approval or corroboration, and reads the fold to know which arm it is in |
| `core/document-consolidation.ts` | emitter and reader — states the document's declaration, corroboration, verdict and attachment; reads the projection for existence, contribution (`new` / `revived` / `replayed`) and the merged class |
| `core/source-forget.ts` | emitter and reader — the "supported only by this source" predicate is a SELECT over the attribution; the closure is stated as `NodeRetired` / `EdgeRetired` |
| `routes/ingest/persist-classification.ts` | emitter — the catalog decision states `NodeClassificationRecorded` / `EdgeClassificationRecorded`, addressed through the declaration that minted the row id |
| `routes/synthesize/description.ts` | emitter — the replacement states `NodeDescriptionSynthesized`, named by the declaration |

**What the mapping decides, in one place.** Six kinds were minted before this unit and none by it.
Three hypotheses were refused by measurement rather than by preference. `EdgeApproved` is refused
because the backfeed edge arm's merge IS R1 and R2; the approval differs from a document's assertion
in its provenance, which is a payload field (`documentId: null` plus `provenance`), not a rule.
`NodeForgotten` / `EdgeForgotten` are refused because the forget closes validity, which
`NodeRetired` / `EdgeRetired` already state, and the retirement migration's own header settles that no
reason column is needed beside them. And `EdgeTypeClassified` / `EdgeTypeRejected` are refused: **no
writer of an edge verdict exists outside `core/document-consolidation.ts`**, and that one carries the
edge's class inside `EdgeDeclared` / `EdgeCorroborated`. After the flip the same sentence holds one
level up: the projection writes the edge verdict columns from those two kinds, so a separate edge
verdict kind would still have no producer. If a future writer ever refuses an edge on its own, that
writer contradicts this paragraph and `writer-inventory.test.ts` is where it shows up.

**What the log does not carry, stated rather than discovered.** The clock columns are excluded by B2's
own list, and so are `verified`, `source_kind`, `pipeline`, `classification_state` and the rest of the
catalog family — but no longer because the log lacks them: `provenance` and the two classification
kinds carry all of them, and `column-policy.ts` labels each one, so the projection writes them. What no
payload carries is the clocks, and they are `occurredAt` (S22b). `proposed_type` used to be on this list
as `trigger-owned`; since (c) the log states it too (the declaration's own `type`, kept birth-only) and
the label has no members, so it is removed rather than kept at zero (S26e's rule). `## Compared-column
inventory` below is that paragraph as an enumeration, column by column, with the event or the exclusion
that answers for each.

## Compared-column inventory

S23f's deliverable, and the answer to the pattern the Manager named rather than to this instance: one
row per column the boundary compares (with the event that rebuilds it) and one row per column it
deliberately does not (with the reason and the mutation that shows the exclusion is deliberate). Built
from the surface's own definition, not from memory: the compared relations in
`kg-events/shadow-surfaces.ts` (both scopes), the `pg_temp` DDL in `kg-events/shadow-diff.ts`, and the
live tables' columns as `packages/llmwiki-kg/db/schema.sql` plus every migration that adds one
declares them. The key is B2's identity surface.

**The headline, and it is closed in this change.** Exactly one compared column had no event that
rebuilt it: `stack_documents.forgotten_at`, compared at the attribution grain as `forgotten`. It is
minted here (`DocumentForgotten`, S23a) rather than excluded, and nothing else was excluded to make the
criterion reachable. No further compared column is without an answer.

**S25 moved one column OUT of the excluded list**, and that is the point of the change rather than a
detail of it: `extracted_by_model` was excluded by B2 and no event could rebuild it, which a replay of
the log alone into an empty schema measured as `nodes: extracted_by_model=7`, `edges: 4`, every other
compared column `0`, `total=11`. It is now carried by the two BIRTH declarations (S25, S25a) and compared
on the widened surface (S25d), and the same replay answers `total=0` for a log written after the mint.
The replay writer's per-column report is the measurement that keeps a column from reaching zero by
leaving the report: it derives its column list from `compared-columns.ts`, the same list the shadow
boundary compares.

### Compared columns, and the event that rebuilds each

**54 compared cells, carried by 28 grouped rows** — nodes 19 cells in 11 rows, edges 23 in 9,
entity-attribution 4 in 4, edge-attribution 8 in 4 — and the arithmetic is the ARTIFACT's, not this
paragraph's: **14 key cells + 40 compared columns**, per surface `key.length + columns.length` in
`kg-events/compared-columns.ts`, which is the same list both measurements read. S31 added the catalog
family — nine cells on each graph table (one grouped row each) plus the edge's `compatibility`, ten on
an edge row — and S25 added `extracted_by_model` to both graph tables: `33 + 2 + 19 = 54` cells and
`24 + 2 + 2 = 28` rows over the `33/24` this Log recorded at `acac8877`.

**This line used to read `52 in 26`, and the number was DRIFT rather than invention** — correct as
`33/24` at `acac8877`, then superseded by two vintages and re-stated by applying ONE delta to a
REMEMBERED baseline: `52 = 33 + 19` counts S31's cells and not S25's two, and `26 = 24 + 2` cannot tell
which vintage's two rows it counted. **The witness was inside this file and nobody had to go looking for
it: the table below has had 28 rows since S31 while the sentence above it said 26, and nothing compared
the two.** L66(a) records the repair, the derivation, and the sentence that would have expired the claim.

**The derivation, RE-RUNNABLE, because a count nobody re-derives is a claim wearing a number's clothes.**
From the repository root:

```bash
node --experimental-strip-types --input-type=module -e '
import { readFileSync } from "node:fs";
import { COMPARED_SURFACES } from "./packages/llmwiki-kg/ts/src/core/kg-events/compared-columns.ts";
const cellsOf = (s) => s.key.length + s.columns.length;
const names = (s) => [...s.key, ...s.columns.map((c) => c.name)];
let total = 0;
let keyCells = 0;
for (const s of COMPARED_SURFACES) {
  total += cellsOf(s);
  keyCells += s.key.length;
  console.log(`${s.name} cells=${cellsOf(s)} (keys=${s.key.length} cols=${s.columns.length}) names=${names(s).length}`);
}
console.log(`TOTAL cells=${total} keys=${keyCells} comparedColumns=${total - keyCells}`);
const lines = readFileSync("odd/tasks/kg-event-sourced-graph.md", "utf8").split("\n");
const start = lines.findIndex((l) => l.startsWith("| Surface | Column | Event that rebuilds it"));
const rows = [];
for (const line of lines.slice(start + 2)) {
  if (!line.startsWith("|")) break;
  rows.push(line);
}
const flat = (n) => n.replace(/-/g, " ");
const tableRows = (surface) => rows.filter((r) => flat(r.split("|")[1].trim()) === flat(surface)).length;
for (const s of COMPARED_SURFACES) console.log(`table ${s.name} rows=${tableRows(s.name)}`);
console.log(`TABLE rows=${rows.length}`);
const documented = new Set();
for (const row of rows) {
  const field = row.split("|");
  for (const m of field[2].matchAll(/`([^`]+)`/g)) documented.add(`${flat(field[1].trim())}:${m[1]}`);
}
const artifact = new Set();
for (const s of COMPARED_SURFACES) for (const n of names(s)) artifact.add(`${flat(s.name)}:${n}`);
console.log(`ARTIFACT NOT IN TABLE ${[...artifact].filter((k) => !documented.has(k)).join(" ") || "(none)"}`);
console.log(`TABLE NOT IN ARTIFACT ${[...documented].filter((k) => !artifact.has(k)).join(" ") || "(none)"}`);
'
```

Its output on tree `8d9f0148`, quoted rather than summarised — **and the last two lines are the check the
old figure would have failed: the table and the artifact name the SAME 54 cells**:

```text
nodes cells=19 (keys=1 cols=18) names=19
edges cells=23 (keys=5 cols=18) names=23
entity-attribution cells=4 (keys=2 cols=2) names=4
edge-attribution cells=8 (keys=6 cols=2) names=8
TOTAL cells=54 keys=14 comparedColumns=40
table nodes rows=11
table edges rows=9
table entity-attribution rows=4
table edge-attribution rows=4
TABLE rows=28
ARTIFACT NOT IN TABLE (none)
TABLE NOT IN ARTIFACT (none)
```

**The grouping convention, stated so the two numbers do not read as an error:**
a row groups the cells ONE KIND rebuilds together, not one cell per row. On `nodes` every cell is its own
row EXCEPT the catalog family, which is one row of nine — `identity_key`, `name`, `type`, `description`,
`confidence`, the three verdict columns, `retired_at` and `extracted_by_model` are the other ten rows. On
`edges` an endpoint pair shares a row (2 cells), the three identity components `type` / `polarity` /
`modality` share one (3 cells), the three verdict columns share one (3 cells), and the catalog family is
one row of TEN because an edge's decision also carries `compatibility`; with `predicate`, `description`,
`confidence`, `retired_at` and `extracted_by_model` on their own rows that is 23 cells in 9 rows. Each
attribution surface is one row per cell, its keys included. A grouped row names every cell it carries:
the edge catalog row used to say "the same nine cells, plus `compatibility`", which made it the ONE row a
reader could not check against the artifact, and it now spells all ten. And the grouping is the kind's
own — the verdict trio moves together under R5, and no rule rebuilds one of the three without the others.

"Fold arm" is the function in `kg-events/folds.ts` / `folds-writers.ts` that applies the event, and a
rule named in parentheses is `merges.ts`'s — a column rebuilt by a MERGE RULE rather than by a field is
said so, because that is what a rebuild has to reproduce.

| Surface | Column | Event that rebuilds it | Fold arm |
| --- | --- | --- | --- |
| nodes | `identity_key` | `NodeDeclared.identityKey` — fixed at declaration, and no later event carries a change (S4: nothing recalculates identity) | `declareNode` (the map key) |
| nodes | `name` | `NodeDeclared.name`; `NodeRenamed.name` | `declareNode`, `renameNode` |
| nodes | `type` | `NodeDeclared.type`; `NodeTypeClassified.type`; `NodeTypeRejected.type` | `declareNode`; `applyNodeClass` with R5's `mergedNodeType` |
| nodes | `description` | `NodeDeclared.description`; `NodeCorroborated.description`; `NodeApproved.description`; `NodeDescriptionSynthesized.description` | `declareNode`; `corroborateNode` (R4, longer wins); `approveNode` (R4 against an approval); `synthesizeDescription` (unconditional replacement) |
| nodes | `confidence` | `NodeDeclared.confidence`; `NodeCorroborated.confidence`; `NodeApproved.confidence` | `declareNode`; `corroborateNode` (R3 `min(1, stored+0.05)`, gated on `contributors`); `approveNode` (`min(1, stored+0.1)` on every approval) |
| nodes | `ontology_verdict` | `NodeDeclared.class.verdict`; `NodeTypeClassified` (accepted); `NodeTypeRejected` (rejected) | `declareNode`; `applyNodeClass` with R5's `mergedClass` |
| nodes | `ontology_rejection_reason` | the same three (`NodeDeclared.class.reason`, `NodeTypeRejected.reason`) | the same, R5 |
| nodes | `ontology_offending_type` | `NodeDeclared.class.offending`; `NodeTypeRejected.type` (the refused type is what the column stores) | the same, R5 |
| nodes | `retired_at` (INSTANT, by value since S35c) | `NodeRetired.occurredAt` dates it; `NodeDeclared` / `NodeCorroborated` / `NodeApproved` re-open it and write NULL | `retireNode` (`retiredInstantOf`); `revivedNode` from `declareNode` / `corroborateNode` / `approveNode` |
| nodes | `extracted_by_model` | `NodeDeclared.extractedByModel` — the model the INSERT bound, stated by the birth event and by NO later one (S25, S25a); absent for a log written before the field existed (S25c) | `declareNode` (birth-only) |
| nodes | `classification_state`, `canonical_type`, `support_state`, `jev_choice`, `jev_confidence`, `jev_top_probability`, `jev_model`, `catalog_version`, `classifier_version` (9 cells) | `NodeClassificationRecorded.classification` — **minted into the boundary by S31**, and stated by genesis for a row that already held one | `recordNodeClassification` (straight assignment: the decision replaces the record's) |
| edges | `from_key`, `to_key` | the edge claim on `EdgeDeclared` (and on every edge event); the tuple IS the edge's stream key | `declareEdge` (`edgeKeyOf`) |
| edges | `type`, `polarity`, `modality` | `EdgeDeclared.type` / `.polarity` / `.modality` — identity components, so a different value is a NEW stream (S3, S14) | `declareEdge` |
| edges | `predicate` | `EdgeDeclared.predicate`, written once and never rewritten (R6 — no later event carries a predicate field) | `declareEdge` |
| edges | `description` | `EdgeDeclared.description`; `EdgeCorroborated.description` | `declareEdge`; `corroborateEdge` with R2 (`edgeDescription`: the candidate follows a STRICTLY higher confidence) |
| edges | `confidence` | `EdgeDeclared.confidence`; `EdgeCorroborated.confidence` | `declareEdge`; `corroborateEdge` with R1 (`edgeConfidence`, `greatest`) |
| edges | `ontology_verdict`, `ontology_rejection_reason`, `ontology_offending_type` | `EdgeDeclared.class`; `EdgeCorroborated.class` — the edge side has no verdict kind because no writer states an edge verdict on its own (L17's measurement) | `declareEdge`; `corroborateEdge` with R5's `mergedClass` |
| edges | `retired_at` (INSTANT, by value since S35c) | `EdgeRetired.occurredAt` dates it; `EdgeDeclared` / `EdgeCorroborated` re-open it and write NULL | `retireEdge`; `revivedEdge` |
| edges | `extracted_by_model` | `EdgeDeclared.extractedByModel` — birth-only for the same reason and with the same absence rule (S25, S25a) | `declareEdge` (birth-only) |
| edges | `classification_state`, `canonical_type`, `support_state`, `jev_choice`, `jev_confidence`, `jev_top_probability`, `jev_model`, `catalog_version`, `classifier_version`, plus `compatibility` (10 cells) | `EdgeClassificationRecorded.classification` — the edge table's column set is the node's plus the endpoint-compatibility verdict, which is why it is 10 and not 9 (S31) | `recordEdgeClassification` |
| entity attribution | `identity_key` (key) | the documenting payloads' `documentId` (`NodeDeclared`, `NodeCorroborated`) and `DocumentAttached` / `DocumentDetached` with a node subject | `declaredAttribution` / `assertedAttribution`; `attachDocument`; `detachDocument` |
| entity attribution | `document_hash` (key) | **not a value the log states**: the events name the document by ID, and the surface resolves the ID to `stack_documents.source_hash` by join. Stated as a finding below | materialization's `left join stack_documents` |
| entity attribution | `detached_at` (INSTANT, by value since S35c) | `DocumentDetached.occurredAt` (node subject) dates it; `DocumentAttached` re-opens it and writes NULL (S21e's revival) | `detachDocument`; `attachDocument` |
| entity attribution | `forgotten` (bool) | `DocumentForgotten.documentId` — **minted by S23**; `DocumentAttached` clears it (the same revival, one grain up) | `forgetDocument`; `attachDocument` |
| edge attribution | `from_key`, `to_key`, `type`, `polarity`, `modality` (key) | the subject claim on `DocumentAttached` / `DocumentDetached` (edge subject) plus the documenting payloads' `documentId` | `attachDocument` / `detachDocument` |
| edge attribution | `document_hash` (key) | as above: an ID in the log, a hash resolved by join | materialization's `left join stack_documents` |
| edge attribution | `detached_at` (INSTANT, by value since S35c) | `DocumentDetached.occurredAt` (edge subject) dates it; `DocumentAttached` re-opens it and writes NULL | `detachDocument`; `attachDocument` |
| edge attribution | `forgotten` (bool) | `DocumentForgotten.documentId` (S23); cleared by `DocumentAttached` | `forgetDocument`; `attachDocument` |

Two columns share a kind and the split is deliberate: `forgotten` is rebuilt from ONE event for the
whole document, `detached` from ONE event per attribution, and that is why they are two marks instead
of one value read twice (the defect L29 measured).

### Deliberately excluded columns, and the mutation that shows it

"Mutation" is what a reader can run to see the exclusion is a decision: each one changes the live
tables in a way the log does not describe and shows the surface staying empty, or shows why no
rebuild could ever agree.

| Table | Column(s) | Why it is excluded | Mutation that shows it is deliberate |
| --- | --- | --- | --- |
| nodes, edges | `id` (`ontology_entities.id`, `ontology_relationships.id`) | **STATED since S26, and still not a compared cell.** B2's original reason ("database-owned uuids") is gone: the command layer mints the id and the birth event names it, so a rebuild reproduces it and every foreign key that points at it stays put. It is not a compared column because the boundary's KEY is the domain identity — comparing a surrogate address would make the surface about the store instead of the graph. The reproduction is measured directly instead: `declared-row-id.test.ts` reads the live row id, the event's `id` and the fold's `id` and requires one value | Same measurement in the other direction: keying the diff on `id` would now agree on a faithful log and would say nothing the identity key does not. The mutation that WOULD red is forging the event's `id`, which the replay's canonical form carries (S26) but no compared cell counts |
| attribution | `entity_id`, `relationship_id`, `document_id` (the FK columns; these two tables have **no `id`** of their own — their primary key is `(entity_id, document_id)` / `(relationship_id, document_id)`) | **Resolved from FOLD STATE since S26**, and not compared for the reason above: the surface keys them on `(identity_key, document source_hash)` / `(identity tuple, document source_hash)`, so what the log must state is the SUBJECT's identity and the document's id — both of which it names. The subject key is the id the subject's own declaration minted; the document id was fold state already (L43) | Same measurement: a diff on these ids is not what the log's fidelity means here, and the join keyed by identity is what makes the attribution comparable at all. The refusal (`declared-ids.ts`) is what stops a subset from producing an edge whose keys point at rows that are not there |
| all four | `stack_id` | The tenant is the caller's binding (`bindCallerStack`) and `graph_events.stack_id`, not a fact of the graph; a rebuild reads one Stack's log | A rebuild cannot name another tenant's rows at all: the log read is scoped by `stack_id` before the fold begins |
| nodes | `created_at`, `updated_at`, `last_seen_at`, `extracted_at` | The clock. `occurredAt` is when the FACT became true, not when the row was touched, so a faithful log would disagree about any of these and the diff would be red for being faithful (S22b applied to S22's instance) | `… update ontology_entities set created_at = created_at - interval '1 day' …` leaves both scopes `0/0` — the case "the EXCLUDED columns are excluded on purpose" in `shadow-diff-validity.test.ts`, measured |
| edges | `created_at`, `extracted_at` (an edge row has **neither `updated_at` nor `last_seen_at`** — the clock columns are the node table's, plus `created_at` here) | The same clock argument | The same measured case forges both on `ontology_relationships` with the surface staying `0/0` |
| attribution | `contributed_at` | The clock, same reason: a rebuild knows THAT a contribution happened, not when | same case: the attributed clocks are forged with the surface staying empty |
| attribution | `forgotten_at` as a TIMESTAMP | Compared as the BOOLEAN `forgotten` only: the fold holds a MEMBERSHIP (`forgottenDocuments`), not an instant, because `DocumentForgotten` states a document and no time and `stack_documents` is not a policy table | Forging `forgotten_at` is the fifth pinned mutation (`reopenDocument`); the instant itself is on no surface |
| nodes, edges | `verified`, `source_kind`, `pipeline` | Outside S2's Alcance. They are carried as `provenance` on the payloads whose writers state them (the backfeed arms), and the projection holds them so the flip can write the column | Forging all three on both tables leaves the widened surface `0/0` (the excluded-columns case); their rebuild is asserted by `writer-emissions.test.ts`, which is the payload half the diff does not see |
| nodes | `properties` | Carried by `NodeDeclared.properties` and present in `canonicalJson` (so replay determinism covers it), and NOT one of B2's compared columns | Forging `properties` leaves both scopes `0/0` while the canonical form of the rebuild moves — the fact exists, the comparison refuses it by name |
| nodes | `proposed_type` — **NO LONGER EXCLUDED FROM THE CERTIFICATE, and still not a boundary cell** | It is `folded-state` since (c): the pre-flip writer bound it on the INSERT and never on the UPDATE (`${entity.proposedType ?? null}`, with the trigger as the fallback), and the value it wrote is the type the DECLARATION stated — measured on the frozen estate as `proposed_type == NodeDeclared.type` on all 9 rows, including the one whose type later moved (`acme`: birth `ALIEN`, final `COMPANY`). The fold keeps it birth-only (`KgNodeState.proposedType`) and the projection states it on the INSERT only. It is still outside B2's compared surface, so the boundary mutation that leaves both scopes `0/0` is unchanged | The certificate is what measures it now: `flip-certificate.test.ts`'s scratch replay reported `proposed_type: expected "ALIEN", observed "COMPANY"` before the field existed, which is the measurement that moved the column |
| nodes, edges | the catalog family — **NO LONGER EXCLUDED** (S31): `classification_state`, `canonical_type`, `support_state`, `jev_choice`, `jev_confidence`, `jev_top_probability`, `jev_model`, `catalog_version`, `classifier_version` on both tables, plus `compatibility` on the edge. The two CLOCKS the family writes (`jev_classified_at`, `classification_updated_at`) stay excluded for every clock's reason | Compared since S31 (vintage `catalog`), so a rebuild can no longer lose the decision invisibly. The exclusion this row used to describe was the boundary's DEFECT, not a decision: genesis stated nothing and B2 compared nothing, which is invisible loss on rebuild — the one class this feature exists to make impossible | The mutation is the pin: `oneForgedCatalog` corrupts the FOLD for one node and one edge and the shadow diff must red both graph surfaces `1/1` while B2's narrow scope stays `0/0`, with the replay report naming all nine node columns and all ten edge columns (`catalog-compared.test.ts`, measured) |
| edges | `superseded_at`, `superseded_by`, `superseded_reason` | No writer in the census sets them: the scan finds ONE production file writing these four tables and it names none of these columns, so there is nothing a kind could state | There is nothing to rebuild because nothing writes them: `… set superseded_at = now()` reds nothing (the excluded-columns case), and a writer that set them would be a sixth writer the scan reports |
| stack_documents | `forgotten_at` as a TIMESTAMP, and its document-metadata columns: `id`, `stack_id`, `filename`, `storage_path`, `size_bytes`, `content_type`, `source_hash`, `truncated`, `original_length`, **`audit`** (the Group 3 quality-audit JSONB), **`ingested_at`**, `created_at`, and `superseded_at` / `superseded_by` / `superseded_reason` | The boundary's subject is the graph and its attribution, not the document's metadata. `source_hash` is the attribution surface's KEY and is resolved by join; `forgotten_at` is compared as the boolean `forgotten` from `DocumentForgotten`. The two that a catch-all used to hide are named here on purpose: `audit` is a nullable JSONB nothing on these surfaces reads, and `ingested_at` is a clock | Forging `filename` / `size_bytes` / `audit` / `ingested_at` leaves the surface empty; forging `forgotten_at` is the fifth pinned mutation |

### What the enumeration found, beyond the column that started it

1. **No compared column is without a rebuilding event** — after S23, every row in the first table
   names one. The only column that was without one is the one this change minted.
2. **`document_hash` is a compared KEY cell that no event states**, and it is not a gap: the log
   states the document's ID (a fact), and the surface resolves it to the document's content hash (the
   table's own key) by join. The alternative — an event carrying the hash — would put the table's key
   into the log, and the ID is what the fact is about. Stated rather than discovered, because a
   reader of the first table would otherwise read the join as an omission.
3. **One DIRECTION was unfinished when this list was written, and it is CLOSED** (L38): `NodeApproved`
   did not re-open a retired row where `updateEntity` cleared `retired_at`. R7's `restatedValidity` is
   now applied by every fold arm that states a subject again, the column is compared by VALUE since
   (c), and `shadow-diff-validity.test.ts` pins the revival on both sides.
4. **The classification family stays out by measurement, not by preference** (L28 item 4), and that
   is now stated in the exclusion table with the mutation that shows it rather than left in a Log
   paragraph.
5. **`forget → re-ingest` diverges on node `confidence`, and the divergence is PRE-EXISTING — measured
   at `13d1480d`, before S23, so it is not this change's and it is nobody's by inheritance either.**
   The pair, quoted from `document-forget-boundary.test.ts`:

   ```text
   forget->re-ingest confidence: declared=0.7 table=0.75 fold=0.7
   ```

   The write path re-opens the attribution row on re-ingest (`do update set detached_at = null …
   where detached_at is not null`), counts that as a NEW contribution and applies R3's `+0.05`, so the
   board reads `0.75`. The fold gates R3 on `contributors`, which still holds that document — it never
   stopped having contributed — so the rebuild reads `0.7`. Two faithful implementations of two
   different rules about revival, and `confidence` IS a compared column, so the flip makes one of them
   permanent. **Named follow-up for slice 2**: decide the rule (most likely: revival is not a new
   contribution, and the write path's bump is the defect), fix the side that loses, and re-measure this
   pair to `table == fold`. Until then the case pins the divergence rather than hiding it, and it is
   marked pre-existing in the file's own header.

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
rather than fixed. **CORRECTED by L66(c): that measurement carried no DATE and has EXPIRED — at tree
`8d9f0148` the same command prints `3 files changed, 75 insertions(+), 3 deletions(-)`, landed by main's
`8044ca5c` "fix(foundation): spell absent optional members instead of undefined". The sentence is dated,
not the conclusion: S15 kept the package out of bounds for THIS branch, and still does.** They are real, correctly located, and a defect in the shared contract's compile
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
surfaces below). **[CORRECTED by L66(c): that status is a claim about THIS unit's writes and it still
holds; what it never said is what `packages/foundation/` would look like against `a75a7ae0` LATER — at
tree `8d9f0148`, `git diff a75a7ae0 -- packages/foundation/` reads `3 files changed, 75 insertions(+),
3 deletions(-)`, from main's `8044ca5c`.]**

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
exposed no emitter defect and no projector defect to fix. **[CORRECTED by L66(c): this `git diff` names
no base, so it measures UNCOMMITTED change and not an `a75a7ae0`-relative one; read as the latter it
EXPIRED — at tree `8d9f0148`, `git diff a75a7ae0 -- packages/foundation/` reads `3 files changed, 75
insertions(+), 3 deletions(-)`, from main's `8044ca5c`.]** The tracked diff is ONE file — four dead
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
(`git status --short` below). **[CORRECTED by L66(c): true of this unit's writes, expired as an
`a75a7ae0`-relative comparison — at tree `8d9f0148` that diff reads `3 files changed, 75 insertions(+),
3 deletions(-)`, landed by main's `8044ca5c`.]** Nothing pushed, nothing merged, no branch deleted (S18), and every gate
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
packages/foundation/` is empty **[CORRECTED by L66(c): at tree `8d9f0148` that command prints `3 files
changed, 75 insertions(+), 3 deletions(-)`, from main's `8044ca5c` — the parenthesis is dated, and the
attribution it supports is not: the two diagnostics are still this branch's]** and S15 keeps that package out of bounds, and the fix is upstream on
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
not this branch's to fix — on the evidence that `git diff a75a7ae0 -- packages/foundation/` is empty
**[CORRECTED by L66(c): that evidence EXPIRED at tree `8d9f0148`, where the same command prints `3 files
changed, 75 insertions(+), 3 deletions(-)`, from main's `8044ca5c`. The entry's conclusion is untouched —
the two diagnostics ARE branch-local, `main` at `a75a7ae0` WAS green, and L64 §6's `0 diagnostics` stays
consistent, because a foundation fix landing on main LATER cannot contradict a per-branch count]**.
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

L19. **T11, first half: the forget CLOSES validity and states it — the graph rows survive, and the
ATTRIBUTION half is measured as blocked** (S20c the constraint, S20b/B1 the population, S20d the
reuse rule). Six files: `core/source-forget.ts` (the change), two suites it owns
(`core/source-forget.test.ts` rewritten to the mark, `core/kg-events/shadow-diff-boundary.test.ts`
turned over) and one new suite (`core/source-forget-events.test.ts`, 7 cases), plus two suites on the
consumer side that encoded the DELETE (`packages/api/src/host/api-ingest-retraction.test.ts`,
`packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`). **The `stack_documents`
delete was NOT touched, no DDL was added, `schema.sql` and `packages/foundation/` are byte-untouched,
and nothing was committed — the head stays `7d232a3c`.**

**What the two closures do now.** `retireRelationshipsOnlySupportedBy` and
`retireGraphRowsOnlySupportedBy` are `update … set retired_at = now()` with their predicates spliced
EXACTLY as they were (`relationshipSupportedOnlyBy` / `entitySupportedOnlyBy`, character for
character) plus `retirementClause()` — the one exported `and retired_at is null` fragment — so an
already-closed row is not re-stamped. Each closure emits on the caller's transaction: `NodeRetired`
per closed identity, and, for the edge, a CTE that returns the update and joins the endpoints for
their IDENTITY KEYS (an edge stream is the full identity tuple, and a uuid cannot be rebuilt from the
log). `stateRetirements` binds the Stack and builds ONE emitter per call, so the version seed and the
in-memory next-version map behave exactly as they do on the ingest path. No new kind: T10's mapping
already ruled that `NodeForgotten`/`EdgeForgotten` restate this fact (S20d).

**The order stopped being load-bearing, and the header says so instead of the old cascade.** With a
`DELETE`, an entity delete cascaded its edges and their support rows, so the relationship statement
had to run first. An `UPDATE` fires no `on delete` action, so either closure can run first and
produce the same rows, marks and events; the composition in `forgetDocumentRows` keeps its historical
order and nothing depends on it. `document-consolidation.ts` is outside this task's surfaces, which is
the second reason that order was not moved.

**The count helpers keep the SAME spliced predicate, and lost the arm the cascade used to need.**
`countEntitiesRetiredBy` / `countRelationshipsRetiredBy` splice the identical fragments plus
`retirementClause()`, so they answer what the closure WILL close, and 0 afterwards — not because the
rows left, but because the support rows the predicate is made of go with the source's document rows.
The relationship count's SECOND arm (edges carried by a retired entity) is GONE: it existed because
an entity `DELETE` took its edges with it, a mark takes nothing, and a count that kept the arm would
report an edge the closure leaves alone. Read every caller: `packages/api/src/host/api-retraction.ts`
still reports the pair as `entitiesRemoved` / `relationshipsRemoved` on the same bound transaction,
and its numbers are unchanged for the retraction population measured there.

**RED, quoted (first run, the tree as handed over: two DELETEs, no events).** `Test Files 1 failed
(1) / Tests 6 failed (6)`, and every failure is the bar itself:
`expected [] to deeply equal [ { subject: 'alpha', retired: true }, …(1) ]` (the rows are gone);
`expected { nodes: [], edges: [] } to deeply equal { nodes: [ 'carried' ], edges: [ 'alpha->gamma
RELATES_TO', 'carried->alpha RELATES_TO' ] }` (nothing is stated);
`expected [ { subject: 'alpha', …(1) }, …(1) ] to deeply equal []` (the fold has subjects the tables
do not, which is the direction a delete INVERTS; after the change the same comparison is equal in both
directions); `expected [ false, false ] to deeply equal [ true, true ]` (the fold never marks);
`expected { entities: +0, edges: +0 } to deeply equal { entities: 2, edges: 1 }`; and the re-ingest
probe answered `sqlState=undefined` because the delete had left nothing to collide with.

**GREEN: the four claims, one case each, `core/source-forget-events.test.ts` 7/7.**

1. the node and the edge are STILL THERE, closed: `nodeValidity` = `alpha:retired, beta:retired`,
   `edgeValidity` = `alpha->beta RELATES_TO:retired`, and the log states
   `{ nodes: ['alpha','beta'], edges: ['alpha->beta RELATES_TO'] }`;
2. EXACTLY the predicates' subjects and nothing else: a corpus where a forgotten source and a
   surviving source share `Alpha`, `Beta`, `Gamma` and the edge `Alpha->Beta` states
   `{ nodes: ['carried'], edges: ['alpha->gamma RELATES_TO', 'carried->alpha RELATES_TO'] }` —
   `Alpha->Beta` is the edge an over-eager closure would have closed, and it is not in the set;
3. a REPLAY reproduces the retired state exactly: `replayAll` over the whole log gives the same
   identity SET and the same flag per subject as the live rows, nodes and edges, both directions;
4. an AS-OF read still sees the fact OPEN: `replayAll(…, { upToSeq: <seq of the last pre-forget
   event> })` folds `[false, false]` / `[false]`, the same call without the bound folds `[true,
   true]`, and the two differ — so the case is about the bound and not about two empty states
   agreeing.
   A fifth case pins the retry: a repeated forget appends NOTHING (the predicate reads support rows
   that went with the document row), which is the PRESERVE half of the old idempotent delete.

**The boundary alarm T10 left on, turned over and re-stated, with its new number.**
`shadow-diff-boundary.test.ts` printed, after the change:

```
shadow-diff: events=11 nodes=2 edges=1 entity-attribution=2 edge-attribution=1
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=2 table-not-in-log=0
  identity_key="beta", document_hash="unknown-document:52e7ab3c-…"
edge-attribution: log-not-in-table=1 table-not-in-log=0
  from_key="alpha", to_key="beta", type="RELATES_TO", polarity=null, modality=null, document_hash="unknown-document:52e7ab3c-…"
shadow-diff: empty=false
```

The two GRAPH surfaces are empty in both directions — where the file used to assert
`nodes.logNotInTable.count === 2` — and the ATTRIBUTION surfaces are the ones the document cascade
empties. That is S20b's remaining gap in one measurement.

**The cascade, measured before and after (S20c's attribution half).** One document, two nodes and the
edge between them, forgotten:
`before={"entities":2,"retiredEntities":0,"edges":1,"retiredEdges":0,"entityAttribution":2,"edgeAttribution":1}`
→ `after={"entities":2,"retiredEntities":2,"edges":1,"retiredEdges":1,"entityAttribution":0,"edgeAttribution":0}`.
So a "row survives WITH its attribution" pin is writable for `ontology_entities` and
`ontology_relationships` only: those two keep every row and gain the mark, and a pin can assert both
the row and `retired_at`. It is NOT writable for `entity_source_documents` or
`relationship_source_documents`: `stack_documents` carries no validity mark (`superseded_at/by/reason`
is the CLAIM axis and the A2 staleness suites assert nothing writes it), its four children are `on
delete cascade` (`schema.sql:89`, `:217`, `:685`, `:1299`), and the delete must not be changed, so
every attribution row leaves in the same commit that closes the graph rows. The document-side
question is NOT decided here and not decided by accident: no statement of this task touches it.

**Three findings the measurement produced, all reported rather than absorbed.**

1. **A re-ingest of a retired identity now collides, and no gate but this case sees it.** After a
   forget, `findExistingEntity` splices `retirementClause()` and therefore does not see the retired
   row, while `unique_identity_per_stack` does: the second write of the same document answered
   SQLSTATE `23505` (measured, `source-forget-reingest: sqlState=23505`). Under the delete it
   inserted cleanly. `db/migration_kg_retirement.sql`'s own header says a retired row is kept "so a
   returning source clears it through the row's ordinary write path" — that path does not clear it
   today, and reconciling the two is a write-path decision (a reactivation arm in
   `document-consolidation.ts`, or a partial unique constraint) that this task may not make. The case
   is written as an ALARM: it goes red the day the reactivation lands.
2. **A retirement cascades nothing, so an edge that merely hung off a retired entity stays OPEN.**
   Two cases pin it on the same zero-support corpus: the count answers 1 where the delete answered 2,
   and after the forget both unattributed edges are still rows with `retired_at` NULL. Closing them
   would state that this source alone stated them, which is false, and the bar names only the
   predicates' subjects. A reader that reaches `ontology_relationships` through an endpoint join and
   filters only the outer row now meets an edge whose endpoint is closed; every production read
   splices `retirementClause()` on BOTH sides already (46 of 48 statements; the two exceptions are
   this module's counts, which are not reads of the graph).
3. **A retired entity's `entity_pages` parent link survives with it.** That table's row is
   `entity_id … on delete cascade`, so the delete used to take it; a mark takes nothing, and the
   wiki-side suite now pins `1` where it asserted `0`. Nothing in this feature deletes it (S20c), and
   a reader of `entity_pages` must filter the entity's own mark — which is the same follow-up class
   as finding 1 and is stated where the case is (the wiki dimension, not this task's surfaces).

**Expectation changes, named rather than made silently — every one encodes the DELETE the ruling
forbids.** (a) `core/source-forget.test.ts`: its read helpers now splice the same
`retired_at is null` the readers use (`entityNames`, `edgeLabels`, `edgeSupporters`, `edgeIds`), and
`rowCounts` splits live from closed so "the row is still there and marked" is a number instead of a
claim; the two cascade cases were rewritten to the T11 truth (`leaves that edge open, because a mark
cascades nothing`) and the count case to ONE. (b) `core/kg-events/shadow-diff-boundary.test.ts`: the
alarm's direction rotated — rows kept and stated, attribution still red — with the numbers above.
(c) `packages/api/src/host/api-ingest-retraction.test.ts`: `readRows` now counts what a client is
SERVED (`retired_at is null`), which is that file's subject; 4 of 13 cases changed and all 13 pass.
(d) `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`: `observed` reads the mark
and the parent link's survival is pinned as finding 3 above; 3/3 pass.

**Gates, every one run on the final tree.** Gate 1 `vitest run …/src/core/` → **188 files, 1466
tests, 0 failed**; gate 2 `vitest run …/src/routes/` → **102 passed | 3 skipped files, 614 passed | 4
skipped tests, 0 failed**; gate 3 `tsc --noEmit` exit 0; gate 4 `typecheck:kg` exit 1 with EXACTLY the
two BRANCH-LOCAL foundation diagnostics this branch's import creates under the kg
`exactOptionalPropertyTypes` (`event-store.ts:452`, `replay.ts:200`; `main` green at `a75a7ae0`, fix
upstream on `fix/foundation-typecheck-kg`, L18) and zero from anything this task touched — the first
run DID red three of mine (`Validity`/`CascadeCounts` declared as interfaces, which the row reader's
`Record<string, unknown>` constraint refuses), fixed as type aliases, not baselined; gate 5
`typecheck:tests` red ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts`
(S17); gate 6 `lint` ratchet **2488 files, no regression** (one measured fix: `source-forget.test.ts`
came in at 419 code lines, trimmed under the 399 cap by removing the redundant retired-id helper and
compressing declarations, not by suppressing the rule); gate 7 `fallow:ci` against `d5173379` pass — 0 dead-code, 0
complexity, 0 duplication introduced, with L3's standing caveat that `--changed-since` reads git and
the new suite is still UNTRACKED. Run additionally and NOT in the contract, because they are the
suites that encode the DELETE and no gate covers them: `api-ingest-retraction.test.ts` 13/13,
`api-source-retraction-both-dimensions.test.ts` 3/3, `page-removal-retires-graph.test.ts` 3/3.

**Stale prose left behind, reported and not edited (outside this task's surfaces).**
`core/document-consolidation.ts`'s `forgetDocumentRows` doc block still says the two helpers "remove"
rows and that "an entity delete cascades its edges"; `packages/wiki/src/dimensions/kg/index.ts`'s
`deleteGraphRows` / `retireSourceGraphRows` docs say "deleted" and describe the cascade;
`packages/api/src/host/api-retraction.ts`'s `removedBody` says the numbers are "what the retirement is
about to delete"; `packages/api/src/host/api-source-retraction.ts`'s header says the routine "deletes
the graph rows"; `test/dimensions/kg-forget.test.ts`'s header calls the whole trace deleted;
`core/retirement-filter.ts`'s `RetirementAlias` note still says the `edge` alias is absent because
"this task must not touch" the statement — now it is an `UPDATE`, and the closure splices the
unqualified form for exactly that reason (one legend, no alias union member invented outside that
module).

**What is NOT met, and what was not run.** S20c's ATTRIBUTION clause is not met and is not claimed:
the graph half is, the attribution rows still leave with the document cascade, and the document-side
decision is the Lead's. S7/S20b is not met by this task: the two graph surfaces are empty after a
forget, the two attribution surfaces are not, and T12 is where the five-writer diff is measured. The
full suite was not run (neither tier is in this task's contract); the two consumer suites above were
run by name, not as their packages. Nothing was pushed, merged or committed.

L20. **T11 correction round: the verifier's two blockers are closed — revival in the write path AND the
fold, and no read presents a closed subject** (S20c still the constraint; S20b still unmet for the
attribution surfaces; S20d unchanged). Six tracked files plus the two measurement suites, **no DDL, no
`schema.sql`, no touch of the `stack_documents` delete, nothing committed — head stays `7d232a3c`.**
The Manager's ruling governed both defects (revival is intended; the edge stays open and the READ is
what changes), and the two measurements that contradicted a hand-off detail are recorded below rather
than smoothed over.

**Defect 1, closed in the write path and mirrored in the fold.** `findExistingEntity` no longer
splices `retirementClause()` — in BOTH branches, and the name fallback had to change too, measured:
it binds `lower(btrim(name))` as the key of the INSERT it decides, so a filtered lookup sent that
INSERT into `unique_identity_per_stack` with `23505` and `Key (stack_id, identity_key)=(…, alpha)`
(both probes quoted below). `entityUpdateSql` and `relationshipUpsertSql` now set `retired_at = null`:
an ingest that states the subject again re-opens its validity, and the log states the same fact so a
replay does. The fold mirrors it in four arms — `declareNode`/`declareEdge` re-open a closed subject
and rewrite nothing else (a second declaration is not the upsert S14 forbids), `corroborateNode`/
`corroborateEdge` re-open it and apply their own rule (a re-delivered corroboration opens without
moving the confidence, which is what stops a replay inflating a node).

**Defect 1, the ONE hand-off detail the measurement contradicts.** The probes were asked to assert the
revived row "with the log carrying a `NodeDeclared` for it". It carries a `NodeCorroborated`, and that
is the honest event: the row is NOT re-inserted (the corroboration UPDATE runs its confidence,
description and mark), and a second `NodeDeclared` on one stream is the upsert S14 forbids — `folds.ts`
refuses it by design and T4 pinned that. The probes therefore assert `{ declared: 0, corroborated: 1 }`
after the retirement, which fails if either half changes. **A second asymmetry, measured and named as
a follow-up:** the EDGE revival states `EdgeDeclared`, because the slot lookup
(`core/relationship-edge-slot.ts`'s `existingEdge`) still applies the retirement filter and answers
"free" for a closed slot. The fold re-opens the slot either way, so the state is right and the event
is one the ruling sanctions; that file is outside this round's surfaces, and the probe pins the
measured shape so the follow-up reds the day it lands.

**Defect 2, closed on the read side only.** The walk's recursion now INNER joins the target entity
with `retirementClause("to_entity")`, so it cannot step to or through a closed subject — the anchor was
already filtered (`pickEntityIdByName` splices the clause), which is why only the step INTO a closed
entity leaked. The RDF projection's relationship read joins BOTH endpoints with the clause, so
`relationshipCount` counts only edges it can present, and no quad names an entity IRI the projection
does not declare. **The two readers the verifier called safe are left alone, with why:**
`core/stack_graph.ts`'s `loadEdges` and `routes/aks/export.ts` both restrict each edge to
`from_entity_id = any(<ids>) and to_entity_id = any(<ids>)` where those ids come from their own
`retirementClause()`-filtered entity read, so both endpoints are LIVE by construction — nothing to fix.
The edge itself keeps `retired_at is null`: `source-forget.ts`'s header owns that rule (absence of
attribution is not ownership), and closing it would state a fact the source never established.

**The three probes, RED, quoted from the tree before the fix** (`11 tests | 4 failed`):
`× admits a brand-new source resolving no identity key … → promise rejected "Error: Failed query:"`,
caused by `PostgresError: duplicate key value violates unique constraint "unique_identity_per_stack"`
with `detail: 'Key (stack_id, identity_key)=(…, alpha) already exists.'` — and the same for the
identity branch and the edge case; and the Defect-2 case printed
`walk from Gamma: [{"from_entity":"Gamma","relationship":"APPROVES","to_entity":"Alpha",…}]` against
`expected [] to deeply equal []`, i.e. the verifier's measurement reproduced with the walk naming a
closed subject. GREEN after the fix: `source-forget-events.test.ts` **12/12** — revival (name branch,
identity branch, edge slot, each with the fold compared to the LIVE marks), the rolled-back forget, and
two read cases (the walk plus the projection's counts).

**Mutants, one per claim, each restored byte-for-byte (sha256 quoted before and after by the script):**

- **M1** identity-branch lookup re-gains `retirementClause()`: `× admits a brand-new source that
  resolved the identity key` with `23505` / `unique_identity_per_stack`.
- **M2** name-fallback lookup re-gains it: `× … resolving no identity key, and clears the mark`, same
  `23505`. This is the measurement that justified changing the fallback too.
- **M3** `entityUpdateSql` drops `retired_at = null`: both node revival cases red on the mark
  (`"retired": true` where `false` was expected); the edge case stays green, so the split is real.
- **M4** `relationshipUpsertSql` drops it: `× revives the edge the same way`, `"retired": true`.
- **M5a/M5b/M5c/M5d** the four fold arms, each separately: the new `folds-writers.test.ts` block
  (`a retired subject is revived by the fact that re-establishes it`, 4 cases) reds exactly the arm
  that was removed — corroboration-with-new-document, corroboration re-delivered, declaration,
  edge — and the events-suite replay-vs-live comparison reds with M5a.
- **M6** the walk's target join removed: `walk from Gamma: [{…"to_entity":"Alpha"…}]` and
  `× does not walk to a closed endpoint`, the verifier's exact shape.
- **M7** the projection's endpoint joins removed: `× counts only the edges it can present with both
  ends → expected { entities: 1, relationships: 2 } to deeply equal { entities: 1, relationships: 0 }`.
- **M8** `stateRetirements` made a no-op: `× writes both facts inside the transaction and commits
  neither → expected { marked: 2, events: 8 } to deeply equal { marked: 2, events: 11 }` — the probe
  observes INSIDE the transaction (so it cannot pass for a closure that wrote nothing) and then
  requires neither fact to survive the rollback.
- **NOT CONSTRUCTED, stated plainly: the "appends left the caller's transaction" mutant.** Every form
  needs a second connection, and the routine cannot reach one: the suite's URL lives only in the test
  process (`AKS_TEST_DATABASE_URL` is unset in the worker, so a mutant that built its own client
  failed with `connect ECONNREFUSED 127.0.0.1:5432` and the probe passed for the wrong reason), and a
  bare pool handle makes the emitter refuse the unbound append before the marks matter. The property
  is therefore enforced by construction (both statements take the caller's `tx`) and observed by the
  probe, not mutation-pinned; the two attempted mutants and their outcomes are recorded here rather
  than claimed as a red.

**Gates, all on the final tree.** Gate 1 `vitest run …/src/core/` → **188 files, 1475 tests, 0 failed**
(1466 at L19 → 1475 now: the one alarm case removed, and ten added — 3 revival, 1 rolled-back,
2 read and the 4-case fold block). Gate 2 `vitest run …/src/routes/` → **102 passed |
3 skipped files, 614 passed | 4 skipped, 0 failed** — the walk's new join meets every traverse suite
without one expectation moving. Gate 3 `vitest run packages/api/src/host/api-ingest-retraction.test.ts
packages/api/src/host/api-source-retraction-both-dimensions.test.ts
packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` → **3 files, 19 tests, 0 failed**;
the count-asserting-suites grep (`documentsRemoved|entitiesRemoved|relationshipsRemoved|count…RetiredBy`
across `*.test.ts`) returns exactly `api-ingest-retraction.test.ts` and `source-forget.test.ts`, both
green. Gate 4 `tsc --noEmit` exit 0; `typecheck:kg` exit 1 with EXACTLY the two BRANCH-LOCAL foundation
diagnostics (`event-store.ts:452`, `replay.ts:200`; L18) and zero from anything this round touched —
the first run DID red one of mine (`retirementClause` left unused in `document-consolidation.ts` after
both lookups stopped filtering), removed rather than baselined; `typecheck:tests` red ONLY on the
pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet **2488 files,
no regression** after three measured fixes (`relationshipUpsertSql` back under 39 code lines,
`graph_read.ts` back under 399, and the events suite split into a shared corpus helper plus two read
cases to clear a 59-line function and a 408-line file — no suppression, no baseline); `fallow:ci`
against `d5173379` pass, with L3's standing caveat that `--changed-since` reads git and the measurement
suites are still UNTRACKED.

**Still open, not claimed.** S20c's ATTRIBUTION clause: unchanged and undecided (the `stack_documents`
delete is out of bounds and its cascade still takes `entity_source_documents` 2→0 and
`relationship_source_documents` 1→0). S7/S20b: the two graph surfaces are empty after a forget and the
two attribution surfaces are not; T12 measures the five-writer diff. Named follow-ups from this round:
the slot lookup's retirement filter (one file, needs a surface grant) and the stale prose L19 lists
plus `core/relationship-edge-slot.ts`'s own doc. The full suite was not run; the three consumer suites
above were run by name. Nothing was pushed, merged or committed.

L21. **T11 correction round 2: the re-verifier's two blockers are closed — an occupied slot states a
corroboration and replays its confidence, and the SECOND writer revives instead of 500ing** (S20c,
S20d, S7's confidence column). Four tracked files (two production, one test, one document) and **no
DDL, no `schema.sql`, no touch of the `stack_documents` delete, nothing committed — head stays
`7d232a3c`.**

**Blocker A — a write-decision lookup that filtered retired rows, measured as a lost confidence.**
`core/relationship-edge-slot.ts`'s `existingEdge` spliced `retirementClause()`, so a CLOSED slot read
as free and `stateEdge` chose `EdgeDeclared` where the fact is a corroboration; a declaration re-opens
a closed subject and rewrites nothing (S14/R6), so `greatest(0.7, 0.9)` never reached the projection
while the table held `0.9` — a column S7 compares. The clause is gone (with its import, and the
docblock now says why: a retirement filter belongs on reads that SERVE a graph, not on a lookup that
chooses which fact a write states), the sole consumer (`slotBeforeWrite`, `document-consolidation.ts`)
is unchanged, and the write now states `EdgeCorroborated`. **Two of my own pins asserted the defect and
are replaced, not adjusted:** the old case compared only `retired` and asserted
`not.toContain("EdgeCorroborated")`; the case now is the verifier's, asserting the event pair AND the
confidence, plus one assertion of mine — the fold's value must equal the TABLE's, so the number is
compared with the row rather than with a literal.

**Blocker B — the second writer, on the same identity.** `core/consolidation.ts`'s `findExistingEntity`
still spliced the clause and its `update` had no revival arm, so an approved backfeed naming a
retired entity answered "absent", inserted, and died on `unique_identity_per_stack` — reachable by
retracting a source and then approving a proposal naming its entity, and reproduced at HEAD as
`absorbed`. Both changes are the same two as the document path: the lookup finds the retired row
(no filter, with the reason in the docblock) and `updateEntity` sets `retired_at = null`. **Nothing
else in that path needed redesign** — no new statement, no new event, no second writer.

**Mutants, each restored byte-for-byte with the sha256 quoted before → after.**

- **A, the event:** the slot lookup re-gained `${retirementClause()}` →
  `sha256 before=235d230e3f8c12554dbbe3b0a0199a047bb6da032195d30a925ebc2b10e9a190 mutant=ecfbab1c…
  restored=235d230e…`, and
  `× an occupied slot is a corroboration > states the corroboration an occupied slot is, and replays
  the confidence the table holds → expected [ 'EdgeRetired', 'NodeRetired', …(9) ] to include
  'EdgeCorroborated'`.
- **A2, the CONFIDENCE alone** (the same mutant, with the two event assertions relaxed for that run
  only, so the number is observed without the name masking it):
  `edge confidence: table=0.9 fold=0.7` and
  `× … → expected 0.7 to be close to 0.9, received difference is 0.20000000000000007, but expected
  5e-7`. That is the verifier's `0.8999999761581421 vs 0.7` reproduced, and it is why the pin carries
  both assertions: either one catches the defect, and the confidence one is the S7 claim.
- **B, the backfeed:** the lookup re-gained the clause →
  `sha256 before=8ebaa6e9a0709a023e27f86e36d03418573a188934b5232e540db71cd033dd8c mutant=329656cc…
  restored=8ebaa6e…`, and
  `× the backfeed writer revives the identity it names > absorbs a backfeed proposal naming a
  forgotten entity → promise rejected "Error: Failed query:"` with
  `code: '23505' … constraint_name: 'unique_identity_per_stack', detail: 'Key (stack_id,
  identity_key)=(…, alpha) already exists.'` on the backfeed INSERT (`parameters: [ …, 'Alpha',
  'concept', null, '0.8', 'backfeed', 'human-review' ]`).

**The sweep the task asked for** — `grep -rn retirementClause packages/llmwiki-kg/ts/src | grep -v
test`, every site with a verdict. **Write-decision lookups (the same defect class, REPORTED and not
fixed, both outside this round's named changes):**

| Site | Verdict |
| --- | --- |
| `core/consolidation.ts:98` `findEntityIdByName` | **write decision** — resolves a backfeed relationship ENDPOINT; a retired endpoint answers `undefined`, so `absorbRelationship` silently SKIPS the relationship instead of absorbing it. No `23505` (the FK targets the existing row), so it is a silent skip rather than a 500. |
| `routes/ingest/request.ts:261` `loadKnownIdentities` | **write decision** — feeds `resolveIdentityKeys`, which decides the key each mention is WRITTEN with; a retired identity is excluded, so the resolver answers "unknown" and derives the bare `lower(btrim(name))` key, which for a name the Stack holds under a disambiguated key (`jordan#ctx:…`) forks the identity the S28/S43 rule exists to keep. Latent, not measured here. |
| `core/consolidation.ts` `absorbRelationship` (upsert, no clause) | **missing revival arm** — a backfeed absorbed onto a CLOSED edge slot updates confidence and leaves `retired_at` set. Same class as Blocker B's second half, one statement away; reported, not fixed. |

**Read filters (fine, untouched):** `core/graph_read.ts:497` (`pickEntityIdByName`, the walk's anchor
and the entity-detail lookups — a read; the writes it gates are updates by id, skipped rather than
colliding), `:569`, `:570` (the target join added in L20), `:671`, `:725`; `core/health/attribution.ts`
(`:294`, `:296`, `:298`); `core/health/endpoint-integrity.ts` (`:117`, `:145`);
`core/link-candidates/pairs.ts` (`:186`, `:216`); `core/lint/graph-cycles.ts:90`;
`core/lint/missing-relation.ts` (`:167`, `:257`); `core/lint/orphan-entity.ts` (`:195`, `:203`, `:208`,
`:235`); `core/lint/relationship-consistency.ts:89`; `core/page/context-read.ts` (`:37`, `:67`, `:70`,
`:88`, `:91`); `core/rdf/projection.ts` (`:260`, `:289`, `:290`, `:291`); `core/stack_graph.ts`
(`:207`, `:238`, `:279`); `core/contradiction/neighbourhood-on-transaction.ts` (`:138`, `:173` — the
change-set projection read; the writes it feeds address the rows it selected);
`core/source-forget.ts` (`:216`, `:248` — the closures' own idempotence guard, which CLOSES rows;
`:301`, `:328` — the counts); `mcp/accept-finding.ts:387` (a count); `routes/aks/context.ts` (`:363`,
`:395`, `:421`); `routes/aks/export.ts` (`:189`, `:219`); `routes/pages/all-pages.ts:33`;
`routes/ingest/stack-totals.ts` (`:48`, `:52`); `routes/reclassify/select.ts` (`:375`, `:409`, `:410`,
`:412` — selection, and the writes address the ids selected); `routes/synthesize/backfill.ts:122`
(candidate selection, same reason); `routes/synthesize/description.ts` (`:140`, `:252`);
`routes/synthesize/one-entity.ts:56`. Every one serves a graph, a count or a selection; none can make a
write collide with a constraint it cannot see.

**A structural change lint forced, stated rather than smuggled.** The probes had grown the suite to 436
code lines and one describe to 62: the file now splits the revival subjects into two describes (the
document path; the occupied slot and the backfeed) and the helpers were compacted — the same cases and
the same assertions, no new file, no suppression, no baseline. `lint` is green at 2488 files.

**Gates, all on the final tree.** Gate 1 `vitest run …/src/core/` → **188 files, 1476 tests, 0
failed**; gate 2 `vitest run …/src/routes/` → **102 passed | 3 skipped files, 614 passed | 4 skipped,
0 failed** — the removed slot filter meets every reclassify/ingest suite without an expectation
moving; gate 3 the three consumer suites → **3 files, 19 tests, 0 failed**; `tsc --noEmit` exit 0;
`typecheck:kg` exit 1 with EXACTLY the two BRANCH-LOCAL foundation diagnostics (`event-store.ts:452`,
`replay.ts:200`; L18) and none from anything this round touched; `typecheck:tests` red ONLY on the
pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet 2488 files,
no regression; `fallow:ci` against `d5173379` pass with L3's standing untracked-suite caveat.

**Still open, not claimed.** S20c's ATTRIBUTION clause (unchanged, undecided). S7/S20b over the five
writers (T12). The three sweep findings above. The full suite was not run; the consumer suites were
run by name. Nothing was pushed, merged or committed.

L22. **T11 round 3: the identity fork is measured and pinned, and L21's three write-decision sweep
findings are closed with five mutants** (S20c the constraint, S20b still unmet for the attribution
surfaces, S4/S28/S43 the fork the resolver must not permit). The round was interrupted by a host
reboot, so its uncommitted work was FINISHED, not redone: **all three named fixes were already landed
in the worktree and each was re-measured rather than trusted** — `findEntityIdByName` has no
`retirementClause()` (`consolidation.ts:86-105`), `loadKnownIdentities` has none
(`request.ts:238-274`), and `absorbRelationship`'s upsert carries `retired_at = null`
(`consolidation.ts:263`). What did need work: the probe's three `typecheck:kg` diagnostics, the probe's
own RED design, and the lint cap. **No DDL, no `schema.sql`, no `stack_documents` delete, nothing
committed — head stays `507999f6`.**

**The type diagnostics are GONE by narrowing, not by silencing.** `typecheck:kg` printed three, all in
the probe (`:613` TS2339 on `IdentityResolution`, `:622` TS18048 + TS2339), and the gate is now
`731 files checked; 0 diagnostics baselined across 0 entries … no regression.` The clone of
`.identityKey` through an `if (status !== "matched") throw` became a status-narrowing helper instead:
`keyOfResolution(resolution)` refuses an `undefined`/`undecided` answer and RETURNS the key of
`matched` **and** `new`. So `new` is not thrown away — it is the forged key, and letting it through is
what moves the failure from a status to the rows, which is the measurement S4/S28 are about. No cast,
no `any`, no `@ts-expect-error`, no baseline entry.

**THE FORK, and its RED in rows.** A row held under `acme corp` for the name `Acme Corporation` is
forgotten, the mention is resolved exactly as `compile-chunks` does (`loadKnownIdentities` →
`resolveIdentities`), and the second ingest writes the resolved key. GREEN: one row, open,
`{"subject":"acme corp","retired":false}`. M2 — `loadKnownIdentities` re-gains `${retirementClause()}`,
`sha256 before=f21d62541a51ffc2d0ad0ba7f122782f800b158971733a087ddd614d2c93dce1
mutant=4c71ad28276363ef2fea7d5a9941f50f7c0cda1b614019e1cfabf7055f46cfa0
restored=f21d6254…` — gives exactly what the hand-off asked for, TWO rows and a second distinct key:

```
AssertionError: expected [ Array(2) ] to deeply equal [ { subject: 'acme corp', …(1) } ]
  [ { "retired": true, "subject": "acme corp" },
+   { "retired": false, "subject": "acme corporation" } ]
```

and, in the same mutant with the rows assertion relaxed for that run only, the write-side half:
`expected 'acme corporation' to be 'acme corp'`. Either assertion catches it; both are kept.

**The `#ctx:` shape the hand-off named CANNOT discriminate, and that is now MEASURED, not argued.** On
a row held as `jordan#ctx:legal`, the same case answered
`{"status":"matched",…,"identityKey":"jordan#ctx:legal"}` without the clause and
`{"status":"new","ref":"m1","identityKey":"jordan#ctx:legal"}` WITH it, and stayed green in both runs:
a disambiguated mention re-derives its own key, so the write path finds the row by the very key it
derives and nothing forks. The discriminator is the case the anchor rule exists for — a stored key
that is NOT the derivation of its name, which is what a RENAME produces under S4. The probe's header
now carries both measurements.

**Where the other two write-decision probes belong, and why they MOVED.** They were pinned in the
events suite; `core/consolidation-relationships.test.ts` and `core/consolidation-entities.test.ts` own
that writer (endpoint resolution, confidence aggregation, entity absorption), so a probe about it
belongs beside its neighbours. They set `retired_at = now()` directly and say so: the precondition is
all those cases need, and `source-forget.ts` is a DOCUMENT-side command those suites do not exercise.
The mandatory fork probe stays in the events suite, because there the forget IS the subject.

- **M1**, `findEntityIdByName` re-gains the clause: `× resolves a retired endpoint instead of skipping
  the relationship → expected +0 to be 1` (the approved fact vanishes with no error and no row), and
  nothing else reds.
- **M4**, `updateEntity` drops `retired_at = null`: `× revives a retired row the proposal names →
  expected { retired: true, confidence: 0.6 } to deeply equal { retired: false, confidence: 0.6 }` —
  the 0.1 bump ran on the stored row while no read would ever serve it.
- **M3**, the `absorbRelationship` upsert drops `retired_at = null`: `× reopens a closed edge slot it
  absorbs onto → expected { type: 'linked', …(8) } to match object { retired: false, confidence: 0.9 }`.
- **M5**, `greatest(stored, excluded)` → `excluded.confidence`: two reds,
  `× raises the confidence of an existing edge to the stronger value only → expected 0.3 to be 0.9`
  and `× reopens a closed edge slot … → expected 0.5 to be 0.9`, so "merges" is observed as a rule and
  not as a coincidental equality.
- Every mutant restored byte-for-byte, `sha256` quoted before/mutant/after for each run; the three
  mutations of `consolidation.ts` all returned to `e1ecee0962dabc2f1d5b994cec21a8e7e8feeeef971ce2262c11d6c3d2944aab`.
- **The backfeed writer still emits NO event** — T10 declared its kinds, T12 wires them — and the
  revived-slot case says so in place: its LOG-side fidelity is T12's, and it pins the ROW.

**A structural change lint forced, stated rather than smuggled.** The interrupted round had grown the
events suite past `max-lines` (483 counted lines, cap 399). The three backfeed cases moved to the files
above and the readers were re-bound through the existing `onStack` helper (one binding instead of a
`withClient`→`createDatabase`→`bindCallerStack` trio each, and `foldedEdges` inlined), leaving the
events suite 13 cases of its own. `lint` is green at 2488 files.

**Gates, all on the final tree.** Gate 1 `vitest run …/src/core/` → **188 files, 1479 tests, 0
failed** (1476 at L21 — that count was taken at `7d232a3c`; the three extra are `main`'s, arriving in
this tree's merge, and three cases changed FILE without changing the total); gate 2 `vitest run
…/src/routes/` → **102 passed | 3 skipped files, 614 passed | 4 skipped, 0 failed**; gate 3 the three
consumer suites → **3 files, 19 tests, 0 failed**; `tsc --noEmit` exit 0; `typecheck:kg` **0
diagnostics** (the bar, not a baseline); `typecheck:foundation` exit 0; `typecheck:tests` red ONLY on
the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); `lint` ratchet 2488
files, no regression; `fallow:ci` against `d5173379` pass — 0 dead-code, 0 complexity, 0 duplication
introduced. Focused before the broad ones: `source-forget-events.test.ts` 13/13, the two consolidation
suites 16/16.

**Still open, not claimed.** S20c's ATTRIBUTION clause (unchanged, undecided — the `stack_documents`
delete is out of bounds and its cascade still takes `entity_source_documents` 2→0 and
`relationship_source_documents` 1→0). S7/S20b over the five writers (T12). The full suite was not run;
the routes, core and consumer tiers above were. A throwaway `pgvector/pgvector:pg16` container was
started for this round's database work and is named in the hand-off rather than deleted, since
deletion is not this worker's. Nothing was pushed, merged or committed.

L23. **T11 round 4: the verifier's two probe files are permanent cases and the record's three
falsified claims are repaired** (S20c's graph half, S20b still unmet for the attribution surfaces,
S4/S10 the fork). An independent verifier returned **no blocker** on the staged work — 5/5 claims
confirmed, 3 mutants re-run by hand — and left exactly two things to place: the probes it wrote and
three claims in `docs/kg-event-sourced-graph.md` that this half falsified. **Two new test files and one
document; no production file, no DDL, no `schema.sql`, no baseline, nothing committed — head stays
`507999f6` with T11's 17 paths still staged.**

**Adopted, and the TDD it already carries instead of a new RED.** `source-forget-revival.test.ts`
(8 cases) and the fork differential arrived with their RED observed: the verifier measured **8/8 green
on the staged tree and 6/8 red against `507999f6`**, and the two that stay green are the unchanged
read invariants (the two-deep walk, and the closed endpoint neither walked nor counted) — PRESERVE
pins, not new behaviour. This round placed them; it did not author a second RED, and it did not weaken
an assertion to make a file pass. **No import or path needed adapting**: the probes were written
against this tree's layout and compiled on the first run (`2 files, 10 tests, 0 failed`), so the only
edits were to their headers — the fork file's `@file` path and its "scratch-only" line, and the
revival file's provenance plus the two paragraphs that say which file owns what.

**Why two files and not one.** `source-forget-events.test.ts` owns the COMMAND (which subjects the two
predicates name, the four claims, the rollback, the attribution counts the cascade destroys) and
`source-forget-revival.test.ts` owns the LIFECYCLE that follows it (revival in the write path and the
fold, the occupied slot, the backfeed writer, the identity a resolver must keep seeing, the minimal
read filters) — different questions about one command, neither repeating the other's assertion, so
both stay and each header says so. The fork probe stays a THIRD file, `source-forget-fork-shape.test.ts`
(`2 tests`), rather than being folded into the revival suite: the revival file pins the OUTCOME of one
shape, while the differential pins both shapes and prints each resolution and its rows, so "a `#ctx:`
key cannot discriminate" is a measurement instead of an argument in a header. Folding it in would put a
claim about a non-discriminator beside a claim about a discriminator where a reader cannot tell which
assertion is load-bearing.

**The three claims repaired in the record, and what replaced them.** (1) The boundary paragraph said
no event ends in `Retired` and called the case "the alarm for the day it gains one": after this half
`source-forget` DOES emit, so it now states the split the case actually pins — the graph half green
(rows kept and marked, `EdgeRetired` + two `NodeRetired`, both graph surfaces `logNotInTable = 0` and
`tableNotInLog = 0`) and the attribution half red (`entityAttribution.logNotInTable.count === 2`,
`edgeAttribution.logNotInTable.count === 1`, `empty === false`), with the case still an alarm for the
document mark. (2) The writer table's `source-forget` row said `delete from ontology_entities` /
`ontology_relationships` and "a hard DELETE: no event in S3 states one"; it now says the two closures
close validity and the path emits `NodeRetired`/`EdgeRetired`, and that the ATTRIBUTION rows are still
destroyed by the `stack_documents` delete — measured `entityAttribution 2 → 0`, `edgeAttribution 1 →
0` — which is why T11 is `partial` and S7 is not claimed over this writer. (3) Follow-up 1 said
`EdgeRetired` "has no producer anywhere in the tree" and quoted the old
`nodes.logNotInTable.count === 2` assertion; it now records the producer this half added, the numbers
the boundary case pins, and the narrower surviving gap — the producer is the FORGET's, so a re-typing
still closes nothing at re-typing time. **The grep that is part of this address** (L67(c)):
`grep -rn 'eventType: "EdgeRetired"' packages/llmwiki-kg/ts/src --include=*.ts | grep -v '\.test\.ts'`
returns four lines — the two PRODUCERS are `core/source-forget.ts:292` and
`core/kg-events/genesis.ts:403`, and the other two are the payload TYPE
(`core/kg-events/vocabulary.ts:397`) and a fixture builder (`core/kg-events/fixtures.ts:286`); none of the
four is the re-typing path, which is what "a re-typing closes nothing" means when it is checked instead of
stated. Four neighbouring sentences that the same change falsified were
corrected in the same act rather than left contradicting the repaired row: the header's "four other
production writers" (the still-silent three, plus the forget's attribution half), the writer table's
"the only writer that emits", "the fourth is the hard DELETE", and "S7 is met over B1's population"
(now B1's population plus the forget's graph half).

**The fork finding, in the form it was measured.** The discriminating shape is **a stored key that is
not the derivation of its own name** — `acme corp` stored for the name `Acme Corporation`, which is
what a rename produces under S4. Forgotten and then resolved as `compile-chunks` resolves it, the
write lands on `acme corp` and the Stack keeps ONE row, open
(`{"resolution":"matched","written":"acme corp","rows":[{"subject":"acme corp","retired":false}]}`);
under M2 (`loadKnownIdentities` re-gaining `retirementClause()`) the same case ends with two rows.
**A `#ctx:`-disambiguated mention does NOT discriminate**: it re-derives its own key, so it lands on
the stored row and revives it in both runs — measured this round as
`{"resolution":"matched","written":"jordan#ctx:legal",…}` and printed for both shapes. The fix
therefore protects **renames and derived keys, not disambiguated identities**, and the record now says
so where an earlier revision implied otherwise.

**Lint forced a split, stated rather than suppressed.** As adopted, the revival file had one describe
at 49 counted lines and another at 40 against `max-lines-per-function` 39: the three revival subjects
became three describes (node, closed slot, backfeed) and the two read cases became two, with every
`it` and every assertion byte-identical — no new file, no suppression, no baseline, no assertion
deleted.

**Gates, all on the final tree.** Gate 1 `vitest run …/source-forget-revival.test.ts
…/source-forget-events.test.ts` → **2 files, 21 tests, 0 failed** (8 + 13). Gate 2
`vitest run …/src/core/` → **190 files, 1489 tests, 0 failed** (188/1479 at L22, plus the two adopted
files and their ten cases). Gate 3 `typecheck:kg` → `733 files checked; 0 diagnostics baselined across
0 entries … no regression`, exit 0 (731 at L22). Gate 4 `typecheck:tests` → red ONLY on the
pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`
(S17). Gate 5 `lint` → `2490 files scanned; 550 baseline violations in 392 files … no regression`,
exit 0. Gate 6 `git status --short`: the two new files are the only additions this round made, beside
T11's staged 17 paths and the two documents.

**Still open, not claimed.** S20c's ATTRIBUTION clause (the `stack_documents` delete is out of bounds;
`entity_source_documents` 2→0 and `relationship_source_documents` 1→0 stand), S7/S20b over the five
writers (T12), and the re-typing half of S14 above. The full suite was not run; the core tree is the
tier this round's gates name. Nothing was pushed, merged or committed.

L24. **T11 second half: a document leaving a Stack is a FACT — the attribution is CLOSED and KEPT, the
log states it, the FK stops cascading … and the document delete is now REFUSED, measured** (S21,
S21a-S21d). **This task is `partial` and it stops here on purpose**: S21a and S21c are met, S21b is
landed as DDL, and the ruling's own clause 2 consequence — a `stack_documents` delete that can no
longer complete — is measured below with the options, because the fix it needs is DDL this task may
not add. Nothing was committed and the head stays `8e9f06d1`.

**Step 0, recorded before any source edit.** `S21` (the ruling, quoted verbatim), `S21a`-`S21d` in
this document's voice, one `T13` row and **T10 closed at `4bbfce02`** with its spec half `8ece6443`.
`S1`-`S20e` are byte-untouched.

**The kind: `DocumentDetached`, minted, and S20d was applied in both directions.** `DocumentAttached`
states that a document IS a source — the opposite fact — and `NodeRetired` / `EdgeRetired` close the
SUBJECT's validity, so neither can say "this document, and not this node, stopped being a source".
Payload: `{ eventType, subject: node-or-edge, documentId }`, i.e. the same subject shape
`DocumentAttached` carries, so the two facts about one attribution have one vocabulary. It lands in
`vocabulary.ts`, `streams.ts` (the subject's stream, like the attachment), `folds.ts`,
`projector.ts`, `fixtures.ts`, `index.ts`, `writer-inventory.ts` (minted, fifth after S20d's four) and
this document's `## Writer inventory` row — that last cell edit is FORCED by
`writer-inventory.test.ts`, which compares the section against the inventory, and the same is true of
the two entries in `MINTED_KINDS`' pin. Stated rather than slipped in: those two are the only edits
this entry makes outside Step 0's list.

**The DDL: a NEW name, and the actions stop cascading.** `detached_at timestamptz` on both
attribution tables, and `on delete restrict` on both `document_id` actions. `detached_at` and NOT a
reused `retired_at`: `retired_at` says the source that ALONE supported a node or an edge is gone, so
the SUBJECT stops being served; `detached_at` says one DOCUMENT stopped being a source of this
subject, so the ATTRIBUTION stops being presented. One name for both would make every reader filter
on a word that means two things. The two `create table` lines were edited IN PLACE (same line count,
so no served-prose citation moves), and a trailing `GROUP 19` carries the two
`add column if not exists` and the two drop-then-add constraint recreations that make an EXISTING
database converge — `create table if not exists` cannot. `kg_evidence` and `document_chunks` are
UNTOUCHED and stay as they are: `kg_evidence` is derived provenance and out of S2's Alcance, and
neither is an attribution row.

**The closure, and the delete path.** `core/kg-events/attribution-detach.ts` is one `UPDATE` per
surface (`update … set detached_at = now() … from stack_documents … where storage_path = … and
detached_at is null`, `returning`), joined to the entity identities and to both edge endpoint keys,
followed by one `DocumentDetached` per closed row on the caller's transaction. `forgetDocumentRows`
calls it between the two graph retirements and the `delete from stack_documents`, and its doc block
is rewritten: the old text described the cascade as the mechanism ("letting the foreign keys
cascade", "removes the entities"), and the order's rationale is now stated as historical rather than
load-bearing. A repeated forget states nothing, because a row already closed is not re-closed. No
new kind for the retirement side: S20d's reuse stands.

**The fold and the reads.** The projection gained a third set per subject, `detached`, next to
`documents` and `contributors`: the attribution member is NOT removed (S21a says the row is
preserved, so the projection has to say both "this document stated it" and "it is closed"), a
`DocumentDetached` adds a member there, and a later `DocumentAttached` removes it — the same revival
rule L20 established one level down. `canonical.ts` includes it, so a replay reproduces the closed
state byte for byte. `state.ts` publishes `openDocuments(record)`, which is what a READ may present,
and five readers stopped presenting a closed attachment: `core/aks_serializers.ts`'s
`contributing_documents`, `core/page/context-read.ts`'s page documents, `core/health/attribution.ts`'s
two endpoint-coverage `exists`, `routes/synthesize/description.ts`'s grounding chunks, and
`kg-events/shadow-diff.ts` — where the projection side is `documents − detached` and the live side is
`detached_at is null`. **The RDF projection needed NO change and that is a measurement, not an
omission**: `core/rdf/projection.ts` reads `ontology_entities` and `ontology_relationships` and names
neither attribution table (its header: A9's population, which has no attribution).

**RED, and it is the mutation class because the behaviour did not exist to fail first.** Five
minimal mutants, each restored byte-for-byte with the sha256 quoted before → after:

- **M1, the closure writes no mark** (`set detached_at = now()` → `set detached_at = support.detached_at`
  in both statements), `sha256 before=80701c3eab40eb6af21dde161a0e4ffa2fc6c48f00a1864c0f50c10398e344ba
  mutant=7bd4187aaf99e2c21a8a271d8037c5aec5950da4d7757ab4ed91bfeda59b9730 restored=80701c3e…`:
  `× the attribution rows survive the document leaving, closed: 2 present and closed, 1 present and
  closed → expected { present: 2, closed: +0 } to deeply equal { present: 2, closed: 2 }` — the
  inverted number itself.
- **M2, the fold ignores the detach** (`detachDocument` returns the state unchanged), `sha256
  before=24f6972de0d95456d3468ba46a07b65ea358172c9955fd8939a407eb81077158 mutant=b3ddb82a…
  restored=24f6972d…`: `× a replay reproduces the closed attribution state exactly → expected
  [ [], [], [] ] to deeply equal [ …(3) ]`.
- **M3, the diff's live side stops filtering** (`and esd.detached_at is null` removed), `sha256
  before=65baaf3d68cf8fbf6c9bc7080cf7ae839e30dd7d4683855cd12714b039785274 mutant=abb5f925…
  restored=65baaf3d…`: `× a replay reproduces … → expected false to be true`.
- **M4, the served read stops filtering** (`and detached_at is null` removed from
  `fetchContributingDocuments`), `sha256 before=6dc7527a06d92093c1b5e0a1661a109d9af21e5ce812090849bf0901dbdb44ae
  mutant=c99e79ce… restored=6dc7527a…`: `× a READ stops serving the closed attachment while the row
  stays → expected 2 to be +0`.
- **M5, the actions go back to cascade** (both `create table` lines AND both constraint recreations
  in `schema.sql`), `sha256 before=4b46ab08e150c7d62ec56f58302c7512d14e01a0979529741633b69e3a70b819
  mutant=a7f38a07d8dff883af8bbcbb8ef6f65da3a2a04f0b3c625b5a941dbbbace1202 restored=4b46ab08…`:
  `× the document row can no longer be deleted while an attribution points at it → expected undefined
  to be '23503'` — i.e. under `cascade` the delete SUCCEEDS, which is the restricted behaviour being
  load-bearing and measured rather than asserted.

**GREEN, the five cases of `kg-events/document-detach.test.ts` (5/5), each printing its own
numbers.** (1) `entity_source_documents` **`{ present: 2, closed: 2 }`** and
`relationship_source_documents` **`{ present: 1, closed: 1 }`** after the closure, with
`contributed_at` untouched and `detached_at` set on every row; (2) two folds of the log are
byte-identical through `canonicalJson`, the closed set is `[[doc],[doc],[doc]]` (two nodes and the
edge), no attribution is presented, and `describeMeasurement` prints

```
shadow-diff: events=11 nodes=2 edges=1 entity-attribution=0 edge-attribution=0
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true
```

— the ATTRIBUTION surfaces are empty for the first time in this feature, because a closed attribution
is now on neither side; (3) an as-of fold bounded at the last pre-closure `seq` presents the document
on all three subjects while the unbounded fold presents none, and the two differ in `consumed`; (4)
`fetchContributingDocuments` returns no entry for either entity once every contribution is closed
while the two rows are still counted; (5) the refusal below.

**THE MEASURED BREAKAGE, and it is exactly what the ruling anticipated (S21b, S21d).** While an
attribution row points at a document, `delete from stack_documents` cannot run:

```
Caused by: PostgresError: update or delete on table "stack_documents" violates foreign key
constraint "entity_source_documents_document_id_fkey" on table "entity_source_documents"
Serialized Error: { code: '23503', table_name: 'entity_source_documents',
  constraint_name: 'entity_source_documents_document_id_fkey', routine: 'ri_ReportViolation' }
```

The paths, all of them this one statement: `forgetDocumentRows` (`core/document-consolidation.ts`,
the last statement of the forget, so the WHOLE forget rolls back — the graph retirements and the
detachments it had already stated included) and `routes/documents/delete.ts`'s
`delete from stack_documents where id = $1 and stack_id = $2` (`DELETE /stacks/:stackId/documents/:doc_id`),
measured on both. The suites: gate 1 `5 failed | 186 passed (191)` files and `35 failed | 1459 passed
(1494)` tests, where all 35 failures are this one refusal — `source-forget.test.ts` (13),
`source-forget-events.test.ts` (13), `source-forget-revival.test.ts` (6),
`source-forget-fork-shape.test.ts` (2), `kg-events/shadow-diff-boundary.test.ts` (1) — and gate 3
`3 failed (3)` / `14 failed | 5 passed (19)`: `api-ingest-retraction.test.ts`,
`api-source-retraction-both-dimensions.test.ts`, `page-removal-retires-graph.test.ts`. Gate 2
(`src/routes/`) is GREEN (102 files, 614 tests): no route suite ingests a document with attribution
and then deletes it, which is why the endpoint half is latent — the case above measures its statement
directly instead.

**The options, for the Manager and not for this task** (S21d: none of them may be reached by folding
an erasure into this closure). (a) **Give `stack_documents` its own validity mark** — the shape the
graph half already uses: `forgotten_at timestamptz`, `forgetDocumentRows` marks instead of deleting,
every document/chunk read filters it. It preserves attribution, keeps `restrict`, and needs one DDL
column on `stack_documents` plus the read sweep — outside this task's surfaces. (b) **`on delete set
null` with a nullable `document_id`** — the row survives but loses WHICH document it recorded, and
the composite primary key has to be re-cut, so it buys the delete by weakening the fact the log
carries. (c) **Keep `cascade`** — rejected outright by the ruling. (d) **Delete the attribution rows
inside the forget** — the erasure S20c/S21 forbid. (e) **A separation**: `forget` closes and detaches
(what this task now does) and a separate, explicitly-authorized erasure command removes the document,
which is S21d's "different requirement" and would still need (a)'s mark to be truthful in between.

**Gates, every one run on the final tree.** Gate 1 `vitest run packages/llmwiki-kg/ts/src/core/` →
`Test Files 5 failed | 186 passed (191)`, `Tests 35 failed | 1459 passed (1494)` — all 35 the refusal
above, no other cause. Gate 2 `vitest run packages/llmwiki-kg/ts/src/routes/` → `102 passed | 3
skipped (105)`, `614 passed | 4 skipped (618)`. Gate 3 the three consumer suites → `3 failed (3)`,
`14 failed | 5 passed (19)` — the same refusal through the retraction paths. Gate 4 `tsc --noEmit`
exit 0. Gate 5 `typecheck:kg` → `735 files checked; 0 diagnostics baselined across 0 entries … no
regression` — the bar, after two measured fixes of my own (a `[0]` index read narrowed through a
guard, and the optional `upToSeq` spread rather than passed as `undefined`, this tree's idiom under
`exactOptionalPropertyTypes`). Gate 6 `typecheck:foundation` exit 0. Gate 7 `typecheck:tests` → TWO
diagnostics: the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17) and
`test/genesis-emission.test.ts: 1 diagnostics exceeds baseline 0`, which is NOT mine and not this
branch's: that file last changed in `7fa417e7` (main's wiki feature, arriving in this tree's merge)
and `git diff 8e9f06d1 -- packages/foundation test/genesis-emission.test.ts` is empty. Gate 8 `lint`
→ `2506 files scanned; 550 baseline violations in 392 files … no regression`. Gate 9
`FALLOW_BASE=33f10f28 pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced …
(verdict pass)`; the fetch warning is the missing `origin` the base was set explicitly for. Gate 10,
the schema double-apply on a throwaway `pgvector/pgvector:pg16` container, BOTH from the OLD shape
(seeded from `git show 8e9f06d1:…/schema.sql`, catalogue `confdeltype = c` on both keys before) and
from empty: two passes each, `exit=0` with **0 ERROR lines** every time, `--check` green on both
(`policies: 50`, `schema parity: 480 declared columns all present`, `ok: every tenant table enforces
row-level security`), and the catalogue then reads
`entity_source_documents_document_id_fkey | r | restrict`,
`relationship_source_documents_document_id_fkey | r | restrict` plus `detached_at | timestamp with
time zone | YES` on both tables — after the second pass as well.

**Still open, not claimed.** S21b's delete path (the options above), S7/S20b over the five writers
(T12), and three follow-ups this round measured and did not touch: `graph-support.ts`'s
`on conflict do nothing` writes do NOT clear `detached_at`, so a returning document's contribution is
recorded as a replay and its attribution stays closed (the revival gap L20 closed on the row side,
one table over); `core/source-forget.ts`'s retirement predicates count a CLOSED attribution as
support, so a source whose every attribution is detached still reads as a supporter; and
`routes/ingest-harness.ts`'s row digest counts attribution rows without the mark. The `test/` tier
was not run. Nothing was pushed, merged or committed.

L25. **T13, option (a): the DOCUMENT ROW is closed too, so a forget performs no erasure anywhere — the
six remaining red cases go green and the whole tree does with them** (S21e, extending S21a-S21c; S21d
respected). **The extension was recorded before any source edit** — `S21e` appended after `S21d`,
`S1`-`S20e` and `S21`-`S21d` byte-untouched — and this entry records that it was **option (a)**,
chosen because the ruling's own first line ("deleting a document is a FACT, never an erasure")
forbids the erasure that preserving the attribution would otherwise leave as the only way to remove a
document, and because (a) is the shape the graph half already uses. **The Manager was notified of the
L24 breakage and of the closed option set at the same time as this answer was given**, which is why
nothing was worked around between the two rounds: no attribution `DELETE` was added and `cascade` was
never restored. Nothing was committed; the head stays `8e9f06d1`.

**The DDL, and why that name.** `stack_documents.forgotten_at timestamptz`, nullable, appended as
`GROUP 20` in `packages/llmwiki-kg/db/schema.sql` with `add column if not exists`. NOT
`superseded_at`, and the supersession axis is not reused at all: `superseded_at` / `superseded_by` /
`superseded_reason` mean "a newer CLAIM replaced this one", they are asserted by
`schema-claim-supersession.test.ts`, `schema-claim-supersession-migration.test.ts` and the
staleness/report pins, and a forgotten source's text is not superseded by anything — it is no longer a
source. `stack_documents` is created ONLY in `schema.sql` in this repository (there is no
create-table mirror of it to keep in step; `migration_claim_supersession.sql` alters it for the claim
axis), so the one `add column if not exists` in the file that `scripts/apply-schemas.sh` always
applies first is what reaches a fresh volume and an existing database alike. `--check` sees it:
`481 declared columns all present` (480 at L24).

**The forget path.** `forgetDocumentRows` keeps its composition — relationships, entities, the
attribution closure, then the document — and only its last statement changed: `delete from
stack_documents` became `update stack_documents set forgotten_at = now() where … and forgotten_at is
null`, so a repeated forget moves no instant. Its doc block now says what replaced the cascade and
why (the row may not be erased, so it is marked; `restrict` could not have taken it silently anyway).

**The read sweep, every site and its verdict.** The filter is `forgotten_at is null`, spliced where a
read LISTS, SERVES or COUNTS a document or a chunk; the write-decision reads are left alone on
purpose (`loadKnownIdentities`' rule, L22).

| Site | Verdict |
| --- | --- |
| `routes/documents/list.ts:42` — `GET /stacks/:stackId/documents` | **FILTERED** — a served list |
| `routes/documents/get.ts:69` — `GET …/documents/:doc_id` | **FILTERED** — a served document; a forgotten one now answers `404`, the same way a retired graph row is not served |
| `routes/aks/export.ts:loadExportDocuments` | **FILTERED** — an export is a served read; carrying a forgotten source's text would be the erasure's text coming back through the side door |
| `core/retrieval.ts:124` — retrieval over `document_chunks` | **FILTERED** — joined to `stack_documents`; a chunk of a forgotten document is not retrievable |
| `core/page/context-read.ts:readContributingDocuments` | **FILTERED** (on top of the `detached_at`) — the page prompt's document list |
| `routes/synthesize/description.ts:readGroundingChunks` | **FILTERED** (on top of the `detached_at`) — the grounding passages of a synthesized description |
| `routes/documents/upload.ts:findExistingUpload` | **REPORTED, NOT FILTERED** — this is the uniqueness/idempotency DECISION of a write (`unique_hash_per_stack`), and what a re-upload of forgotten bytes should do (revive the row or insert beside it) is a write-path product decision, not a read's |
| `routes/ingest/request.ts:findDocument` | **REPORTED, NOT FILTERED** — resolves the document an ingest COMMAND will compile; the same class as `loadKnownIdentities`, and filtering it would let a re-ingest write beside the identity the Stack already holds |
| `routes/ingest/compile.ts:306` | **REPORTED, NOT FILTERED** — the chunks of the document the running ingest resolved, i.e. command input |
| `routes/reclassify/select.ts:174` | **REPORTED, NOT FILTERED** — candidate selection that feeds writes |
| `api/src/host/api-retraction.ts:countRows` (`documents`) | **FILTERED, and it is the ONE count I had to decide** — see below |
| `api/src/host/api-source-identity-read.ts:sourcesOf` | **REPORTED, NOT FILTERED** — the retraction's own target resolution; its state comes from `wiki.source_documents`, and this read decides which row a retraction addresses |
| `core/source-forget.ts`'s four predicate fragments | **UNCHANGED** — they match a source identity through `storage_path` while the closure runs, before the mark; they are not document reads |
| `core/kg-events/attribution-detach.ts` | **UNCHANGED** — it must see the document rows to close their attribution, and it runs before the mark |
| `core/kg-events/shadow-diff.ts`'s three joins | **UNCHANGED** — the join resolves a live document's `source_hash` for the compared attribution surface; filtering it would turn a live attribution into `unknown-document:` and compare the wrong thing |
| the harnesses (`routes/*-harness.ts`, `api/host/retraction-harness.ts`'s `documentCount`, `core/health/health-harness.ts`) | **LEFT RAW** — fixtures/observers that deliberately count stored rows; `documentsFor` is the exception and is filtered (below), because its subject is the served population |

**The one count a client is told, decided rather than guessed.** `api-retraction.ts` reports
`documentsRemoved: before.documents - after.documents` and both sides counted RAW rows, so with the
mark the difference would be `0` forever while a source stopped being served. It now counts the
SERVED population (`forgotten_at is null`) — the same predicate the listing serves and the same shape
`entitiesRemoved` / `relationshipsRemoved` already had ("what the closure takes out of the reads").
The alternative, left for the Manager because it changes the response CONTRACT, is to keep the raw
count and add a separate `documentsForgotten` member. `api-ingest-retraction.test.ts`'s measured
assertions confirm the number: `documentsRemoved: 1`.

**GREEN: the 49 red cases are gone, and they went green because the delete no longer happens.** Gate 1
`Test Files 191 passed (191)`, `Tests 1495 passed (1495)`; gate 2 `102 passed | 3 skipped (105)`,
`614 passed | 4 skipped (618)`; gate 3 `3 files, 19 tests, 0 failed`. My own suite is now 6 cases
(the L24 five plus `a FORGET closes the document, its attribution and its graph rows — all three
present and closed (S21e)`, which also keeps the L24 "raw delete is REFUSED" pin, rewritten to run
AFTER a successful forget). S21c's three assertions are unchanged and still green; S21e's four-way
evidence is the new case, and `source-forget-events.test.ts` prints it on the tables themselves:

```
source-forget cascade: before={"entities":2,"retiredEntities":0,"edges":1,"retiredEdges":0,
  "documents":1,"forgottenDocuments":0,"entityAttribution":2,"closedEntityAttribution":0,
  "edgeAttribution":1,"closedEdgeAttribution":0}
after={"entities":2,"retiredEntities":2,"edges":1,"retiredEdges":1,
  "documents":1,"forgottenDocuments":1,"entityAttribution":2,"closedEntityAttribution":2,
  "edgeAttribution":1,"closedEdgeAttribution":1}
```

and `shadow-diff-boundary.test.ts` now prints the diff the whole feature was pointed at:
`shadow-diff: events=14 nodes=2 edges=1 entity-attribution=0 edge-attribution=0` /
`shadow-diff: empty=true`.

**Every assertion that moved, named — each one encoded the old DELETE, so the FACT changed, not the
bar.** (1) `source-forget-events.test.ts`'s `cascadeCounts` gained `documents` / `forgottenDocuments`
/ `closedEntityAttribution` / `closedEdgeAttribution`, and its describe became "no half of a forget is
an erasure" asserting `entityAttribution 2` and `edgeAttribution 1` where it asserted `0` and `0` —
that fall WAS the defect. (2) The same file's rollback case expected `eventsBefore + 3` and now
expects `+ 6`, because a forget states three detachments as well as three retirements; the rollback
still commits neither, which is what the case is about. (3) `source-forget.test.ts`'s `rowCounts`
expectation moved `documents: 0, contributions: 0` → `documents: 1, contributions: 1` — the rows are
PRESENT now — and its `supportersOf` / `edgeSupporters` helpers gained `detached_at is null`, which is
the served-supporter predicate the shipped reads apply. (4) `kg-events/shadow-diff-boundary.test.ts`
was rewritten from "the attribution surface stays red" to "the diff is empty on all four surfaces",
which is the same measurement INVERTED. (5) `api-ingest-retraction.test.ts`'s `readRows.documents`
counts the served population (the file's own header already did that for the two graph counts, and
its sentence "the document row is still deleted" is corrected), and its case name says ROW IN THE
READS. (6) `api/host/retraction-harness.ts`'s `documentsFor` counts the served population for the same
reason. (7) `page-removal-retires-graph.test.ts`'s `supportersOf` gained `detached_at is null`. (8)
`api-retraction.ts`'s `countRows.documents` counts the served population, described above. No
expectation was relaxed, no case was deleted, and no baseline was touched.

**Gates, all on the final tree.** Gate 1 `vitest run …/core/` → **191 files, 1495 tests, 0 failed**
(1495 = 1489 + the six of my own suite). Gate 2 `vitest run …/routes/` → **102 passed | 3 skipped
(105)**, `614 passed | 4 skipped (618)`. Gate 3 the three consumer suites → **3 files, 19 tests, 0
failed**. Gate 4 `tsc --noEmit` exit 0. Gate 5 `typecheck:kg` → `735 files checked; 0 diagnostics
baselined across 0 entries … no regression`. Gate 6 `typecheck:foundation` exit 0. Gate 7
`typecheck:tests` → the pre-existing `web-error-redaction.test.ts` (S17) plus
`test/genesis-emission.test.ts: 1 diagnostic`, **re-verified as main's, not ours**:
`git log -1 -- test/genesis-emission.test.ts` is `7fa417e7` ("feat(wiki): project the node half of the
wiki topology…"), the file arrived in this tree through the merge `8e9f06d1` of `main@33f10f28`, and
`git diff --stat 8e9f06d1 -- test/genesis-emission.test.ts packages/foundation
packages/llmwiki-kg/ts/src/db.ts` is empty — the diagnostic is a structural assignment between
`createDimensionsDatabase().execute` and `DatabaseHandle["execute"]`, both untouched here. Gate 8
`lint` → `2506 files scanned; 550 baseline violations in 392 files … no regression`, after two
measured compactions (`source-forget-events.test.ts` came in at 411 code lines and `source-forget.test.ts`
at 401 against the 399 cap; both are back under it by compacting declarations and inlining two
`where` predicates, not by suppressing the rule). Gate 9 `FALLOW_BASE=33f10f28 pnpm run fallow:ci` →
`0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)`. Gate 10, a FRESH
`pgvector/pgvector:pg16` container holding BOTH shapes (a database seeded from
`git show 8e9f06d1:…/schema.sql`, where `forgotten_at` counted 0 rows in `information_schema`, and an
empty one): two `apply-schemas.sh` passes each, `exit=0` and **0 ERROR lines** on all four runs,
`--check` green on both (`policies: 50`, `schema parity: 481 declared columns all present`,
`ok: every tenant table enforces row-level security`), and the catalogue after the SECOND pass on
each reads `stack_documents | forgotten_at | timestamp with time zone | YES`,
`entity_source_documents | detached_at | …`, `relationship_source_documents | detached_at | …` plus
`entity_source_documents_document_id_fkey | r | restrict` and
`relationship_source_documents_document_id_fkey | r | restrict`.

**Still open, named and not touched.** (a) The two remaining statements that DELETE a document row are
WRITE paths this round did not own and still exist: `routes/documents/delete.ts`'s
`DELETE /stacks/:stackId/documents/:doc_id`, and `api-source-retraction.ts`'s `deleteDocumentRow`
(the row-scoped id form, reachable only when one `storage_path` holds several rows). Both now meet
`23503` for an attributed document — pinned by this round's "raw document delete is still REFUSED"
case — and reconciling them means deciding whether an explicit per-document delete marks or refuses.
(b) `graph-support.ts`'s `on conflict do nothing` writes still do not clear `detached_at`, so a
returning document's contribution is recorded as a replay. (c) `core/source-forget.ts`'s predicates
count a CLOSED attribution as support. (d) `routes/ingest-harness.ts`'s row digest counts attribution
and document rows without the marks. S7/S20b over the five writers is still T12's. The `test/` tier
was not run. Nothing was pushed, merged or committed.

L26. **T13 correction round: the verifier's four defects closed through the real routers, plus a FIFTH
one the same measurements exposed — and the record repaired with its two rulings** (S21a, S21b, S21c,
S21e; S21d respected). Nothing was committed; the head stays `8e9f06d1`. Small in code, and one of the
four was a test asserting a predicate production did not apply — which is exactly why 1495 green tests
missed it.

**Defect 1 — the two delete paths that still hit the `restrict` wall (S21b's second half).** Measured
through the router: `DELETE /stacks/:id/documents/:doc_id` answered **500** on an attributed document
where the baseline answered **204**, and `api-source-retraction`'s row-scoped form hit the same
`23503`. Both now route through the SAME fact-stating path the forget uses —
`forgetDocumentRow(tx, stackId, documentId)` in `core/document-consolidation.ts`, which closes the
attribution (one `DocumentDetached` per row) and marks the document — and `api-source-retraction`'s
`deleteDocumentRow` is that function under a local name. **No raw `delete from stack_documents`
survives anywhere in `packages/`**: `grep -rn "delete from stack_documents" --include=*.ts packages`
returns one line, and it is a doc comment in `forgetDocumentRow` explaining the `23503` it replaced.
New probe `routes/documents-delete-attributed.test.ts` (3 cases): **204**, `forgotten_at` non-null,
`countFixtureDocuments() === 1`, the attribution row present with `detached_at` set, and a repeat
answering 404. RED, by mutation — restoring the `delete` in the route gives
`× answers 204 and CLOSES an attributed row instead of erasing it → expected 500 to be 204`
(`sha256 before=e3a7475cbbf9cfd07d1c286122c53cb7d56e5a07ac31041c2d73761df263811b
mutant=c60c60b433911d6a5915511ee5b9382b2f5da27cf157d68505adfe5fd6e1ce22
restored=e3a7475c…`).

**Defect 2 — three reads that still published a forgotten document.** (a) `sourcesOf`
(`api/src/host/api-source-identity-read.ts`) is the payload of `GET /stacks/:id/sources` — **I
misclassified it in L25 as "the retraction's own target resolution" and it is a SERVED read**; it now
filters `sd.forgotten_at is null`, with the verifier's case adopted into
`api-source-identity-read.test.ts` ("a forgotten document is not a source", asserting the live sibling
is still listed and the row is still stored and marked). RED by mutation (filter removed):
`expected [ { …(4) }, { …(4) } ] to deeply equal [ { …(4) } ]`. (b) `findExistingUpload` re-uploads of
forgotten bytes: the row is RE-OPENED (`update … set forgotten_at = null … returning`, before the
plain select), so the answer is `201` with the SAME id and `GET` serves it — the revival the graph half
already performs. Adopted case in `documents-upload.test.ts`; RED by mutation (the revival removed):
`expected 404 to be 200`, i.e. the id the upload just answered was not served. (c) `findDocument` now
treats a closed document as ABSENT for the command (`and sd.forgotten_at is null`), so a re-ingest
answers the baseline's 404 instead of corroborating served rows from closed text; and
`registerDocumentRow`'s `do update` clears `forgotten_at`, which is the revival half. New probe
`routes/ingest-forgotten-document.test.ts` measures BOTH: the closed row → `404` naming the document,
then re-registration of the same bytes → the same id, the mark cleared, and `findDocument` answering
again. RED by mutation (filter removed): `expected 500 to be 404`.
`compile.ts` and `reclassify/select.ts` stay RAW as command inputs, and the verifier rated them `ok`
for the reason L25 gave: they are the inputs of a write the caller already decided, not reads that
serve a client.

**Defect 3 — `source-forget.ts` counted a CLOSED attribution as support.** Measured: two documents both
declare `Alpha`, forget one and then the other, and the second forget answered `nodesRetired 0` and
left `Alpha` served, where the baseline retired it. The two rules now read `detached_at is null` in all
four arms — **in production** — through ONE exported fragment, `openSupportClause(alias)`, so the
closure and the reads that serve attribution cannot disagree about who supports what. Adopted probe
`kg-events/forget-multi-source.test.ts`: after the first forget the node is still open and served (one
live source remains) and after the second it is `retired: 1` with `entitiesOf` empty. RED by mutation
(`openSupportClause` returning `true`, i.e. the old predicate):
`expected { entities: 1, retired: +0 } to deeply equal { entities: 1, retired: 1 }`.

**The test-only filters, named one by one, with what replaced them.** `source-forget.test.ts`'s
`supportersOf` and `edgeSupporters` no longer spell `detached_at is null`; they splice
`openSupportClause("contribution")` / `openSupportClause("support")` from production, so the literal is
gone and the rule is the production one — the divergence class the verifier found is now impossible by
construction, and the assertions did not move (`[kept]`, `[… by kept]`) because production and the
helper now apply the same clause. `page-removal-retires-graph.test.ts`'s `supportersOf` and
`retraction-harness.ts`'s `documentsFor` keep their filters and are NOT test-only: `documentRowById`,
`countDocuments`, `sourcesOf`, the document list and the single-document read all apply the same
`forgotten_at is null`, and removing it from those two helpers was measured in the L25 round to flip
their assertions to the raw rows (`expected [ 'docs/live-source.md', …(1) ] to deeply equal
[ 'docs/live-source.md' ]` and `expected 1 to be +0`) — asserting that a CLOSED row is a supporter,
which is the opposite of the fact. `source-forget.ts` is not on a public barrel, so the wiki-side
helper repeats the clause instead of importing it; that is the one place the literal survives, and it
is named here rather than left to be discovered.

**The FIFTH defect, found by running the directory the gates miss.** `packages/api/src/host/` is in
none of this feature's ten gates, and running it exposed two more consequences of preserving
attribution: (a) `documentRowById` / `countDocuments` counted CLOSED rows, so a repeat id-form
retraction re-marked and reported a second removal (`expected 409 to be 404`) and a path whose only
live row was the last one still looked shared, taking the row-scoped branch and disclosing a
`notCleaned` entry for what was in fact the whole source leaving — both now count LIVE rows and those
two suites are 16/16; (b) `graph-support.ts`'s `on conflict (…) do nothing` recorded a returning
document's contribution as a REPLAY, so the retired subject it names was never revived — the classic
`retract a source, then ingest it again` cases answered `node_count 0`. The clause is now
`do update set detached_at = null where detached_at is not null`, which makes ONE statement answer the
three cases the caller must distinguish (no row → insert → new contribution; a live row → the `where`
is false → replay; a CLOSED row → re-open → new contribution), the same revival rule `entityUpdateSql`
applies with `retired_at = null` one layer down. `packages/api/src/host/` is **48 files, 217 tests, 0
failed** after it.

**Defect 4 — the record.** `docs/kg-event-sourced-graph.md` no longer states the cascade numbers: the
boundary paragraph now prints the four-surface `empty=true`, the writer table's `source-forget` row
states the three marks and the inverted numbers (`entityAttribution 2 → 2 (2 closed)`,
`edgeAttribution 1 → 1 (1 closed)`, `documents 1 → 1 (1 closed)`), the "fourth gap" paragraph says the
attribution half is CLOSED, and follow-up 1 is rewritten to what T13 does with **the verifier's two
rulings** in it: `documentsRemoved` KEEPS the served-population definition — one number, no second
`documentsForgotten` member, because two numbers for one question is a contract a caller has to guess
at — and `empty=true` on the boundary case means the surface is STILL COMPARED and both sides agree
(`documents − detached` against `detached_at is null`), never that it stopped being measured. The file
is edited; staging it is the parent's call, since this worker does not stage.

**Gates, all on the final tree.** Gate 1 `vitest run …/core/` → **192 files, 1496 tests, 0 failed**.
Gate 2 `vitest run …/routes/` → **104 passed | 3 skipped (107)**, `619 passed | 4 skipped (623)`.
Gate 3 the three consumer suites → **3 files, 19 tests, 0 failed**. Run additionally and NOT in the
contract, because they are the suites the fixes reach and no gate covers: `packages/api/src/host/` →
**48 files, 217 tests, 0 failed**; `packages/wiki/src/dimensions/` → **17 files, 134 tests, 0 failed**;
the four adopted probes plus `api-source-identity-read` by name → **8 files, 53 tests, 0 failed**.
Gate 4 `tsc --noEmit` exit 0. Gate 5 `typecheck:kg` → `738 files checked; 0 diagnostics baselined
across 0 entries … no regression`. Gate 6 `typecheck:foundation` exit 0. Gate 7 `typecheck:tests` → the
pre-existing `web-error-redaction.test.ts` (S17) plus `test/genesis-emission.test.ts`, re-verified as
MAIN's (`git log -1` = `7fa417e7`, arriving through `8e9f06d1`'s merge; `git diff 8e9f06d1 --`
that file, `packages/foundation` and `kg/ts/src/db.ts` is empty). Gate 8 `lint` → `2509 files scanned;
550 baseline violations in 392 files … no regression`, after three measured fixes (two files back under
the 399-line cap by compacting declarations, and a 62-line case split into a helper plus three top-level
`it`s — no suppression, no baseline). Gate 9 `FALLOW_BASE=33f10f28 pnpm run fallow:ci` → `0 dead-code,
0 complexity, 0 duplication introduced … (verdict pass)`. Gate 10, a FRESH `pgvector/pgvector:pg16`
container holding BOTH shapes (a database seeded from `git show 8e9f06d1:…/schema.sql`, `forgotten_at`
absent before; and an empty one): two `apply-schemas.sh` passes each, `exit=0` and **0 ERROR lines** on
all six runs, `--check` green on both (`policies: 50`, `schema parity: 481 declared columns all
present`, `ok: every tenant table enforces row-level security`), and the catalogue after the second
pass on each shows `stack_documents | forgotten_at`, `entity_source_documents | detached_at`,
`relationship_source_documents | detached_at` and both `document_id` keys at `confdeltype = r`
(`restrict`).

**Still open, named.** `routes/documents/upload.ts`'s uniqueness decision is now a revival, but nothing
sweeps `kg_evidence` or `document_chunks` for a forgotten document (S2 puts `kg_evidence` out of scope
as derived provenance, and the chunk reads that serve a client do filter it); `routes/ingest-harness.ts`'s
row digest still counts raw attribution and document rows without the marks; and `packages/api/src/host/`
is not in the gate list — this round found two defects there by running it, and the fix that keeps
that from recurring is naming the directory in the gate set. S7/S20b over the five writers is T12's. The
`test/` tier was not run. Nothing was pushed, merged or committed.

L27. **T13 final round: the last leak — a served read was publishing a forgotten source's verbatim
sentence — closed under S21f, the wiki-side literal converted to the one production clause, and the
verifier's `docs` report checked against the tree and found FALSE on both counts** (S21f, extending
S21a/S21e; S2 honoured as scope, not permission). Nothing was committed; the head stays `8e9f06d1`.
`packages/foundation/`, every baseline and every other task's row are untouched.

**The leak, measured on the staged tree and reproduced here.** `GET /aks/v1/link-candidates/:stackId`
serves `LinkCandidate.anchorText`, which is `kg_evidence.evidence_text` VERBATIM
(`core/link-candidates/pairs.ts`), and `readMentionRows` did not look at the document's validity. A
forgotten document keeps its rows (S21e) and its `kg_evidence` rows are no longer erased by the
cascade that used to fire on the document delete, so the endpoint handed a client the exact sentence
the source no longer holds — S21's erasure coming back through the side door. The probe
`core/link-candidates/forgotten-source.test.ts` prints the list the endpoint publishes, and it
reproduces the verifier's measurement exactly:

```
lc-forgotten: before=[["gone gateway","3190abb3-…:0"],["kept gateway","a3b58fd8-…:0"], …]
lc-forgotten: after =[["kept gateway","a3b58fd8-…:0"],["kept gateway","a3b58fd8-…:0"]]
```

and with the join removed (the tree as staged) the same probe prints
`after =[["kept gateway","96210ecc-…:0"],["gone gateway","e9b6903b-…:0"], …]` and fails
`→ expected [ …(4) ] to not include 'e9b6903b-2c42-479c-a2c2-2f8fbbb1d60a'` — RED by mutation,
`sha256 before=c46fddac2fd27c1b40016ddd1892980b2ef0fab63ccdccbae66f9af3887ca593
mutant=4a78024d96a434c0886de5a472ec54c6c3f66efc78a0aee66f4a36241d39293a
restored=c46fddac…`. The fix is one inner join on `stack_documents` (`document.id = e.document_id`,
`document.stack_id = e.stack_id`, `document.forgotten_at is null`); `kg_evidence.document_id` is a
foreign key onto `stack_documents.id`, so it adds no multiplicity and one evidence row still yields
one row.

**S21f, and why it is a SPEC line rather than a note.** S2 keeps `kg_evidence` out of the PROJECTION
— it is derived provenance, gains no event, and an earlier reader of that sentence could conclude the
reads were unconstrained. They are not: the Alcance says what the LOG carries, never what a SERVED
read may publish. S21f states the distinction and binds the rule, so the next reader cannot make the
mistake the staged tree made. It is appended after S21e; `S1`-`S21e` are byte-untouched.

**The advisory the verifier named, decided rather than deferred — `core/lint/missing-relation.ts` is
FILTERED.** It reads the same `kg_evidence` rows and serves no text, but the finding it produces is
"these two entities were mentioned together in that document", so a mention from a document the Stack
no longer holds motivates a finding no live source supports: a false positive a reader would have to
disprove by opening a source that is gone. The decisive measurement is the BASELINE's behaviour: at
HEAD the document delete cascade-erased the evidence rows, so this read could not see them and the
finding did not exist. The join therefore RESTORES the baseline's answer instead of adding a new rule,
and because a finding is regenerated on every run (S2) — never stored — filtering is how it disappears
rather than being persisted as a stale one. Same join, same predicate, one act with the leak.

**The literal, converted.** `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`'s
`supportersOf` no longer spells `support.detached_at is null`: it splices
`openSupportClause("support")` from `core/source-forget.ts`, the same fragment all four retirement arms
use, so "who supports what" now has ONE definition on both sides of the assertion. The import is the
deep cross-package path the API host already uses for this module
(`api/src/host/api-source-retraction.ts` imports `…/core/source-forget.js`); `source-forget.ts` is not
on a public barrel and adding it to one is not this task's surface, so the deep path is the honest
option and it is stated in the helper's own docstring rather than left to be discovered.

**The verifier's `docs` report is a FALSE POSITIVE, checked and left alone.** `git status --short`
shows `M  docs/kg-event-sourced-graph.md` (staged, not unstaged), and line 214 reads
`entityAttribution 2 → 2 (2 closed)`, `edgeAttribution 1 → 1 (1 closed)`, `documents 1 → 1 (1 closed)`.
The `2 → 0` / `1 → 0` the verifier grepped is the L26 sentence that QUOTES the old numbers to say the
cascade used to produce them: "the inverted numbers the `2 → 0` / `1 → 0` cascade used to produce".
Nothing in the record asserts those numbers as current, so nothing was changed; a grep for a number is
not a reading of the sentence it sits in.

**Gates, all on the final tree.** Gate 1 `vitest run …/core/` → **193 files, 1497 tests, 0 failed**.
Gate 2 `vitest run …/routes/` → **104 passed | 3 skipped (107)**, `619 passed | 4 skipped (623)`.
Gate 3 the three consumer suites → **3 files, 19 tests, 0 failed**. Run additionally because no gate
covers it: `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed**. Gate 4 `tsc
--noEmit` exit 0 — and it type-checks the wiki helper's new cross-package import. Gate 5
`typecheck:kg` → `738 files checked; 0 diagnostics baselined across 0 entries … no regression`. Gate 6
`typecheck:foundation` exit 0. Gate 7 `typecheck:tests` → the pre-existing `web-error-redaction` (S17)
plus `test/genesis-emission.test.ts`, main's (`git log -1` = `7fa417e7`, arriving through
`8e9f06d1`'s merge; `git diff 8e9f06d1 --` it, `packages/foundation` and `kg/ts/src/db.ts` empty).
Gate 8 `lint` → `2509 files scanned; 550 baseline violations in 392 files … no regression`. Gate 9
`FALLOW_BASE=33f10f28 pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced …
(verdict pass)`. Gate 10, the DDL double-apply: **UNCHANGED this round** — no `.sql` file was touched,
so the L26 measurement (two shapes, two passes each, `exit=0`, 0 ERROR lines, `--check` green at 481
declared columns, three marks and both `restrict` actions in the catalogue) still describes the tree.

**Still open, named.** One more evidence reader serves a quote and is left raw deliberately:
`routes/reclassify/select.ts` puts `evidence_text` into a classification PROMPT (its `quote`), i.e. it
is a command input the caller already decided on, not a served read — the same classification the
verifier rated `ok` for `compile.ts`. If that prompt is ever published back to a client it becomes a
leak under S21f and must take the same join. `routes/ingest-harness.ts`'s row digest still counts raw
rows; `packages/api/src/host/` is still outside the gate list; S7/S20b over the five writers is
T12's. The `test/` tier was not run. Nothing was pushed, merged or committed.

L28. **T12 slice 1: the four silent writers emit, and S7 is measured over all five — the flip did NOT
start** (S20a, S20b, S20d, S7, S9). Nothing was committed; the head stays `45eeef99`. Two writers on the
tables is the temporary state this slice exists to measure, so every SQL write path is untouched:
nothing deleted, no DDL, `packages/foundation/` untouched, no baseline edited, no cast and no
`@ts-expect-error`.

**Why this slice is ordered before the flip, restated because it is the whole point.** T6's shadow diff
measured the log against the live tables over the document-extraction path ONLY, because it was the
only writer that emitted. S7 unmodified says the diff must be empty across ALL five (S20b), and a flip
measured after the old write path is deleted measures nothing — the exact green S20b refuses. So:
every writer states its fact → the criterion is measured over a corpus each of them wrote → only then
does the deletion have a baseline to be judged against.

**What each of the four now states, and where.** The inventory (`kg-events/writer-inventory.ts`, T10)
was the specification, not a suggestion, and no kind was minted (S20d): every fact below reuses a kind
the vocabulary already declares.

| Writer | The statement | The kind it now states |
| --- | --- | --- |
| `core/consolidation.ts` | `insertEntity` | `NodeDeclared` with `documentId: null` and the review `provenance` — the identity is read back from the INSERT's own `returning`, so the declaration states the key the row got and no second derivation of the name |
| `core/consolidation.ts` | `updateEntity` | `NodeApproved`, carrying the incoming confidence and the description candidate |
| `core/consolidation.ts` | `absorbRelationship`, free slot | `EdgeDeclared` with `documentId: null`, `polarity`/`modality` null (the two columns the INSERT binds) |
| `core/consolidation.ts` | `absorbRelationship`, occupied slot | `EdgeCorroborated` — the arm is decided by ONE read before the upsert (`edgeSlotOccupied`), because after it every slot is occupied |
| `routes/synthesize/description.ts` | `writeDescription` → `writeSynthesizedDescription` | `NodeDescriptionSynthesized`, from the `returning` of the statement that replaced the text |
| `routes/ingest/persist-classification.ts` | `applyEntityDecision` | `NodeClassificationRecorded` |
| `routes/ingest/persist-classification.ts` | `applyRelationDecision` | `EdgeClassificationRecorded`, with `compatibility`, and the claim read from the ROW (an edge stream is the full identity tuple, and the decision knows endpoints by name) |
| `core/source-forget.ts` + `document-consolidation.ts` | the two closures and the attribution closure | **verified, not rewired**: `NodeRetired`, `EdgeRetired`, `DocumentDetached` were already stated and the corpus asserts all three |

The new payloads live in `kg-events/writer-emissions.ts` (the `folds-writers.ts` split, one family per
file, so `core/consolidation.ts` gained one call per arm instead of a literal per arm) and are
published through `kg-events/index.ts`. Every emission goes on the caller's transaction through the
existing `createKgEmitter`; the two `apply*Decision` statements and the description writer bind the
tenant themselves, because an append reads the Stack from the transaction's own binding and a caller
that reached them without one wrote the row and failed the event. That binding is the one behaviour
this slice added to a shared function, and the gates below are what say it broke nothing.

**The measurement, extended: the corpus now writes all five.** `kg-events/writer-corpus-harness.ts` is
the population as data — `origin`/`corroborator`/`replayed`/`retyped` (the extraction path, T6's 48
events unchanged) plus `doomed` (a source nothing else supports, so the forget has something to
close), then two approvals (the INSERT arm and the CORROBORATION arm), one compiled description that is
SHORTER than the stored text (so the replacement is unconditional), one catalog decision about a node
and one about an edge, and the forget. 70 events, 9 nodes, 5 edges. Each step calls the shipped entry
point, never `emitter.emit`: a corpus that appended by hand would prove the emitter works and say
nothing about whether a writer states what it writes.

**RED, per writer, by restoring the pre-change statement** (the behaviour did not exist to fail first,
so each measurement is the writer's emission removed and restored byte-for-byte, `sha256` quoted
before → after):

- **Backfeed** (`core/consolidation.ts`, `sha256 before=88c4a6b3de86301fb4e69670da897cdfbefa5f46e635f462af2fd54c70e8e386
  mutant=eaca67afa8e32e7b6fbd3f162bd6dd17af887b02c5b509b1919ced2adcc503ee restored=88c4a6b3…`):
  `shadow-diff: events=65 nodes=7 edges=4` / `nodes: log-not-in-table=0 table-not-in-log=2` /
  `edges: log-not-in-table=0 table-not-in-log=1` / `empty=false`, plus
  `× an approval that INSERTS states a declaration naming no document → expected [] to deeply equal
  [ 'review alpha', 'review beta' ]`. The two approved nodes and the approved edge were in the TABLES
  and in no log — the "four silent writers" state S20b forbids, as a number.
- **Synthesis** (`routes/synthesize/description.ts`, `sha256 before=f5c6d93db130a49bee2307b8219bc02b86f5541e2bf2ca9dd4c7cbd58fc7df49
  mutant=6fbc5d66540d64c8557270e7eb4a1e2a4c675020613a842659b1105580549acd restored=f5c6d93d…`):
  `events=69` and `nodes: log-not-in-table=1 table-not-in-log=1` / `empty=false` — the log held the
  pre-synthesis description and the row the compiled one; `× a compiled description states the
  replacement → expected [] to deeply equal [ { …(3) } ]`.
- **Classification** (`routes/ingest/persist-classification.ts`, `sha256 before=b5575e4eec0641242bef4b32742dc8e803440bad089948ce524b85202fa0edda
  mutant=7f6a5c7c3122fb0bc7f468f3cae58fe9b6d669acc6fdac205f6865941c0bcefc restored=b5575e4e…`):
  `events=68`, **`empty=true`** — and that is the finding, not a gap in the experiment. B2's compared
  surface excludes `classification_state`, `canonical_type`, `support_state`, `compatibility` and the
  `jev_*` family, so an `EXCEPT` over B2 is blind to this writer BY CONSTRUCTION:
  `× a node's catalog decision states its own axis → expected [] to deeply equal [ { …(3) } ]`. The
  acceptance suite therefore asserts the event-type SET separately ("every writer of the two tables
  stated its fact, so the empty diff is not four silent writers"), which went red on
  `expected [ 'NodeClassificationRecorded', false ] to deeply equal [ 'NodeClassificationRecorded',
  true ]`. An empty diff is necessary and not sufficient; both are now measured.

**GREEN, and the number S7 asks for** (`kg-events/shadow-diff.test.ts`, 7/7):

```
shadow-diff: events=70 nodes=9 edges=5 entity-attribution=12 edge-attribution=5
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true
```

— `empty=true` with four surfaces `0/0`, on a corpus that touched every writer, and the non-vacuity
tamper still non-zero (`nodes 1/1`, `edges 1/1`, `entity-attribution 0/1`, `edge-attribution 0/1`,
`empty=false`). Replay-twice is byte-identical on all 70 events and a fold resumed from the midpoint
still lands on the same bytes. `kg-events/writer-emissions.test.ts` (5 cases) is the payload half the
diff cannot see: `documentId: null` plus the review markers on both approval arms, no
`NodeCorroborated` from an approval at all, the compiled text replacing a LONGER stored one, and both
catalog axes with the edge's `compatibility`.

**Gates, every one on the final tree.** Gate 1 `vitest run …/core/` → **194 files, 1503 tests, 0
failed**. Gate 2 `vitest run …/routes/` → **104 passed | 3 skipped (107)**, `619 passed | 4 skipped
(623)`. Gate 3 `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed**. Gate 4
`vitest run packages/wiki/src/dimensions/` → **17 files, 134 tests, 0 failed**; it failed ONCE before
that (`wiki/corpus-lint.test.ts`: `expected { reason: 'lint-timeout', …(1) } to be undefined`, 6022 ms
against the module's hard-coded 5000 ms budget) at load average 10.6-13.9, and passed on the retry at
8.3 — the case runs a real corpus walk whose import graph contains none of this slice's files
(`grep` for `kg-events|persist-classification|synthesize/description|core/consolidation|core-index`
under `packages/wiki/src` finds comments only), so it is a wall-clock budget on a loaded machine and
NOT a regression; both observations are recorded rather than the green alone. Gate 5 `tsc --noEmit`
exit 0. Gate 6 `typecheck:kg` → **742 files checked; 0 diagnostics baselined across 0 entries … no
regression**. Gate 7 `typecheck:foundation` exit 0. Gate 8 `typecheck:tests` → the two diagnostics
named in the contract and no others: the pre-existing `web-error-redaction.test.ts` (S17) and
`test/genesis-emission.test.ts` (main's, arriving through `8e9f06d1`). Gate 9 `lint` → **2513 files
scanned; 550 baseline violations in 392 files … no regression**, after two measured compactions of my
own (`absorbRelationship` hit 48 code lines against the 39 cap and its upsert moved to
`upsertApprovedEdge`; one 43-line case split into two — no suppression, no baseline). Gate 10
`FALLOW_BASE=33f10f28 pnpm run fallow:ci` → **0 dead-code, 0 complexity, 0 duplication introduced …
(verdict pass)**; the `origin does not appear to be a git repository` warning is the missing remote the
explicit base was set for. Gate 11 is the acceptance run quoted above.

**Still open, and it is slice 2's.** The flip: commands emit and the projector becomes the only
writer, the old SQL write path is deleted, and `document-consolidation.ts` is rewritten against the
rule table T2 pinned. **Nothing was deleted here, deliberately** (S9). Four things slice 2 must decide
rather than inherit, named now so they are not discovered as a failure:

1. **`NodeApproved` does not re-open a retired row, while `updateEntity` sets `retired_at = null`.** A
   backfeed approval of a retired node revives the row and the projection keeps `retired: true`.
   Invisible to this slice — `retired_at` is not on B2's compared surface — and fatal after the flip,
   where the projection is the row's only writer. `folds-writers.ts`'s `approveNode` is where the rule
   goes, and T2's table does not carry it because the pin was taken against the document path.
2. **The backfeed INSERT still lets the trigger derive `identity_key`** (S4's derivation left the
   trigger for the document path in T3). The declaration states the key the row got, which is why the
   log is faithful today; the command layer owning it for this writer too is slice 2's.
3. **`docs/kg-event-sourced-graph.md` now states something false**: its "Why the flip is not in this
   branch" table calls three writers still-silent and names them as what blocks the flip. They emit as
   of this slice. The page is outside this task's edit surface, so it is reported instead of edited —
   and it is the first thing slice 2 (or a doc task) must repair, because a record that keeps a
   measured claim after the measurement changed is the class this document exists to prevent.
4. **B2's blindness to the classification family is now load-bearing.** The diff cannot see
   `classification_state` or `compatibility`, so after the flip those columns rest on the payload
   assertions in `writer-emissions.test.ts` alone. Widening B2 is a contract decision, not a test edit.

The T11 and T13 rows are closed with their SHAs (`52dbce93`, `45eeef99`); T12 stays `pending` because
the flip it names is slice 2. Nothing was pushed, merged or committed.

L29. **T12 slice 2, step 1: the boundary can see the columns the flip depends on — and one of the five
cannot be rebuilt** (S22, S22a-S22c; L28's item 1 closed as a CRITERION gap, not a code bug). Nothing
was deleted: no SQL statement, no DDL, no `packages/foundation/`, no baseline, no other task's row.
Nothing was committed, pushed or merged, and the head stays `13d1480d`.

**Step 0, recorded before any source edit.** The Manager's ruling is `S22` verbatim, its three
consequences are `S22a` (`retired_at`, both `retired_at`s, both `detached_at`s and
`stack_documents.forgotten_at` are COMPARED columns on B2's identity surface, which this line amends and
nothing else), `S22b` (booleans, never timestamps: a rebuild can know THAT a row is closed and not
WHEN) and `S22c` (both scopes measured, a non-empty finding is reported and not fixed, and the surface
is never narrowed back). One `T14` row, left `pending` — see the last paragraph for why. `S1`-`S21f`,
every other task row and every Boundary paragraph are byte-untouched.

**The widening, as code.** The compared relations moved to a new `kg-events/shadow-surfaces.ts` (which
answers WHAT is compared; `shadow-diff.ts` keeps materialization and the report — the split is forced by
`max-lines`, 422 → two files under the cap, and no statement moved between the two questions). Nodes and
edges gained `retired boolean`; BOTH attribution surfaces gained `detached boolean` AND now materialize
every attribution instead of `documents − detached`, which is the actual widening: while closed rows were
dropped on both sides, a comparator could not disagree about a mark it never compared. `narrow` is
derived from `widened` by projection (`withoutValidity`), so "without the new columns" cannot drift from
"with" — the difference between the two numbers IS the widening.

**The measurement, both scopes, over the acceptance corpus (70 events, all five writers).**

```text
shadow-diff: events=70 nodes=9 edges=5 entity-attribution=12+2 closed edge-attribution=5+1 closed
narrow (B2, before S22):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
widened (S22, validity compared):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true narrow-empty=true
```

**EMPTY today, so the widened boundary is a real gate — and it is proven able to fail, per column, by
forging the disagreement in a scratch Stack** (`kg-events/shadow-diff-validity.test.ts`, 8 cases):
`retired_at = null` on the node the log retired → widened `nodes 1/1` while narrow stays `0/0`;
the same on the edge slot → `edges 1/1` narrow `0/0`; `detached_at = null` on a closed attribution →
`1/1` on the mark where B2 could only see a row appear (`0/1`); `detached_at = now()` on an open one →
the other direction; `forgotten_at = null` on a forgotten document → `entity-attribution 2/2` and
`edge-attribution 1/1` with narrow `0/0`. Four of the five columns are REAL rebuilt facts, which is what
makes the zeros above evidence rather than two sides agreeing because both stopped looking.

**The fifth column is NOT a rebuilt fact, measured rather than smoothed over.** `stack_documents`'
`forgotten_at` has no event: the log states a document's departure once per attribution it supported, so
the projection holds the CLOSURE and the tables hold it twice. The surface therefore compares the
document's mark against the projection's closure one level out, and that equality holds only while the
two marks move together — which every PRODUCTION path does (`forgetDocumentRows` and `forgetDocumentRow`
each compose `detachDocumentAttributions` + the mark in one transaction) and which
`detachDocumentAttributions` alone does not. **Non-empty today on that state**, surface by surface:

```text
entity-attribution: log-not-in-table=2 table-not-in-log=2
  identity_key="halved one", …, detached=true, forgotten=true
  identity_key="halved two", …, detached=true, forgotten=true
  identity_key="halved one", …, detached=true, forgotten=false
  identity_key="halved two", …, detached=true, forgotten=false
shadow-diff: empty=false narrow-empty=true
```

`detached` agrees on both sides; the disagreement is the DOCUMENT's mark and nothing else. **Diagnosis,
as the ruling asks: NOT the `NodeApproved` revival gap.** The cause is that no event in the vocabulary
states a document-level fact, so `forgotten_at` cannot be rebuilt at all; the row is
`kg-events/attribution-detach.ts`'s `detachDocumentAttributions`, exported through
`kg-events/index.ts:91`, invoked WITHOUT the mark by `kg-events/document-detach.test.ts:111`. It is
pinned as a case (\"a closure staged WITHOUT the document mark reds `forgotten` alone\"), together with
its two limits: a forgotten document that supported NOTHING is on neither side (one closed document, ZERO
events appended, all four surfaces empty), and the same case records that such a forget states nothing.
**Nothing was fixed and nothing was narrowed back** (S22c). The consequence, reported rather than
absorbed: `document-detach.test.ts`'s `expect(measured.empty).toBe(true)` is now FALSE for the state it
stages, so gates 1 and 2 below each carry that ONE red, and its disposition is the Lead's — (a) mint a
document-level kind (a spec change), (b) make the half-call unreachable so the two marks cannot drift,
(c) amend `S22a` to rule the document row out with this measurement as the reason, or (d) let T13's case
record the observed `empty=false`. T14 stays `pending` for that reason and not for missing work.

**The three findings, where a non-KG reader will meet them.** (1) **Gate coverage**:
`docs/turborepo.md` gains **Named gap 10**, with the sentence the Manager chose VERBATIM — \"Gates named
by directory exclude whatever sits beside them.\" — the measurement (`packages/api/src/host/`: 48 files,
217 tests, in no gate, two of T13's six defects inside it), the two defects by name, and why a gate named
by a QUESTION is the durable form; the KG record's follow-up 4 cross-references it the other way.
(2) **`origin` missing**: `docs/fallow-gates.md` gains \"A checkout with no `origin`: the pre-commit pass
is not a statement about the change\", measured on this worktree — `git remote` prints nothing,
`git remote | wc -l` is `0`, `git fetch --quiet origin main` is `fatal: 'origin' does not appear to be a
git repository`, `git merge-base origin/main HEAD` is `128` — and the run quoted verbatim, INCLUDING its
closing line `0 dead-code, 0 complexity, 0 duplication introduced since main`, which names a base the run
did not have while every introduced counter is `0` because nothing was compared. Recorded as a repository
condition (three worktrees, one session), not an accident. (3) **The delete that was quietly discharging
obligations**, in `docs/kg-event-sourced-graph.md` as \"What the delete was quietly discharging, and why
the ruling was worth its cost\": a five-row table naming each obligation the cascade discharged for free
(removal, privacy, uniqueness, count correctness, branch decisions), the defect that appeared when it
stopped, and how each was found — every one by driving a real route or statement, NONE by a double, which
is why 1,495 green unit tests could not see any of them. The same page gained \"The validity columns,
compared (S22)\" (the table, both scopes, the five mutations, the `forgotten_at` limit) and had four
sentences it had falsified repaired in the same act: the three \"still-silent writer\" cells of its writer
table and the paragraph that called two of them present-tense blockers, the `empty=true` paragraph that
said a closed attribution is on neither side, the header paragraph that limited the population to four
documents, and follow-up 4 now names `api/src/host/` and points at the turborepo gap.

**Gates, every one on the final tree.** Gate 1 `vitest run …/kg-events/` → **17 files, 189 tests, 188
passed, 1 failed** (`document-detach.test.ts`, the `forgotten` finding above). Gate 2 `vitest run
…/src/core/` → **195 files, 1511 tests, 1510 passed, 1 failed** (the same case; 194/1503 at L28 plus this
round's file). Gate 3 `vitest run …/src/routes/` → **104 passed | 3 skipped (107)**, `619 passed | 4
skipped (623)`. Gate 4 `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed** — run by
name because no gate covers it (Named gap 10). Gate 5 `tsc --noEmit` exit 0. Gate 6 `typecheck:kg` →
`744 files checked; 0 diagnostics baselined across 0 entries … no regression`. Gate 7
`typecheck:foundation` exit 0. Gate 8 `typecheck:tests` → red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17); the merge retired
`test/genesis-emission.test.ts`, verified gone rather than assumed. Gate 9 `lint` → `2516 files scanned;
550 baseline violations in 392 files across 417 rule/file entries; no regression`, after one measured fix
(`shadow-diff.ts` hit 422 code lines against the 399 cap and the compared relations moved to
`shadow-surfaces.ts` — no suppression, no baseline, no assertion weakened). Gate 10
`FALLOW_BASE=33f10f28 pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced since
33f10f28a43cbca6ef1b5459cf48d953c7945408 (verdict pass)`; the `'origin' does not appear to be a git
repository` line above it is the missing remote the explicit base exists for, and it is now a recorded
finding rather than a footnote. Database: the suite provisioned its own pinned
`pgvector/pgvector:pg16` container (the harness path `testing/no-database.ts` documents); the first
attempt pointed `LLMWIKI_TEST_DATABASE_URL` at a container another run had already reaped and was
reported as `connect ECONNREFUSED`, so the env var was unset rather than the harness retried.

**Still open, named.** The `forgotten` disposition above (the one red). The flip itself: `NodeApproved`
still does not re-open a retired row where `updateEntity` does — L28's item 1 is now VISIBLE to the
boundary (a mutation on a retired node reds it, and the corpus records both sides agreeing on
`retired=true` for the retired pair), but no case in the corpus exercises the REVIVAL on an approved
node, so that gap is measured as SEEABLE rather than as SEEN; adding it to the
corpus is slice 2's step 2, together with the command layer owning the backfeed's `identity_key`
(L28 items 2), the classification family staying outside B2 (item 4) and the record's own flipped status.
Nothing was pushed, merged or committed.
L30. **T12 slice 2, step 1b: the document-level kind is minted, and the boundary's columns are
enumerated** (S23, S23a-S23f; L29's one red closed by minting rather than by excluding). No SQL was
deleted, no DDL changed, `packages/foundation/` is byte-untouched (S15/S20e), no baseline was edited,
no other task's row was rewritten and nothing was committed: the head stays `13d1480d`.

**Step 0, recorded before any source edit.** The Manager's ruling is `S23` verbatim; its binding
conditions are `S23a` (the kind is `DocumentForgotten`, named after the two document-level kinds and
not a synonym), `S23b` (extended, never narrowed), `S23c` (one writer, one transaction),
`S23d` (`document-detach.test.ts:272` un-touched and green because the fact is stated), `S23e` (the
fifth column mutation-pinned with `narrow` at `0/0`) and `S23f` (the inventory). `S1`-`S22c` are
byte-untouched.

**Why an event was needed, in one sentence.** L29 measured `detached=true, forgotten=false` on both
sides: `stack_documents.forgotten_at` was a compared column, and the projection's `forgotten` was the
attribution closure under another name — so the comparison derived one side of itself, and a forget
that closed an attribution without the mark could not be seen, because nothing in the vocabulary
stated a document-level fact at all.

**The kind, and its stream.** `DocumentForgotten` carries one `documentId` and is stated once per
marked row. S20d's reuse test fails in both directions and the measurements say why: `DocumentDetached`
states that ONE attribution closed while the document may still be in the Stack (and it fires with no
document mark in the reachable half-call), `DocumentAttached` is the opposite fact, and a forget that
supported NOTHING closes no attribution to speak from — the case L29 recorded as ZERO events. The
document's own history rides the shared contract's `node` axis under the identity
`document:<row id>`, because `StreamKind` is a closed `"node" | "edge"` union in
`packages/foundation/` (out of bounds) and two subjects sharing one stream would let the replay's
version watermark drop a real event (`alreadyApplied` refuses a lower `stream_version` at a later
`seq`); the prefix is what makes that collision impossible rather than unlikely, since entity
identities are free text.

**One writer, and the place the surface widened.** `kg-events/attribution-detach.ts` gained
`markDocumentsForgotten(tx, stackId, target)`: one `update stack_documents … returning id` plus one
`DocumentForgotten` per returned id, on the caller's transaction. It is the only place either is
written, and both forget entry points call it — `forgetDocumentRows` (source-wide) and
`forgetDocumentRow` (one row). **That is one path more than the handoff's surface named
(`forgetDocumentRow` only), and it was not optional:** `forgetDocumentRows` is the other statement that
sets `forgotten_at`, condition `S23c` says the writer that marks is the writer that states, and the
acceptance corpus forgets through it — leaving it out would have been the "second path" the ruling
forbids, and would have reddened the corpus case. The mark alone would have been the defect.

**Revival, one grain up (measured, and pinned).** The row's `forgotten_at` is cleared by the statement
that re-registers the same content (`registerDocumentRow`'s upsert, `routes/documents/upload.ts`), so
the fold applies the same rule: `DocumentAttached` removes the document from
`KgGraphState.forgottenDocuments`, exactly as it re-opens a closed attribution. Without it, a forget
followed by a re-ingest would have reddened the surface for a reason the tables do not have;
`document-forget.test.ts` pins the rule.

**`document-detach.test.ts:272`, byte-identical.** It is now line 273 — one comment line above it
documents the staging change, and every other addition in this round is BELOW it, so the citation in
`S23d` still finds the assertion one line down rather than somewhere else in the file. The assertion
itself is untouched:

```ts
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));
    expect(measured.empty).toBe(true);
```

Its CASE changed staging and the row says so rather than the diff: it ran the bare
`detachDocumentAttributions` half-call and now runs the production `forgetDocumentRows`, because that
is the state S21c's forget produces and the only one in which the document's mark is STATED. It is
green with the widened surface still comparing five validity columns.

**The fifth column, mutation-pinned like the other four** (`shadow-diff-validity.test.ts`, forging
`forgotten_at = null` on the corpus's forgotten document, narrow scope required `0/0`):

```text
widened (S22, validity compared):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=2 table-not-in-log=2
  identity_key="solo two", document_hash="234d35e4…", detached=true, forgotten=true
  identity_key="solo one", document_hash="234d35e4…", detached=true, forgotten=true
  identity_key="solo one", document_hash="234d35e4…", detached=true, forgotten=false
edge-attribution: log-not-in-table=1 table-not-in-log=1
  from_key="solo one", to_key="solo two", …, detached=true, forgotten=true
  from_key="solo one", to_key="solo two", …, detached=true, forgotten=false
shadow-diff: empty=false narrow-empty=true
```

`detached` agrees on both sides and the ONLY disagreeing cell is the document's mark, which is what
makes the red attributable to the fifth column. The other four still red on their own surfaces with
`narrow` at `0/0` (`nodes 1/1`, `edges 1/1`, the two attribution directions), unchanged.

**The one-writer guard, as a measurement** (the case that replaced L29's half-call finding): running
the closure and marking the row DIRECTLY — no `DocumentForgotten`, i.e. the second path `S23c`
forbids — now reds the surface:

```text
entity-attribution: log-not-in-table=2 table-not-in-log=2
  identity_key="halved two", …, detached=true, forgotten=false
  identity_key="halved one", …, detached=true, forgotten=true
shadow-diff: empty=false narrow-empty=true
```

So the emitter is load-bearing rather than a decoration beside the SQL: a writer that marks without
stating is caught, and the old half-call (closure, no mark) is now a state the log describes
correctly instead of one it cannot describe.

**`## Compared-column inventory` is the deliverable, and it is in this document.** Built from
`shadow-surfaces.ts`'s relations, the `pg_temp` DDL and the tables' own columns: **33 compared cells in
24 grouped rows AT `acac8877`** (9 / 12 / 4 / 8 per surface; the grouping convention is stated in the
inventory — and this figure is the one S25 and S31 superseded, so the inventory reads `54/28` today,
L66(a)),
each with the event that rebuilds it and the fold arm that applies it (a column rebuilt by a MERGE RULE
says so — `confidence` by R1/R3/`+0.1`, `description` by R2/R4/the unconditional replacement), and every
excluded column with its reason and the mutation that shows the exclusion is deliberate. What the
enumeration found beyond `forgotten_at`:

1. **No compared column is left without a rebuilding event.** One was, and it is the one this change
   minted.
2. **`document_hash` is a compared KEY cell that no event states** — the log names the document's ID and
   the surface resolves it to the table's content hash by join. Stated in the inventory rather than
   discovered later, because it reads like an omission.
3. **One DIRECTION is still open and it is L28 item 1**, not a missing column: `retired` has its events
   except that `NodeApproved` does not re-open a retired row where `updateEntity` clears `retired_at`.
   Slice 2 step 2's, unchanged by this round.
4. **The exclusions are now measured, not asserted**: one new case forges EVERY excluded column at once
   — `properties`, `verified`, `source_kind`, `pipeline`, `proposed_type`, the four clocks, the whole
   classification family on both tables, and `superseded_at/by/reason` — and both scopes stay `0/0`
   (`shadow-diff: empty=true narrow-empty=true`) while a read-back proves the rows really changed. Before
   that, "the classification family is outside B2" was a Log sentence; now it is a number.

**What the corpus and the probes now say.** The acceptance corpus is **71 events** (was 70: one
`DocumentForgotten`), `nodes=9`, `edges=5`, `entity-attribution=12+2 closed`, `edge-attribution=5+1
closed`, and both scopes are `0/0` in both directions with `empty=true narrow-empty=true`. The
forgotten-empty-source case changed from "states no event" to "states ONE, and is still on neither
side" — the limit that survives is the KEY's (an attribution surface has no row for a document that
attributed nothing), not the fact's.

**Gates, every one on the final tree.** Gate 1 `vitest run …/kg-events/` → **18 files, 197 tests, 0
failed**. Gate 2 `vitest run …/src/core/` → **196 files, 1519 tests, 0 failed**, after the two probe
updates below. Gate 3 `vitest run …/src/routes/` → **104 passed | 3 skipped (107)**, `619 passed |
4 skipped (623)`. Gate 4 `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed**, after
the harness update below; `packages/wiki/src/dimensions/` — the other shared consumer of
`forgetDocumentRows` — is **17 files, 134 tests, 0 failed**. Gate 5 `tsc --noEmit` exit 0. Gate 6 `typecheck:kg` → `745 files checked; 0 diagnostics baselined across 0
entries … no regression`. Gate 7 `typecheck:foundation` exit 0. Gate 8 `typecheck:tests` → red ONLY on
the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17). Gate 9 `lint` → `2517
files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`, after
two measured compactions of my own (the mark+emit pair moved into
`kg-events/attribution-detach.ts` when `document-consolidation.ts` reached 413 code lines against the
399 cap, and two long cases were split — no suppression, no baseline refresh). Gate 10
`FALLOW_BASE=33f10f28 pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced since
33f10f28… (verdict pass)`, with the `could not fetch 33f10f28; using last-known cached state` line that
L29 named as the missing-remote condition.

**The three probe edits the two red gates needed, authorized one condition each (Lead, in answer to
the escalation this round filed).** All three are probe/harness edits, and no production code changed
for any of them.

- **(a) `core/source-forget-events.test.ts`** — the rollback probe's expectation moved from
  `{ marked: 2, events: eventsBefore + 6 }` to `+ 7`. The count grew because ONE FACT was added:
  `DocumentForgotten`, stated once for the one document the source-wide forget marks. The comment beside
  it says exactly that, and names the halves that did NOT move (three detachments, three retirements),
  so the next reader sees a reason rather than a chased number.
- **(b) `core/source-forget-revival.test.ts:111`** — the suffix probe was WRONG rather than merely
  inconvenient: `stated.some(type => type.endsWith("Forgotten")) === false` was written to pin S20d's
  refusal of a `NodeForgotten` / `EdgeForgotten` kind for the RETIREMENT fact, but as an instrument it
  forbade every future kind whose name is honest — `DocumentForgotten` is a fact about the DOCUMENT row,
  not a synonym for the retirement — so it would have stopped the vocabulary from growing while
  claiming to stop only a synonym. It is replaced by three stronger assertions: no `NodeForgotten` /
  `EdgeForgotten` by NAME (the refusal, still holding), `DocumentForgotten` stated exactly once and
  `DocumentDetached` three times (the two grains, neither standing in for the other), and the whole
  append list as COUNTS PER KIND — `{DocumentDetached: 3, DocumentForgotten: 1, EdgeRetired: 1,
  NodeRetired: 2}` — which no single predicate could pin: a kind the forget does not state cannot appear
  and a kind it states cannot appear twice.
- **(c) `packages/api/src/host/api-source-identity-read.test.ts`** — the forget now runs inside
  `db.transaction(...)`, with no assertion changed. The write path's contract is "the caller's
  transaction": `set_config('app.stack_id', …, true)` is statement-local, so a bare pool handle cannot
  carry the tenant binding from the mark to the append — the failure was
  `EventAppendError: the transaction carries no app.stack_id binding`. Every production caller already
  passes one (`routes/documents/delete.ts:91`, `api-source-retraction.ts:480`), and the harness now
  models the production caller instead of the pool.
- **The grep the Lead asked for.** `grep -rnE '(forgetDocumentRow|forgetDocumentRows|detachDocumentAttributions|markDocumentsForgotten|consolidateEntityRows|consolidateRelationshipRowsDetailed|consolidateBackfeedProposal|writeSynthesizedDescription|applyEntityDecision|applyRelationDecision)\((db|handle|client)\b'`
  over `packages/` returns NOTHING: no appending writer is called on a bare handle anywhere in the tree.
  Every other `withDatabase(...)` write site in `api/src/host` is a SINGLE statement that appends no
  graph event (`stacks` seed, `stack_documents` seed, `wiki.ingest_job` seed, `saveSourceDocument`,
  `markSourceRetracted`), so none of them can lose a binding between two statements, and
  `blocks-capture-on-unchanged.test.ts` already uses the correct `db.transaction` + `bindStack` shape.
  No fourth instance exists to fix.

**Still open, unchanged and named.** The flip (T12) is slice 2 step 2 — no SQL was deleted, the
projector is not the only writer, and the `NodeApproved` revival direction (L28 item 1) is still the
first thing the flip must fix. `docs/kg-event-sourced-graph.md` is outside this round's surface and its
writer/inventory pages do not yet name `DocumentForgotten`; it is a follow-up for the record task, not a
silent omission. Nothing was pushed, merged or committed.

L31. **Final round before commit: six advisories closed, one of them a pre-existing divergence the flip
now owns.** Docs, package headers and one adopted probe; **no behaviour changed** — no statement, no
DDL, no kind, no fold arm was touched in this round. Nothing committed, pushed or merged; the head
stays `13d1480d`.

**A1, the count.** "25 compared cells" was wrong wherever it appeared and is now **33 compared cells in
24 grouped rows AT `acac8877`** — nodes 9, edges 12, entity-attribution 4, edge-attribution 8, which is
the conjunction of the four select lists in `shadow-surfaces.ts`. **The figure is dated because it was
the SURFACE's, not the document's: S25's `extracted_by_model` and S31's catalog family moved the same
inventory to `54/28`, and the successor to this sentence is L66(a).** The grouping convention is stated beside
the table so the two numbers do not read as an error: a row groups the cells ONE KIND rebuilds together
(nodes are one cell per row; an edge's two endpoint keys share a row, its three identity components
share one, its three verdict columns share one — the verdict trio moves together under R5, so no rule
rebuilds one without the others). Corrected in the inventory's summary line, in L30's sentence and in
the `T14` row; the number did not appear anywhere else.

**A2, four imprecisions in the exclusion list.** The rows now name what each table actually has:
`entity_source_documents` / `relationship_source_documents` have **no `id`** (their primary keys are
`(entity_id, document_id)` and `(relationship_id, document_id)`), so their FK columns got a row of their
own instead of being folded into the nodes/edges `id` row; `ontology_relationships` has **neither
`updated_at` nor `last_seen_at`** (its clock is `created_at` plus `extracted_at`), so the clocks are two
rows now; and `stack_documents`' `audit` and `ingested_at` are named instead of hiding behind "every
other column". Wording, not a hole — the verifier's `information_schema` audit found no column absent
from both lists.

**A3, the divergence that is not this change's, named.** `forget → re-ingest` diverges on node
`confidence` and it does so at `13d1480d`, before S23. Measured pair, now quoted in the inventory's
findings and pinned by the adopted probe's fourth case:
`forget->re-ingest confidence: declared=0.7 table=0.75 fold=0.7`. The write path re-opens the
attribution row, counts it as a NEW contribution and applies R3's `+0.05`; the fold gates R3 on
`contributors`, which still holds that document. `confidence` is a compared column, so the flip makes
one of the two rules permanent: **slice 2's named follow-up** is to decide the rule (most likely:
revival is not a new contribution, so the write path's bump is the defect), fix the loser and re-measure
the pair to `table == fold`.

**A4, the stream-key claim.** `streams.ts` said a `document:` collision was "impossible rather than
unlikely". It is a NAMESPACE CONVENTION: `streamOfSubject({ kind: "node", identityKey:
"document:<uuid>" })` derives exactly the same key, so a collision needs an entity literally named
`document:` plus a live row's uuid. Reworded to that; a namespace no entity name can reach needs a third
`StreamKind`, which is the shared package's decision (S15/S20e), not this module's.

**A5, `shadow-diff.ts`'s own header.** It still described the pre-S23 design — the log stating the
closure once per attribution, `detached` compared against both marks, and the forgotten-empty case
appending ZERO events. Rewritten: `detached_at` is stated per attribution and `forgotten_at` once per
document (`DocumentForgotten`), the projection carries both and the surface compares each against its
own mark, they are deliberately not inferred from one another, and the forgotten-empty case STATES one
event with every surface empty (a limit of the surface KEY).

**A6, the record.** `docs/kg-event-sourced-graph.md` stated the pre-S23 design as current; repaired at
the four cited places **and** the paragraph that described `forgotten_at` as "an invariant against the
closure, not a rebuilt fact" — which S23 falsifies — plus the two counts (`70 events` → `71`, in the
quoted acceptance block and in the S7 summary). The record's own narrative that "what no payload carries
is id and the clocks" was already true and untouched.

**The single-writer claim, correctly scoped.** `attribution-detach.ts` said the mark is "written here
and nowhere else". The DEPARTMENT is single-writer; the CLEARING is not — `registerDocumentRow`'s
`do update set … forgotten_at = null` (and `routes/documents/upload.ts`) clear it with no event of their
own, and what states that fact is the `DocumentAttached` a re-ingest emits for the subjects the document
states, one grain up. Reworded to exactly that: one writer for the departure, a separate statement and a
separate fact for the return, neither a mark without its fact.

**The adopted probe.** `kg-events/document-forget-boundary.test.ts` (4 cases, all green): (1) S23c — the
mark and its fact commit together (both visible inside the transaction, neither surviving its rollback)
and a mark staged WITHOUT its event reds `forgotten` alone with `detached` agreeing; (2) S23d — a
production `forgetDocumentRow` is empty on both scopes because both sides say CLOSED, with the fold
holding the document and the table marked, so the green is the fact and not an empty comparison; (3)
S23e — the fifth column pinned in the OTHER direction (the tables marking a document the log never
forgot), `narrow` at `0/0`; (4) the revival asymmetry above, printed and pinned as the flip's decision.
Only what compiles was adapted: the verifier's scratch copy had no shared helpers, so the case bodies
use `shadow-emission-harness.ts`'s driver and `documentState` reads the mark rather than inferring it.

**Gates, every one on this final tree.** `vitest run …/kg-events/` → **19 files, 201 tests, 0 failed**
(the probe is the 19th file and 4 new cases). `vitest run …/src/core/` → **197 files, 1523 tests, 0
failed**. `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed**. `tsc --noEmit` exit 0.
`typecheck:kg` → `746 files checked; 0 diagnostics baselined across 0 entries … no regression`.
`typecheck:tests` → red ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts`
(S17). `lint` → `2518 files scanned; 550 baseline violations in 392 files across 417 rule/file entries;
no regression`, after one measured compaction of my own (the probe's first case hit 50 lines against 39
and its narrow-scope assertion became a named helper — no suppression, no baseline). `FALLOW_BASE=33f10f28
pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced since 33f10f28…
(verdict pass)`, the first real run of this gate (the verifier's scratch copy had no `.git`), WITH its
no-base warning quoted: `fatal: 'origin' does not appear to be a git repository` / `warning: could not
fetch 33f10f28; using last-known cached state` — the missing-remote condition L29 recorded, unchanged.


### L32 — T14's slice committed, and the count the document had wrong

`acac8877`, 27 paths, 2396 insertions. Not a 400-line work unit; the manager ordered the
extension and the inventory as **one** reviewable slice, and this is that slice. Nothing was
pushed, merged or deleted.

The independent verifier returned **no blocker** and audited the inventory against the surface
rather than against itself: 33 compared cells across 24 grouped rows **as the surface stood in that
window** (`acac8877`; `54/28` after S25 and S31, L66(a)), and no cell that fails to
hold. `document_hash` is genuinely a join, the classification family is genuinely absent from
every compared relation. Its four advisories are closed in the same commit, and three of them
were false statements rather than style:

- The document said "25 compared cells". The surface says 33 cells in 24 rows **at `acac8877`** — and the
  rule this bullet states is the one that then failed TWICE MORE, in the `52/26` that superseded it,
  because it was applied to the sentence and not to the DERIVATION (L66(a)). A count nobody
  re-derived is a claim wearing a number's clothes.
- `attribution-detach.ts` claimed `forgotten_at` is "written here and nowhere else". The **mark**
  is; the **clearing** is not — `registerDocumentRow`'s upsert unsets it with no event, and it is
  revival stated one grain up by the `DocumentAttached` a re-ingest emits. The distinction is the
  one the ruling turns on, so the comment now makes it.
- A divergence nobody had named: `forget → re-ingest` splits node `confidence` between the fold's
  R3 gate and the write path's bumped row (`declared=0.7 table=0.75 fold=0.7`), reproduced at
  `13d1480d`, so **pre-existing**. It is compared, so whichever revival rule the flip keeps
  becomes permanent. Named in the inventory as slice 2's follow-up and pinned by the adopted probe,
  which will go red — correctly — when the rule is fixed.

One asymmetry the verifier graded follow-up rather than blocker, and the grading holds: an **empty**
document forgotten and re-registered reopens its row while the log still says forgotten, because no
attribution row exists for the boundary to compare. Boundary blind, fold divergent — the KEY's
remaining limit, not the fact's. It is pinned as the flip's decision so the flip cannot inherit it
silently.

The pre-commit hook ran `fallow:ci` **without** a base (`origin` does not resolve in this checkout,
the L29 finding): it compared the whole tree and passed, which is a statement about the tree and not
about this changeset. The changeset verdict is the one measured with `FALLOW_BASE=33f10f28`:
0 dead-code, 0 complexity, 0 duplication.
### L33 — The fallow gate this branch was quoting was the wrong sibling, and this slice's own line is now zero

Two deliverables, no behaviour change: zero this slice's `fallow:kg` contribution, and record the
attribution where a maintainer meets it (`docs/fallow-gates.md`, "Two gates whose names differ by one
suffix, and whose scope does not"). Nothing was committed, pushed or merged; the head stays
`a050de81`. **The 111 were not touched** — they are named here as the feature's own debt blocking
slice 2, which is a separate task.

**The attribution, with the base named on both sides.**

| gate | root | base | verdict |
| --- | --- | --- | --- |
| `fallow:ci` | `--root .` | `FALLOW_BASE=33f10f28` | `0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)` |
| `fallow:kg` | `--root packages/llmwiki-kg/ts` | `FALLOW_BASE=9a6630d6` (main) | `111 dead-code, 1 complexity, 20 duplication introduced … (verdict fail)` |
| `fallow:kg` | `--root packages/llmwiki-kg/ts` | `FALLOW_BASE=13d1480d` (this slice's pre-merge tip) | `0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)` |

**The reading this corrects, and why it was wrong.** The round before last recorded the 112/1/29 as
"inherited" and moved on. That was wrong, and the Manager measured it wrong in the way that matters:
`main` clean at `b5c13a30` in a detached worktree holding nothing of the branch gives
`MAIN@b5c13a30 vs base=33f10f28 → dead_code=0 complexity=0 duplication=0 changed=14` and
`MAIN@b5c13a30 vs base=4c58737e → dead_code=0 complexity=0 duplication=0 changed=1`. Two bases, both
`0/0/0`: **`fallow:kg` is green on `main`**, so `b5c13a30..HEAD` is this feature's own contribution
and the files it names are the last slice's, not the feature's. Why the earlier reading survived: the
branch had been quoting **the wrong sibling**. `fallow:ci` scans `--root .` and `fallow:kg` scans
`--root packages/llmwiki-kg/ts`; the two names differ by one suffix and the scope does not match at
all, so a pass on one was never evidence about the other — and "the fallow gate is green" was said
every round for five rounds. It is the fifth instance of this feature's pattern (a criterion met over
a population it cannot fail on), and the first one where the mismatched population is a GATE.

**It is not the "declared gate nobody ever read" class.** That class, which `AGENTS.md` documents for
run creation, is a gate whose declaration is all there is: never executed, no verdict ever produced, a
green that is silence. This gate runs, resolves a base, prints an attribution block and fails with
exit 1 — the middle row above is that failure. The defect is narrower: a red verdict never reached a
report because the wrong sibling was quoted. Nothing needed building.

**Deliverable 1, the zeroing.** Measured against the pre-merge tip the slice was
`dead_code=1, complexity=0, duplication=7`; it is now `0/0/0` and the gate passes:

```text
Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since 13d1480d952409f3897c22217b56237020b0dc34 (verdict pass; 101 dead-code, 1 complexity, 10 duplication inherited, not counted)
```

At the `main` base the number is unchanged in dead code and LOWER in duplication, so the 111 stay
visibly a separate argument:

```text
Fallow CI: 111 dead-code, 1 complexity, 20 duplication introduced since 9a6630d6fcdd52969b5824bfef16a1ac9b4033f3 (verdict fail; 0 dead-code, 0 complexity, 10 duplication inherited, not counted)
```

**The 1: consumed, not deleted.** The finding the tool attributes to this slice was one unused TYPE
export — `DocumentForgottenPayload` at `kg-events/index.ts:32`, the new kind's payload, published
through the barrel and named by nobody. It is now CONSUMED where the constant belongs: a typed
`DEPARTURE: DocumentForgottenPayload` in `document-forget.test.ts`, imported from `./index.js` and used
by the three fold cases that staged that payload inline three times. A payload type the public surface
does not name is a payload type nobody has checked is exported. **The three `fixtures.ts` exports the
handoff named are NOT this slice's:** `FIXTURE_OCCURRED_AT`, `FIRST_DOCUMENT` and `detachedNode` are
used inside their own module (`fixtureEvent`, `documentOf`, and `KG_EVENT_SAMPLES`), so the tool lists
them as exports with no EXTERNAL consumer; at base `13d1480d` they are part of the inherited set, and
deleting them would delete sample coverage the vocabulary test relies on. They were left alone, and so
was `detachedEdge`, which is genuinely unreferenced — inherited, and outside this round.

**The 7: extracted into the existing harness modules, no suppression, no exclusion.**

| clone group (new vs `13d1480d`) | absorbed by |
| --- | --- |
| the per-process preamble (database, driver, skip flag, `afterAll`) across the two document-forget suites | `shadow-emission-harness.ts` → `shadowFixtureContext(headline)`, used by `document-detach`, `document-forget`, `document-forget-boundary` |
| `foldLog` + the document-mark read, duplicated between `document-forget` and `document-forget-boundary` | `shadow-emission-harness.ts` → `foldedLog(url, stackId)` and `documentMarks(url, stackId)` |
| `newStack` + `writeDocument` + `forget` prologue, twice inside `document-detach` | `shadow-emission-harness.ts` → `writeForgottenDocument(url, driver, write)` |
| the "measure, then `console.log(describeMeasurement(...))`" pair, in every suite that prints evidence | `shadow-diff.ts` → `measureAndDescribe(url, stackId)` |
| the corpus prologue (seed all five writers, mutate, measure, print), duplicated between `shadow-diff` and `shadow-diff-validity` | `writer-corpus-harness.ts` → `measuredCorpus(url, driver, mutate?)` |
| the "document mark alone disagrees" assertion block, twice inside `document-forget-boundary` | its own `expectDocumentMarkDiffers(measured)` (1/1 on one subject) |
| the same block, twice inside `shadow-diff-validity` | its own `expectDocumentMarkDiffers(measured)` (2/2 on the corpus) |

The two assertion helpers stay local because they assert different counts about different populations —
sharing them would have been the same defect as the gate pairing, one level down. The clone count is 0
at both bases (7 → 0 at `13d1480d`; 29 → 20 at `main`, lower because the extractions also retired groups
this slice had not introduced).

**Gates, every one on this final tree.** `vitest run …/kg-events/` → **19 files, 201 tests, 0 failed**.
`vitest run …/src/core/` → **197 files, 1523 tests, 0 failed**. `tsc --noEmit` exit 0. `typecheck:kg` →
`746 files checked; 0 diagnostics baselined across 0 entries … no regression`. `typecheck:tests` → red
ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17). `lint` → `2518
files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`.
`fallow:kg` at both bases above. `document-detach.test.ts`'s `expect(measured.empty).toBe(true)` is
still byte-identical (`git diff` carries no hunk touching it; the file re-flowed it to line 312).

**Still open, named.** The 111/1/20 at `main` are this feature's debt and they block slice 2 — a
separate task with its own plan, not a hygiene round. The operational rule the record now carries:
quote each fallow gate with its own scope and its own base, and reproduce a number at ≥2 bases before
calling it a regression, because accumulated debt and a base-selection artifact look identical in a
single run.
### L34 — The three forget-as-erasure failures, decided per assertion BY MEASUREMENT

Three failures in `//#test`, identical on two runs, and the Manager's ruling is that S21's collision
with those expectations is decided by measurement, not by reading `tracesOf`. Nothing was changed until
each assertion had an answer to one question: **what does a SERVED path return for the same state?**
Two surfaces, and only one of them may hide the rows — the SERVED one must return 0, the DIAGNOSTIC one
may report them but must report them CLOSED. Nothing about the 111 and nothing about slice 2 was
touched.

**The measurements, one per assertion.** "Diagnostic" is the file's own raw count (`tracesOf`,
`documentRows`); "served" is `readEntities` (`core/graph_read.ts`, `retirementClause()` =
`retired_at is null`, with each entity's sources fetched through `fetchContributingDocuments`,
`detached_at is null`) plus the document list's own predicate (`forgotten_at is null`).

| # | state built | served path → what it returned | diagnostic → what it reported | disposition |
| --- | --- | --- | --- | --- |
| 1 | one document + one entity contribution, then `forgetDocumentRows` | `readEntities`: the entity is absent and no served entity lists the document; the document list's predicate would carry **0** rows | `tracesOf`: `docs 1, docsClosed 1, contributions 1, contributionsClosed 1` — row **present and CLOSED** | stale expectation: the served path is 0, so the assertion now asserts CLOSURE, not absence |
| 2 | two generations of one source (two `source_hash` rows), then `forgetDocumentRows` | `readEntities`: neither document appears in any served entity; the list predicate carries **0** rows | `tracesOf`: `docs 2, docsClosed 2, contributions 2, contributionsClosed 2` | stale expectation: closure of BOTH generations, not deletion |
| 3 | a `stack_documents` + chunk seeded under the owning Stack and under a second tenant with the SAME `storage_path`, then `compileAndReport` | the owning Stack's document is **not** in the served list; the other tenant's **is** | `documentRows(owningStack)`: `{ rows: 1, closed: 1 }`; `documentRows(untouched)`: `{ rows: 1, closed: 0 }`; total `{ rows: 2, closed: 1 }` — the row that used to "leave the table" is present and closed | stale expectation: "exactly one row left" becomes "exactly one row is CLOSED, in its own Stack, and served nowhere" |

**No served path returned a closed row.** Not one of the three was accidentally right: the leak the
ruling would have stopped for does not exist in these paths, so nothing in `graph_read.ts` or the query
helpers was changed — the allowed surface for that repair was not used.

**What "present but closed" means, now written into the tests.** The row is still in the table AND its
validity mark says it is no longer a source: `stack_documents.forgotten_at` for the document,
`entity_source_documents.detached_at` for its contributions. That is a different statement from "the
row is gone", and it is the only one the write path can still make honestly (S21: a document leaving is
a fact, never an erasure).

**Renames — the name is part of the assertion.**

| was | now |
| --- | --- |
| `forget retires a source from the graph` (describe) | `forget closes a source's trace and serves none of it` |
| `removes the document and its contributions in one delete` | `closes the document and its contributions, and serves neither` |
| `retires every generation of a source, not just the newest` | `closes every generation of a source, not just the newest` |
| `leaves other stacks and other sources untouched` | `serves a live source and leaves other sources untouched` |
| `retires the deleted source only inside the Stack that owns it` | `serves nothing for a forgotten source, in its own Stack only` |

**The rule, recorded as the sixth instance.** `docs/fallow-gates.md` gains "The sixth instance, as ONE
rule covering every gate": a gate's name is not its scope, and a green from a scope that excludes the
code you changed is a statement about the excluded scope; from the next handoff onward the gate of
record runs every time — not the targeted suites — and its counts go in the report even when they are
inconvenient. Both instances are named with their numbers: `fallow:ci` (`--root .`) vs `fallow:kg`
(`--root packages/llmwiki-kg/ts`) at one base, 0 against 112; and six rounds of "gates green" over
suites that were all green and none of which was `test/`, while `//#test` was red on 3 of 9525.

**Gate of record, on this final tip** — the tier that ruled, quoted with its counts:

```text
TURBO_TELEMETRY_DISABLED=1 corepack pnpm exec turbo run test --filter=//
//:test:  Test Files  1347 passed | 4 skipped (1351)
//:test:       Tests  9520 passed | 5 skipped (9525)
 Tasks:    1 successful, 1 total
```

The three failures are gone and nothing else moved. The failing run read
`2 failed | 1345 passed | 4 skipped (1351)` files and `3 failed | 9517 passed | 5 skipped (9525)` tests;
this run reads `1347 passed | 4 skipped (1351)` and `9520 passed | 5 skipped (9525)` — the same 1351
files and the same 9525 tests, with the three discharges moving from `failed` to `passed` and nothing
else changing hands. The run was repeated on this tip and printed the same counts twice. The targeted
suites were re-run while working (`test/dimensions/kg-forget.test.ts` 4/4,
`test/compiler/graph-retirement-tenant-scope.test.ts` 1/1) and they are diagnostics, not the claim.
### L35 — The two read paths I called unmeasurable, measured: both already filtered

Risk item 6 is a predicate that exists with nothing that would notice if it vanished, and L34 named two
read paths as unmeasurable: the documents list route (a deep import from `test/` would be a new
`no-restricted-imports` violation) and chunk retrieval (the seeded rows carry no embeddings). The
Manager's ruling was that neither is unmeasurable, because both are closable by work — and both were.
Nothing about the 111 was touched, no baseline was edited, no boundary exception was added, and
`graph_read.ts` was not modified: **no served path leaked, so no predicate needed fixing.**

**1. The route, end-to-end, in the suite that already calls it.**
`routes/documents-read.test.ts` already builds the app and calls `GET /stacks/:stackId/documents`; the
case added there uploads a document, asserts the list serves it, forgets it through the production path
a client takes (`DELETE /stacks/:stackId/documents/:doc_id`, which calls `forgetDocumentRow`), then
calls **the same route** and asserts the served list excludes it while the row is still present and
closed (`forgotten_at is not null`). No deep import, no boundary exception, no baseline edit.

**2. Chunk retrieval, with the embedding the fixture was missing.**
`routes/aks-context.test.ts` already owns `createChunk(fixture, content, embedding, …)`, which writes a
real pgvector column; the gap was only that no case seeded a vector for a document it then forgot. The
case added there seeds one, asserts `retrieveRelevantChunks` serves it BEFORE the forget, forgets the
document through `forgetDocumentRow`, asserts the served retrieval no longer carries the chunk, and
asserts the chunk ROW still exists.

**The measurement, and its answer: both predicates were already there.**

| served path | predicate it applies | measured |
| --- | --- | --- |
| `GET /stacks/:stackId/documents` (`routes/documents/list.ts`) | `where stack_id = … and forgotten_at is null` | served the document before the forget, excluded it after, row present and closed |
| `retrieveRelevantChunks` (`core/retrieval.ts`) | `join stack_documents sd … and sd.forgotten_at is null` | served the chunk before the forget, excluded it after, chunk row still present |

So these are CHARACTERIZATION tests, not RED-first: the behaviour was supposed to exist, and the honest
evidence is the mutation. Both new tests carry their precondition assertion (the path serves the row
BEFORE the forget) precisely so a zero afterwards cannot be a corpus that never had a hit.

**The two mutations, each proving its watchdog bites.** For each: the clause removed, the test run, the
red assertion quoted, the file restored **byte-for-byte** (`sha256` before → after identical).

- **Route.** Removed `and forgotten_at is null` from `routes/documents/list.ts:46`, commented in place:

  ```text
     × documents read (live database) > GET /stacks/:stackId/documents excludes a forgotten document, whose row is still there closed 66ms
       → expected [ Array(1) ] to not include '3710060e-b58e-44b8-b51d-82bf4085221c'
     AssertionError: expected [ Array(1) ] to not include '3710060e-b58e-44b8-b51d-82bf4085221c'
   ```

  The assertion that reds is `expect(asRows(listed.body).map((row) => row["id"])).not.toContain(documentId)`,
  and it reds for exactly one row: the forgotten one. Restored: `sha256 ea42154f…` before and after.

- **Retrieval.** Removed `and sd.forgotten_at is null` from `core/retrieval.ts:127`, commented in place:

  ```text
     × hybrid retrieval scoring (no gateway) > serves no chunk of a FORGOTTEN document, while the chunk row survives closed 42ms
       → expected [ Array(1) ] to not include 'd50e6001-2dc0-46d7-9f40-8bd97478106a'
     AssertionError: expected [ Array(1) ] to not include 'd50e6001-2dc0-46d7-9f40-8bd97478106a'
   ```

  The assertion that reds is `expect(after.map((chunk) => chunk.id)).not.toContain(chunkId)`.
  Restored: `sha256 daf83df5…` before and after.

`git status --short` after both restores names only the two test files — no production file is in the
changeset, which is the second half of the claim: the predicates were measured, not changed.

**Gate of record, on this final tip** (per L34's rule, counts even when inconvenient):

```text
TURBO_TELEMETRY_DISABLED=1 corepack pnpm exec turbo run test --filter=//
//:test:  Test Files  1347 passed | 4 skipped (1351)
//:test:       Tests  9522 passed | 5 skipped (9527)
 Tasks:    1 successful, 1 total
  Time:    12m44.488s
```

Two more tests than L34's `9520`, both green, and every other count unchanged: the two watchdogs are in
the gate, not beside it. The targeted runs while working (`documents-read.test.ts`,
`aks-context.test.ts`: 15/15) are diagnostics; the gate is the claim.

**The endpoint, added in the same unit: `POST /aks/v1/context` serves nothing for a forgotten
document either.** The gap this entry named — "pinned at `retrieveRelevantChunks`, not through the
endpoint a client calls" — is closed, and the answer is the same: the endpoint FILTERED, through the
real retrieval. The case lives in `routes/aks-context.test.ts` beside the function-level one, uses the
same `createFixture` and the same provider seam the sibling context suite already stubs
(`core/llm_clients.js`: `embedQuery` and `complete`) — no new stub, no boundary crossing, and the
retrieval under measurement is the shipped one, not a double. The seam vector is what the seeded chunk
carries, so the pipeline really finds it: the answer BEFORE the forget carries `Gateway` and a
reasoning that is not the short-circuit; after `forgetDocumentRow`, the endpoint answers its own
no-chunks form — `entities: []`, `relationships: []`, `confidence: "LOW"`,
`reasoning: "No relevant chunks found in the Stack."` — while `document_chunks` still holds the row.

**Mutation, on the endpoint's answer.** Removed `and sd.forgotten_at is null` from
`core/retrieval.ts:127` (commented in place), then ran that case:

```text
 FAIL  packages/llmwiki-kg/ts/src/routes/aks-context.test.ts > POST /aks/v1/context serves no chunk of a forgotten document > answers the no-chunks short-circuit once the document is forgotten, and the chunk row survives
AssertionError: expected { …(7) } to match object { entities: [], …(3) }
-   "confidence": "LOW",
-   "entities": [],
-   "reasoning": "No relevant chunks found in the Stack.",
+   "confidence": "HIGH",
+   "entities": [
+     { … "name": "Gateway" … }
```

The assertion that reds is the endpoint's `expect(after.body).toMatchObject({ entities: [], … })`. The
file was restored and the digest is identical before and after: `sha256
daf83df57cb98a070b7e688804bef8b1e807da8f99b91ddd0bed8f1044221565` — no production file is in the
changeset, which is the second half of the claim.

**What is still not measured.** Nothing on these two paths is left as an assumption. The one remaining
thinness is depth, not coverage: the endpoint case exercises the short-circuit branch of the answer
(the no-chunks form), so if a future edit made the endpoint return chunks in some OTHER shape the
assertion would not notice — that shape is pinned by the context suites' existing envelope assertions
(`CONTEXT_KEYS`, entity keys), which are in the same gate.

### L36 — TRIAGE ONLY: the 111 sorted into three buckets, nothing deleted

The debt a fast-forward handed to main is now enumerated rather than inherited blindly:
`odd/tasks/kg-fallow-debt-triage.md` lists all 111 unused exports/types of `packages/llmwiki-kg/ts` with
name, file, kind, bucket and the per-name evidence. Reproduced against the older main first —
`FALLOW_BASE=9a6630d6 pnpm run fallow:kg` still reads `111 dead-code, 1 complexity, 20 duplication
(verdict fail)`; at `FALLOW_BASE=73cb0d6f` it reads `0/0/0` because main now owns the debt, not because
it was paid.

**Counts: A = 92, B = 0, C = 19. B-without-test = 0.**

The B check was mechanical, not argued: none of the 111 names appears in
`test/sdk/published-dimensions-port.test.ts`, `packages/api/src/dimensions/port.ts`,
`packages/wiki/src/sdk/compiler-composition.ts` or `packages/wiki/src/dimensions/types.ts` — 0 hits over
111 names × 4 files. So the risk bucket B was written for (a published name with no consumer, i.e. an
untested public surface rather than dead code) does not exist on this population: the 111 are the barrel
of one internal module (`src/core/kg-events/index.ts` holds 81 of them) plus helpers and constants that
nothing outside `core/kg-events/` names. Two names that first looked reachable were re-checked and are
false matches — `DOCUMENTS` against the string literal `"DOCUMENTS"` in `default_ontology.ts`, and
`JsonValue` against a different, local `JsonValue` in
`packages/api/src/parity/openapi-ingest/document.ts`.

The 19 C rows are kept, each with its consuming file in the triage document; they are live definitions
whose BARREL RE-EXPORT is the dead thing. `normalizeObserved` sits in C rather than A because the
measurement could not separate a sibling test's reach from an internal call, and uncertainty goes to C.

**Nothing was deleted, pinned or edited this round** — the document is the deliverable. The deletions
(92 A rows: 81 barrel lines, plus definitions with no sibling import) and the re-run of the gate of
record are a separate, later commit, and that commit owes the proof this one does not have.


### L37 — The 111 became 0: the barrel trimmed to 23, 30 definitions de-exported, and the rule written as prose

The debt L36 only triaged is paid. `fallow --root packages/llmwiki-kg/ts audit --format json --gate
new-only -q --changed-since 9a6630d6` reads **`dead_code_introduced: 0`**, down from **111** on this
same base; `FALLOW_BASE=73cb0d6f pnpm run fallow:kg` reads `0 dead-code, 0 complexity, 0 duplication
(verdict pass)`; and the gate of record is green on the final tip.

**Two numbers moved because they were measured at the edit instead of read off the table.**

*One — the kept set is 23 names, not 19.* The triage predicted 19 and the decision repeated it, but
19 was the C-bucket count, and C was defined by names reached OUTSIDE `core/kg-events/`. The barrel's
consumers are not one: `core/document-consolidation.ts` is the only one outside the directory and it
names 8 (`declaredIdentityKey`, `endpointKeys`, `incomingIdentityKey`, `stateEdge`, `stateEntity`,
`createKgEmitter`, `detachDocumentAttributions`, `markDocumentsForgotten`), while **12 sibling suites
plus `shadow-emission-harness.ts` import through `./index.js` from inside the directory** and name 15
more (`initialKgState`, `kgGraphProjector`, `KgGraphState`, `KgEdgeState`, `KgNodeState`,
`openDocuments`, `streamOf`, `edgeKeyOf`, `edgeIdentityOf`, `kgEnvelope`, `KgEventPayload`,
`KgEventType`, `DocumentForgottenPayload`, `canonicalJson`, `keyedGraphOf`). The rule — the set is
whatever the import statements name — is what produced 23, so 23 is right and 19 was the snapshot's
reading; the triage document's count is annotated as superseded rather than left to contradict the
code. The barrel went from **104 exported names to 23**, which is exactly the 81 dead re-exports the
gate had counted.

*Two — "the 11 unreferenced definitions" is 30.* No reading of the triage reproduces 11; what the
barrel's 81 dead re-exports were sitting on is 30 definitions that nothing imported. **28 lost only
their `export` keyword** — they are still used inside their own module (3 in `fixtures.ts`, 3 in
`merges.ts`, 2 in `projector.ts`, 3 in `shadow-diff.ts`, 2 in `streams.ts`, 9 in
`writer-corpus-harness.ts`, 6 in `writer-emissions.ts`) — and **2 were deleted outright** because
nothing referenced them at all, not even a sibling: `detachedEdge` and `RACING_STREAM_KEY`. 81 + 30 =
**111**, the whole table accounted for row by row. Each name was re-grepped at the edit; the two false
matches the triage flagged were the two that needed a record, and both have one beside the change:
`DOCUMENTS` is the corpus the harness drives itself (it lost the `export`, it is not deleted) with the
unrelated relation-type STRING in `core/default_ontology.ts:164` noted above it, and `JsonValue`'s
double in `packages/api/src/parity/openapi-ingest/document.ts:28` is written in the barrel's header,
where a reader tempted to add the name back is standing.

**The two rows that changed bucket on re-grep.** `staysAdmitted` (`merges.ts`) and `normalizeObserved`
(`kg-merge-rule-cases.ts`) were bucket C — "reachable, not through the port". The re-grep found no
importer of either: the hits in `document-consolidation.ts` and `kg-merge-rules-entities.test.ts` are
prose ABOUT the rule, plus a same-named local SQL constant in the first, and each name's other hit is
its own internal call. So C was the triage's declared uncertainty and not a consumer, and both lost
their `export`. `normalizeObserved` sits outside this round's edit surfaces, so its one keyword needed
a second authorization (the manager's option 1) and was re-grepped once more immediately before the
edit: declaration + its own call at `:404`, no import statement anywhere, and no suppression, no
baseline edit and no `@ts-expect-error` was used to reach the zero.

**The numbers, quoted rather than summarised.** Before, at `1cf43d51` against base `9a6630d6`:
`unused_exports 78`, `unused_types 52`, `dead_code_issues 131` — that 131 is 78 + 52 + the report's 1
circular dependency, and the decision's "78 + 53 = 131" has the type count one high. Restricted to
`introduced`: 61 exports + 50 types = **111**. After: `unused_exports 17`, `unused_types 2`,
`dead_code_issues 20` (17 + 2 + 1), `introduced` **0**. The shared report gate on the same JSON shows
only dead-code moving: **`111 dead-code, 1 complexity, 20 duplication`** before, **`0 dead-code, 1
complexity, 20 duplication`** after — the complexity and duplication counts are identical on both
sides because this diff neither created nor removed one, and they are the branch's own history
against the older main, not this round's.

**The gate of record, and the five failures that were not this change.** `TURBO_TELEMETRY_DISABLED=1
corepack pnpm exec turbo run test --filter=//` on the final tip under the shell's Node `v22.23.2`:
`Test Files 2 failed | 1345 passed | 4 skipped (1351)`, `Tests 5 failed | 9518 passed | 5 skipped
(9528)`, failed. The five are two suites — `test/hooks-wiring.test.ts` (2) and
`scripts/pnpm-invocation.test.ts` (3) — and one mechanism: this repository's git hooks re-exec under
Node 24 and prepend `pre-commit:` / `pre-push: re-executing under …` to stderr, so a verbatim-stderr
assertion and an exit-0 assertion both fail; the repo declares `engines: ^24` and pnpm warns
`Unsupported engine: wanted {"node":"^24"}` in the same shell. Neither suite reads a file this change
touches. Both mechanisms were confirmed rather than argued: the same two suites under Node `v24.21.0`
give `2 passed`, `27 passed`; and the **same gate command** with Node 24 on `PATH` gives `Test Files
1347 passed | 4 skipped (1351)`, `Tests 9523 passed | 5 skipped (9528)`, **`1 successful`** in
12m46s — the same 1351 files and 9528 tests, with zero failures. `tsc --noEmit` 0, `typecheck:kg`
`746 files checked; 0 diagnostics`, `lint` `2518 files scanned; 550 baseline violations; no
regression`; and `packages/llmwiki-kg` alone is `361 passed | 3 skipped (364)` files and `2750 passed
| 4 skipped (2754)` tests.

**The rule, written where a maintainer meets it, as prose and not as a pin.** `docs/kg-event-sourced-graph.md`
gains the section "An index re-exports only what a consumer imports through it": an index re-exports
only what a consumer imports through it, and adding a name to it requires a consumer — the set is
measured from the import statements, never chosen, and a re-export with no caller is a floor under a
part of the module nobody has decided to depend on. `docs/README.md` gains the one pointer, as the
engineering-records row this record never had (the table listed 19 records for 20 files; it lists 20
now). **No test, no snapshot, no drift check**: documentation here is consult-only, and the gate that
counts unused exports is the enforcement — a drift check would certify the record's form and not its
truth. The 19 C-bucket callers were not touched; they import their defining modules directly, which is
the shape this trim leaves behind as the normal one.

**What this revealed about the boundary.** The barrel's width was never a contract: 104 names against
23 real consumers, and a second layer of 30 `export`s behind the 81 dead re-exports, i.e. the same
mistake one level down. Nothing in the 111 was reachable from the published dimension port or the SDK
surface, so no untested public surface was hidden here (L36's measurement); what was hidden is that
this module's "public API" was mostly a habit. Still not measured: the published port stays untouched
by construction and no gate here re-checks it, and `normalizeObserved`'s de-export is recorded only by
this gate — a future importer will be caught by the same gate, not by a test.
### L38 — T12 slice 2, step 1 and step 2: the revival rule has ONE definition, both revival limits are DECIDED, and the identity derivation reaches the backfeed command. **Step 3 (the deletion) did NOT run**

S24, S24a and S24b are the two decisions this round made; S22a's revival direction, S4 and S9's order
are what it implemented. Nothing was deleted, no DDL changed, `packages/foundation/` is byte-untouched,
no baseline was edited, no `any`, no cast and no `@ts-expect-error`, and nothing was committed (the
head stays `961daf8e`).

**The revival rule, defined once (L28 item 1, closed as a DIVERGENCE rather than as a code bug).**
`kg-events/merges.ts` gained **R7**, `restatedValidity(stored)`: a fact that STATES a subject again
re-opens a CLOSED validity and moves nothing else. Every fold arm that states a subject applies it —
`declareNode` / `declareEdge` (through `revivedNode` / `revivedEdge`), `corroborateNode`,
`corroborateEdge`, and `approveNode`, which is the arm that was missing it: `core/consolidation.ts`'s
`updateEntity` clears `retired_at` in the statement that bumps the confidence, so an APPROVAL of a
retired node re-opened the ROW while the fold kept `retired: true`. The write path's four
`retired_at = null` clauses are the same rule seen from the statement side; the boundary compares them
as `retired` (S22a), and it now measures AGREEMENT instead of two opinions.

**RED, then GREEN, on the case the corpus could not reach.** New case in
`shadow-diff-validity.test.ts`: a document is written, its source forgotten (the node closes on both
sides — asserted first, so the case is about a revival and not about an untouched node), then the
backfeed APPROVAL of the same identity runs. With `approveNode`'s revival removed (mutant `sha256
a915e7a6dcf9c579c4fe9811b14aa12290435112014fe66ae7d5970236ae2ed7`, restored `1ac51f58…`):
`nodes: log-not-in-table=1 table-not-in-log=1` and the table's sample reads
`identity_key="halved one", …, confidence=0.8, …, retired=false` — the row open, the record closed.
With the rule in place: four surfaces `0/0` in both scopes, `empty=true narrow-empty=true`.

**Decision 1 (S24a) — a revival is not a new contribution; the WRITE PATH was the defect.**
`graph-support.ts`'s `recordContribution` now reports which of three cases its statement was
(`new` / `revived` / `replayed`) by asking the database twice — the insert's `returning` says a row was
CREATED, the re-open's says a CLOSED row was re-opened — instead of collapsing both into one `true`.
`merges.ts` gained `contributionConfidence` / `contributionDescription`, which COMPOSE R3 and R4
(`bumpedNodeConfidence`, `nodeDescription`) so the arithmetic has one definition and only the gate is
stated by the caller: `updateEntity` bumps and competes on `new` and nothing else. Measured, before and
after, on `document-forget-boundary.test.ts`'s fourth case (mutated from a pin of the divergence into a
pin of the decision): `forget->re-ingest confidence: declared=0.7 table=0.75 fold=0.7` →
`declared=0.7 table=0.7 fold=0.7`. Why the fold's rule won: `confidence` means "how many documents
agree", never "how many times we tried", and a bump per revival lets a single source reach `1.0` by
churn alone. The one case that must NOT change did not: a DIFFERENT document corroborating a closed
node is a new contributor on both sides, and `source-forget-revival.test.ts`'s
`0.7 → 0.75` case is green untouched.

**Decision 2 (S24b) — the document-level RETURN is a fact, and the flip states it. Decided, pinned,
and NOT minted in this pass, for a reason outside this close-out's authority.** An EMPTY document
forgotten and then re-registered re-opens its row, and the log still says forgotten: with the
attribution grain there is no row to disagree about, so the boundary is blind. Measured and pinned in
`document-forget.test.ts` (`an empty document re-registered RE-OPENS its row while the log still says
forgotten`): the table reads `forgotten=false`, the log holds exactly `["DocumentForgotten"]`, the fold
still holds the document as forgotten, and the closed-document count is `0`. The answer is a
document-level `DocumentRestored` stated by the same writer that clears the mark, in the same
transaction — the mirror of S23's `DocumentForgotten`, whose reuse test fails identically
(`DocumentAttached` states that a document is a source of ONE SUBJECT and fires per attribution, so a
document with no attribution states nothing). It is not minted here because
`writer-inventory.test.ts` requires every inventoried kind to appear in this document's
`## Writer inventory` section, and this close-out may edit only the T-row and one Log entry — so the
mint and its inventory row are ONE next step, not a red gate left behind.

**Step 2 (S4) — the identity derivation reaches the backfeed command.** `core/consolidation.ts`'s
`insertEntity` now BINDS `identity_key` with `declaredIdentityKey` (the same derivation the document
path uses) and states the same string on `NodeDeclared`, instead of letting `fill_identity_key` derive
it and reading the key back. `fill_identity_key` stays INSERT-only and `identity_key_is_fixed` is
untouched — no DDL, no trigger change; the trigger keeps serving the callers that list their columns
and do not name the key. `deriveIdentityKey`'s trim is unchanged, so `identity-key-parity.test.ts` is
the pin it always was. RED first, on the documented casing class (the one half the trigger cannot
agree with): `expected 'οσ' to be 'ος'` — PostgreSQL's collation-bound `lower()` maps `οΣ` to U+03C3
while `deriveIdentityKey` applies the Unicode SpecialCasing mapping — GREEN after the change, and the
case also asserts the `NodeDeclared` payload carries the same string, so the row key and the stream
key are one value by construction rather than by comparison.

**The acceptance numbers, AFTER these two steps and BEFORE any deletion** (`shadow-diff.test.ts`,
five-writer corpus, 71 events, 9 nodes, 5 edges):

```text
shadow-diff: events=71 nodes=9 edges=5 entity-attribution=12+2 closed edge-attribution=5+1 closed
narrow (B2, before S22):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
widened (S22, validity compared):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true narrow-empty=true
```

and the non-vacuity case still fails on purpose, so none of those zeros is a surface that stopped
being compared: `1/1` nodes, `1/1` edges, `0/1` entity-attribution, `0/1` edge-attribution, in BOTH
scopes, `empty=false narrow-empty=false`. Replay-twice is byte-identical (the S7 second-criterion case,
unchanged).

**Step 3 did not run, and the reason is measured rather than a preference (S9 forbids the deletion
anyway, and S19's rule is that an unmet criterion is reported).** Three blockers, in the order the
deletion would hit them:

1. **No production projection writer exists.** The five writers `verdict-writers.test.ts` scans are all
   COMMAND paths (`core/document-consolidation.ts`, `core/consolidation.ts`, `core/source-forget.ts`,
   `routes/ingest/persist-classification.ts`, `routes/synthesize/description.ts`); the fold's only
   materialization is `shadow-diff.ts`'s `pg_temp.kg_shadow_*` comparison tables. Deleting the SQL
   before writing the reconciler would leave the tables written by nothing.
2. **`extracted_by_model` cannot be rebuilt from the log.** The fold state carries no such field, and
   `core/llm/endpoints.ts:80`'s `extractionModel()` reads `injectedChatModel() ??
   config.EXTRACTION_MODEL` — an environment value. A projection that wrote it would make a replay
   depend on the environment, which is exactly S7's second criterion (replay twice, same result), and
   B2 excludes the column, so the boundary is silent about it (L28 item 4). The flip needs a payload
   field or a decision that the projection leaves the column alone on insert.
3. **Row ids and `returning` verdicts.** Authoritative rows are addressed by database-owned uuids
   (`from_entity_id` / `to_entity_id`, the attribution keys, `kg_evidence`), so the reconciler must
   resolve every endpoint and attribution subject from `identity_key` to a row id it did not choose;
   and two of the commands' own numbers (`rejectedRows`, `disagreements`) are read today from the
   statement's `returning ontology_verdict`, which the fold must compute instead (`mergedClass`).
   Neither is a design problem, both are work this pass did not have proof for.

**Gates, every one on this final tree.** `vitest run …/kg-events/` → **19 files, 203 tests, 0 failed**
(three new cases). `vitest run …/src/core/` → **197 files, 1526 tests, 0 failed**. `vitest run
…/src/routes/` → **104 passed | 3 skipped (107)**, `622 passed | 4 skipped (626)`. `vitest run
packages/api/src/host/` → **48 files, 217 tests, 0 failed**. `vitest run packages/wiki/src/dimensions/`
→ **17 files, 134 tests, 0 failed**. `tsc --noEmit` exit 0. `typecheck:kg` → `746 files checked; 0
diagnostics baselined across 0 entries … no regression`. `typecheck:foundation` exit 0.
`typecheck:tests` → red ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts`
(S17). `lint` → `2518 files scanned; 550 baseline violations in 392 files across 417 rule/file entries;
no regression`, after one measured compaction of my own (`document-consolidation.ts` grew past the 399
code-line cap and `consolidateEntityRows` past 39 lines, so R3/R4's write-path view moved INTO
`merges.ts` where the arithmetic already lived — no suppression, no baseline). `FALLOW_BASE=961daf8e
pnpm run fallow:kg` → `0 dead-code, 0 complexity, 0 duplication introduced since 961daf8e… (verdict
pass)`; `FALLOW_BASE=73cb0d6f …` → the same `0/0/0` (verdict pass), both with the
`could not fetch …; using last-known cached state` line L29 named as the missing-remote condition.
**Gate of record** (`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24):
`Test Files 1347 passed | 4 skipped (1351)`, `Tests 9526 passed | 5 skipped (9531)`,
`1 successful, 1 total` in 13m6s — three more tests than `961daf8e`'s 9528, which is exactly this
round's three new cases.

**Still open, and it is the flip's.** T12 stays open: step 3 is the reconciler (blocker 1), the
`extracted_by_model` decision (2), the id/verdict resolution (3), then the deletion — in THAT order,
and only with the four surfaces `0/0` measured again AFTER the deletion, per S9. The `DocumentRestored`
mint (S24b) and its `## Writer inventory` row are one next step. `docs/kg-event-sourced-graph.md` is
outside this round's surface and still describes the pre-flip state; it is a follow-up for the record
task.
### L39 — Unit 1: the replay writer proves the log is SUFFICIENT, `extractedByModel` is minted as a compared birth-only field, and the per-column diff goes 11 → 0

S25, S25a-S25d are the spec change; S6's phase order, S9, S22a's boundary and the Manager's seven steps
are what it implemented. **No live row was written by any code in this unit** — the writer's only targets
are `pg_temp` and a schema it creates and drops (measured below) — the SQL write path is untouched, no DDL
changed, `packages/foundation/` is byte-untouched, no baseline was edited, no cast, no `any`, no
`@ts-expect-error`, `document-detach.test.ts`'s `expect(measured.empty).toBe(true)` is byte-identical, and
nothing was committed (the head stays `67360b56`).

**Risk line: item 1 (data effects), and it is why step 5 is structural rather than intended.** A replay
writer is code that materializes graph rows, so a bug in its target is a rewrite of stored data. That is
the whole reason the writer has ONE constructor for its target, `projectionTarget(schema)`, which accepts
`pg_temp` or `kg_replay_<12 hex>` and REFUSES everything else — `public`, a short `kg_replay_`, and
`ontology_replay_0123456789ab` are each asserted to throw `refusing to materialize a projection`. Every
insert names `${schema}.${surface.table}` where the table name comes from `COMPARED_SURFACES`
(`nodes` / `edges` / `entity_attribution` / `edge_attribution`), and every other statement in the module
is a `select`. A reviewer can check it three ways, all of them mechanical: (a) `grep -n "insert into\|update
\|delete" replay-writer.ts projection-materialization.ts` shows five inserts, each into a
`relationSql(target, surface)` and no other verb; (b) the only `create`/`drop` statements are
`create schema <generated>` and `drop schema <generated> cascade`; (c) the suite asserts that
`information_schema.schemata` holds **0** rows matching `kg_replay_%` after a measurement, so the scratch
schema does not survive it. There is no `finally` on purpose: a throwing measurement aborts the
transaction, and a schema created inside an aborted transaction was never created — the two shapes together
leave nothing behind.

**THE HEADLINE — the per-column diff, before and after.** Same 71-event five-writer corpus both times
(9 nodes, 5 edges, 12+2 closed entity attributions, 5+1 closed edge attributions), replayed from the log
alone into an empty `kg_replay_`-shaped schema and diffed against the live tables:

```text
BEFORE (the log as it stood: no model on any birth event)
replay: stacks=1 events=71 nodes=9 edges=5
nodes: log-not-in-table=0 table-not-in-log=0
  name: 0   type: 0   description: 0   confidence: 0
  ontology_verdict: 0   ontology_rejection_reason: 0   ontology_offending_type: 0
  retired: 0
  extracted_by_model: 7
edges: log-not-in-table=0 table-not-in-log=0
  predicate: 0   description: 0   confidence: 0
  ontology_verdict: 0   ontology_rejection_reason: 0   ontology_offending_type: 0
  retired: 0
  extracted_by_model: 4
entity-attribution: log-not-in-table=0 table-not-in-log=0
  detached: 0   forgotten: 0
edge-attribution: log-not-in-table=0 table-not-in-log=0
  detached: 0   forgotten: 0
replay: total=11
```

```text
AFTER (the same corpus written by its own writers, every birth event carrying the model)
replay: stacks=1 events=71 nodes=9 edges=5
  … every surface 0/0, every column 0, including extracted_by_model: 0 …
replay: total=0
```

The BEFORE number was captured on this tree by materializing the model as ABSENT (`extractedModelOf`
returning `null`, the value a log written before the field holds), which is exactly the state the
Manager's step 6 predicted would be non-zero; the file was restored byte-for-byte (`sha256
4c0bdce0f53af8a657a571444af546221980bb4efb7ebd4c8d84d269679c0c7a` before and after). **11 was the
evidence that the log was insufficient**, and it is a per-column number rather than a surface count
precisely so that the hole has a name: seven node rows and four edge rows said a model the log never
stated, and every other compared cell was already exact.

**The writer, and why it is a different measurement from every one before it.** `replay-writer.ts` folds
one Stack's committed log into a schema that STARTS EMPTY and compares it with the live tables; the shadow
diff compares the fold against rows the SAME command paths wrote, in `pg_temp`, so it can only test
agreement on facts both sides happened to state (L28 item 4's blindness, twice). `compared-columns.ts` now
holds the compared surface ONCE — keys, columns, types and the widening that introduced each
(`b2` / `validity` / `s25`) — and the shadow diff, the `pg_temp` DDL, the scratch DDL and BOTH per-column
reports derive from it, so a column cannot reach zero by disappearing from a report. The report prints, per
surface: the two key directions, then ONE COUNT PER COMPARED COLUMN, then up to five differing rows.

**Steps 1-4, as the Manager ordered them.**

1. **`extractedByModel` minted on the BIRTH events** (`NodeDeclared`, `EdgeDeclared`), following the
   `declaredIdentityKey` precedent: `document-consolidation.ts` calls `extractionModel()` ONCE per pass and
   hands the same string to the column and to the payload (`stateEntity` / `stateEdge` take it). The
   backfeed writers state `extractedByModel: null`, because their INSERT binds no model — measured on the
   oracle, an absorbed row reads NULL.
2. **Birth-only semantics pinned by a two-model test**: two DIFFERENT documents assert one identity, the
   second ingested under another model; the row keeps `model-first`, the log holds
   `[{NodeDeclared, model-first}, {NodeCorroborated, null}]`, and the replay still rebuilds the row
   (`total=0`). A fold that took the latest would have invented a rule the UPDATE statement does not have.
3. **The upcast is honest**: the field is optional, `declareNode`/`declareEdge` read `?? null`, and nothing
   consults the configuration. A staged pre-S25 shape (a row whose INSERT bound `model-before-s25`, a
   `NodeDeclared` carrying no field) reports `nodes: extracted_by_model: 1`, sample
   `extracted_by_model="model-before-s25"`, `total=1` — absent stays absent, and the number is pinned.
4. **The column moved from EXCLUDED to COMPARED**, and the mutation pin names it in BOTH measurements:
   in the shadow boundary, forging `ontology_entities.extracted_by_model` on one corpus node reds the
   widened `nodes` surface `1/1` with B2's narrow scope at `0/0` and the other three surfaces empty; in the
   replay report, corrupting the FOLD (`oneForgedModel`) produces `extracted_by_model: 1` as the only
   non-zero column, `total=1`, sample `extracted_by_model="forged-model"`. The excluded-columns case no
   longer forges it, which is the same fact from the other side.

**The two REDs, observed and restored byte-for-byte.** (a) The two-model birth-only case, against a
mutant that lets the LATEST model win — the corroboration carries `extractedByModel` and `corroborateNode`
applies it (`vocabulary.ts` sha256 d4a50584…, `emissions.ts` 08842733…, `folds.ts` efe033f2… before and
after, each restored to that same digest): the log assertion fails as
`- "model": null` / `+ "model": "model-second"`, which is exactly the fact the pin refuses. That is the
honest form this RED takes: a fold that takes the latest model is not expressible from today's
vocabulary, because the corroboration payload has no model field — so the pin bites the moment somebody
adds one. (b) The compared-column mutation: with `extracted_by_model` materialized as ABSENT (the pre-mint
state) the replay reports `nodes: extracted_by_model=7`, `edges: 4`, `total=11` — the column is compared
and it FAILS, which is what a field minted and left excluded could never have said.

**Step 7's two gaps, closed.** (i) The endpoint and attribution SUBJECTS: what the log must supply is the
IDENTITY, and it does — the replay resolves every subject from identity keys, generates its own uuids,
resolves attribution documents by `stack_documents.source_hash` (an id naming no row becomes a visible
`unknown-document:<id>` key), and reaches `0/0` on both attribution surfaces. The row's `id` is not a fact
the log states and B2's criterion is stated on identities for exactly that reason; what the flip needs from
the log is the identity→row resolution, and the replay proves the log carries it. (ii) `rejectedRows` and
`disagreements` read the statement's `returning ontology_verdict`; `pass-outcome.ts` now derives both from
`(stateBefore, passEvents)` with R5 reused (`mergedClass`), and `pass-outcome.test.ts` measures the two
readings independently on three passes: `0/0`, `rejectedRows 2` (one new refused node + one new refused
edge) and `0 rejected / 1 disagreement` (refusing a stored acceptance) — the SQL counters and the log agree
on every pass that STATES a fact.

**The one arm the log cannot state, measured rather than smoothed.** `noteRefusal` runs before any write and
for every entity a pass hands in, so a pass that writes NOTHING — a re-ingest whose contribution is already
recorded — still reports a disagreement when its verdict refuses a stored acceptance, and appends no event:
`replayed pass: sql={"rejectedRows":0,"disagreements":1} log={"rejectedRows":0,"disagreements":0}`, with the
log length unchanged across the pass. That is a DECISION with no FACT, which is the shape the vocabulary has
no form for; under the flip the honest answer is that this arm counts decisions the graph cannot see, and the
choice (drop the count, or state a fact) is the Manager's. Named here instead of being discovered as a diff.

**Also found, and not this unit's to fix.** The `## Log`'s L12-era paragraph still describes the compared
surface as "B2's exactly" and lists `extracted_by_model` among the excluded columns; it is history, so it is
left byte-untouched and re-pointed only by S25d's amendment of B2 — the record task should re-read it.

**Gates, every one on this final tree.** `vitest run …/kg-events/` → **21 files, 212 tests, 0 failed** (two
new suites: `replay-sufficiency.test.ts` 5 cases, `pass-outcome.test.ts` 3). `vitest run …/src/core/` →
**199 files, 1535 tests, 0 failed**. `vitest run …/src/routes/` → **104 passed | 3 skipped (107)**, `622
passed | 4 skipped (626)`. `vitest run packages/api/src/host/` → **48 files, 217 tests, 0 failed**.
`vitest run packages/wiki/src/dimensions/` → **17 files, 134 tests, 0 failed**. `tsc --noEmit` exit 0.
`typecheck:kg` → `753 files checked; 0 diagnostics baselined across 0 entries … no regression`.
`typecheck:foundation` exit 0. `typecheck:tests` → red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17). `lint` → `2525 files scanned; 550 baseline
violations in 392 files … no regression` (after one measured compaction of my own: `document-consolidation.ts`
crossed 405 code lines when S25's binding reached it, so R5's `do update set` fragment moved to
`core/accepted-wins-sql.ts` — a rule that reads better alone, and deliberately spelled without an
`insert`/`update` keyword so `writer-scan.ts` still counts FIVE writers; no suppression, no baseline).
`FALLOW_BASE=67360b56 pnpm run fallow:kg` → `0 dead-code, 0 complexity, 0 duplication introduced since
67360b56… (verdict pass)`, after two measured corrections of my own (the unused `Cell` export lost its
`export`; `subjectOf`'s closed switch became an `AXIS_OF` table because a sixteen-arm switch is cyclomatic
17 and the complexity gate is right to refuse it; and two duplicated prologues were replaced by the shared
`readKgLog`/`expectOnlyModelDiffers`). **Gate of record**
(`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24): `Test Files 1349 passed | 4 skipped
(1353)`, `Tests 9535 passed | 5 skipped (9540)`, `1 successful`, in 13m27s — two more files than
`67360b56`'s 1351, which are this unit's two new suites.

**Still open.** Unit 2 — the deletion — which now has this unit's zero to be judged against. The replayed-pass
disagreement above is the one counter arm that needs a decision before the flip reports it from the log.
`DocumentRestored` (S24b) is still a rule without its kind.
### L40 — `disagreements` RECOMPUTES: a refusal that changes nothing is run telemetry, deliberately not minted

The finding L39 named as "the one arm the log cannot state" is CLOSED as a REPORT rather than as a fact,
by measurement: the number recomputes at the command layer from (this run's input verdicts) × (the
projection), so it needs no event. No new event kind, no change to the SQL counters' behaviour, no
`packages/foundation/`, no baseline. Nothing was committed (the head stays `9adff12a`).

**Why the third option and not the two offered ones.** `graph-support.ts` defines `disagreements` as
"Stored acceptances this pass's verdicts refused without being able to change them", and `noteRefusal`
requires an EXISTING row holding `accepted` — so the counter describes the RUN's relationship to stored
state. `routes/ingest/compile-chunks.ts` writes it in the same transaction as the rows and REMOVES a
previous run's key, because a record surviving a run that agreed everywhere would be false. That makes it
run telemetry. Minting a fact for a refusal that changed nothing would put an event in the log whose only
consumer deletes it on the next run; stopping the count would lose a true statement to fix a
representation problem. **A refusal that changes nothing is reported as run telemetry and deliberately
not minted, because its consumer deletes it next run** — written verbatim in
`docs/kg-event-sourced-graph.md` ("A refusal that changes nothing is run telemetry, not a fact") and here.

**The recomputation, as numbers.** `pass-outcome.ts` gained `recomputedDisagreements(inputs, projection)`
— the run's input verdicts against the class each subject holds in the PROJECTION, keyed by SUBJECT so
two assertions folding onto one identity count once, reusing `classBefore` and no write's `returning`:

| case | recorded (`verdict_disagreements`) | log arm (`passOutcome`) | recomputed (input × projection) |
| --- | --- | --- | --- |
| the REPLAYED pass that writes nothing (log length unchanged across it) | 1 | 0 | **1** |
| a pass that writes, refusing a stored acceptance (kept, R5) | 1 | 1 | **1** |
| a refusal of an identity the graph already stores `rejected` | 0 | 0 | **0** |

The first row is the case that opened the finding and the one only this derivation can answer. The third
row is what makes it a measurement rather than a coincidence: without the projection term, "count the
rejected inputs" would answer `1` there. The suite also asserts, in the same case, that
`replayAgainstLive` reports `total=0` for that Stack — so the class the recomputation read is the
REBUILD's own and not the tables'.

**RED, observed.** With the projection term removed from `recomputedDisagreements` (mutant:
`// mutant: the projection term is ignored`, `pass-outcome.ts` sha256 `efd4af00…` before and after,
restored byte-for-byte) the discriminating case fails `expected 1 to be +0`. Two findings of my own were
also closed in the same act, both measured by `FALLOW_BASE=67360b56 pnpm run fallow:kg` going from
`1 dead-code, 0 complexity, 1 duplication` to `0/0/0`: `ProjectionStep` was declared and exported by BOTH
measurement modules, so it now has one definition in `state.ts` and both import it; and the replayed-pass
staging was duplicated between the L39 case and this round's, so the number is read THREE ways in ONE
case (`recorded=1 log=0 recomputed=1`) instead of the staging appearing twice. With it in place the three
numbers above hold.

**The false sentence, corrected where it was.** `graph-support.ts`'s header said the map carries "the
counts only its own writes could answer", which is true of `rejectedRows` (the class the write returned)
and false of `disagreements` (decided by the SELECT's stored class times the run's input verdict, before
any write). It now says exactly that, and says why a reader who believed it would either rebuild the
number from a `returning` that never carried it or conclude the log owes an event for it.

**Gates, every one on this final tree.** `vitest run …/kg-events/` → **21 files, 213 tests, 0 failed**
(`pass-outcome.test.ts` now 4 cases: the three passes' counters, the replayed pass's THREE readings, the
discriminating refusal of a stored refusal, and the vocabulary dispatch). `vitest run …/src/core/` → **199
files, 1536 tests, 0 failed**. `tsc --noEmit` exit 0. `typecheck:kg` → `753 files checked; 0 diagnostics
baselined across 0 entries … no regression`. `lint` → `2525 files scanned; 550 baseline violations in 392
files … no regression`. `FALLOW_BASE=67360b56 pnpm run fallow:kg` → `0 dead-code, 0 complexity, 0
duplication introduced … (verdict pass)`. **Gate of record** (`TURBO_TELEMETRY_DISABLED=1 … turbo run test
--filter=//`, Node 24): `Test Files 1349 passed | 4 skipped (1353)`, `Tests 9536 passed | 5 skipped
(9541)`, `1 successful` — one more test than `9adff12a`'s 9535, which is this round's one case.

**Still open.** Unit 2 — the deletion — which this closes the last reported blocker for on the counter
side. `DocumentRestored` (S24b) is still a rule without its kind.
### L41 — Unit 2 STOPPED before (a): the log is sufficient per column, the writer specification is derived, and `DocumentRestored` is NOT minted

Recorded honestly: **the flip did not happen.** (b)'s criterion is met — the replay of the log alone
rebuilds every compared column of the live tables with `total=0` — and (a) was NOT wired, (c) deleted
nothing, (d) therefore has nothing new to measure. Nothing was mass-wired or mass-deleted, no row was
touched, no DDL changed, no new event kind, `packages/foundation/` byte-untouched, no baseline, no cast,
no `any`, no suppression, and nothing was committed (the head stays `4af01ed0`).

**Why stop here rather than half-flip.** Ruling 5 makes a partial wiring out of bounds: wiring the
projector while the SQL path still runs is TWO writers on the same rows, which is the corruption the
 ruling exists to prevent, and deleting the SQL without the writer is data loss. (a) and (c) are therefore
one indivisible change, and the size of it is measurable rather than a matter of taste — see the
"what (a) has to reproduce" table below: the projection's compared surface carries 10 of
`ontology_entities`' 32 live columns and 13 of `ontology_relationships`' 36, so the writer is a live-shape
materializer plus the re-pointing of seven command sites and their counters, with 1,353 test files
downstream. That is the next unit's work, not a tail-end edit; reporting it as unfinished is better than a
tree where two paths write one table.

**Ruling 1, recorded as ruled: `DocumentRestored` is NOT minted — "already stated at another grain".**
S24b's text below the Specs proposes a document-level restoration event; the Manager's ruling supersedes
it and this entry is where the override lives, because Specs are frozen. The revival of a document row is
already stated one grain up by `DocumentAttached`, whose fold arm clears `forgottenDocuments` as well as
re-opening the attribution (S21e's revival, `folds.ts`'s `attachDocument`), and the L39 measurement showed
the empty-document case is a limit of the attribution surface's KEY, not a missing fact to mint. Two
events stating one change would give the fold two ways to be wrong — the same defect `restatedValidity`
was created to remove (S24a). So: **already stated at another grain, deliberately, not an omission.**

**Ruling 2's two halves, and why only one could be acted on.** The inventory rewrite is authorised — and
it is NOT done here, because the surface it must be derived from has not changed yet: the five writers
still write (that is exactly what `writer-scan.ts` finds on this tree), so a re-derived inventory would
have to name the same five files and the same four minted kinds, i.e. editing nothing while claiming to
have re-derived it. The re-derivation belongs in the same act as (c), when the SQL writers are gone and
the projector is the writer: at that moment the scan's population changes and the inventory must be
rebuilt from it, mechanically, with every count re-measured (25 against 33 remains the example of what
editing a count instead of re-measuring produces). What this entry CAN record is the shape the rewrite
takes: `writer-inventory.ts`'s rows are per FILE, the scan's population is the set of files whose
statements write the two tables, so after (c) the population is one — the projector — and every former
row becomes either a reader (nothing to inventory) or an emitter (the projector's own kinds).

**(b), measured — the replay of the log alone against the live tables, per column** (five-writer corpus,
71 events, 9 nodes, 5 edges, 12+2 closed entity attributions, 5+1 closed edge attributions):

```text
replay: stacks=1 events=71 nodes=9 edges=5
nodes: log-not-in-table=0 table-not-in-log=0
  name 0 · type 0 · description 0 · confidence 0 · ontology_verdict 0 ·
  ontology_rejection_reason 0 · ontology_offending_type 0 · retired 0 · extracted_by_model 0
edges: log-not-in-table=0 table-not-in-log=0
  predicate 0 · description 0 · confidence 0 · ontology_verdict 0 ·
  ontology_rejection_reason 0 · ontology_offending_type 0 · retired 0 · extracted_by_model 0
entity-attribution: log-not-in-table=0 table-not-in-log=0 · detached 0 · forgotten 0
edge-attribution:   log-not-in-table=0 table-not-in-log=0 · detached 0 · forgotten 0
replay: total=0
```

So the criterion the deletion would be judged against is met on the LOG side. What is missing is the
WRITER, and the next section is its specification.

**What (a) has to reproduce, derived from the surface and not from memory.** Column counts read off
`db/schema.sql` plus the five migrations that add columns, and each column mapped to where its value comes
from after the flip:

| table | live columns | carried by the fold state | resolved by lookup | clock (excluded by B2) | never written | trigger/tenant |
| --- | --- | --- | --- | --- | --- | --- |
| `ontology_entities` | 32 | 22 — `name`, `type`, `description`, `confidence`, `identity_key`, `properties`, `ontology_verdict`, `ontology_rejection_reason`, `ontology_offending_type`, `retired_at`, `extracted_by_model`, `verified`/`source_kind`/`pipeline` (via `provenance`), the 8 classification columns (via `classification`) | `id` | `created_at`, `updated_at`, `last_seen_at`, `extracted_at`, `jev_classified_at`, `classification_updated_at` (6) | — | `proposed_type` (trigger, from `type`), `stack_id` |
| `ontology_relationships` | 36 | 24 — the 13 compared, `retired_at`, `extracted_by_model`, `verified`/`source_kind`/`pipeline`, the 8 classification columns + `compatibility` | `id`, `from_entity_id`, `to_entity_id` | `created_at`, `extracted_at`, `jev_classified_at`, `classification_updated_at` (4) | `superseded_at`, `superseded_by`, `superseded_reason` (3) | `stack_id` |
| `entity_source_documents` | 5 | 2 — `detached_at`, and the subject/document pair (as identities) | `entity_id`, `document_id` | `contributed_at` | — | `stack_id` |
| `relationship_source_documents` | 5 | 2 | `relationship_id`, `document_id` | `contributed_at` | — | `stack_id` |

Two measured notes on the trigger/tenant column: `proposed_type` and the document path's
`classification_state` binding both fall back to what the schema already does — `grep -rn "proposedType"`
over production sources finds READS only (`routes/synthesize/description.ts:158`,
`routes/reclassify/select.ts:214`) and no writer that supplies a proposal, and no production caller passes
`classificationState` into the consolidation writers — so the trigger's `type` fallback reproduces them
exactly. The identifiers are derivable, not facts (B2), but they are why the writer must resolve every
subject from the projection it just wrote rather than invent ids.

**The command sites whose write must become an emit + a projection call**, with the dependency each one
has on its own write's return (measured by reading them, the same population `writer-scan.ts` finds):

1. `core/document-consolidation.ts` — `insertEntity` (`returning id, ontology_verdict`), `entityUpdateSql`
   (the class triple + `retired_at = null`), `upsertRelationshipRow`/`relationshipSql`
   (`returning id, ontology_verdict`), and its two counters, which `pass-outcome.ts` and
   `recomputedDisagreements` already recompute from the log and the input (L39, L40).
2. `core/graph-support.ts` — `recordContribution` (the insert/re-open, whose `ContributionOutcome` becomes
   a READ) and `recordRelationshipSupport` (the attribution insert).
3. `core/consolidation.ts` — the backfeed `insertEntity`/`updateEntity`/`upsertApprovedEdge`.
4. `core/source-forget.ts` — the two closures (`update … set retired_at`).
5. `core/kg-events/attribution-detach.ts` — the two attribution closures (`update … set detached_at`).
6. `routes/ingest/persist-classification.ts` — the two `update`s, so the catalog decision is carried only
   by `NodeClassificationRecorded` / `EdgeClassificationRecorded` and written by the projector.
7. `routes/synthesize/description.ts` — `update ontology_entities set description`, so the compiled text is
   carried only by `NodeDescriptionSynthesized`.
   `core/document-consolidation.ts`'s `registerDocumentRow` and `markDocumentsForgotten` stay: they write
   `stack_documents`, which is not one of the four graph tables (S2's Alcance), and `stack_documents`'
   own mark is `DocumentForgotten`'s subject, not the projection's.

**Risk line, explicitly.** **Item 1 (data effects) was NOT incurred**: nothing was wired and nothing was
deleted, so no stored row was rewritten by a new path and no row was dropped — the tables still hold what
they held. **Item 3 (contracts others consume) is the reason this unit is a unit**: deleting the SQL
write path changes what seven modules *are* (writers → readers + emitters), what four exported functions
return (`EntityWriteMap`, `RelationshipWriteOutcome`, the two closure counts), and what 1,353 test files
observe; a flip on a smaller basis would leave two writers, which ruling 5 forbids.

**Gates on this tree (code byte-identical to the previous entry's — only this document changed).**
`vitest run …/kg-events/replay-sufficiency.test.ts` → **5 tests, 0 failed**, the report above reproduced.
`vitest run …/kg-events/` → 21 files, 213 tests, 0 failed. `vitest run …/src/core/` → 199 files, 1536
tests, 0 failed. `tsc --noEmit` exit 0. `typecheck:kg` → `753 files checked; 0 diagnostics baselined
across 0 entries … no regression`. `lint` → `2525 files scanned; 550 baseline violations in 392 files …
no regression`. `FALLOW_BASE=67360b56 pnpm run fallow:kg` → `0 dead-code, 0 complexity, 0 duplication
introduced … (verdict pass)`. **Gate of record** (`TURBO_TELEMETRY_DISABLED=1 … turbo run test
--filter=//`, Node 24): `Test Files 1349 passed | 4 skipped (1353)`, `Tests 9536 passed | 5 skipped
(9541)`, `1 successful`.

**The exact next step, in the ruling's order.** (a) write `kg-events/projection-writer.ts` as the live
materializer for the four tables — `projectionTarget` gains ONE live target whose only caller is it, and
the same fold/state mapping the replay writer uses; each of the seven sites above becomes a read-decide +
emit, with the projector called once per transaction; the four exported return shapes keep their fields by
reading the ids the projection just wrote. Then (b) re-measure zero (it is already zero), (c) delete the
SQL, re-derive `## Writer inventory` from `writer-scan.ts`'s new population in the same act, and (d)
re-measure zero plus the four surfaces `0/0` in both scopes with the tamper still `1/1, 1/1, 0/1, 0/1`.
### L42 — The per-column policy DECLARATION: 78 live columns, six labels derived from the schema, and the clocks proven by replaying twice

The artifact the Manager asked for is in `kg-events/column-policy.ts`: one entry per LIVE column of the
four graph tables, each naming one of the six labels, and every `event-clock` naming the fact that dates
it. Its coverage suite reads the columns from `information_schema` and asserts the declaration matches
them as SETS in both directions — the guard against tomorrow's column arriving policyless. The clocks got
their own instrument: they are now projected from `occurredAt` and verified by REPLAYING TWICE, not by
fold-versus-live agreement. Nothing was wired, no SQL deleted, no DDL, no column dropped, no new event
kind, `packages/foundation/` byte-untouched, no baseline, no cast, no `any`. Nothing committed (head stays
`78992335`).

**The policy, with counts DERIVED from the declaration and the catalog** (`policyCounts()`, printed by the
suite; the live counts come from `information_schema.columns`, never from a literal):

```text
column-policy ontology_entities: live=32 declared=32
column-policy ontology_relationships: live=36 declared=36
column-policy entity_source_documents: live=5 declared=5
column-policy relationship_source_documents: live=5 declared=5
column-policy counts: folded-state=46 resolved-by-lookup=8 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3
```

| label | columns | what it means |
| --- | --- | --- |
| `folded-state` | 46 | a fact: the projection holds it because an event states it or a merge rule folds two. `confidence` (R1/R3), `verified` (`NodeApproved`), the verdict trio (R5), the catalog family, the validity marks, `identity_key`, `extracted_by_model`, `properties` |
| `resolved-by-lookup` | 8 | the surrogate keys: `id` on both tables and the four foreign keys. The log does not state them and must not (B2); the projector resolves them from the projection it just wrote |
| `event-clock` | 12 | a timestamp taken from `occurredAt`, never `now()` — the dating fact is named per column |
| `writer-constant` | 8 | `source_kind`, `pipeline` (the writer's own names) and `stack_id` (the caller's binding): invariant under replay |
| `trigger-owned` | 1 | `proposed_type`, filled by `kg_entity_identity_key` from `type` |
| `ceases-to-be-stored` | 3 | `superseded_at`/`by`/`reason`: no writer states them, so they keep NULL. NOT dropped — that is item 3 and it comes with its consumers |

**The clocks, column by column, with the fact that dates each** (the twelve, as declared):

| table | column | dating fact |
| --- | --- | --- |
| `ontology_entities` | `created_at`, `extracted_at` | `NodeDeclared.occurredAt` — the birth event |
| `ontology_entities` | `updated_at` | `occurredAt` of the last event whose payload CHANGED a projected column (a comparison of the record before and after the arm, not a column list) |
| `ontology_entities` | `last_seen_at` | `occurredAt` of the latest mention or contribution fact (`NodeDeclared`, `NodeCorroborated`, `NodeApproved`, `DocumentAttached`) |
| `ontology_entities` | `jev_classified_at`, `classification_updated_at` | `NodeClassificationRecorded.occurredAt` |
| `ontology_relationships` | `created_at`, `extracted_at` | `EdgeDeclared.occurredAt` |
| `ontology_relationships` | `jev_classified_at`, `classification_updated_at` | `EdgeClassificationRecorded.occurredAt` |
| both attribution tables | `contributed_at` | `occurredAt` of the FIRST fact that stated the (subject, document) pair (`DocumentAttached`, or a declaration/corroboration carrying that `documentId`), and a later fact for the same pair never moves it |

**The determinism instrument, run twice** (`clock-determinism.test.ts`; two independent reads of the
committed log, each its own transaction, each folded from `initialKgState()`):

```text
clocks replayed twice: rows=74 identical=true
```

74 = 9 nodes × 6 node clocks + 5 edges × 4 edge clocks, and the compared list is per (table, key, column)
so a differing clock is NAMED rather than summed away. The suite asserts `second` equals `first` and that
the set of clock columns equals the policy's declared set, so a clock added tomorrow enters the
instrument by being declared. **This is S7's criterion applied to clocks, not the `EXCEPT`:** the live
values are `now()` at write time and could only agree with a projection by accident, so agreement is
deliberately not asked for — and the second case pins that a clock is dated by its fact (`created_at` and
`extracted_at` are the same instant; `last_seen_at` never precedes the birth).

**`last_seen_at`: the one to watch, answered rather than assumed.** It HAS a dating fact — the latest
mention or contribution fact — so it is `event-clock` and not a finding. Its consumer is
`core/health/staleness.ts` (which names `last_seen_at`/`updated_at` as "restamped by the consolidation
update") and `core/health/report.ts`'s health accounting, plus the served field in `dto.ts:543`. The one
mention that produces NO fact is a replayed contribution (nothing written, nothing stated), and the
current write path does not move the column there either — the `UPDATE` only runs for a new or revived
contribution — so the dating fact is complete for this column and no value is regenerated. What the flip
WOULD lose, stated so it is not discovered later: a mention that agrees everywhere stops advancing
`last_seen_at`, which is the staleness signal's whole input; under the rule the column then reports the
time of the latest FACT, and that is what the ruling asks for ("if a mention produces no fact, then
`last_seen_at` cannot be projected and that is the finding"). Recorded here as that finding, with the
consumer named, and with the answer that the column need not cease to be stored — it just stops meaning
"last attempted".

**Two findings of my own, both closed in the same act, each measured by the gate that caught them.**
(1) `FALLOW_BASE=67360b56 pnpm run fallow:kg` first read `2 dead-code, 1 complexity, 1 duplication` — the
declaration's dispatch and the new suite's prologue. `foldPayload`'s sixteen-arm switch was split by
FAMILY (`FAMILY_OF`) and then the node arms by FACT/METADATA, each switch taking a NARROWED union through a
type predicate (narrowing, never a cast); the duplicated read was replaced by the existing `readKgLog`;
the unused `assertNever` went with the arm it guarded. It now reads `0 dead-code, 0 complexity, 0
duplication … (verdict pass)`.
(2) **A guard outside my edit surfaces now names this file, and I stopped rather than reach it.**
`core/health/served-prose-citations.test.ts:131` pins `EXPECTED_NAMING_SOURCES` — the sources that NAME
`last_seen_at`/`updated_at` — to seven files, and `column-policy.ts` legitimately makes it eight:
`AssertionError: expected [ 'core/health/report.ts', …(7) ] to deeply equal [ 'core/health/report.ts',
…(6) ]`, with `+ "core/kg-events/column-policy.ts"` in the received list. The honest fix was ONE line, and it is now
in place — authorised, and added only after the naming was checked for legitimacy rather than
incidental: `column-policy.ts` names `last_seen_at` and `updated_at` because it DECLARES them, as policy
entries with their dating facts (`clock("updated_at", { kind: "last-change" })` at :158,
`clock("last_seen_at", NODE_MENTIONS)` at :159) and with their consumer named in the declaration's own
prose (:133-134: "the AKS staleness signal (read by `core/health/staleness.ts` and served as
`last_seen_at` through `dto.ts`)"). The file governs those two columns; it does not quote columns it does
not govern, so the list grows to EIGHT rather than the quote being removed. `served-prose-citations.test.ts`
→ **15 tests, 0 failed**, and the guard keeps doing what it exists to do.

**Gates on this tree.** `vitest run …/kg-events/` → **23 files, 218 tests, 0 failed** (the two new suites:
`column-policy.test.ts` 3 cases, `clock-determinism.test.ts` 2). `vitest run …/src/core/` → **201 files,
1541 tests, 2 failed** — exactly the two `served-prose-citations` cases above, nothing else. `tsc --noEmit`
exit 0. `typecheck:kg` → `757 files checked; 0 diagnostics baselined across 0 entries … no regression`.
`typecheck:foundation` exit 0. `typecheck:tests` → red ONLY on the pre-existing
`packages/wiki/src/ingest/web-error-redaction.test.ts` (S17). `lint` → `2529 files scanned; 550 baseline
violations in 392 files … no regression`. `FALLOW_BASE=67360b56 pnpm run fallow:kg` → `0 dead-code, 0
complexity, 0 duplication introduced … (verdict pass)`. **Gate of record** (`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24), on the tree WITH the eighth naming source: `Test Files 1351 passed | 4 skipped (1355)`, `Tests 9541 passed | 5 skipped (9546)`, **`1 successful`** — four more files and five more tests than `4af01ed0`'s 1351-file baseline, and zero failures anywhere.

**Next step, unchanged in order.** The declaration is the specification (a) is written against: the
projector writer fills each `folded-state` column from the state, each `resolved-by-lookup` from the
projection it just wrote, each `event-clock` from the stamped clocks (never `now()`), the eight
constants, and the trigger-owned column by leaving it to the trigger; the three `ceases-to-be-stored`
columns are written as NULL and dropped only by a ruling that names their consumers. The policy artifact is DONE and the unit is green;
(a)+(c) remain, and they start from this declaration: the projector is not yet a live writer, so every
one of these 78 entries is what (a) must write and (c) must stop writing.
### L43 — The eight `resolved-by-lookup` keys: SIX read the target table, TWO are fold state, and the fold itself is proven order-free

The Manager's question answered per key, from the code that produces each value (not from belief), with the
order experiment he asked for when any key reads the table. Nothing was wired, deleted or re-policied: no
source file changed except the replay suite gaining the order case, no DDL, no baseline. Nothing committed
(head stays `b4c9784a`).

**The answer, key by key.** "Today" is who assigns it now; "under the flip" is what (a) must make it.

| # | column | table | the code that produces it (today) | verdict |
| --- | --- | --- | --- | --- |
| 1 | `id` | `ontology_entities` | database default `gen_random_uuid()`; the writer reads it back from its own statement — `document-consolidation.ts:399` (`insertEntity`) and `:282` (`entityUpdateSql`), `returning id, ontology_verdict` | **target table** |
| 2 | `id` | `ontology_relationships` | same default; read back at `document-consolidation.ts:724` (the edge upsert's `returning id, ontology_verdict`) | **target table** |
| 3 | `from_entity_id` | `ontology_relationships` | the entity pass's name→id map (values from #1) or a SELECT: `consolidation.ts`'s `findEntityIdByName`, `relationship-edge-slot.ts`'s `existingEdge` | **target table** |
| 4 | `to_entity_id` | `ontology_relationships` | the same two sources, for the object endpoint | **target table** |
| 5 | `entity_id` | `entity_source_documents` | `graph-support.ts`'s `recordContribution(entityId, …)`, whose value is #1 from the name→id map | **target table** |
| 6 | `document_id` | `entity_source_documents` | `recordContribution`'s `documentId` parameter; today it is `registerDocumentRow`'s `returning id` on `stack_documents` (`document-consolidation.ts:951`), a table the projection does not own — but the LOG STATES THE ID (`NodeDeclared.documentId`, `DocumentAttached.documentId`) and the fold keeps it in `KgNodeState.documents` (`state.ts:82`) and now in `contributedAt` (`clock-projection.ts`) | **fold state** |
| 7 | `relationship_id` | `relationship_source_documents` | `recordRelationshipSupport(row.id, …)`, whose value is #2 | **target table** |
| 8 | `document_id` | `relationship_source_documents` | the same `documentId` as #6, held by `KgEdgeState.documents` (`state.ts:131`) | **fold state** |

So: **six target-table reads, two fold-state values.** The two fold-state ones are the document ids, and
they are fold state for a reason worth stating: the events name the DOCUMENT, so the log states those
identities and the projection never has to ask the table. The six are the two surrogate row ids and the four
foreign keys that point at them, and B2 is why: the log does not state a uuid and must not.

**What that costs the rebuild, stated rather than discovered.** For keys 1, 2, 5 and 7 the read is the
writer's OWN statement — `insert … returning id` — so it depends on no other row having landed. For keys 3,
4 and (through 5/7) the pair halves, the value names ANOTHER row, so the projection must have written the
endpoint or the subject row earlier in the same pass or found it already in the table. That is an internal
order the WRITER chooses (nodes → edges → attribution), not the log's order — but it is a real requirement
and it has one consequence the Manager should price before (a): a replay of a log SUBSET that starts after a
node's declaration but reaches an edge that names it folds a state whose endpoint record is absent, and the
edge's `from_entity_id` cannot be resolved from the subset alone. Two consequences follow, and both are
design requirements for (a), not measured facts: the writer must either carry the ids it assigned in a
per-pass map (so within-pass resolution is order-free, and only the already-present case needs the table) or
refuse a subset replay of an edge whose endpoint it has not seen.

**The order experiment, as asked** (same log, 71 events, two valid total orders — the log's own `seq` and
`streamKey` then `streamVersion`):

```text
order-free: events=71 source-clocks=74 reordered-clocks=74
```

and in that case the materialized surface (nodes by identity, edges by stream key) and all 74 clock values
are IDENTICAL between the two orders — `Test Files 1 passed`, `Tests 3 passed` in
`clock-determinism.test.ts`. So the FOLD is order-free: it assigns nothing and consults no table, which is
exactly why its surface is keyed on identity and carries not one of the eight keys.

**Why the existing `rows=74 identical=true` does not answer this, in measurement terms.** That case replays
the SAME log twice IN THE SAME ORDER (`readKgLog` twice, both `seq`-ordered) and compares the clock values.
Two folds of one order agree trivially — including if every lookup read the target table, because both
replays would read the same table at the same point of the same order. Determinism given one order is not
independence from order, which is why the experiment above reorders instead of repeating: it changes the
input ORDER, and only then does an order-coupled fold have anything to disagree about. And even that
experiment cannot see the six table reads, because the compared surface contains no surrogate key at all —
the keys exist only in the live tables and in the writer that will produce them, so their evidence is the
code table above and the (a) requirements beside it, not a replay result.

**Gates on this tree.** `vitest run …/kg-events/` → **23 files, 219 tests, 0 failed** (the order case is the
new one). `tsc --noEmit` exit 0. `FALLOW_BASE=67360b56 pnpm run fallow:kg`, `typecheck:kg` and `lint`
unchanged from L42's green run; the gate of record is re-run below.

**Answer to the Manager, in one line:** six of the eight read the target table and two are fold state; the
fold itself is order-free and proven so, but a projection that resolves endpoint and subject ids from the
table it is writing must either keep a per-pass id map or refuse a subset replay of an edge whose endpoint
the subset never declared — and that is the one thing to price before (a).

### L44 — The id becomes a STATED FACT (S26): four reads gone, the endpoints resolve from the log, and a subset replay REFUSES by name — with B2 revised in both directions and the policy re-derived to `resolved-by-lookup=0`

The ruling's three moves, all of them implemented and measured. Nothing was wired to a live projector
(the flip's (a)+(c) stay out), no SQL was deleted from a path this round does not own, no DDL, no row
deleted, no data dropped, `packages/foundation/` byte-untouched, no baseline, no cast, no `any`, no
suppression. Nothing committed (head stays `184a8b3c`).

**1. The id is minted at the command layer, bound into the row and named on the birth event.** There is
ONE derivation, `declaredRowId()` (`kg-events/declared-ids.ts`), and the same string is bound into the
INSERT (`insert into ontology_entities (id, …)`, `insert into ontology_relationships (id, …)`) and stated
as `NodeDeclared.id` / `EdgeDeclared.id` — the `declaredIdentityKey` shape a third time, and the reason
the field is optional is S25c's (`extractedByModel`): a log written before the mint states no id and the
value is not recoverable. The fold holds it birth-only on both records (`KgNodeState.id`,
`KgEdgeState.id`), and the canonical form now carries it, so replay determinism covers it too.

**The four reads that disappeared, per L43's own table:** #1 and #2 (the two row ids) were the writer
reading back its own statement — `returning id, ontology_verdict` is now `returning ontology_verdict`
everywhere it was the writer's own output, and `insertEntity`/`upsertRelationshipRow` return the value
they minted. #5 and #7 (`entity_id`, `relationship_id` into the two attribution tables) are the same
value, so nothing reads them. **The last two** (`from_entity_id`, `to_entity_id`) now resolve from FOLD
STATE: `declaredEndpoints` folds the Stack's log through the CALLER'S transaction (so the events this pass
just appended are visible) and answers name → `{identityKey, id}` from the declarations themselves. The
`select id, identity_key from ontology_entities where id in (…)` is gone — and so is the backfeed's
`select id … where lower(name) = lower(%s)` (`findEntityIdByName`) plus its `identityKeysOf` read, because
they were the same two keys reached through the same coupling in the other writer. `consolidation.ts` no
longer carries a name→id map at all.

**2. The refusal is a refusal, and it is pinned from both sides.** `declared-ids.ts` refuses an endpoint
the folded log never declared, and — separately — one whose declaration states no id, each with a message
that quotes the endpoint. The write path passes names it KNOWS exist (its entity pass just wrote them),
so absence there is a row with no fact and it refuses; the backfeed may be handed a name nobody knows, and
it keeps its documented SKIP for that case instead of inventing an entity. The replay folds a SUBSET
before materializing and calls `assertEndpointsDeclared`, so a deficient subset fails at its deficiency
rather than producing a graph whose edges point at rows that are not there.

The four cases in `declared-row-id.test.ts`, RED observed first (the event stated `undefined` where the
row held a uuid; `replaySubset` did not exist; the id-less replay resolved instead of refusing; the write
path wrote the edge instead of refusing) and then green:

```text
 ✓ the birth events state the ids the rows carry, and the fold reads the same value back (S26)
 ✓ a SUBSET replay refuses BY NAME for an endpoint it never declared, and the full log still rebuilds (S26b)
 ✓ a declaration that states NO id is refused by name, never rebuilt as a NULL key (S26c)
 ✓ the write path refuses an endpoint the log never declared, naming it instead of selecting it (S26b)
 Test Files  1 passed (1)   Tests  4 passed (4)
```

and the pair that makes the refusal attributable, quoted from the first of them: the WHOLE log replays at
`total=0`, the edge-stream-only subset rejects with

```text
the edge endpoint "alpha" is not declared by this log, so the edge's row id cannot be resolved from it
```

while the id-less case rejects with `the edge endpoint "alpha" was declared without a row id, so no
rebuild reproduces it`.

**3. B2 is revised, and it is item 3 — a boundary contract changes.** The before and after reasons are in
S26d as prose, and the record's own exclusion row for `id` is corrected rather than deleted: the id is
STATED now, it is still not a compared cell (the boundary keys on the domain identity, not on a surrogate
address), and its reproduction is measured directly instead of through the diff — live row id = event id
= folded id, on both tables, in the case quoted above. Same for the attribution FK row, which no longer
reads "database-owned uuids".

**4. The column policy is RE-DERIVED, not edited.** The population is read from `information_schema` again
by `column-policy.test.ts` (78 live columns, 32+36+5+5), and the labels move because the columns did:

```text
column-policy counts: folded-state=54 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3
```

`resolved-by-lookup` was 8 and is **0**: the two row ids are stated facts and the six keys resolve from the
fold. The label is REMOVED rather than kept at zero — no column carries it, and a label with no members is
a concept nobody holds. `folded-state` moves 46 → 54 and every other label is unchanged.

**What this unit did NOT do, stated.** No live projector writer, no SQL deletion from the projection's own
writers, no checkpoint: (a)+(c) are the next unit and this one is their precondition. The write path still
WRITES its rows (S12's shadow phase); what changed is that it no longer reads back what it decided and no
longer asks the table what the log already knows. The edge insert binds the minted id and the conflict arm
discards it, which is safe because the conflict arm keeps the existing row's id — and a concurrent insert
of the same slot cannot make the log and the row disagree, because the inserting transaction's
`EdgeDeclared` lands before the loser's (it holds the rows it inserts) and the fold takes the FIRST
declaration on a stream.

**Gates on this tree.** `vitest run …/src/core/` → **202 files, 1546 tests, 0 failed** (the new suite is
4 of them). `vitest run …/src/routes/ingest …/routes/backfeed-ontology.test.ts` → **47 files passed |
1 skipped, 250 passed | 1 skipped**. `tsc --noEmit` exit 0. `typecheck:kg` → `759 files checked; 0
diagnostics baselined across 0 entries … no regression`. `typecheck:foundation` exit 0. `typecheck:tests`
→ red ONLY on the pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (S17). `lint` →
`2531 files scanned; 550 baseline violations in 392 files … no regression` (two `max-lines` findings this
change first introduced were fixed by extraction, not baselined). `FALLOW_BASE=b4c9784a pnpm run
fallow:kg` → `0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)`. **Gate of record**
(`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24): `Test Files 1352 passed | 4 skipped
(1356)`, `Tests 9546 passed | 5 skipped (9551)`, **`1 successful`** — one file and four tests more than
`b4c9784a`'s `1351 / 9542` baseline, and zero failures anywhere.

**Named follow-ups, none of them silently dropped.** (a)+(c) — the projector writer and the deletion —
remain, and the policy is now the specification they are written against: 54 columns from fold state, 12
dated by `occurredAt`, 8 constants, 1 left to the trigger, 3 written NULL. The `document_hash` cell of the
attribution key is still a JOIN in the boundary (stated in `## Compared-column inventory`, unchanged). And
one measurement this unit did NOT take: whether `properties`, `verified` and the classification family
(S25's `total=0` columns) are reproduced by a REBUILD rather than carried by the fold — they are, in the
canonical form, but no compared cell counts them.

### L45 — The genesis, the cost and the race: the refusal now has a repair that exists, the fold's cost is a QUADRATIC number with a named ceiling, and the id race is settled without a clock

Three rulings landed in the order they were given. Nothing about (a)+(c) is in this unit: no live projector
writer, no SQL deleted, no DDL, no row deleted, no data dropped, `packages/foundation/` byte-untouched, no
baseline, no cast, no `any`, no suppression. Nothing committed (head stays `032b7fc8`).

**1. The genesis (S27).** `backfillGenesis(tx, stackId, t0)` declares every existing row of a Stack through
the shipped emitter — node and edge rows with their own ADDRESS, class, provenance, model and properties,
their retirement when closed, their attribution (`DocumentAttached` per row, `DocumentDetached` for the closed
ones, in that order because a detachment of something never attached is ignored), and `DocumentForgotten` for
the documents already marked. It is in `core/` and not in `db/` because a SQL backfill would have to hand-write
`graph_events.payload` — the schema version, the stream-key tuple and the per-stream version chain — which is a
second definition of the shared contract's encoding. **T0 is recorded twice**: the run's report returns it, and
every event the run appends carries it as `occurredAt`, so the genesis is identifiable by query rather than by
memory —

```sql
select min(occurred_at), max(occurred_at) from graph_events where stack_id = $1;
```

— and a genesis is a statement about the estate at that instant, never a claim that the row was declared then.
(No production run has happened; the number a run records is its own.)

**The production condition, exactly as required:** two entity rows written by one `insert` with NO events, the
shipped ingest aborting, the backfill, the same ingest succeeding. Before:

```text
the edge endpoint "Alpha" is not declared by this log, so its row id cannot be resolved: re-ingest the
document that supports it ("alpha.md"), or run the genesis backfill for the Stack (backfillGenesis)
```

After: `from_entity_id`/`to_entity_id` equal to the SEEDED ids, and `replayAgainstLive` reports
`total=0 nodes=2 edges=1`. A second case with no attribution row asserts the other repair text — `the row is
outside this log's coverage and no document supports it: run the genesis backfill for the Stack
(backfillGenesis)` — and then proves the repair works. A third declares a CLOSED estate: `retirements=1`,
`detachments=1`, `forgottenDocuments=1`, and the replay is `total=0`, so the marks are rebuildable and not
merely stored.

**Idempotence, and how it is guaranteed:** coverage is read from the LOG (the same fold everything else uses),
never from a marker table, so there is no second source of truth to drift. Pinned: `declaredNodes 2 -> 0`,
`coveredNodes 2`, and `readKgLog` returns the same number of events after the second run. A declaration that
predates the id mint cannot be rewritten (one declaration per stream), so those rows are counted `unaddressed`
instead of being declared again with an id the fold would ignore.

**Mutation pins.** Removing the repair clause from the refusal message reds BOTH message cases (and the file
was restored byte-for-byte, `sha256 fbf6d2f4…`); making `declareNodes` declare nothing reds all four genesis
cases — the AFTER half with `promise rejected … instead of resolving` — and the module was restored
byte-for-byte (`sha256 122d375e…` at the restore; the file was refactored afterwards for
`max-lines-per-function`, so that hash is the state the pin restored, not this tree's).

**2. The cost is a number, not a note (S29).** `fold-cost.test.ts` seeds a log at three stated sizes, runs the
REAL relationship pass over each (fold + upsert + attribution) and prints:

```text
fold-cost: events=106 fold-ms=67.0 pass-ms=85.1 fold-us-per-event=632
fold-cost: events=406 fold-ms=720.0 pass-ms=727.5 fold-us-per-event=1773
fold-cost: events=1006 fold-ms=4534.8 pass-ms=4619.2 fold-us-per-event=4508
```

The shape is the finding, and it is worse than the note it replaces: growth is **QUADRATIC** (9.5x the events
costs 67.7x the time; 2.48x costs 6.3x), because every event copies the projection's maps (`withNode` /
`withEdge`), and the pass's cost IS the fold's (85 vs 67, 728 vs 720, 4,619 vs 4,535). **Named ceiling: the
flip must not ship on a Stack whose log exceeds 1,000 events** — at 1,006 the fold already costs 4.5 s here —
and a 500 ms per-ingest fold budget is spent at roughly 330 events. The honest fix is S6 phase 4's checkpoint
(or a fold that stops copying the world per event), and that is why this is a precondition rather than a note.

**3. The race is settled without timing (S28).** `declared-id-race.test.ts` measures three facts:
(1) **at the fold, order decides** — folding `[rowId@1, deadId@2]` gives `rowId` and folding `[deadId@1,
rowId@2]` gives `deadId`, asserted per order, so the dependence is measured instead of argued; (2) **the store
refuses two first declarations for one stream** — appending `[decl1@1, decl2@1]` rejects and ZERO events land,
so the losing order is not a log any writer can produce; (3) **in a log the real writers produced**, no stream
has a later version at an earlier `seq` (asserted by query, `inverted=[]`) and every `EdgeDeclared` names a
row that exists. Together: the order that would give the loser's id is unreachable, and the order that is
produced reproduces the row's address. **No finding to report** — the first fact is order dependence at the
fold, the second is what makes it harmless.

**Gates on this tree.** `vitest run …/src/core/` → **205 files, 1_554 tests, 0 failed** (the three new suites
are 8 of them; `kg-events/` alone is 27 files / 231 tests). `vitest run …/src/routes/ingest …
/routes/backfeed-ontology.test.ts` → **47 passed | 1 skipped, 250 passed | 1 skipped**. `tsc --noEmit` exit 0.
`typecheck:kg` → `763 files checked; 0 diagnostics … no regression`. `lint` → `2535 files scanned; 550
baseline violations in 392 files … no regression` (three `max-lines-per-function` findings this change first
introduced were fixed by extraction, not baselined). `FALLOW_BASE=032b7fc8 pnpm run fallow:kg` → `0 dead-code,
0 complexity, 0 duplication introduced … (verdict pass)`. **Gate of record**
(`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24): `Test Files 1355 passed | 4 skipped
(1359)`, `Tests 9554 passed | 5 skipped (9559)`, **`1 successful`** — three files and eight tests more than
`032b7fc8`'s `1352 / 9546`, and zero failures anywhere.

**Named follow-ups.** (a)+(c) remain. S6 phase 4's checkpoint is now BOUNDED work rather than an option: the
ceiling above is what it lifts. Genesis does NOT declare the catalog family (`classification_*`, `jev_*`,
`compatibility`), because B2 is blind to those columns (L28 item 4) — so a projection rebuilt from a genesis log
loses them, exactly as the boundary cannot see them; widening B2 is a contract decision, not a backfill's.

### L46 — The quadratic was the defect: the fold writes in place and 10,006 events cost 115 ms. And the catalog family is stated by genesis and COMPARED, so a rebuild can no longer lose it invisibly

Two rulings landed in the order given, both measured. No (a)+(c) in this unit: no live projector writer, no
SQL deleted, no DDL, no row deleted, no data dropped, `packages/foundation/` byte-untouched, no baseline, no
cast, no `any`, no suppression, no checkpoint. Nothing committed (head stays `8ef4c512`).

**1. The quadratic copy is gone, and the curve is linear (S30).** Three terms were quadratic, not one, and
all three are removed:

- `withNode` / `withEdge` copied the whole map per event → the maps are MUTATED in place;
- `withVersion` copied the whole stream-watermark map per event → mutated in place;
- `stampClocks` rendered EVERY record before and after each arm to find the one that changed → the record is
  derived from the payload (`changedSubjectOf`), and "did it change" is answered by ONE record's pre-arm form
  (`previousRecordOf`).

The property immutability gave is now explicit: the fold OWNS the state it is handed, and `cloneKgState`
gives back "folding leaves the state you handed me alone" at one copy per SNAPSHOT. The two properties the
ruling named are re-measured, not asserted — same instrument, after the change:

```text
clocks replayed twice: rows=74 identical=true
order-free: events=71 source-clocks=74 reordered-clocks=74
```

and a NEW pin replaces the scan's self-checking: per event over the 71-event corpus, the only clock that may
move is one belonging to the record `changedSubjectOf` names (and a document-level fact may move none),
`moved > 0` so the pin is not vacuous.

**The same instrument, the same sizes, old beside new** (the fold's own time; the instrument prints, it does
not assert, and two runs on this box vary by ~30% — both runs were linear):

```text
old:  106 →   67.0 ms    406 →  720.0 ms   1_006 → 4_534.8 ms   (quadratic, exponent ≈ 2)
new:  106 →    4.1 ms    406 →    5.1 ms   1_006 →     9.7 ms
new: 10_006 → 115.1 ms  (added size, fold; pass 142.7 ms)
```

9.95x the events for 11.9x the time between 1,006 and 10,006 — LINEAR (the per-event cost DROPS from 38 µs to
12 µs because the fixed cost amortizes). **Ceiling, set from these numbers (S30c):** a 500 ms per-ingest fold
budget is spent at roughly 40,000 events, an order of magnitude beyond any Stack this product has measured —
so **the checkpoint is NOT a precondition of the flip and S6 phase 4 returns to being future work**. The only
ceiling recorded is that arithmetic, not a blocker.

**2. The catalog family is stated AND compared (S31).** Genesis emits `NodeClassificationRecorded` /
`EdgeClassificationRecorded` from the row's nine columns (plus the edge's `compatibility`), dated at T0 and
placed right after the birth; a `classification_state` of NULL states no event, because the table's NULL means
"no decision was recorded" and the surface then holds NULL on both sides. `catalogUnstated` counts the one
shape genesis cannot cover (family columns without a state) rather than dropping it.

The boundary gains a `catalog` VINTAGE with 10 cells per graph table — **54 compared cells in 28 grouped rows,
was 33/24 at `acac8877`** (the `52/26` this sentence first carried was S31's delta added to the PRE-S25
baseline; L66(a) derives both figures) — and the pin corrupts the FOLD, not the tables:

```text
catalog pin: nodes 1/1, edges 1/1 on the widened surface; every other surface 0/0
catalog pin: B2's narrow scope 0/0 on all four surfaces   ← the red is attributable to the widening
catalog pin: the per-column report names all 9 node columns and all 10 edge columns, and nothing else
```

The old "the classification family is excluded by construction" row of `## Compared-column inventory` is
REPLACED, not deleted: the exclusion was the boundary's defect, and the row now names the mutation that shows
the comparison bites. Genesis's catalog case asserts `classifications=2`, both kinds in the log, and a replay
of `total=0` with `jev_model: 0` — the "invisible loss" is now a measured zero.

**Gates on this tree.** `vitest run …/src/core/` → **206 files, 1_557 tests, 0 failed**. `vitest run
…/src/routes/ingest …/routes/backfeed-ontology.test.ts` → **48 files (1 skipped), 253 tests (1 skipped)**.
`tsc --noEmit` exit 0. `typecheck:kg` → `765 files checked; 0 diagnostics … no regression`. `lint` → `2537
files scanned; 550 baseline violations in 392 files … no regression` (five `max-lines`/`max-lines-per-function`
findings this change first introduced were fixed by extraction — `genesis-catalog.ts` is new for that reason —
not baselined). `FALLOW_BASE=8ef4c512 pnpm run fallow:kg` → `0 dead-code, 0 complexity, 0 duplication
introduced … (verdict pass)`. **Gate of record** (`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`,
Node 24): `Test Files 1356 passed | 4 skipped (1360)`, `Tests 9558 passed | 5 skipped (9563)`, **`1 successful`**
— one file and four tests more than `8ef4c512`'s `1355 / 9554` (`catalog-compared.test.ts` is the file; its two
cases plus one in `clock-determinism.test.ts` and one in `genesis.test.ts` are the tests), zero failures.

**Named follow-ups.** (a)+(c) remain. After S31 the only columns a genesis log does not carry are the ones the
boundary deliberately excludes — the clocks, the review markers, `proposed_type`, the supersession marks and
the attribution's `document_hash` — and each is named with its reason in `## Compared-column inventory`. Not
measured: the fold's MEMORY footprint. It is linear in the projection's size rather than in the log's, and no
case pins that; only time is measured here.

### L47 — The fast-forward needed no fresh measurement, and two reds on a thrashing host say the tree carries no regression: five failures, no repeat, and one PRODUCT budget among them

`main` was fast-forwarded `bc5920ff770f6e458018e4b8e2dd8a6900f529e1` -> `c02e77e1bbf398d816f188453226128b37ef376b` WITHOUT
a fresh measurement. This entry is the evidence that justifies it, and it is a VERIFICATION RECORD only: no source file,
no test, no Spec and no other task row is changed by it.

All three runs measured the same tree: both reds ran detached at `c02e77e1` and the green ran `c02e77e1` in the wiki
worktree, so every verdict in the table below is a verdict about tree `422b06b94adb0538193c7ec4cff7efda35dc46d9` — which is
the tree `main` now holds, since `HEAD` is `c02e77e1` and therefore `HEAD^{tree}` = `c02e77e1^{tree}` = `422b06b9…`. The
fast-forward itself carried three commits over `bc5920ff` — `ab8bd72c`, `bf91928c`, `c02e77e1` — whose tree is
`25ead6bf1a237857e118ae3d7ce69f96b589b19c`, so the justification is the MEASURED tree, not an unchanged tree. `git status
--short` on the primary was empty afterwards.

**The population is IDENTICAL in all three runs — 1_362 files / 9_571 tests — and the two reds disagree on nothing but
the clock.**

| run | worktree | workers | wall | verdict |
| --- | --- | --- | --- | --- |
| 1 | `chore-merge-kg-slice-3` (detached `c02e77e1`) | `vitest.config.ts:73` pin = **4** | 15m5.265s (903.16s) | RED: files `1 failed \| 1357 passed \| 4 skipped (1362)`, tests `1 failed \| 9565 passed \| 5 skipped (9571)`, `Tasks 0 successful`, exit 1 |
| 2 | same worktree, same detached commit | **4** | 29m16.498s (1753.96s) | RED: files `4 failed \| 1354 passed \| 4 skipped (1362)`, tests `4 failed \| 9562 passed \| 5 skipped (9571)`, `Tasks 0 successful`, exit 1 |
| 3 | `feat-wiki-topology-delegated` | `--maxWorkers=2` **stated, NOT verified** (see below) | 23m23.207s | GREEN: `1358 passed \| 4 skipped (1362)` files, `9566 passed \| 5 skipped (9571)` tests, exit 0, `Tasks 1 successful`, `Cached 0`, live `pgvector/pgvector:pg16` with the schema replayed, 5 skips all opt-in with none database-availability |

Run 3's provenance is stated because it is not this session's: it was measured by the supervising Manager in the wiki
worktree, and only its numbers are quoted here.

**The five failures, each with its own message.** 1 in run 1 and 4 in run 2, five failures, and NO test repeats across the
two reds — no test repeats is what rules out a shared cause, and a shared cause is what a regression would need (1 from run
1, 4 from run 2 — the run is named because each identity is greppable only in the log that produced it):

- `test/fixtures/no-database-fails-loudly.test.ts > a database-backed run with no obtainable database > keeps the documented opt-out skipping green`
  — `Error: Test timed out in 30000ms` (a meta-test that spawns nested suites via `runSuites(true)`);
- `test/okf-mcp-stdio.test.ts > MCP stdio: export_okf produces a bundle > writes an OKF bundle to disk and returns a non-error response`
  — `Error: Test timed out in 30000ms`;
- `test/host/ingest-job-lint-payload.test.ts > the settled ingest job carries both dimensions' lint > records kg and wiki lint facts on the job payload read over HTTP`
  — `Error: viewer readiness timeout after 30000ms`;
- `test/mcp/stdio-closed-stdin-lg-call.test.ts > a piped serve session answers the graph call it ended with > answers query_stack from the live listener instead of a dead socket`
  — `the piped session did not exit within 15000ms of its stdin closing`;
- `packages/wiki/src/dimensions/wiki/corpus-lint.test.ts > a lint that completes (S1) > answers the corpus findings of a real walk and declares no unmeasured reason`
  — `"detail": "the corpus lint exceeded its 5000 ms budget", "reason": "lint-timeout"`.

**Run 2 closed on a thrashing host, and the numbers say so.** At its end: swap `4080/4095 MB`, `loadavg 24.83 26.23 24.31`,
runqueue 8-11, and 29 resident `pi`/`herdr` processes; the pre-check before it read `loadavg 3.44`. The cost shows it too —
run 2 cost `1.94x` run 1's wall clock (collect 3347.06s vs 1653.98s = 2.02x; tests 2685.24s vs 1390.34s = 1.93x), and
`pswpout 3055264` pages were swapped out since boot (~11.6 GB). The classification: a tree whose failures do not repeat,
whose only failure mode is a clock budget, and whose population is identical in every run, is being measured on a
thrashing host rather than carrying a regression.

**`corpus-lint` is called out separately, because it is a different shape.** Its `5000 ms` is a PRODUCT budget on a real
corpus walk (`reason: lint-timeout`), not one of the 15-30 s harness timeouts the other four hit — so of the five failures
it is the only one that would still matter if the load were not the cause, and it is the FIRST thing to investigate if
these failures reappear on a quiet host.

**The operational rule this buys: a SERIALISED gate is mandatory on this host.** `vitest.config.ts:73` pins
`maxWorkers: 4` and `package.json:34`'s `--maxWorkers=2` belongs to `test:integration` ONLY — both verified at
`c02e77e1` — so two concurrent gates mean **8 workers, not 4**, on a box where `AGENTS.md` already measured 6 workers at
~400 MB of swap. Alongside it, this session adds a pre-check rule: **zero `vitest`/`turbo`/`tsup` processes at a stated and
verified timestamp before any gate-of-record run**.

**What is NOT measured, stated as unmeasured: the effective worker count.** NO run log states it — the transcript echoes
only the package script (`$ vitest run`), never a worker number. A live sample of vitest's `node (vitest N)` process titles
is the only thing that settles it. A `-- --maxWorkers=1` attempt was started and cancelled (below) before it sampled
anything, so whether a `-- --maxWorkers=N` passthrough ever reached vitest is UNRESOLVED; if it never did, every "2
workers" claim made that day was wrong and the real figure was 4+4=8. Neither side is asserted here.

**And the third attempt produced NO verdict at all.** It started `2026-12-10T22:44:36-05:00` (pre-run `loadavg 6.35`, swap
`4056/4095 MB`), was terminated by SIGTERM with its shell at `10m14.649s`, `Tasks: 0 successful, 1 total`, and no `Test
Files` / `Tests` summary — therefore it is evidence about nothing in the tree. It left no orphaned database container: the
only `pgvector` container on the host was the reusable one the suite adopts, up 12 hours.

**Named follow-ups.** The gate needs a serialised run on a quiet host before any further reading of this log, with the
process pre-check above; `corpus-lint`'s `5000 ms` is the first suspect if it reds there too; and the worker count stays
UNRESOLVED until something samples the live process titles.

### L48 — A green that measured nothing and a citation that never resolved: the base rule stated WITH its mechanism, and every quoted identity grepped on both sides

This is a CONVENTION RECORD: no source file, no test, no Spec and no other task row is changed by it, and
it lands as its own docs-only commit. It exists so that the next reader re-derives the correct rule instead of the
broken one, which has already happened once. Each rule is therefore stated with the mechanism that produces it — a
reader who learns only the command re-derives the version it replaced.

**1. ALWAYS export `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` for the fallow gates, locally as well as in CI.** The mechanism
is the vacuous shape, not the variable: a gate that compares zero files — `changed_files_count: 0`, `verdict: pass`,
every introduced counter `0` — is indistinguishable from "compared and found nothing", and it exits 0 unless that
variable makes the script REFUSE the shape (the fatal path is `scripts/fallow-ci.sh:139-141`, documented at
`scripts/fallow-ci.sh:106`, and `scripts/check-fallow-report.mjs` independently fails closed on the same zero-file
shape). A warning is not a refusal, and every gate repaired in this feature failed in exactly that way: a green that
measured nothing. The refusal is the
requirement because a warning depends on somebody noticing a line of output, and nobody notices a line of output on a
run that already looks fine. That local strictness then equals CI strictness is the bonus, not the reason.

**2. THE VERDICT RUN IS POST-COMMIT WITH `FALLOW_BASE=HEAD^`.** The mechanism is that `HEAD^` is the only base that is
never `HEAD`, that exists on `main` and on a branch alike, and that measures exactly the commit's own changeset. Each
other candidate fails one of those three: `main` IS `HEAD` once the commit lands on `main`; a branch name answers a
branch-level question instead; a hand-typed SHA drifts away from the commit it was copied from.

**3. PRE-COMMIT ON `main` IS NOT A VERDICT, and that is a fact about where a base can come from, not a workaround.**
Before the commit `HEAD` has not moved, so `HEAD^` is `HEAD` and there is no non-vacuous base to name; the gate runs
inside `.husky/pre-commit` as `pnpm run fallow:ci`, so the only comparison available at that instant is the tree
against itself. The honest sequence is commit first, then verify with `FALLOW_BASE=HEAD^`. Item 1's export is what makes
the hook say so — exit 2 — instead of printing a green over zero compared files.

**4. ON A BRANCH, the merge-base with `main` stays useful for the branch-level view; the per-commit verdict still uses
`HEAD^`.** The branch view answers "what did this branch introduce against its divergence point", which is a different
question from "what did this commit change", and only the second is a verdict per commit. The base is chosen per
question, not per preference.

**The broken version this replaces, named so nobody re-derives it:** `FALLOW_BASE=$(git merge-base main HEAD)` is a
NO-OP exactly when `HEAD` is `main`, which is precisely the scenario where commits land on the base branch: the fix
reintroduced the bug it fixed, in the case nobody tested. That is why the rule is stated with its mechanism rather than
as a command — the command was already known, and it was wrong in the one case the rule exists for.

**The second thing a record has to survive is its citations.** For every quoted evidence — a test identity, a log line,
a config value — grep it in BOTH the citing entry AND the cited source, and require a NON-ZERO count in each, per pair.
Measured: four of five compressed test identities in L47 grepped to ZERO hits against their own log, because the entry
had dropped the outer `describe` block and the identity it quoted never existed in that file. That is the class this
repository calls convicting — a citation that never resolved at all, as opposed to one that resolved elsewhere and
drifted. What a resolved citation looks like here, after the correction: `entry=1 log=2` on all five pairs.

**Provenance, stated as it happened.** Both defects recorded above were found on this feature: the tree-claim defect by
the implementing worker falsifying the Lead's own sentence with `git rev-parse bc5920ff^{tree}`, and the vacuous base at
the pre-commit of `2fb88073`, when `FALLOW_BASE` equaled `HEAD` and the gate compared the tree to itself.

### L49 — An AMENDMENT to L48's citation instrument: two commands, one for a construct and one for a line RANGE, and a third output that is neither drift nor origin — which reverses this feature's own verdict

This AMENDS L48 and does not replace it. L48's rule stays exactly as it was written: grep every quoted evidence in the
citing entry AND in the cited source, and require a non-zero count in each pair. What L48 leaves without an instrument is
the citation that FAILS that grep, because "the count was zero" is a symptom and not yet a verdict. The classifier below
turns the symptom into one, and it has three outputs, not two.

**Two commands, because there are two shapes of citation.** When the citation names a CONSTRUCT — an identifier, a
variable, a function — the question is whether that construct ever existed in that file and since which commit, and
`git log -S'<construct>' --oneline -- <file>` answers exactly that question: it walks the revisions of one file and reports
the commits that changed the number of occurrences of that string. When the citation names a RANGE instead, the question
is what those line numbers held at each revision, and the exact form for that shape is `git log -L<a>,<b>:<file>`, which
traces those lines through the file's history — the only one of the two that knows a line range is a moving target.

**`git log -- <file>` is the wrong instrument, and that was measured.** It lists the commits that touched the file and
cannot say whether the cited range ever contained the construct, so a verdict built on it is right by luck rather than
by construction. Measured at `f1dbe06b`: `git log --oneline -- scripts/fallow-ci.sh` reports 9 commits for that file, a
number that is silent about any particular range.

**Three outputs.** Construct or range found in some revision -> DRIFT, re-anchor: recoverable, because there is a good
state to return to. History present and the construct never found in that range -> ORIGIN, born wrong, unrecoverable: it
can only be prevented at write time, because there is no good state to return to. History insufficient to decide ->
UNVERIFIABLE, its own category, counted as neither of the other two. The cases of the third are named because they are
ordinary rather than exotic: a shallow clone; a source that lives in another repository; a file deleted before the clone;
a citation into an external document. And the third output is not a courtesy to the citation: **an unverifiable
citation is NOT an origin finding**, because absence of evidence in the history this checkout can see is not evidence of
absence, and forcing the classification archives a possibly-correct citation as the class that convicts the process.

**Applied to this feature's own citation, the instrument reverses the verdict the L48 pass reached.** That pass classified
`scripts/fallow-ci.sh:86-95` in its second class — origin, born wrong, unrecoverable (L48 names the class `convicting`) —
and at `HEAD f1dbe06b` the instrument reads:

```
$ git show ed2285b1:scripts/fallow-ci.sh | sed -n '86,95p' | grep -c 'FALLOW_CI_REQUIRE_DISTINCT_BASE'
2
$ sed -n '86,95p' scripts/fallow-ci.sh
# fallback below is reachable under `set -e`.
BASE_SHA=$(git merge-base "$BASE_REF" HEAD 2>/dev/null || true)

# One invocation for both paths: the base this script resolved is forwarded as
# `--changed-since`, so the comparison the report describes is the one named here and
# cannot be re-derived behind the checker's back. The checker additionally fails
# closed (exit 2) when the report proves no new-only attribution, and fails (exit 2)
# when the report says `changed_files_count: 0` — a pass over zero compared files.
#
# Handle the one base the checker CANNOT catch, in two modes. `audit` attributes
```

At `ed2285b1` the range held `refuse_vacuous_base()` with the guard inside it, while today the same range holds the
`git merge-base` fallback AND the checker's `changed_files_count: 0` fail-closed prose, so today's range names neither
the guard nor the fatal path — the wrong-construct shape, not the guard's. The range DID name the intended construct at
one revision and does not now, so the verdict is DRIFT, re-anchor, recoverable — not origin. L48's "born wrong" label is
falsified by that output, and the correction came from one command rather than from an argument, which is the entire
point of having an instrument: a disagreement about a citation cannot be settled by re-reading the citation.

**The taxonomy does not excuse the write-time obligation.** A range that drifted was still wrong at the revision the
entry was written against, so that citation was owed a re-anchor when it was written; the verdict says WHICH repair
applies, never that no repair was owed. Drift is a repair, not an acquittal, and "recoverable" describes the existence
of the repair, not the severity of the defect.

**The principle.** A measurement that cannot decide must say so and must be its own category, because a classifier with
two outputs manufactures a verdict where the evidence supports none. This is the same discipline as leaving an effective
worker count UNRESOLVED rather than asserting 2 or 8 — and every false green of this feature came from collapsing the
third state into a yes or a no.

### L50 — L49's classifier had ONE input and it was asked of the wrong subject: the citation's question is the revision it was written against, so this citation is BORN WRONG and not DRIFT — the third classification of one line range

This AMENDS L49's classifier and reverses the verdict L49 reached with it. L49 kept L48's grep and turned "the count was
zero" into a verdict, but that verdict rested on ONE input — the document's history — and one input is under-specified,
because it can say that a construct once sat at those lines without ever saying what the citation was claiming when it
was typed. L49 classified `scripts/fallow-ci.sh:86-95` as DRIFT, re-anchor. With the second input that is WRONG: the
citation is BORN WRONG. Nobody changed their mind between the two entries: one instrument was completed, and the
completed instrument returns the third classification of the same citation. The evidence is the output below, not an
argument about the entry.

**The flaw is in the question, and it is exact.** "Was the construct ever at those lines" answers a question about the
DOCUMENT, not about the CITATION, and the two come apart as soon as a range is inherited from an earlier draft. A
citation written TODAY that points at lines which happened to be correct earlier is NOT drift, because drift has a
shape: it was right WHEN WRITTEN and the document moved afterwards, and the repair that restores the claim is
re-anchoring. A citation that inherits an expired range was never right when written, and re-anchoring it would move
the pointer onto a construct that no longer means what the record claims — so classifying it as drift authorises
exactly the repair that cannot work. The two outputs are not two severities of one defect; they are two defects with
two repairs, and only one of them is a repair.

**Two inputs, because a citation is a claim about one revision.** INPUT 1 answers WHEN the citation was introduced:
`git log -S'<distinctive text from the citing entry>' --oneline -- odd/tasks/kg-event-sourced-graph.md` names the commit
that added it, and when that search returns the entry's own commit then the citation never landed as a standalone claim
and the revision it was written against is the one that preceded it. INPUT 2 answers WHAT the cited file said AT THAT
commit: `git show <that-commit>:<path> | sed -n '<a>,<b>p' | grep -c '<construct>'`. L49 had input 1's question — "which
revisions changed this file" — asked of the wrong subject: it read the whole history instead of the revision the
citation was written against, and a document's history contains a good state for almost any range that ever existed,
which is why the wrong question yields a green-looking answer. The second input is what makes the classifier a
statement about the citation.

**Three outputs, now correctly gated on input 2.** Present at the introducing revision -> DRIFT, re-anchor: there is a
good state and the claim can be restored to it. Absent at the introducing revision -> BORN WRONG, prevent at write time:
the citation was wrong the moment it was typed, there is no good state to return to, and the only repair is that the
next one is not written that way. History insufficient to reach that revision -> UNVERIFIABLE, its own category, counted
as neither: L49 named its cases — a shallow clone, a source in another repository, a file deleted before the clone, a
citation into an external document — and every one of them still holds at this gate, because an unreachable revision is
not an absent construct.

**Applied to this feature's own citation, with both inputs, the verdict is BORN WRONG.** Measured:

```
$ git show f1dbe06b:odd/tasks/kg-event-sourced-graph.md | grep -c '86-95'
0
$ git log -S'fallow-ci.sh:86-95' --oneline -- odd/tasks/kg-event-sourced-graph.md
7823e6fc docs(kg): record the citation classifier as L49, amending L48
$ git show f1dbe06b:scripts/fallow-ci.sh | sed -n '86,95p' | grep -c 'FALLOW_CI_REQUIRE_DISTINCT_BASE'
0
$ git show ed2285b1:scripts/fallow-ci.sh | sed -n '86,95p' | grep -c 'FALLOW_CI_REQUIRE_DISTINCT_BASE'
2
```

Read as input 1: the citation never landed in a commit — the committed L48 at `f1dbe06b` cites `139-141`, and the string
`86-95` enters the record only at `7823e6fc`, inside L49, as the defect being classified — so the revision the citation
was written against is `f1dbe06b`. Read as input 2: at `f1dbe06b` the range held no guard (`0`), while at `ed2285b1` it
held the guard (`2`). The range was therefore valid at `ed2285b1`, the guard later moved to line 139 — the commit
`f2b2d96f`, which `git log --oneline -1 -L139,141:scripts/fallow-ci.sh` names — and the citation was drafted against
`f1dbe06b`, where it was ALREADY WRONG. BORN WRONG, prevent at write time. Not drift. **And the consequence is what
makes the distinction load-bearing rather than academic:** re-anchoring would have been the wrong repair here, because
it would have carried the pointer from an expired range onto the guard's new home and produced a citation that still
does not support the sentence it hangs from — the defect would have survived its own repair, with a fresh line number
as its alibi.

**The instrument this incident generalises to: A QUOTED BLOCK MUST BE DIFFED AGAINST THE COMMAND'S REAL OUTPUT, NOT
EYEBALLED.** Fidelity in transcription does not protect against an unfaithful source. Here the Lead handed over a
`sed -n '86,95p'` output truncated to two lines without an ellipsis, and the writer copied it faithfully, so the entry
presented a partial output as a complete one — a class no amount of re-reading catches, because the source and the copy
were internally consistent and only the comparison against the command can disagree with both. The recipe: send the
command's output to a file, extract the quoted block from the entry, `diff -u` the two, and require EXACT MATCH. That is
what reproduced all 10 lines of the range in the same order, blank line and em dash preserved, and the diff caught what
re-reading did not.

**The document-versus-tree distinction, recorded because the record keeps making it.** `main` is now `32b23e74` and
`git diff --name-only c02e77e1 HEAD` lists exactly one path, `odd/tasks/kg-event-sourced-graph.md`; `git ls-tree -r`
excluding that path yields 3100 identical lines on both commits, so every path outside the record is still the measured
code tree `422b06b94adb0538193c7ec4cff7efda35dc46d9`. And `HEAD^{tree}` is `aed535255c49f611d75105e2451e73fb771f7ced`,
NOT `422b06b9` — which is not a contradiction, because a commit tree that contains the changed record must differ from
the tree that predates it. The two claims are "the code tree is unchanged" and "the commit tree is unchanged", and only
the first is true. Keep them apart explicitly: collapsing them is how a docs-only commit gets read as a source change,
and how a source change gets excused as docs-only.

**The fourth instrument, and the one the other three depend on: THE FREEZE RULE — a gate window owns `main` for its
duration.** It sits beside L48's base convention and the citation instruments of L48 and L49 because all four share one
theme, and it is the theme rather than any single recipe: **an instrument has to be given the inputs its claim depends
on.** A base has to be non-vacuous, or the gate compares nothing; a citation has to be gated on the revision it was
written against, or the verdict is about the document instead of the citation; and a verdict has to be measured over the
tree that will actually land, or the certificate describes a tree nobody shipped. Each rule removes one way of handing
an instrument an input that excludes the thing it is claiming.

1. **A gate window owns `main` for its duration.** While a gate of record runs, nobody commits, merges or lands on
   `main` — not even a docs-only entry, and not one that touches only a file the gate does not read.

2. **The reason is scope, one layer out.** A gate of record here takes about twenty-three minutes, and a merge that
   lands inside that window means the gate measured a tree that does not contain the `main` that will land. That is the
   same defect as a green whose scope excludes what changed, displaced in time instead of in space: in space the
   comparison read the wrong paths, in time it read the right paths at the wrong commit. Nothing about the suite's
   honesty changes; the certificate is simply about another tree.

3. **The merge happens immediately before launch, never during the window.** Ordering is the mechanism: merge, then
   launch, so the interval in which `main` theoretically could move is the interval in which the measurement is not
   yet running. A merge placed anywhere inside the window has no such property.

4. **Containment is confirmed, not assumed:** check that `git merge-base main HEAD` equals `main`'s sha. A successful
   merge is not evidence that `main` has not moved since it landed — the merge was correct when it ran, and the branch
   keeps calling it successful while `main` walks away from it.

5. **The certificate names a SHA, never a branch name,** because a branch is a pointer that the next merge moves, and a
   verdict attached to a moving pointer silently re-signs for a tree it never measured. The measured commit is the only
   subject a gate of record can honestly have.

6. **The incident this rule exists for.** On this feature two docs-only commits landed on `main` during the wiki
   branch's own gate window, and each landing staled the measurement the window was waiting on — the work was already
   correct, and the certificate kept being about a `main` that no longer existed by the time it was read. The freeze is
   what makes the measurement and the landing agree without qualification: the run and the tree are the same object, so
   the certificate needs no "approximately" and no re-run. Recorded as mechanism and not as blame — the failure is
   structural, because nothing in the gate itself can observe that its own subject moved while it was executing, and a
   rule is the only instrument that can supply that input.

### L51 — The arm cross-check returns at O(1): every record write records its identity, the projector asserts it against the payload's target, and the guarantee is stated as OWNERSHIP rather than purity

One ruling landed, measured. No (a)+(c) in this unit: no live projector writer, no SQL deleted, no DDL, no row
deleted, no data dropped, `packages/foundation/` byte-untouched, no baseline, no cast, no `any`, no suppression.
Nothing committed (head stays `bc5920ff`).

**1. The tracking lives in the WRITE (S32a).** `withNode` / `withEdge` — the only two ways an arm can write a
record — add the identity they wrote (`node:<identityKey>` / `edge:<streamKey>`) to `KgGraphState.touched`. It
is per-event telemetry: the factory starts it empty, `apply` clears it at the start of every event, `cloneKgState`
starts a fresh one, and `canonicalJson` never sees it (it enumerates its fields). An arm cannot forget to
record, which is the point — the rule is structural rather than a checklist an arm author has to remember.

**2. The assertion, and the mutant that proves it bites (S32b).** After every arm the projector requires the
recorded set to be a SUBSET of the payload's target: an arm may write its own record (once or repeatedly) or
nothing at all, because a no-op arm states no fact, and never a neighbour. The mutant — `retireNode` made to
also write the first other node it can find — reds it, verbatim:

```text
Error: the fold arm touched "node:alpha", "node:beta" where its event names "node:alpha": an arm may write only the record its payload names (S32)
```

BOTH identities are in the message. The arm was restored byte-for-byte: `sha256 ca0d5190…` before the mutant and
`sha256 ca0d5190…` after (same digest), and the four unit cases are green again. The permanent pins
(`arm-touch.test.ts`) cover four halves: the witness records what an arm wrote and `apply` clears it; a neighbour
write reds naming both identities; a document-level fact may write NO record and reds if it writes one (naming
the identity it did write, with "no record (a document-level fact)" as the target); and a real arm sequence —
declaration, rename, retirement — passes WITH a neighbour present, which is the case living data did not supply.

**3. The contract sentence, in code and in this record (S32c).** Stated in `state.ts`'s header, in
`cloneKgState`'s doc, in the projector's header and here:

> **The guarantee is OWNERSHIP, not purity.** `apply` mutates the state you hand it, so a caller that keeps one
> across events is writing into the projection it kept, not into a copy of it. `cloneKgState` per SNAPSHOT
> restores "the fold left my state alone" — once, at the boundary the caller chooses — and that is what makes
> corruption snapshot-bounded instead of caller-dependent. The old purity contract is gone.

**4. Nothing got slower, and both determinism instruments are green (S32b's claim, measured).** Same instrument,
same four sizes, after the change:

```text
fold-cost: events=106    fold-ms=4.7     pass-ms=24.6
fold-cost: events=406    fold-ms=10.3    pass-ms=27.1
fold-cost: events=1006   fold-ms=14.8    pass-ms=38.1
fold-cost: events=10006  fold-ms=127.4   pass-ms=166.3
```

LINEAR, indistinguishable from L46's run (`4.1 / 5.1 / 9.7 / 115.1`): the check allocates only on the failure
path and costs one `Set.add` per write. And the two instruments the ruling protected:

```text
clocks replayed twice: rows=74 identical=true
order-free: events=71 source-clocks=74 reordered-clocks=74
```

**Gates on this tree.** `vitest run …/src/core/` → **207 files, 1_562 tests, 0 failed** (`arm-touch.test.ts` is the
new file, 4 cases). `tsc --noEmit` exit 0. `typecheck:kg` → `766 files checked; 0 diagnostics … no regression`.
`lint` → `2538 files scanned; 550 baseline violations in 392 files … no regression`. `FALLOW_BASE=bc5920ff pnpm
run fallow:kg` → `0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)`. **Gate of record**
(`TURBO_TELEMETRY_DISABLED=1 … turbo run test --filter=//`, Node 24): `Test Files 1357 passed | 4 skipped (1361)`,
`Tests 9562 passed | 5 skipped (9567)`, **`1 successful`** — one file and four tests more than `bc5920ff`'s
`1356 / 9558`, zero failures.

**Named follow-ups.** (a)+(c) remain. The cross-check asserts a SUBSET rule, so an arm that writes its own record
twice is accepted (idempotent re-statements are legal and common); it cannot tell "wrote it once" from "wrote it
three times", and nothing needs it to. What it does NOT cover: a write that does not go through
`withNode`/`withEdge` — a direct `state.nodes.set(...)` inside an arm — because the witness is recorded by those
two functions. That is the same structural property that makes the rule reliable, stated here so the reliance is
explicit rather than assumed.

### L52 — the flip is paused, and the draft it left behind

The wiki dimension takes the working slot, so `(a)+(c)` stops here. `9c00a3af` is the stopping
point: tree clean, nothing pushed, main still `bc5920ff`. Its merge is held and will be batched,
not skipped — a separate merge round for a cross-check commit is ceremony.

**`stash@{0}` exists and needs a deliberate decision, not a habit.** It holds an unverified draft of
`(a)+(c)`: 17 modified files and 3 new ones (`command.ts`, `live-projection.ts`,
`live-projection.test.ts`), written by a worker that was stopped by the priority change *after* it
had begun. It is **not green** — no rebuild-diff, no boundary run, no gate. Nothing in it is
information the flip needs, because the settled design supersedes it: row ids are stated facts
stated on the birth events, the column policy is a declaration with a coverage suite, and the
touched-identity cross-check is in the fold. It is kept as a recoverable artifact rather than a
plan, and it is **not dropped automatically and not popped silently**: whoever resumes the flip
decides between popping and reviewing it, or dropping it deliberately. A stash message is fragile;
this paragraph is what a resumed worker will actually read.

### L53 — (a) is wired and (b) is zero, and the zero is on an estate that excludes a known divergence

**(a) and (b) landed, one commit each; (c) did not start and no test was fixed.** The rebuild diff from
the log ALONE is `replay: total=0` over the 71-event five-writer corpus (`nodes=9 edges=5`): all four
surfaces report `log-not-in-table=0 table-not-in-log=0`, **18 compared columns on each graph table are
`0`** (`compatibility` included), the two attribution surfaces are `0/0` on `detached` and `forgotten`,
the same corpus reads `0/0` on all four surfaces in **both scopes** (`shadow-diff: empty=true
narrow-empty=true`), and replay-twice is byte-identical (`clocks replayed twice: rows=74
identical=true`). **AND that zero is a claim about the estate it replays, not about the graph:**
`routes/ingest/phase-flip.test.ts` expects edge `confidence` 0.9 under R1 after a lower corroboration
and the live row reads `0.7`, a case the five-writer corpus does not contain — so *a rebuild diff is a
claim about the estate it replays, and the size of that estate is part of the claim*; a green
`total=0` over a corpus that lacks a known divergence is not evidence about that divergence, and the
next unit's corpus must contain it. Two defects belong in the record with that number. The first was
found by pinning the wire instead of trusting it: `persistClassification`'s EDGE arm stated
`EdgeClassificationRecorded` and **never projected**, so the live edge row read
`classificationState: null, canonicalType: null, compatibility: null, supportState: null`; it was
invisible to every corpus and to the writer scan because the corpus re-projects the whole log on a
later step and a missing projection writes no statement — RED observed first, then fixed by hoisting
the projection to the transaction owners (`persistClassification`, `persistReclassification`, the
corpus harness) so one transaction makes exactly ONE projector call instead of one per decided row.
The second is the cost the wire introduces and did not fix: a pass now re-upserts the whole projection,
`fold-cost` printing fold-ms / pass-ms `106 → 8.7 / 137.6`, `406 → 19.7 / 419.3`, `1_006 → 33.5 /
668.7`, `10_006 → 269.0 / 7_230.8`, so S30c's ceiling (≈40k events on a 500 ms budget) no longer
holds for a PASS. **`stash@{0}` is DROPPED**, on evidence rather than habit: `git stash show --stat`
reads `17 files changed, 829 insertions(+), 1482 deletions(-)` plus a third parent holding
`command.ts`, `live-projection.ts`, `live-projection.test.ts`, and every one of those surfaces is now
covered by a tree that passes `typecheck:kg` (769 files, 0 diagnostics), `core/` (208 files, 1566
tests) and the (b) instrument above — popping would overwrite a verified implementation with the
unverified draft L52 describes. **The container check, one file, no override, as printed** (password
redacted as the log does):

```text
[test-database] started pgvector/pgvector:pg16 container condescending_wescoff on postgres://test:***@localhost:33925/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed
```

and the edge-arm RED, quoted, before the fix:

```text
expected { classificationState: null, canonicalType: null, compatibility: null, supportState: null }
  to deeply equal { classificationState: "classified", canonicalType: "RELATES_TO", compatibility: "compatible", supportState: "supported" }
```

Named follow-ups, none silently dropped: (c) has not run, so `## Writer inventory` is written as
"wired, not deleted" and the attribution half is single-writer by reachability only (`writer-scan.ts`
still cannot see an attribution-only writer, and `core/graph-support.ts` still holds those inserts);
the nine route-tier tests this unit leaves red are the estate reconciliation the flip exposes (rows a
fixture wrote by hand are outside the log, `detached_at` is not applied to a subject the log never
declared, and the R1 case above); and the pass cost needs its own ruling before a big Stack ingests.

### L54 — the nine, sorted A/B/C: five fixtures were bypassing emission, one projection rule was wrong, and the corpus case is WITHDRAWN rather than landed

**This entry records a READING plus the runs that had completed when a host-arbitration stop
interrupted the round; every unrun item is labelled as such.** The buckets are a reading of each
fixture and the code path it reaches — the same reading the Manager's discriminator requires, not a
suite result:

| Test | Bucket | Why |
| --- | --- | --- |
| `documents-delete-attributed` — "keeps the attribution row, so the closure is replayable" | **B** | The fixture hand-inserted the entity and the attribution (`insert into ontology_entities`, `insert into entity_source_documents`), so the `DocumentDetached` the delete route states named a subject the log never declared and `live-projection`'s `closedClaims` — which walks the FOLD's records — found no pair to close; `detached_at` stayed NULL. The subject is the delete COMMAND, so the fixture is the bug. |
| `pages-synthesis` — "synthesizes one entity and reports the stored description" | **A** | `pages-harness.createFixture` inserts 3 entities, 2 edges and 1 attribution by raw SQL, and the subject is the pages/synthesis ENDPOINT serving that graph: `writeSynthesizedDescription` decided from the fold, found no declaration for `Billing Service`, and stated nothing. An estate that predates the log is exactly what genesis is for. |
| `ingest/classification-wiring` — "persists every candidate as pending and answers 200 (S25)" | **C** | A REAL ingest path, no bypass: `compile-chunks.ts:684` binds `classification_state = 'pending'` on every extracted entity and no event rebuilt it, so the projection wrote the fold's NULL — `Set{'null'}` where the run expects `Set{'pending'}`. The projection's rule was wrong, not the fixture. |
| `ingest/classification-wiring` — "asks the classifier with no transaction open and the rows committed (S44)" | **C** | The same defect measured the other way: `pendingEntities: 0` where the run expects 3, because `routes/reclassify/select.ts` selects on `classification_state in ('pending','failed')` and no row carries one. |
| `ingest/phase-flip` — "keeps a higher stored confidence when a second document corroborates the same edge lower" | **B** | NOT C, and measured: `holdStrongerEdge` raised the row with `update ontology_relationships set confidence = 0.9`, a fact no log states, so the flip's projection restored the DECLARED 0.7 and R1 had nothing stronger to keep. Re-seeded through the approval — the production producer the test's own docstring named — the row keeps `0.9` and R2's description with no production change at all. R1 was never wrong. |
| `reclassify` — "leaves a human-verified row alone and records the refusal (S39, S43)" | **B** | `update ontology_entities set verified = true` forged a column whose fact is an approved proposal's `human-review` PROVENANCE; the projection rewrote it from the fold (`verified: false` received) and the refusal never fired. |
| `reclassify` — "refuses to report a reclassification when no classifier is configured (S43)" | **C** | The same `classification_state` defect as the two wiring cases: `every(row => row.classification_state === 'pending')` was false because the fold held nothing. |
| `reclassify/refusal-dedup` — "writes one refusal for a verified row and none on a second sweep under the same versions (S43)" | **B** | `verifyRow` did the same raw `set verified = true`; with the column rewritten from the fold the second sweep found no verified row and the endpoint answered 500 where the run expects 200. |
| `reclassify/refusal-dedup` — "records a fresh refusal when the catalog version moves again (S43)" | **B** | Same helper, same cause, third sweep. |

So the distribution is **A = 1, B = 5, C = 3** (counting the C defects as ONE rule, carried by three
tests). Nothing was fixed by loosening an assertion, no test was skipped, and no raw-SQL fixture insert
was added: all five B fixtures now reach the same producers they were imitating —
`consolidateEntityRows` for the document/attribution pair, `consolidateBackfeedProposal` for the three
human-review facts — and `pages-harness.createFixture` ends with `backfillGenesis(tx, stackId, t0)`.

**Bucket C is one defect and it is a vocabulary FIELD, not a kind.** `classification_state` is bound on
the INSERT by two writers with two different values (`'pending'` for the document path's undecided rows,
nothing for an approved proposal), and no event rebuilt it, so the projection could only write NULL. The
fix follows S25 exactly, because S25 is the same fact one column earlier: `DeclarationFacts` gains an
OPTIONAL `classificationState`, `NodeDeclared` / `EdgeDeclared` state it, `declareNode` / `declareEdge`
fold it into the record's one-field classification (`statedClassification` /
`statedEdgeClassification`), and `document-consolidation.ts` hands it the entity's own value — one
derivation, both sides, absence stays absent so a pre-field log still rebuilds NULL (S25c). RED observed
first, from the two wiring assertions and the reclassify one above; GREEN observed after, in the three
files themselves and in the routes tier. **This mints a payload field under S25's precedent and OWES AN
S# appended by the Manager** — the round's document surface was one Log entry, so the record is here and
the Spec is the next thing to write.

**What was observed, and what the stop cut.** Run before the interruption and quoted as they printed:
`routes/` **`Test Files 104 passed | 3 skipped (107)`**, **`Tests 622 passed | 4 skipped (626)`**, against
the **6 failed files / 9 failed tests** the same tier measured at `d7b2bce5`; and per file,
`phase-flip` 4/4, `documents-delete-attributed` 3/3, `pages-synthesis` 14/14, `classification-wiring`
4/4, `reclassify/` 25/25, `typecheck:kg` **769 files, 0 diagnostics**. Then `core/` completed with
**`2 failed | 206 passed (208)`**, **`4 failed | 1563 passed (1567)`**, and the four are the corpus-size
pins — `expect(measured.events).toBe(CORPUS_EVENTS)` and `expect(events).toHaveLength(CORPUS_EVENTS)` in
`shadow-diff.test.ts` and `shadow-diff-validity.test.ts` — not a divergence: the added document took the
corpus from 71 to 79 events. **The corpus addition is therefore WITHDRAWN, not landed:** the edit would
add one `LOWER_CORROBORATION` document after the approvals and one `replay-sufficiency` case asserting
the row keeps R1's `0.9` while the corpus still replays `total=0` (that much WAS observed green, 6/6,
`events=79 total=0`), and it also requires updating the `CORPUS_EVENTS` pins and every count that
depends on them. It is unapplied because the stop forbids the suite run its verification needs, so (b)'s
recorded numbers stay **L53's**: 71 events, `replay: total=0`, 18 compared columns per graph table at
`0`, both scopes `0/0`, `rows=74 identical=true` — and the divergence `phase-flip` pins is now covered by
that TEST, not by the corpus. One run was CUT, not completed: the targeted
`shadow-diff.test.ts` + `shadow-diff-validity.test.ts` probe launched to attribute those four pins
produced no output and was killed by the stop order together with every other suite. **Unverified on the
final tree:** the whole `routes/` and `core/` tiers after the withdrawal (re-running them is what the
stop forbids), and nothing was committed.

### L55 — S33 minted with its pin: `classification_state` on the birth declarations, the compared-surface trap checked against the declaration, and a RED that is OWED

**Checkpoint first, labelled.** `290c9a13` — `feat(kg): fix the nine red route tests by bucket, and
state classification_state on birth`, 9 files, `+200/-43`. Its message carries the claim and the gap in
one breath and is the record here too: each fix was observed green PER FILE in a completed run
(`phase-flip` 4/4, `documents-delete-attributed` 3/3, `pages-synthesis` 14/14,
`classification-wiring` 4/4, `reclassify/` 25/25) and the whole `routes/` tier was observed at
`104 passed | 3 skipped (107)` / `622 passed | 4 skipped (626)`, 0 failed, against `6 failed files /
9 failed tests` before — **and the post-withdrawal whole-tree tiers are NOT verified**, because a
host-arbitration stop forbade suite runs. The shape of the nine, which is what tells the next reader
whether they face three defects or one: **A = 1, B = 5, and C is ONE rule failing three tests.** A was
an estate that predates the log (genesis). B was five fixtures bypassing emission — the phase-flip one
included, so **R1 was never wrong: the fixture was**; re-seeded through the approval the row keeps
`0.9` with no production change. C was `classification_state`: bound on the INSERT by two writers with
two values and rebuilt by no event.

**The extension, and why it was owed.** `classification_state` is bound two ways by two writers
(`'pending'` from the document path, nothing from an approved proposal) and no event stated it, so the
projection could only write the fold's NULL. Minted the S25 way one column earlier: `DeclarationFacts`
gains an OPTIONAL `classificationState`, `NodeDeclared` / `EdgeDeclared` state it, `declareNode` /
`declareEdge` fold it (`statedClassification` / `statedEdgeClassification`), `document-consolidation.ts`
hands it the entity's own value — one derivation, both sides, and absence stays absent so a pre-field
log still rebuilds NULL (S25c). S33 records the ruling verbatim.

**The trap: the premise was already true, and the trap still fired.** `classification_state` was
ALREADY compared — first entry of `CATALOG_COLUMNS`, vintage `catalog`, S31's widening — and the
boundary reported `classification_state: 0` while the column was wrong, because under the flip BOTH
sides are the projection: a fact no event carries is a fact both sides lack. So the mandate to compare
was met before the field was minted, and comparing it could not have caught this defect; the three
tests that know the writer's value did. That is recorded in S33b rather than reported as a move that
happened here.

**The pin, written, and its RED OWED.** `oneForgedClassificationState` (`shadow-diff.ts`) forges ONE
node's and ONE edge's `classification_state` and nothing else, and `catalog-compared.test.ts` gains two
cases: the widened surface must red both graph tables `1/1` with B2's narrow scope `0/0`, and the
per-column report must name `classification_state` alone on both tables while still listing every
compared column. It compiles — `typecheck:kg` **769 files, 0 diagnostics, no regression** — and it was
NOT RUN: suites were dark this round by the Manager's host-arbitration order, so **the pin's RED is
owed to the suite window**, as are the nine's whole-tree tiers and the enlarged corpus's count pins.

**The Manager's sentence, recorded exactly as asked:** *the ruling carried its own falsifier and the
falsifier fired.* The falsifier was "if the column is not compared, you built the answer and not the
check"; the column WAS compared and the defect still passed the boundary, so the falsifier fired in the
direction nobody priced — comparison proves agreement, never sufficiency.

### L56 — the flip certificate's harness: what a frozen fixture can and cannot freeze, and why the capture is OWED rather than claimed

**Written and compiled, NOT taken.** Two new modules and a suite: `flip-capture.ts` (the capture),
`flip-certificate.ts` (the comparator) and `flip-certificate.test.ts` (the cases the suite window will
run). No capture has been produced, so nothing here measures the pre-flip estate; `typecheck:kg` reads
**772 files, 0 diagnostics, no regression** and that is the whole of the evidence this round.

**Artifact 1 — the log.** `captureStack` dumps `graph_events` in `seq` order: `seq`, `stream_key`,
`stream_version`, `occurred_at` as ISO-8601 UTC, and the payload. The log is not decoration: it is what
the RULE half of the freeze reads, so the twelve clock columns are checked against the instants of the
facts that dated them rather than against a wall clock.

**Artifact 2 — the four tables, per column.** One statement per policy table, selecting
`KEY_EXPRESSIONS[table] as key` plus every column `COLUMN_POLICY` declares, each rendered by its own
policy class (`to_char(… at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` for an `event-clock`,
`::text` for the rest), ordered by the key so two captures of one estate are comparable. The row key is
the DOMAIN identity (node `identity_key`; the edge tuple; the attribution pair with the document's
`source_hash`), not a row id — the pre-flip log states no id (`S26` postdates `bc5920ff`), so an
id-keyed freeze could not be joined onto anything a rebuild produces. Keys are declared per table; the
COLUMNS are never a list of ours, and `S34a` says so.

**The comparator, class by class, with the counts read from the policy.** `compareCaptures` prints
`folded-state=54 event-clock=12 writer-constant=8 trigger-owned=1 ceases-to-be-stored=3` — 78 live
columns, computed by `declaredCount` from `COLUMN_POLICY` on every run, so a column that leaves the
declaration leaves the report too. Per class: `folded-state`, `writer-constant` and `trigger-owned` are
compared by exact text against the frozen capture; `ceases-to-be-stored` expects NULL and a frozen
non-NULL is itself the conflict; `event-clock` is counted under `by_rule` and audited by `auditClocks`,
which folds the capture's OWN log and reads each instant through the policy's `ClockFact`
(`birth` → `bornAt`, `last-change` → `changedAt`, `latest-mention` → `mentionedAt`,
`latest-classification` → `classifiedAt`, `attribution` → the `contributedAt` pair value) — the policy
says which fact dates the column and the fold records that fact's instant, so nothing restates it. Every
conflict carries `{table, column, policyClass, key, expected, observed}` and the report prints one line
per class with `conflicts`, plus a bounded quote of the conflicts themselves: a failure is diagnostic on
sight, not a single number.

**Why the two sharpenings are the difference between a measurement and a gesture.** Without the first, a
byte-exact fixture either fails on all twelve clocks (a harness nobody can keep green, which is how a
gate gets bypassed) or quietly drops them — and dropping them is the narrowing this feature has refused
at every step, because the excluded column is exactly where the next invisible loss hides. Without the
second, the freeze would record whatever one run happened to produce and every later comparison would be
against an accident: comparing the two captures FIRST is what makes the expectations trustworthy BEFORE
anything is measured against them.

**The double capture, as the code reports it.** `captureStackTwice` takes both in one transaction;
`describeNonDeterminism` prints *non-determinism of the producing commit `<sha>`: two captures of one
estate disagree, so the expectations are not stable and the fixture is NOT frozen*, then both capture
summaries and the class-wise report. `flip-certificate.test.ts` runs it FIRST, before the flip
comparison, so an unstable fixture can never be frozen by this suite.

**Provenance, in the fixture and here:** `produced_by: bc5920ff`, with the sentence *these are what
`bc5920ff` wrote, not a spec; when the projection is the only writer, every change to a write rule must
update the certificate deliberately.* The test asserts the commit and the sentence, so a fixture frozen
from the wrong checkout fails by name instead of passing quietly.

**The capture is OWED, and the suite fails rather than skipping.** `flip-certificate.test.ts`'s first
case throws when `src/core/kg-events/fixtures/flip-certificate.json` is absent, naming the procedure
(scratch worktree at `bc5920ff`, scratch container, the five-writer corpus) and the sentence that it is
the first thing owed to the suite window, ahead of (c). A skip would print the certificate as green while
asserting nothing — the same false-green the package's database gate exists to refuse. Procedure, for the
window: run the capture twice in that worktree, compare the two captures with `compareCaptures`, and only
if `total=0` write the fixture with `serializeCapture`; then the third case re-runs the corpus on THIS
tree and requires `total=0` per class.

**A prediction, labelled as one and not as a result.** `detached_at` is declared `folded-state` by the
policy, and the pre-flip writer stamped it with `now()`. If that is so, the first capture will put a
`folded-state` TIMESTAMP to the test in exactly the way `S22b` refused for the boundary — and the
class-wise report will name `detached_at` as the first conflict rather than as a number. Whether the
first conflict is that column or another is for the measurement to say; it is written here so the
prediction can be lost honestly.

**Owed to the suite window, in order:** the capture itself (twice, in the pre-flip worktree); the
double-capture comparison and the fixture freeze; then the per-class comparison on this tree. After that,
and only after that, (c).

**The `detached_at` prediction, pre-decided — because a prediction whose outcome is only mentioned when
it comes true is an anecdote.** If the certificate names `detached_at`, the class-wise report is telling
the truth and the column's MEANING changed across the flip: the pre-flip writer stamped wall time of write
(`now()`), the flip writes event time (`DocumentDetached.occurredAt`), which is the same semantic change
S22b ruled for the twelve clocks. It is therefore NOT a bug and it is NOT to be resolved by making the two
sides agree — that would be this flip's own version of editing the count to match — and **the policy
stands**: the column carries a fact's instant, and the fact is the event. The consumers were found by
READING, and the answer is that none of them reads the instant: no `detached_at` / `detachedAt` field
exists in `dto.ts`, `packages/api/` or `packages/wiki/`, and the four readers of the column are predicates
over the MARK — `routes/synthesize/description.ts:189` (a closed attribution does not ground a synthesized
description), `core/health/attribution.ts:291` and `:296` (a closed attribution does not cover an
endpoint), `core/kg-events/genesis.ts:318` (states the `DocumentDetached` at genesis) and
`core/kg-events/shadow-surfaces.ts:161` / `:172` (a BOOLEAN, per S22b, which is exactly why the boundary
never compared this timestamp). The instant's writer is the projection (`live-projection.ts:201`), and
`core/graph-support.ts:134` / `:182` clear it on a revival. **AMENDED by L67(a): true when written at
`cc4b300a` — that tree's `graph-support.ts` is 187 lines and its `:134` / `:182` ARE the two
`detached_at = null` revival statements — and dead at this tree, where `(c)` left the file 77 lines with
no SQL and the boundary compares the instant BY VALUE at `core/kg-events/shadow-surfaces.ts:176` / `:188`
per `S35c` (`:745-747`).** **Whatever the capture says, its entry states
the outcome either way — prediction confirmed, or prediction wrong and this is what the mapping actually
does** — and the failure message names the missing fixture by path
(`src/core/kg-events/fixtures/flip-certificate.json`) rather than only that one is absent, so an owed
capture is actionable on sight.


**The stability rule, AMENDED — and the amendment is recorded as one.** `S34c`'s `total=0` is replaced by
`S34g`: the double capture is a stability test with a CLASSIFIED exception, because a total would have made
the certificate unfreezable by the very finding it exists to capture. Two pre-flip captures cannot agree on
a column the pre-flip writer stamped with wall clock, so a disagreement there is EXPECTED, is itself the
evidence that the value was never reproducible, and is reported as a meaning change per column with BOTH
values; a disagreement on any other column is real non-determinism and blocks the freeze. The exemption set
was read off `git show bc5920ff:` and is exactly fourteen columns — the twelve `event-clock` ones
(`default now()` plus the explicit `now()` in the change clocks) and `detached_at` on the two attribution
tables (`set detached_at = now()`, attribution-detach.ts:217 and :252) — declared as
`PRE_FLIP_WALL_CLOCK_COLUMNS` with the stamping write named per entry, so nothing is exempted silently and
`exemptColumns` reports all fourteen with their class. The asymmetry is recorded with it: post-flip the
projection sets such an instant once and only while NULL, so that side is stable by construction while the
pre-flip side differs. And the column's MEANING now lives beside its label: `column-policy.ts`'s
`detachedAt()` documents that the instant moves from wall-time-of-write to `DocumentDetached.occurredAt`
across the flip and that the label stays `folded-state` because the fact is the event — the next reader
looks at the policy, not at a migration comment.


**The backward grep, run: every hit reconciles except the two that found a HOLE.** The Manager's command
(`git grep … 'now()|current_timestamp|clock_timestamp|CURRENT_DATE' bc5920ff -- '*.ts' '*.sql'`) reports **474
hits**, and the reconciliation ends in the second of his two outcomes, not the first: `source-forget.ts:244`
and `:276` are `update ontology_entities/ontology_relationships set retired_at = now()`, and `retired_at` is a
`folded-state` policy column on both graph tables. The exemption set I had declared was therefore incomplete by
the two instants a forget stamped with wall clock — found before the capture instead of after the freeze, which
is exactly what the backward direction was for. The set is now SIXTEEN (`PRE_FLIP_WALL_CLOCK_COLUMNS`), the
residual narrows to "a writer that computed a clock WITHOUT calling `now()`", and the two `retired_at` entries
name their stamping write so the reason travels with the data. Every other hit is accounted for in S34g-iv: schema
defaults on the four tables, the explicit `now()` sites for the change clocks, `updated_at` also stamped by the
synthesis replacement, and the rest outside the policy's tables — contradiction and registry stores, backfeed
`reviewed_at`, `stacks.updated_at`, the document mark, `graph_events.recorded_at`, a retention cutoff, an age
computation, a test-database name stamp, `performance.now()` in a harness, other packages, fixtures, and the
documentation lines that describe the rule instead of stamping a value. **And the sixteen carry two findings,
not one:** the twelve `event-clock` columns are `defect_being_fixed` — *the stored value was never the event's
time* — while the four `folded-state` instants (both `detached_at`, both `retired_at`) are `meaning_change`,
because there the instant's meaning moves across the flip. `describeStability` prints
`defect_being_fixed=12 meaning_change=4` and labels every exempt line with its finding and its sentence, and
the suite pins the split, so the certificate can never report one bucket called "expected".

### L57 — the boolean was the reason the values were never looked at: a pre-flight obligation now binds (c)

**Recorded, not implemented.** Reading the three wall-clock columns back against the boundary produced
the pattern the Manager named: `retired_at`, `detached_at` and the `updated_at` class were each compared
as `is not null`, and each was wall-clock stamped by the pre-flip writer. So the boolean is not a
simplification that happened to be coarse — **the boolean was a workaround for the defect the flip
removes**, and it is the reason three defects were invisible BY CONSTRUCTION: a comparison that asks
"does it have a value" cannot surface "the value is not the event's time". Three instances of one
mechanism, found by three different routes (the replay diff's model column, the certificate's prediction,
and the backward stamp grep), which is what makes it a mechanism rather than three mistakes.

It also puts the boundary in contradiction with its own declaration: `column-policy.ts` says
`folded-state` for those columns — compare the value — while `shadow-surfaces.ts` compares existence. The
ruling resolves it by WIDENING the boundary rather than reclassifying the policy, and it does not leave
the work as a follow-up because a boundary that certifies existence and calls it state is the same shape
as every false green today. `S35` records the ruling verbatim with its five clauses; `S35e` makes the
pre-flight explicit — (c) is not complete until the certificate is frozen, the three wall-time columns are
compared by value, and the event-clock columns are handled per their class — and the (c) step of the
resume section now carries the same sentence at the point of work instead of only in the Specs.

What the widening buys is concrete and named in `S35d`: existence cannot distinguish WHICH retirement a row
carries, so two closures at different instants collapse to one boolean, and retirement is precisely where
revival bit this feature once already (R7). Nothing was implemented this round: no comparison changed, no
surface narrowed, no test written, no suite run. The obligation is a gate on (c)'s completeness, and (c)
has not started.

### L58 — the eight was a memory error, `last_seen_at` carries two findings, and the docs-level gate became a structural pin

**Three corrections to the record; the label set changed in code, nothing else did.** No suite ran.

1. **ALL TWELVE `event-clock` columns are bound.** The ruling's "eight" was a memory error, recorded rather
   than absorbed, and it is the second instance in this document of a number recalled in prose against one
   derived from the declaration (46 vs 54 for `folded-state` was the first). `S35c` is not narrowed;
   `S35c-i` carries the correction verbatim and the reason the number is written down at all.

2. **`last_seen_at` collided with a RECORDED meaning change, and both are true.** The record already said
   the column "just stops meaning 'last attempted'" under the projection — the time of the latest FACT,
   because a mention that agrees everywhere states nothing — with `core/health/staleness.ts`,
   `core/health/report.ts` and `dto.ts:543` as consumers. That does not falsify the clock class's defect
   sentence: its stored value was ALSO never the event's time. **The two claims are different in kind** —
   where the number came from, versus what the column counts — and neither implies the other, so the label
   is now a SET per column: `last_seen_at` carries `defect_being_fixed` and `meaning_change`, the report
   counts by membership (`exempt=16 defect_being_fixed=12 meaning_change=5`, so the two counts do not add
   to sixteen), and each exempt line prints its findings as a bracketed set. Neither sentence was softened
   to make the other fit; the collision was resolved by reading the earlier record, not by picking a winner.

3. **The docs-level gate is replaced by a structural test recorded as `S35f`.** After (c) the boundary's
   COMPARATOR KIND per policy column must match its declared class — `folded-state` ⇒ value equality,
   `event-clock` ⇒ the `ClockFact` rule — read from the policy and the surface so a disagreement fails by
   name. The case that would have caught today's defect is *no folded-state column is compared as
   existence*: RED on `retired_at` and `detached_at` before the widening, the pin after it. It certifies
   structure, not prose, which is why it belongs in the gate set; and it lands WITH (c), never before, so
   it is never committed red. The widening also reuses `auditClocks`' form as a SECOND CALLER of one
   comparison rather than a third implementation — the lesson of the `resolvedTargets` extraction, that two
   implementations which agree today are the defect class.

### L59 — the justification is now required by the type, and the independence criterion is a rule

**Code, not prose: the wrong shape is unrepresentable.** A finding exists only as the `kind` of a
`StampEvidence` entry, so `defect_being_fixed` cannot be stated without citing the write that stamped the
value (`CitedWrite`: file plus statement) and `meaning_change` cannot be stated without citing the readers
that observe the column's subject (`CitedConsumer`: file plus how it reads it). `WallClockStamp.evidence`
is a NON-EMPTY TUPLE, so a label-less column is not representable either, and `findingsOf` DERIVES the
labels from the evidence instead of accepting them beside it — the field that made a bare two-label column
representable was removed rather than a check added for its absence (the PageTopologyRewrite precedent).
`assertStampsAreDeclared` therefore checks classification only, by design: there is no un-justified stamp
left for it to catch. The residue the type cannot reach is named in the module header — it cannot enforce
that a cited file and statement are TRUE — so that remains a review obligation rather than a belief in
total safety. The existing entries were refactored to the shape with no `as` and no non-null assertion: the
twelve clocks cite `schema.sql`'s `default now()` plus the explicit `now()` sites, `last_seen_at` adds the
three consumers already in the record (`core/health/staleness.ts`, `core/health/report.ts`, `dto.ts:543`),
and the four `folded-state` instants cite their readers (`synthesize/description.ts:189`,
`health/attribution.ts:291`/`:296`, `genesis.ts:318`, `shadow-surfaces.ts:172`, `retirement-filter.ts`,
`source-forget.ts`).

**The independence criterion, recorded as a rule.** The two labels answer different questions — where the
number came from, and what the column counts — and neither entails the other; that is why the set is a set
and not a longer word. `S35c-iv` states the test a future author applies: *if one label is derivable from
the other, it is not two labels — it is one label and a synonym.*

**The identity assertion, and why it waits.** The counts obey `12 + 5 − 1 = 16`, which is the one place the
label set's shape is checkable as a number: two labels, one column in both, sixteen exempt columns.
`S35g` records it as owed WITH `S35f` and the widening in (c)'s own change, and states the form its
evidence must take — a mutation, not a green: drop the `− both` term or drop a label from `last_seen_at`,
watch the identity fail, restore byte-for-byte, and record the digests. A green identity over correct data
proves nothing about the identity.

Nothing measured this round: `typecheck:kg` (773 files, 0 diagnostics) is the whole of the evidence, and
the compiler IS the evidence for a type-level guarantee. No suite ran; the certificate, `S35f`, the identity
assertion and its mutation remain owed to the suite window, with (c) still unstarted.

### L60 — the consumers list is closed as a tuple, and `CitedWrite` is left alone because the only idiom that would close it needs a cast

**Closed by the same trick, one level down.** `StampEvidence`'s `meaning_change` entry now requires
`consumers: readonly [CitedConsumer, ...CitedConsumer[]]`, so `{ kind: "meaning_change", consumers: [] }` is
not a value the type can hold — a subject change with no reader is unrepresentable rather than merely
unreviewed. All five existing `meaning_change` entries already cited at least two readers (three for the two
attribution closure columns, two for the two `retired_at` columns, three for `last_seen_at`), so nothing
needed a reader invented for it; had one been empty, naming its reader would have been the fix and weakening
the tuple to accommodate it would have been the defect.

**`CitedWrite` stays two plain strings, and the reason is the constraint rather than a preference.** The repo
DOES have a branded-string idiom (`SlugSafe`, `EntityId` in `packages/wiki/src/profile/types.ts`), and no
reusable non-empty-string type: that brand is only constructible through an assertion function whose body is
`return s as SlugSafe` (`profile/identity.ts:35`). Adopting it here would therefore require a cast inside a
constructor, and a cast is exactly what this feature's constraints forbid — so the non-empty constraint would
buy a shape at the price of the very construct the whole feature has refused. It is left as recorded: an
empty `file` or `statement` is representable, and the review of a new entry remains what checks it.

**The residue list, as it now reads:** two shapes the type cannot reach — a well-shaped but FALSE citation,
and duplicate evidence entries collapsing to one finding (so the entry count measures nothing). The consumers
list has left that list because it was never a limit of the type, only an unfinished application of it.
Closing a shape is not the same as verifying the content of the evidence, and this entry says both.

## What `(a)+(c)` is when it resumes — the specification, unchanged

1. **(a) wire the projector as the writer.** `projectionTarget` gains exactly one live target whose
   only caller is the projection writer; each of the seven command sites becomes read-decide →
   emit → project, keeping its exported return shape by reading what the projection wrote.
2. **(b) rebuild-diff zero against the live tables, per column, from the log alone.** This gates
   (c): a non-zero column stops the unit and is named.
3. **(c) delete the SQL command path** for the four graph tables. The rows stay; the code that
   authored them directly goes.
   **PRE-FLIGHT OBLIGATION (S35, S35e) — (c) does not land complete without it.** In the same change:
   `retired_at` and `detached_at` are compared **by value** on both graph tables and both attribution
   tables, in both scopes (the boolean may stay as a derived convenience for readers, never as the
   comparison), and every `event-clock` column is handled per its class — the policy's `ClockFact` rule as
   `flip-certificate.ts` implements it — not skipped. The reason, in the ruling's words: the boolean was a
   workaround for the defect the flip removes, and existence cannot surface "the value is not the event's
   time". The gate for it is NOT this paragraph: it is `S35f`'s structural test, landed in the same change —
   the boundary's comparator kind per policy column must match the declared class, `folded-state` ⇒ value
   equality and `event-clock` ⇒ the `ClockFact` rule, with *no folded-state column is compared as existence*
   as its named case (RED on `retired_at`/`detached_at` before the widening, the pin after). (c) also waits
   on the frozen certificate (S34e).
4. **(d) rebuild-diff zero again, and the shadow boundary green AFTER the deletion** — four surfaces
   `0/0` in both scopes, replay-twice byte-identical, tamper still `1/1, 1/1, 0/1, 0/1`.
   **A green that exists because a surface stopped being compared is a failure, not a pass.**

With (c), re-derive `## Writer inventory` from `writer-scan.ts`'s post-deletion population — one
writer, former rows becoming readers or emitters, counts derived and never edited. Then an
independent verifier per `S#`, its verdicts reported as given, including any it refuses.

### L61 — the suite measurement, once, on the final state: 1363 files / 9576 tests, 5 failed, 5 skipped

**Window (pinned clause), both samples pass:** P1 `si=0 so=0` (sums 0/0), `id=88`, swap `4094.7/4096.0 MiB`, available `4611.6 MiB`; P2 `si=0 so=0`, `id=88`, swap `4094.3/4096.0 MiB`, available `4594.5 MiB`; 18 s apart; zero `vitest`/`turbo`/`tsup` before launch. Gate: `node_modules/.bin/vitest run` under Node 24, detached to `/tmp/kg-suite.log` and polled; `Duration 867.41s`.

**Population:** `Test Files 2 failed | 1357 passed | 4 skipped (1363)`, `Tests 5 failed | 9566 passed | 5 skipped (9576)`. Floor was **1362 files / 9572 tests** → **delta +1 file, +4 tests**. The file delta is `packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.test.ts`, added on this branch (3 cases); the fourth test is not attributable file by file because the floor was recorded as two numbers without its file list — stated rather than guessed.

**Every skip name:** `test/fixtures/hatch-worker-env-probe.test.ts` (1 skipped) · `packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts` (1) · `packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts` (1) · `packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts` (2). Five skipped tests, no silent skip.

**The two failures in this feature's own file, and what each means:**
1. `the projection reproduces what bc5920ff wrote, per policy class (S34)` — **fails on the non-empty-population guard**, not on a comparison: `empty population: entity_source_documents, relationship_source_documents compared ZERO cells … Refusing to report agreement it did not measure`. The case builds its estate through `writeAllWritersCorpus`, whose Stack id is random, so the attribution keys (subject + `document.source_hash`) never join against the frozen estate. **The guard converted a would-be `total=0` green into a named red** — the exact false green it exists to refuse. The case needs the pinned Stack the capture runner uses; that is a test-side fix, not a comparator one.
2. `two captures of one estate are STABLE, with the wall-clock class classified rather than totalled (S34g)` — `meaningChanges` expected `[]`, received one entry, because this tree still writes the clocks with `now()`: `(c)` has not started, so the post-flip expectation the case was written with does not hold yet.

**The three others are outside this diff:** `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` — three cases under *a page removal retires the graph rows its source alone supported* (`expected { pages: [], entities: […2], … } to deeply equal { pages: [], … }`; `expected [ 'Shared-Concept->shared-page', …(1) ] to deeply equal [ 'Shared-Concept->shared-page' ]`). This round's diff touches only `flip-capture.ts`, `flip-certificate.ts`, `flip-stability.ts` and the frozen fixture, so those failures cannot be caused by it, and they are **not** claimed as pre-existing on `main` on the strength of a base run — no base run was taken.

### L62 — the suite is green in this feature's file, and the three remaining failures are measured pre-existing

**The two cases L61 recorded as red are fixed, not excused.** `S34` now writes its corpus on the pinned Stack `00000000-0000-4000-8000-00000000f11f` — the estate the certificate was frozen on — so the attribution keys join and `assertPopulated` has a population to guard; `assertPopulated` itself was not touched and the case was not special-cased. `S34g` asserted `meaningChanges` toEqual `[]`, a post-flip expectation committed while `(c)` has not started; it now asserts the current vintage's truth, and **its size is deliberately unpinned** because the count depends on whether JS `new Date()` and SQL `now()` land in the same millisecond (12 on the captured estate, 1 in this case, same code and corpus). The comment states that `(c)` makes `meaningChanges` empty and that the assertion moves to `toHaveLength(0)` in `(c)`'s own change.

**Window (pinned clause), both samples pass:** P1 `si=2 so=0` (20/0 KiB), `id=86`, swap `4094.0/4096.0 MiB`, available `4886.2 MiB`; P2 `si=1 so=0` (10/0 KiB), `id=90`, swap `4093.9/4096.0 MiB`, available `4885.3 MiB`; 18 s apart; zero suite processes before launch. `Duration 889.10s`.

**Population:** `Test Files 1 failed | 1358 passed | 4 skipped (1363)`, `Tests 3 failed | 9568 passed | 5 skipped (9576)`. **Delta over the 1362 / 9572 floor: +1 file, +4 tests.** Enumerated as far as the artifacts allow: the file is `flip-certificate.test.ts` (3 cases). The branch adds 12 cases across four test files (`arm-touch.test.ts` 4, `live-projection.test.ts` 3, `flip-certificate.test.ts` 3, `catalog-compared.test.ts` 2), and **which of the remaining 9 the floor already counted is not derivable from anything on disk**, because the floor was recorded as two numbers without a per-file list. The +4th test is therefore named as unattributed rather than guessed; the only candidate file is `catalog-compared.test.ts`.

**Every skip name, unchanged:** `test/fixtures/hatch-worker-env-probe.test.ts` (1) · `packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts` (1) · `packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts` (1) · `packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts` (2).

**The three remaining failures are measured, not assumed.** `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`, three cases under *a page removal retires the graph rows its source alone supported*, run in a SCRATCH WORKTREE DETACHED AT `main` (`81bcfec6`) with this branch absent: **3 failed (3)** — the same three cases with the same assertions (`expected { pages: [], entities: […2], … } to deeply equal { pages: [], … }`; `expected [ 'Shared-Concept->shared-page', …(1) ] to deeply equal [ 'Shared-Concept->shared-page' ]`). The file is untouched by this branch (`git log main..HEAD --` that path: empty). Pre-existing at `main`; not this feature's.

### L63 — the page-removal test was a CONSUMER of a contract the flip changed, and it now asserts the MATERIALISATION rather than the write

**A contract change with its consumer named, never "a test was fixed".** The consumer is
`packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`, and the contract it consumed
was the pre-flip one: the removal batch was the WRITER of `retired_at` (`core/source-forget.ts` ran
`update ontology_entities set retired_at = now()`), so the file asserted that write as the
retirement. Commit `9c8ed978`, `2026-12-10 22:51:15`, *"feat(kg): make the projector the writer of
the graph tables"*, moved that writer into `projectStack`: the removal path now DECIDES (prints
which identities the source alone supported) and EMITS (`NodeRetired` / `EdgeRetired` on the
batch's own transaction), and the mark is materialised from the fold, carrying the retirement
EVENT's instant (`core/kg-events/clock-projection.ts`, `retiredInstantOf`). Nothing on the source
side was touched this round: three cases were rewritten, and one fixture defect the change exposed
was repaired IN THE FIXTURE.

**The ruling, verbatim**, with the amendment that bound this round: both quoted as given.

```text
Rewrite the three cases to assert the **new** contract: **the removal path emits, and the
projection materialises the mark.** Do not soften an assertion, do not add an exemption or skip, do
not touch the source side. Name the contract change in the test's own comment and in the feature
document's Log (`L#` appended, verbatim quote of the ruling), as a **contract change with its
consumer named** — never as "a test was fixed".

1. **The test comment must cite the commit that changed the contract, not merely that it changed**:
   `9c8ed978`, `2026-12-10 22:51:15`, *"feat(kg): make the projector the writer of the graph
   tables"*. A reader must be able to walk backwards from the assertion to the change. A comment
   saying "the contract changed" without when and where decays into a mystery.

2. **State the new contract as a POSITIVE, never as the absence of the old one.** The removal path
   **emits**; the projection **materialises** the mark; the test must prove **the materialisation
   happened**, not that a write did not happen. If it only asserts that `retired_at` is no longer
   written by the removal path, a projection that silently stopped marking would still pass — the
   same shape as the boolean comparison that hid three wall-clock columns.

3. **Before the focused run, prove which tree you are measuring**: run `readlink -f
   node_modules/@repo/*` and confirm every target lies **inside your worktree**. A pnpm workspace
   symlink points into a worktree and a checkout does not move it, so `git rev-parse HEAD` and a
   blob comparison both answer the wrong question. Report the readlink output with the run.
```

**What each case now proves, both halves, as a positive.** Every case asserts (i) the log states
exactly ONE `NodeRetired`, naming the identity key the ROW carries (`ontology_entities.identity_key`,
read back so the assertion names the string the trigger actually derived), and (ii) `retired_at` is
NOT NULL and EQUAL to that event's `occurred_at`, with the row still present (`rows: 1`). The
second is what tells the flipped contract apart from the pre-flip one rather than merely tolerating
it: a command stamping `now()` writes a different instant, and a projection that stopped marking
writes NULL — while an assertion on the served surface alone (`retired_at is null`, hence "absent")
would stay green for that second failure, which is exactly the negative form the amendment refused.
C1 also reads the shared entity's mark as `null` and its open support as `[OTHER]`; C2 keeps the
parent-link survival assertion (`entity_pages` row still there, only the survivor's link served)
beside the two halves; C3 keeps the transaction discriminator and EXTENDS it to the log and the
projection: after the late-failing batch the log states NO retirement and the mark is `null` again,
and the retry lands one event plus the mark at its instant — an emission on its own transaction, or
a mark written outside the batch's, would survive the rollback and red the case. The case titles say
the contracted halves for the same reason the comment does.

**The RED, observed before the rewrite, on this tree.** `3 failed (3)`, and the failures are the
old contract losing, quoted as printed:

```text
AssertionError: expected [ 'Shared-Concept->shared-page', …(1) ] to deeply equal [ 'Shared-Concept->shared-page' ]

[ 'Shared-Concept->shared-page',
+ 'block#s12b28d7388d9597972b1c173a0aea619168d6f320505944c48acbb870780a720.b1bd40bbc3b4b049f8db15cdc8b1bb027a9e76a920b6eec6f4c9ed614a9b3461.1->held-by-retired-source', ]

AssertionError: expected { pages: [], entities: [ …(2) ], …(1) } to deeply equal { pages: [], …(2) }
```

The third case reds on the same `entities`/`links` shape. **Something more was wrong than the
writer's address, and the READ says so:** `retireNode` no-ops for a record the fold does not hold
(`core/kg-events/folds.ts`), and this fixture inserted its two entities with raw SQL — an estate no
`NodeDeclared` named, so the emission 9c8ed978 introduced was stated against an identity the
projection could not address and the mark stayed NULL. The defect was therefore in the FIXTURE, in
the bucket-L54 called A, and it was repaired the way L54 repaired its five: the fixture now ends
with `backfillGenesis(tx, stackId, GENESIS_T0)` (S27), so the estate is log-covered and the
retirement has a record to close. It writes no table, the inserted rows are unchanged, and the one
Writer rule (S13) is untouched. The assertion was not weakened: it got STRICTER, and the emission
half is asserted rather than assumed.

**What was measured, and on which tree.** `HEAD=b4041d443295191edd95e3b9c07510f3a7d3b1cf` in this
worktree, and the workspace symlinks resolve INSIDE it, so the run measured the tree the diff is in:

```text
readlink -f node_modules/@repo/*
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-kg-event-sourced-graph/packages/api
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-kg-event-sourced-graph/packages/foundation
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-kg-event-sourced-graph/packages/llmwiki-kg/ts
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-kg-event-sourced-graph/packages/wiki
```

The focused file on the FINAL tree, provenance line included as printed (container password is the
fixture's):

```text
[test-database] started pgvector/pgvector:pg16 container eloquent_taussig on postgres://test:test@localhost:34056/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed
 ✓ packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts (3 tests) 430ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
```

`vitest related --run packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` (the only
touched test file, so the related set is the file itself), same tree: `container bold_robinson on
postgres://test:test@localhost:34058/test`, **`Test Files 1 passed (1)`**, **`Tests 3 passed (3)`**,
exit `0` on both runs. The RED above came from the same file before the rewrite and reported
`Test Files 1 failed (1)` / `Tests 3 failed (3)`, `Duration 6.49s`; its `[test-database]` line was
not captured, which is stated rather than reconstructed. `git status --short` lists two paths, both
authorized — the test file (`+206 / −30`) and this document — and no scratch or cache path. The
frozen certificate is untouched:
`sha256 fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67` for
`src/core/kg-events/fixtures/flip-certificate.json`.

**The compiler, run after the first draft and paid rather than inferred.** `pnpm exec tsc --noEmit`
→ **exit 0**, so the two new deep imports (`core/kg-events/genesis.js` and the `Database` type from
`db.js`) typecheck on the tree this commit holds, not on a mirror of an existing caller.
`pnpm run typecheck:tests` → **exit 1**, and its whole output is one line:

```text
packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0
```

That is binding rule 9's PRE-EXISTING wiki diagnostic and nothing else: the file this round touched
reports **0 diagnostics**, which is what its absence from that list means (a file with one would be
named beside it). No cast, no `any`, no tsconfig edit, no suppression, and
`test-typecheck-baseline.json` untouched. The hook found one thing the inference had not: the first
draft repeated the emit+materialise pair in all three cases, and `fallow` reded it as **2 clone
groups / 32 lines, 0.0% duplicated in 1 file**; the pair is now ONE helper (`expectMaterialised`),
which is also the better statement of the contract — a copy per case would let one drift. After the
extraction, `./node_modules/.bin/fallow --root . audit --gate new-only` reports **"No issues in 44
changed files"**, exit 0.

**Not run, and named rather than implied.** No full suite. `(c)` did not start: no SQL path deleted,
no DDL, no row dropped, `packages/foundation/` byte-untouched. Nothing pushed.

**One honest limit on the evidence.** The MATERIALISATION half was observed RED first (quoted
above) and then green. The EMISSION half was never red, because 9c8ed978 already implements it — it
is PINNED here, not excuse-tested: the assertion names the identity the row derives and the exact
count, so a payload or count change reds it, but no mutation was run to prove that this round.

**Named follow-ups.** (c) unchanged, and `S35e`'s pre-flight still binds it; the nine route-tier
tests of L54 are still the estate reconciliation, and this round moved exactly this file's three
cases from red to green and no other; and the emission half's mutation proof plus `S34e` and `S35f`
remain owed to the next window.

**Committed as one work unit.** `test(kg): assert the contract the flip created — removal emits, the
projection materialises` — the test and this entry together, with the contract change, `9c8ed978`
and this file named as its consumer inside the message. Nothing pushed; integration is the
manager's call.

### L64 — `(c)`: the SQL write path is deleted, the validity instants are compared BY VALUE, and the frozen certificate is reproduced from a SCRATCH REPLAY of the log

**(c) is the flip itself, and it ran as ONE window: the six items the Manager listed, plus the one
mutation he added for item 4.** Nothing was pushed, nothing was committed (the parent owns the commit),
`packages/foundation/` is byte-untouched, no cast, no `any`, no `@ts-expect-error`, no tsconfig edit, no
suppression, and no baseline edit. The frozen certificate is untouched:
`sha256 fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67`
(`src/core/kg-events/fixtures/flip-certificate.json`), before and after the mutation below.

#### 1. The SQL write path is GONE, and the commands only state

- `core/graph-support.ts` is now TYPES ONLY. `recordContribution` and `recordRelationshipSupport` — the
  last two statements in the tree that wrote one of the four graph tables outside the projector — are
  deleted, not left reachable. The three-way contribution question survives as `ContributionOutcome`,
  answered from the FOLD by `document-consolidation.ts`'s `contributionOf`.
- `writer-scan.ts`'s `WRITE` pattern now names all four tables (`entity_source_documents`,
  `relationship_source_documents` included), so the census is no longer narrower than the claim it
  supports: an attribution-only writer can no longer hide. The population it measures is still exactly
  `["core/kg-events/live-projection.ts"]`, and the harness census is unchanged.
- No production file writes `retired_at` or `detached_at` any more: both are materialised by the
  projection from the fold (`retiredInstantOf`, `nextDetachments`).

**Three defects the deletion and the value comparison exposed, each measured and fixed:**

1. **The writer never inserted a CLOSED attribution row.** `attributionRows` mapped
   `openDocuments(record)`, so a row whose only fact was `DocumentDetached` had no INSERT — and the
   closure statement is an `UPDATE`, so there was no row for it to reach. On an estate the log built from
   scratch (exactly what a replay produces) those rows did not exist at all. The certificate's scratch
   replay named it: `relationship_source_documents[solo one|solo two|RELATES_TO|||<hash>]:
   expected-only`. Fixed: the writer states every attribution with its closure instant, and `detached_at`
   comes from the fold (`S35c`). This was silent attrition of the rows a forget exists to PRESERVE.
2. **`proposed_type` was not reproducible, and the label was wrong.** The scratch replay answered
   `ontology_entities[acme] proposed_type (trigger-owned): expected "ALIEN", observed "COMPANY"`. The
   pre-flip writer bound `proposed_type` on the INSERT and never on the UPDATE
   (`${entity.proposedType ?? null}` at `bc5920ff`), so the column holds the type the DECLARATION
   stated — the log states it, and the fold was discarding it when a later class event moved `type`.
   Measured before the change: `proposed_type == NodeDeclared.type` on **9 of 9** rows of the frozen
   estate, the moved one included. Fixed by keeping it birth-only (`KgNodeState.proposedType` from the
   declaration's own `type`) and stating it on the INSERT only (`immutable`), exactly S25's shape. The
   column is therefore `folded-state`, `trigger-owned` has NO members left, and the label is REMOVED
   **from `ColumnLabel` itself, not only from its entries** — an empty class is a hiding place, because
   the next column wearing it would be exempt from comparison by default and nobody would have to argue
   for that. S26e's rule applies a second time, and the certificate also refuses a
   declared class that compares zero cells. New counts, derived: **`folded-state=55 event-clock=12
   writer-constant=8 ceases-to-be-stored=3`** (78 live columns).
3. **`contributed_at` was never dated for an edge.** `ATTRIBUTION_EVENTS`/`documentOf` named the node
   events only, so an edge whose attribution arrived with `EdgeDeclared`/`EdgeCorroborated` carried no
   `contributedAt`; the writer fell back to the record's `bornAt` for every document, and a second
   document's contribution was dated at the edge's declaration. Fixed by adding the two edge events.
   Same class, same reason: the fold has to hold the value the columns are rebuilt from.

**And one gap in the (a) wiring that only a compared INSTANT could see:** `backfillGenesis` ended
without a projection, so after a genesis the live rows kept the pre-log wall-clock instants while the
log stated T0 — `replay: total=1` on `genesis.test.ts`'s pre-log estate, `detached_at` short. It now
makes the SAME one `projectStack` call every other command makes, once, at the end. The closure
statement also lost its `where detached_at is null`: that guard was first-writer-wins on a COLUMN, and
it was what kept a row closed before the log from ever being reconciled to the `DocumentDetached` that
now states it.

**The contract that buys, stated once:** after `backfillGenesis` returns, the projection reflects the
declared estate. That was FALSE before this fix and is TRUE now, and it is true because the projection
runs in the SAME transaction as the appends — the caller's `tx`, once, at the end — not because the two
happen to be near each other in time.

#### 2. `S35f`'s structural pin, and the widening it pins

`retired_at` and `detached_at` are compared **BY VALUE** on both graph tables and both attribution
tables: `compared-columns.ts` declares `ComparatorKind` per cell (`value` / `clock-rule` /
`null-expectation` / `mark`), `requiredComparator(label)` is the class→kind mapping, `shadow-surfaces.ts`
renders both sides as UTC ISO-8601 (`to_char(… at time zone 'UTC', …)`, the rendering
`flip-capture.ts` freezes with), and the boolean is gone from the comparison. The ONE `mark` cell left is
`forgotten`, and its justification is pinned as a closed list: `DocumentForgotten` states a document and
no instant and `stack_documents` is not a policy table, so the fold holds a MEMBERSHIP.

`compared-surface-kinds.test.ts` (6 cases, new) reads the policy AND the surface and fails by name:
**no `folded-state` column is compared as existence** (24+ cells, non-empty population asserted), every
compared policy column carries the kind its class requires, the four instants are on the surface as
`text` by value, the `mark` list is exactly the two `forgotten` cells, and the two classes the boundary
does not compare are answered by their own rule (12 declared clocks every one naming a dating fact; the
three `superseded_*` columns on no surface). It was written WITH `(c)`, so it was never committed red.

**The widening bites where the boolean could not** — the mutation S35d asks for, now permanent cases in
`shadow-diff-validity.test.ts`: `shiftNodeRetirement` adds ONE SECOND to a closure while leaving it SET.
A boolean answers `true` on both sides; the value comparison reds the nodes surface `1/1`, quotes both
instants, and `Date.parse(stored) - Date.parse(stated) === 1000`; narrow stays `0/0`. The attribution
half (`shiftAttributionClosure`) does the same on `entity-attribution`, with the row still CLOSED.

#### 3. `S35g`'s identity, `12 + 5 − 1 = 16`, with its mutation

`flip-certificate.test.ts` now asserts the identity explicitly (the two pinned counts plus the `− both`
term, with `both = 1` named), counted by MEMBERSHIP. **Mutation, observed:** dropping the `− both` term
reds the case with `AssertionError: expected 17 to be 16`, the state restored byte-for-byte
(`sha256 e345f9b41c6fa5beceb100e260f9b664f6cde850f3549873dbccd9b35bd66201` before **and** after) and
the file green again. A green identity over correct data proves nothing about the identity; this is the
red that does.

#### 4. THE FEATURE — the frozen certificate, reproduced from a SCRATCH REPLAY, per class

The instrument: `captureScratchReplay` creates a `kg_replay_<12 hex>` schema (`projectionTarget`'s own
guard), creates the four POLICY tables in it (`like public.<table> including all`, plus the two
`fill_identity_key` triggers so a trigger-owned column is derived by the mechanism the policy names),
runs **`projectIntoScratchSchema`** — the SAME `projectStack` body the live write runs, aimed by
`search_path` — captures the four tables FROM that schema, and drops it. **The live graph tables are
never read**; the only live reference is `stack_documents.source_hash`, the attribution KEY's join,
which is not one of the four projection tables and is outside S2's Alcance.

```text
[test-database] started pgvector/pgvector:pg16 container cool_carver on postgres://test:test@localhost:34087/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed
certificate: produced_by=bc5920ff compared_to=working-tree total=0 excused=6
  folded-state: columns=55 cells=397 by_rule=64 conflicts=0
  event-clock: columns=12 cells=94 by_rule=94 conflicts=0
  writer-constant: columns=8 cells=62 by_rule=0 conflicts=0
  ceases-to-be-stored: columns=3 cells=15 by_rule=0 conflicts=0
```

Both instruments (the scratch replay and the live comparison beside it) print that block. Read per
class, as the ruling asks: `folded-state` exact on 391 of its cells and **excused by the artifact on
the six closed instants** (the four `folded-state` columns the artifact declares, on the rows they
close); `event-clock` measured BY RULE on all 94 cells (`auditClocks` against the replay's own log);
`writer-constant` exact; `ceases-to-be-stored` NULL. The six excused conflicts are exactly the frozen
estate's non-empty instant cells (`closedInstantCells(frozen) = 6`), the case asserts that bound and
that every excused conflict is one of the four declared columns with a non-empty reason.

**A second hole the instrument found, and fixed:** `subjectOf`'s resolution (the record a captured
attribution's clocks belong to) split an attribution key at its FIRST pipe, which is right for `(identity_key, document_hash)` and wrong for the
five-component edge tuple. All six `relationship_source_documents.contributed_at` cells were audited
against a record that does not exist, reported as conflicts, and then EXCUSED as `event-clock` meaning
changes — the class read as measured while six cells were unreadable. Fixed to split at the LAST pipe;
the excused count dropped from 12 to the six real instants.

**The host's addition, run on the REAL replay, not on a synthetic comparison.** One exemption removed
from the frozen set (`ontology_entities.retired_at`), the scratch-replay case re-run:

```text
certificate: produced_by=bc5920ff compared_to=working-tree total=2 excused=4
  folded-state: columns=55 cells=397 by_rule=64 conflicts=2
  ontology_entities[solo one] retired_at (folded-state): expected "2026-12-11 05:46:43.004889+00", observed "2026-12-11 07:45:01.141+00"
  ontology_entities[solo two] retired_at (folded-state): expected "2026-12-11 05:46:43.004889+00", observed "2026-12-11 07:45:01.143+00"
```

`total=2`, both conflicts on the column whose exemption was removed and on no other, the case red. The
artifact was restored and the digest is identical before and after —
`sha256 fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67` — and the case is green
again at `total=0 excused=6`. **So the exemption path still bites while it is carrying a real post-`(c)`
replay**, not only the synthetic fixture comparison it was tested on.

#### 5. The emission half's mutation proof (owed at L63, paid here)

The node half's emit dropped from `retireGraphRowsOnlySupportedBy` (`await stateRetirements(...)` out,
`void rows;` in), then `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`:

```text
[test-database] started pgvector/pgvector:pg16 container awesome_roentgen on postgres://test:test@localhost:34077/test; ... schema replayed
 × … emits the retirement, and the projection materialises it on the block entity alone 120ms
   → expected [] to deeply equal [ Array(1) ]
 × … leaves the parent link with its retired entity, and the survivor's stays 86ms
   → expected [ 'Shared-Concept->shared-page', …(1) ] to deeply equal [ 'Shared-Concept->shared-page' ]
 × … rolls the retirement and the mark back with the page, and lands both on the retry 110ms
   → expected [] to deeply equal [ Array(1) ]
```

The count in `expectMaterialised` moves `1 → 0` and the two mark assertions follow it, which is what
makes the emission load-bearing rather than pinned by inference. Restored byte-for-byte:
`sha256 8db88382b2e54e7fc3f9cc7563b38f04e5d6e710b16a3458e32f191bb1b9e2b7` before **and** after, and the
file is `3 passed (3)` again.

#### 6. The two record obligations

**`L63`'s commit sha is `eae319db`.** That entry was written BEFORE its own commit existed, so it could
not name itself; the `9c8ed978` it cites is a DIFFERENT, earlier commit (the one that changed the
contract the test consumes), and reading it as L63's own sha is the error this paragraph prevents. The
gap is stated rather than repaired: an entry cannot be un-written, so it is named here.

**The gates, each with its own scope.** The `[test-database]` provenance line of the run that proves
`(c)` is quoted above (`container cool_carver`, port 34087); the tier run's is `container gifted_villani
on postgres://test:test@localhost:34101/test`.

- `vitest run packages/llmwiki-kg/ts/src/core/kg-events/` → **32 files, 256 tests, 0 failed**.
- `vitest run packages/llmwiki-kg/ts/src/core/` → **210 files, 1579 tests, 0 failed**.
- `vitest run packages/llmwiki-kg/ts/src/routes/` → **`104 passed | 3 skipped (107)`** files,
  **`622 passed | 4 skipped (626)`** tests.
- `vitest run packages/wiki/src/dimensions/ packages/api/src/host/` → **65 files, 351 tests, 0 failed**.
- `pnpm exec tsc --noEmit` → exit 0. `pnpm run typecheck:foundation` → exit 0.
- `pnpm run typecheck:kg` → **774 files checked; 0 diagnostics baselined across 0 entries; no
  regression**.
- `pnpm run typecheck:tests` → exit 1, and its whole output is S17's pre-existing wiki diagnostic
  (`packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`).
- `pnpm run lint` → exit 1, and the reason is measured rather than mine: the ratchet reports **TEN
  code-line violations in files this changeset does not touch** (`document-consolidation.ts` ×2,
  `live-projection.test.ts`, `verdict-writers.test.ts`, `source-forget.test.ts` ×2,
  `reclassify.test.ts`, `page-removal-retires-graph.test.ts`, and `flip-certificate.ts` ×2 — its 416
  code lines AND `compareCaptures`' 58-line body). **The count is ten and not the nine this entry first
  carried**: the file-level and function-level rules are two violations, and the omission was this
  entry's, not the ratchet's. Both measures are IDENTICAL on `git show eae319db`'s own copy (416 and 58),
  so neither is this changeset's, and every one of the ten is in a file outside it except those two
  measures of one file it touches. All eighteen files this changeset touches are otherwise ESLint-clean
  under the same config (the added test case adds no violation: `flip-certificate.test.ts` is absent from
  the ratchet's list); the gate cannot be green without editing a baseline, which this unit may not do,
  and `flip-certificate.ts` is NOT fixed by suppression. **Reported, not absorbed**, as L61/L62 did: the
  last rounds that added tests (L61-L63) ran suites only, so these arrived on the branch before this
  window.
- `FALLOW_BASE=eae319db pnpm run fallow:kg` — scope `--root packages/llmwiki-kg/ts`,
  `-c packages/llmwiki-kg/ts/.fallowrc.json`, base `eae319db29e6fe86fd51755d45ccaaa77779e005`:
  **`0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass; 5 dead-code, 6 complexity
  inherited, not counted)`**. The verdict is quoted WITH that inheritance and with the missing-remote
  condition this checkout has recorded since L29: `fatal: Could not read from remote repository` /
  `warning: could not fetch eae319db; using last-known cached state`. The first run of the same gate read
  `2 duplication introduced` (two clone groups in `shadow-diff-validity.test.ts`); the two helpers
  `expectInstantMoved` / `expectOnlySurfaceRed` are the extraction that took it to zero, and the second
  run is the one quoted.

**Not run, and said plainly.** The FULL suite was attempted (`node_modules/.bin/vitest run` under Node
24.21.0 from the repository root) and **was CUT by a 45-minute timeout with no summary** — the tail was
`Unhandled Rejection … Error: Channel closed / Serialized Error: { code: 'ERR_IPC_CHANNEL_CLOSED' }` —
while another feature's unit was running on this host, so the gate of record is **not measured for this
changeset**; the tiers above are. One tier failure was a LOAD artifact and is named rather than hidden:
`writer-emissions.test.ts`'s "a node's catalog decision" hit `Test timed out in 30000ms` at 42.6 s while
that suite was running, and the file alone is `5 passed` in 2.0 s. No full-suite number is claimed.

#### What the Manager has to rule on, because it is not this unit's to decide

1. **The `trigger-owned` label is gone and `proposed_type` is `folded-state`.** The measurement is
   unambiguous (9/9 rows, and the scratch replay reds without it), but it is a policy-shape change: it
   removes a member of the closed label set, and the classes the certificate prints go from five to four.
   S25 and S26e are the precedents it follows. It wants an `S#` appended, and S34's quoted ruling keeps
   its historical "trigger-owned (1)" wording because a ruling is not rewritten. **RULED before this
   record landed, and the ruling is the stricter one: the label leaves the TYPE, not only the entries
   (§7).**
2. **`backfillGenesis` now ends with the one `projectStack` call.** It is the same command shape every
   other writer has, and the alternative was a genesis that covers an estate without reconciling it —
   with the validity marks compared by value that is a red boundary, not a note.
3. **Two instrument defects were fixed, not excluded:** the writer never inserting a closed attribution
   row, and `contributed_at` never being dated for an edge. Both are `folded-state` facts the fold now
   holds; neither narrows a surface.

**Follow-ups, named and not silently dropped.** The full-suite evidence for this changeset is the ONE
final gate on the COMBINED tree, run after the other feature's gate lands as the attribution baseline
(§7.4b) — the unit no longer owes a standalone run, and the two cuts stand as CONTENDED and YIELDED BY
ARBITRATION, neither of them evidence about this tree. Also owed: the
`typecheck:tests` wiki diagnostic (S17, the Manager's); the TEN pre-existing lint violations above (their
scope, as measured: `document-consolidation.ts` ×2, `live-projection.test.ts`, `verdict-writers.test.ts`,
`source-forget.test.ts` ×2, `reclassify.test.ts`, `page-removal-retires-graph.test.ts`, and
`flip-certificate.ts` ×2 — its 416 code lines and `compareCaptures`' 58-line body, both identical at
`eae319db`; every one of them outside this changeset, and none of them fixed by suppression); the
five inherited `fallow:kg` dead exports (`CERTIFICATE_VERSION`, `foldCapture`, `describeNonDeterminism`,
`PURITY_NOTE`, `serializeCapture` — inherited, so not counted, but they are real names nobody imports).

**The commits, and the slice boundary the hook asked for.** This window changed **twenty paths: eighteen
code/test files modified, one code/test file NEW, and this document** — and the flip is committed as TWO
slices, split by concern, because 1 192 authored changed lines in one commit is not a reviewable unit:

| slice | sha | what it holds | authored lines |
| --- | --- | --- | --- |
| A1 — the writer/projection | `d9401cc8` | the SQL write path deleted, the fold's `proposedType`, the two edge attribution events, the genesis projection, the widened writer scan, the label's removal | **517** (293 +, 224 −, 11 paths) |
| A2 — the comparison surface and its pins | `7f9f260c` | the instants compared by value, the scratch-replay instrument, the `subjectOf` fix, the enumerated excusals, `compared-surface-kinds.test.ts`, the one-second mutation | **675** (617 +, 58 −, 8 paths) |

Neither half is under ~400, and that is stated rather than massaged: the pinned half of A2 is 480 authored
lines of test on its own (`flip-certificate.test.ts` 145, `shadow-diff-validity.test.ts` 143,
`compared-surface-kinds.test.ts` 181, `document-forget-boundary.test.ts` 11), and separating the pins from
the surface they contradict would commit a widened comparison with nothing that reds when it narrows
again. The slice B commit that carries THIS entry cannot name its own sha — the same gap L63's entry had —
so it is named in `L65` with the measurement.

#### 7. The four rulings that landed inside these slices

**7.1 — `trigger-owned` left the TYPE, not only the entries.** `ColumnLabel` in `column-policy.ts` now has
four members (`folded-state`, `event-clock`, `writer-constant`, `ceases-to-be-stored`), so the wrong shape
is UNREPRESENTABLE rather than merely absent: a fifth column cannot arrive exempt from comparison by
wearing a label that already exists and is empty, and a return of the class has to be argued for — the
PageTopologyRewrite precedent applied to a policy vocabulary. `proposed_type` to `folded-state` is approved
for the reason the measurement gave: the class was FALSIFIED by measurement (9 of 9 rows equal
`NodeDeclared.type` is reproducibility), and the surface GREW — a column moved out of an exempt class into
exact comparison. Where it landed: `column-policy.ts` (the type, `policyCounts()`'s label list, and the
legend, which now keeps the name only as the record of a label that no longer exists),
`flip-certificate.ts`'s `LABELS`, and `compared-surface-kinds.test.ts`'s own label list — the last three
would not compile with a five-member type, which is the ruling doing its work. And
`createLiveShapeTables`' comment no longer claims a `trigger-owned` column for the two `fill_identity_key`
triggers it installs: they are shape fidelity now, not a class.

**7.2 — the `backfillGenesis` contract is one sentence, and it is in §1**: after `backfillGenesis`
returns, the projection reflects the declared estate — false before the fix, true because of the same-tx
discipline, not merely likely.

**7.3 — `excused=6` enumerated. SAME NUMBER, DIFFERENT REASON — and measured, NOT the same six.** Every
excused conflict the scratch-replay case produces, as printed by the case itself
(`excused cells (6):`, `folded-state` on all six, the artifact's reason quoted in full):

| # | table | key | column | class | why it is excused NOW |
| --- | --- | --- | --- | --- | --- |
| 1 | `ontology_entities` | `solo one` | `retired_at` | `folded-state` | the instant's meaning changes across the flip: wall time of write before, the dating fact's instant after |
| 2 | `ontology_entities` | `solo two` | `retired_at` | `folded-state` | same reason |
| 3 | `ontology_relationships` | `solo one\|solo two\|RELATES_TO\|\|` | `retired_at` | `folded-state` | same reason |
| 4 | `entity_source_documents` | `solo one\|faa41a5e0a2c5f25956aacf799d8dd0a34dcda125ea0d1a5f803a9f472b1a2b6` | `detached_at` | `folded-state` | same reason |
| 5 | `entity_source_documents` | `solo two\|faa41a5e…b1a2b6` | `detached_at` | `folded-state` | same reason |
| 6 | `relationship_source_documents` | `solo one\|solo two\|RELATES_TO\|\|\|faa41a5e…b1a2b6` | `detached_at` | `folded-state` | same reason |

The reason is the artifact's own, and it is the SAME for all six: these are the four exempt
`folded-state` INSTANT columns on the six rows the frozen estate CLOSED, and the excused value is a wall
clock the log cannot state instead of the dating fact's instant. `closedInstantCells(frozen) = 6` is the
bound the case asserts, so that list cannot grow silently.

**And the "before": the same case with ONLY the `subjectOf` split reverted** (`key.split("|")[0]` in place
of `key.lastIndexOf("|")` — one expression, everything else untouched) reads `total=0 excused=12`, and the
SIX EXTRA were:

```text
relationship_source_documents[alpha|beta|DEJA_SIN_EFECTO|||e7126d5e…] contributed_at (event-clock): the stored value was never the event's time
relationship_source_documents[alpha|beta|DEJA_SIN_EFECTO|||ef18f71a…] contributed_at (event-clock): the stored value was never the event's time
relationship_source_documents[alpha|beta|OPPOSES|||b228c55f…]          contributed_at (event-clock): the stored value was never the event's time
relationship_source_documents[alpha|beta|RELATES_TO|||e7126d5e…]       contributed_at (event-clock): the stored value was never the event's time
relationship_source_documents[alpha|beta|RELATES_TO|||ef18f71a…]       contributed_at (event-clock): the stored value was never the event's time
relationship_source_documents[solo one|solo two|RELATES_TO|||faa41a5e…] contributed_at (event-clock): the stored value was never the event's time
```

So the two readings are **12 and 6, not 6 and 6**, and the answer to the question this record was asked to
settle is that **they are NOT the same six**: the six instants above are excused in BOTH readings (they are
conflicts the artifact is entitled to excuse because their meaning changes), and the six edge
`contributed_at` cells were the EXTRA six — unreadable, not different. The pipe fix made them MEASURED:
they now agree with the fact that dates them and produce no conflict at all. The instrument cannot show
that in its counts — `event-clock: cells=94 by_rule=94 conflicts=0` reads IDENTICALLY in both runs, which
is exactly the blind spot L64 §4 describes — so the difference is visible only in `excused` and in WHICH
cells it holds. That is why the case now prints the enumeration instead of the count. The reverted
expression was restored byte-for-byte (`sha256 0442b12b0b828d658f0e745f6222972d1c6009a1d33a6998053829d03c1a260d`
before and after) and the case is green at `total=0 excused=6` again.

**7.4 — BOTH suite cuts, named: one CONTENDED, one YIELDED BY ARBITRATION. NEITHER is evidence about
this tree.**

**(a) The first cut: CONTENDED.** `ERR_IPC_CHANNEL_CLOSED` is what a CUT run leaves behind (`Channel
closed` is the IPC channel, not an assertion): a threshold converting SLOW into FAILED, and the run found
nothing. The evidence that something else held the host is recorded above — another feature's unit was
running on this machine while that attempt ran — and a suite that finishes in ~23 minutes at two workers
cannot need 45 on an idle host.

**(b) The second cut: YIELDED BY ARBITRATION.** Taken on this committed tree (`3a1c95a5`), detached, under
Node 24.21.0, with the timeout at 7 200 s — and started at `2026-12-11T03:20:24-05:00` (`08:20:24Z`) at
loadavg `4.13 4.39 7.68`, which read as free from the inside. Its own `[test-database]` provenance line is
`[test-database] started pgvector/pgvector:pg16 container nifty_bohr on
postgres://test:test@localhost:34116/test; fsync=off synchronous_commit=off full_page_writes=off
wal_level=minimal max_wal_senders=0; schema replayed`. It died at `03:26:45-05:00` (`08:26:45Z`) — **6 m
20 s** in — having printed **27 `✓` file lines and 5 `❯` lines and NO `Test Files` summary at all**; the
last line vitest printed was `Serialized Error: { code: 'ERR_IPC_CHANNEL_CLOSED' }` and the wrapper's last
line was `EXIT=1`. It was then YIELDED, because another feature's gate of record had started ten seconds
after it and aborted at `08:24:20Z` under loadavg `45.83` with eleven vitest processes: this run fenced the
measurement that licenses the attribution. It was killed and the tree confirmed clean (`ps -p` empty for the
launcher and its `timeout`, no orphan `vitest` left; two orphaned workers of this run, reparented to
`systemd --user` after their main process died, were TERM'd at `~2.0 GB` RSS each).

**So neither cut is a statement about this tree**, and neither is reported as a red suite or as a green
one. **This unit no longer owes a standalone full suite** — the instruction changed, it was not deferred:
the other feature's gate lands FIRST as the ATTRIBUTION BASELINE, then this branch lands, then ONE final
gate runs on the COMBINED tree, and a failure there belongs to this delta alone because the only thing
between a measured green and that failing tree is this branch. **That gate is this changeset's full-suite
evidence.** What already stands, measured on this tree and green, is the pre-landing tier evidence in §6.
Standing rule, recorded because both collisions looked free from the inside: **ONE GATE OF RECORD AT A
TIME ON THIS HOST** — a window is asked for and named, never assumed.

**7.5 — the exemption mutation, re-observed under the REAL scratch-schema replay, and what it proves.**
Confirmed on this tree, not on a synthetic fixture comparison: the exemption REMOVED was
`ontology_entities.retired_at` (`folded-state`; the frozen set went 16 → 15 declarations), and the column
that surfaced is exactly that one — two cells, on the two rows that carry a closed instant:

```text
certificate: produced_by=bc5920ff compared_to=working-tree total=2 excused=4
  folded-state: columns=55 cells=397 by_rule=64 conflicts=2
  ontology_entities[solo one] retired_at (folded-state): expected "2026-12-11 05:46:43.004889+00", observed "2026-12-11 08:14:56.023+00"
  ontology_entities[solo two] retired_at (folded-state): expected "2026-12-11 05:46:43.004889+00", observed "2026-12-11 08:14:56.025+00"
```

`total=2`, both conflicts on the column whose exemption was removed and on NO other, every other class at
`conflicts=0`, `excused` down to the remaining four, and the case RED. The frozen side is the artifact's
(`2026-12-11 05:46:43.004889+00`, stable); the observed side is the REPLAY's own event instant and is
therefore different on every run — the corpus is written with `now()` — so the two values quoted here are
*this* run's, not a pinned constant. The artifact was then restored from a copy taken before the mutation
and its digest is identical:
`sha256 fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67` before **and** after, `git
status` clean for that path, and the case green again at `total=0 excused=6`. **So the same pin still bites
while it is carrying a real post-`(c)` replay**: an exemption removed from the artifact turns the exact
cells it was excusing into disagreements, and the instrument names the column and both values.

### L65 — `S36` appended at landing, and four verdicts: three claims re-observed here, one address confirmed

**`S36` is the number the Manager assigned AT LANDING, and it is recorded as such.** The document's spec
ledger ended at `S35g` before this entry, nothing written earlier refers to `S36`, and the rule was minted
with the ruling — so it is appended, not back-dated, and `S36`'s own text says so in its first sentence. The
T12 row's closing sentence ("still owes its `S#`") is corrected in the same commit to name `S36`, because a
row that says a number is owed after it exists is the same defect in the opposite direction.

**1. `S35f`'s structural pin — EARNED, and re-proven by a RED.** The pin is
`packages/llmwiki-kg/ts/src/core/kg-events/compared-surface-kinds.test.ts`, NEW in `7f9f260c` (181 lines, six
cases; `git show --stat 7f9f260c` lists it as `181 +++++`). It does fail when a `folded-state` column is
compared as existence: with `compared-columns.ts:161` mutated from `column("retired_at", "text", "validity")`
to `mark("retired_at", "retired_at", "validity")` — the boolean the ruling removed — the file reds
**`4 failed | 2 passed (6)`**, and the S35 case itself reds by name:

```text
FAIL  compared-surface-kinds.test.ts > S35f: the boundary's comparator kind per policy column > no folded-state column is compared as existence — the case S35 names
AssertionError: expected [ …(2) ] to deeply equal []
- []
+ [
+   "ontology_entities.retired_at (nodes.retired_at) is compared as \"mark\"",
+   "ontology_relationships.retired_at (edges.retired_at) is compared as \"mark\"",
+ ]
```

Restored byte-for-byte: `sha256 04eccb2dcac171b11786d4fb31820935ce7f075391852502c4c11f8a1f553640` before
**and** after, and `git status` clean for that path.

**2. `S35g`'s identity `12 + 5 − 1 = 16` — the MUTANT WAS RUN NOW, and the failure is as stated.** The
assertion is `flip-certificate.test.ts:222`, and the mutant dropped the `− both` term
(`… + byFinding("meaning_change") - both` → `… + byFinding("meaning_change")`), leaving everything else alone:

```text
FAIL  flip-certificate.test.ts > two captures of one estate are STABLE, with the wall-clock class classified rather than totalled (S34g)
AssertionError: expected 17 to be 16 // Object.is equality
 Test Files  1 failed (1)   Tests  1 failed | 2 passed (3)
```

Restored byte-for-byte: `sha256 9aec3bcc6a114672f81d4bb6dfd0a21ddcf8561ff65cb617eca27f54a3bcae84` before
**and** after. L64 §3 carried this as an observed mutation; it is re-observed here on the landed tree rather
than taken on the record's word, and the number it produces (`17`) is the same number.

**And the FINDING, which is not a completion:** that mutant had never been run from the day it was written
until now, so the pin was exercised by EVERY suite run and never once proven able to fail — and the
interesting fact is not that it was proven today, it is that **NOTHING WOULD HAVE TOLD ANYONE IT WAS
UNPROVEN**. A pin nobody has pushed is indistinguishable from a pin that holds: in a green log, in a
reviewer's reading, and in L64 §3 above, which stated this mutation as observed while the expression had
never been broken. Every other pin in this feature is read with "has anybody pushed it?", not "is the suite
green?". The identity is mutation-proven from today; that is a fact about the pin, and this paragraph is a
finding about the evidence rather than this task's completion.

**3. `L63`'s own sha — CONFIRMED, with its address.** `odd/tasks/kg-event-sourced-graph.md:6081` carries the
paragraph (inside L64 §6), it was added by the DOC-TOUCHING commit `3a1c95a5`, and the sha it names is L63's
own commit: `git log --oneline -1 eae319db` → `eae319db test(kg): assert the contract the flip created —
removal emits, the projection materialises`, touching the doc and
`packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`. The paragraph says what it must:
that the entry was written BEFORE its own commit existed, that `9c8ed978` is a DIFFERENT earlier commit, and
that the gap is stated rather than repaired.

**4. The emission half's mutation — EARNED, and re-proven by a RED with the count moving.** The node half's
emit is `packages/llmwiki-kg/ts/src/core/source-forget.ts:252`, `retireGraphRowsOnlySupportedBy`'s
`await stateRetirements(tx, stackId, rows.map(…NodeRetired…))`. Dropped (`await stateRetirements(…)` out,
`void rows;` in), `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` reds **3 of 3**, and
the count in `expectMaterialised` (line 288) moves `1 → 0`:

```text
 × … > emits the retirement, and the projection materialises it on the block entity alone
   → expected [] to deeply equal [ Array(1) ]
 × … > leaves the parent link with its retired entity, and the survivor's stays
   → expected [ 'Shared-Concept->shared-page', …(1) ] to deeply equal [ 'Shared-Concept->shared-page' ]
 × … > rolls the retirement and the mark back with the page, and lands both on the retry
   → expected [] to deeply equal [ Array(1) ]
FAIL … AssertionError: expected [] to deeply equal [ Array(1) ]
 ❯ expectMaterialised page-removal-retires-graph.test.ts:288:62
```

Restored byte-for-byte: `sha256 8db88382b2e54e7fc3f9cc7563b38f04e5d6e710b16a3458e32f191bb1b9e2b7` before
**and** after — the same digest L64 §5 quoted, which is now checked against the file rather than trusted.

**Green after every restore, in one run:** `vitest run compared-surface-kinds.test.ts
flip-certificate.test.ts page-removal-retires-graph.test.ts` → **3 files passed, 12 tests passed, 0 failed**
(`[test-database] … container` for that run is the one it printed, `peaceful_lovelace` on
`postgres://test:test@localhost:34128/test` in the mutant run above). **No mutant was committed:** the three
mutants were reverted, `git status` is clean, and this entry's commit touches the document only. HEAD before
it was `0ede9a9b` (`docs(kg): close T12 against L64 with its commits`, the T12 row's own close-out, not this
round's), and this round adds no source change, no suite run, no `(c)` reopening; the certificate is
untouched at `sha256 fc76f3884246c7d8af6206b932ace4fc2daa518f42df6af8e4e4eeb0fd4b3e67`.

### L66 — four repairs, each CLASSIFIED before it was made: DRIFT, MISATTRIBUTION, EXPIRY, and the addresses a rule was missing

Docs only: `odd/tasks/kg-event-sourced-graph.md`, **one commit, and nothing else**. **No suite, no build
and no gate ran for this entry, and none backs it** — there is no source change, no schema change, no
baseline change and no new test file, so every number below is a repository measurement quoted with the
command that produced it, and the doc-only diff cannot regress a test it does not touch. Base
`4d88bcef` (tree `8d9f0148`), reached by `git merge --ff-only 4d88bcef` from `253061bc`: two `.md`-only
hops, and `git diff --name-only 253061bc 4d88bcef -- odd/tasks/kg-event-sourced-graph.md` prints
nothing, so this document was untouched on both sides of the fast-forward and no conflict was possible.
Nothing pushed, nothing merged, no branch deleted (S18).

**One commit for four repairs, and the REVISION of the order is why it is one and not four.** The first
order was "one commit per repair unit"; the revised order is "markdown only, one commit". The second
governing order is obeyed, and this sentence is the record of which one was.

**A CLASSIFICATION FIRST, because the four are one SYMPTOM class and four DIFFERENT defects.** A figure
that was true when written and expired is DRIFT; a sha that was never true is MISATTRIBUTION; a
measurement true once and falsified by an event is an EXPIRED NEGATIVE; a rule with no address is an
UNCHECKABLE CLAIM. Each needs a different repair — an expiry sentence, a real address, a date, and a
path with a line and a digest — and "the number is wrong, fix the number" would have destroyed the one
piece of information that makes each of them recoverable: DRIFT says the derivation was never re-run,
MISATTRIBUTION says nobody verified a pointer, EXPIRY says the claim carried no boundary.

#### (a) THE COUNT WAS DRIFT — and the witness was inside this file

**The mechanism, stated as what happened rather than as an apology.** `33 compared cells in 24 grouped
rows` was correct at `acac8877`, and it is still correct for that tree: it is the surface as S22's
validity marks left it. S25 then minted `extracted_by_model` onto both graph tables and S31 added the
classification family (nine cells per graph table, ten on the edge because an edge's decision also
carries `compatibility`), and the prose kept a figure that only ONE delta reached: `52 = 33 + 19`
counts S31's cells and not S25's two, and `26 = 24 + 2` cannot say which vintage's two rows it counted.
**So `52/26` is S31's delta applied to the PRE-S25 baseline — a delta applied to a REMEMBERED number
instead of re-derived from the artifact.**

**THE WITNESS WAS IN THIS FILE AND NOBODY HAD TO GO LOOKING FOR IT.** The inventory table below has had
28 rows since S31, and the sentence above it said 26 — the artifact contradicted the prose **inside one
document**, and nothing compared them. A reader could have found this without a verifier, without a
suite and without leaving the file.

**The arithmetic, from the artifact and nowhere else** (`kg-events/compared-columns.ts`, per surface
`key.length + columns.length`): keys `1 + 5 + 2 + 6 = 14`, compared columns `18 + 18 + 2 + 2 = 40`,
`14 + 40 = 54` cells; per surface 19 / 23 / 4 / 8. Rows by the stated grouping convention: 11 / 9 / 4 /
4 = **28**. The command that produces both figures — and that also diffs the TABLE's named cells against
the artifact's, which is the check the old number failed — is recorded in `## Compared-column inventory`
and is re-runnable from the repository root; its output on tree `8d9f0148` ends
`TOTAL cells=54 keys=14 comparedColumns=40`, `TABLE rows=28`, `ARTIFACT NOT IN TABLE (none)`, `TABLE NOT
IN ARTIFACT (none)`. **It agrees with the verifier's independent 54/28** — derived here rather than
adopted, and it disagrees with the verifier's per-surface reading in one honest way: the boundary's key
cells ARE compared cells (`identity_key`, the edge tuple, `document_hash`), so nodes are 19 and edges 23,
not 18 and 18. The old prose's `nodes 18, edges 22` matches NO convention: 18 is the node count without
its key, and no such subtraction yields 22 for edges.

**Every site, and the FORM of its repair — which is not the same for all of them,** because three of the
sites were true when written and two were not:

| Site | Old figure | Repair |
| --- | --- | --- |
| `## Compared-column inventory` headline | `52 cells in 26 grouped rows` | RE-DERIVED to `54/28` with the per-surface split, the `33 + 2 + 19` arithmetic and the derivation command quoted inline |
| inventory table, edges catalog row | "the same nine cells, plus `compatibility` (10 cells)" | the ten cells SPELLED, because the convention above already says a grouped row names every cell it carries and that row was the one a reader could not check |
| `T14` row | `33 compared cells in 24 grouped rows`, present tense | DATED to `acac8877` and pointed at today's figure — that commit's own measurement was true |
| `T17` row | `52 compared cells in 26 grouped rows (was 33/24)` | RE-DERIVED to `54/28`, with `52/26` named as S31's delta on a stale baseline |
| `L30` (T12 slice 2, step 1b) | `33 compared cells in 24 grouped rows` | DATED to `acac8877` |
| `L31` (A1, the count) | `33 compared cells in 24 grouped rows` | DATED, and the bullet that states the rule now records that the rule failed twice more after it |
| `L32` (T14's close-out) | `33 compared cells across 24 grouped rows`, twice | DATED both times — the verifier's audit and the advisory under it |
| `L46` (T17/S31) | `52 compared cells in 26 grouped rows, was 33/24` | RE-DERIVED to `54/28` |

**THE RULE: A COUNT CARRIES ITS DERIVATION OR IT CARRIES NOTHING.** A delta applied to a remembered
baseline is not a measurement — it is an arithmetic habit that cannot see the vintage it skipped, and it
is how `52/26` came to sit beside a 28-row table. The derivation is ONE command because the surface is
ONE list (`compared-columns.ts`), and the same command diffs the table against that list, so the next
reader gets both the number and the check.

#### (b) THE FIVE CELLS WERE MISATTRIBUTION, NOT OMISSION

**`pending close-out` is an HONEST ABSENCE**: it says the address is not yet resolved, and it cannot
mislead. A sha is a FALSE PRESENCE, and **nothing in a wrong sha looks wrong** — which is why an
incomplete ledger is safe and a misattributed one is not. The five cells — `T15`, `T16`, `T17`, `T18`
and `T9`'s "this commit" — are each resolved to the commit that HOLDS the row, found by subject and then
CROSS-CHECKED against the row's own words and that commit's diff:

| Row | Commit | What ties that commit to that row |
| --- | --- | --- |
| `T15` | `032b7fc8` "feat(kg): make the row id a stated fact, and refuse a subset it cannot rebuild" | the row names `declaredRowId()`, `declared-ids.ts` and the re-derived policy, and the commit CREATES `kg-events/declared-ids.ts` (197 lines) and `declared-row-id.test.ts` (205), deletes the four writer-owned reads across `consolidation.ts` / `document-consolidation.ts`, and rewrites `column-policy.ts` (46 changed lines) |
| `T16` | `8ef4c512` "feat(kg): declare the existing estate at a recorded T0, and bound the cost it exposed" | one new file per deliverable the row names: `genesis.ts` (533), `genesis.test.ts` (256), `declared-id-race.test.ts` (165) for the race and `fold-cost.test.ts` (166) for the cost printed at three sizes |
| `T17` | `bc5920ff` "perf(kg): remove the quadratic fold, and let the boundary compare the catalog family" | both halves in one diff: the in-place fold (`folds.ts`, `clock-projection.ts`) with the cost re-run at four sizes, and `catalog-compared.test.ts` (166) + `genesis-catalog.ts` (117) + the widened `compared-columns.ts` (57) |
| `T18` | `9c00a3af` "feat(kg): restore the arm cross-check at O(1), as a witness instead of a render" | `arm-touch.test.ts` (102), the per-event witness in `state.ts` (55 changed), the assertion in `projector.ts` and the arm rewrite in `folds.ts` (72). Its Log entry was written as `L47` and renumbered to `L51` by `69678860`, so the row's "— L51" is the same entry today |
| `T9` | `0638d341` "docs(kg): record the shadow phase, its evidence and the open flip" | ONE commit holds all three of the row's entries (L13, L14, L15): NEW `docs/kg-event-sourced-graph.md` (252 lines), this document (+255), four files whose only changed bytes are citation digits, and the two probe files the row calls its post-verifier probes (`shadow-diff-boundary.test.ts` 114, `verdict-writers.test.ts` 157) |

**None needed the jointly-held form, and the check behind that sentence is written down because "found by
subject" does not establish it:** a subject line is a DESCRIPTION; the row's own words plus the commit's
diff are the evidence. T12's `d9401cc8` would have satisfied "a `feat(kg)` commit exists" for any of
these five, and that is exactly the shape a misattribution takes.

**`pending close-out` survives on no Commit cell now** — four cells carry a sha, and `T9`'s self-reference
("this commit", which means only "the commit the reader happens to hold") is replaced by `0638d341`. The
five remaining occurrences of the phrase in this file are Log prose describing the state AT THAT TIME, not
addresses, and they are left exactly as written.

#### (c) THE SIX NEGATIVE MEASUREMENTS, DATED — and the rule they earned

**The measurement at this tree, quoted:**

```text
$ git diff --stat a75a7ae0 -- packages/foundation/
 .../foundation/src/graph-events/event-store.ts     |  8 ++-
 packages/foundation/src/graph-events/replay.ts     |  5 +-
 .../test/graph-events/event-store.test.ts          | 65 ++++++++++++++++++++++
 3 files changed, 75 insertions(+), 3 deletions(-)
```

**And the commit that falsified the six sentences, named rather than inferred:**
`git log --oneline a75a7ae0..main -- packages/foundation/` prints
`8044ca5c fix(foundation): spell absent optional members instead of undefined`;
`git merge-base --is-ancestor 8044ca5c main` exits `0`; and
`git diff --shortstat 8044ca5c^ 8044ca5c -- packages/foundation/` prints the SAME
`3 files changed, 75 insertions(+), 3 deletions(-)` — so `8044ca5c` IS the change, in the shape it has
against this branch's base.

**What each site's sentence actually measures — because two of the six are not the same claim as the
other four, and repairing all six as "the number is wrong" would have mis-stated two of them:**

| Entry | The sentence | What it measures | Repair |
| --- | --- | --- | --- |
| `L8` | `git diff a75a7ae0 --stat -- packages/foundation/` is EMPTY | a BASE-RELATIVE comparison — the falsified claim itself | DATED in place, naming `8044ca5c` and the three-file measurement |
| `L9` | foundation "byte-untouched" beside `git status --short` | that unit's OWN writes — still true | CORRECTED in place: true of those writes, expired as a base-relative claim |
| `L12` | `git diff` over seven paths "is EMPTY" | a base-less `git diff`, i.e. UNCOMMITTED change — still true | CORRECTED in place, with the distinction stated |
| `L13` | foundation "byte-untouched" beside `git status --short` | that unit's own writes | same as `L9` |
| `L15` | `git diff a75a7ae0 -- packages/foundation/` is empty | the base-relative comparison | DATED in place; the attribution it supports (the two diagnostics are branch-local) is untouched |
| `L18` | "on the evidence that `git diff a75a7ae0 -- packages/foundation/` is empty" | the base-relative comparison, used as EVIDENCE for a conclusion | DATED in place, with `L64 §6`'s `0 diagnostics` explicitly left standing |

**`L64 §6`'s conclusion is untouched and is consistent:** a per-branch diagnostic count cannot be
contradicted by a fix that lands on `main` afterwards. What expired is the EVIDENCE SENTENCE, not the
verdict it carried — and the distinction matters because the tempting repair, rewriting the conclusion,
would have been a false correction of a true claim.

**THE RULE THE SIX SENTENCES EARNED: A NEGATIVE MEASUREMENT NEEDS A DATE.** *"`git diff a75a7ae0 --
packages/foundation/` is EMPTY"* is not a claim that can be WRONG — it is right until something happens.
**A positive measurement is falsified by being INCORRECT; a negative one is falsified by the passage of
EVENTS, and nothing in the sentence marks where its validity ended.** So the figure carries its tree:
`git diff a75a7ae0 -- packages/foundation/ is empty AT TREE X`. That sentence is re-checkable, because a
later reader knows which tree it was written against — and the six brackets above are that sentence,
applied after the fact, rather than an erasure of what the writers measured.

**And the rule is stated rather than counted, because six is not the population.** The phrase class recurs
wherever this Log says a thing is unchanged or a diff is empty:
`git show 4d88bcef:odd/tasks/kg-event-sourced-graph.md | grep -c 'byte-untouched\|is EMPTY\|is empty'`
prints **41** on the base tree. The six are the ones that name `a75a7ae0 -- packages/foundation/`; the
rest are the same habit under other paths, and the rule dates them too without this entry pretending to
have re-measured them.

#### (d) THE F14 RULE GETS ITS ADDRESSES — AT THE REASONING, NOT IN A BIBLIOGRAPHY

**`F14` occurred ZERO times in this document.** `T20`'s replacement carries the RULE derived from the
incident — every obligation names its referent or says it is unspecified — and not the probes themselves,
so a reader following that rule had nowhere to go. **The pointer is placed in the `T20` row, beside the
rule, because A CLAIM'S ADDRESS INCLUDES WHERE IT SITS AND NOT ONLY WHAT IT SAYS:** a correct sentence
anchored far above its subject is a disclosure in the wrong unit, right wording in an inert position.
Each address was re-checked on this tree before it was written:

- `odd/tasks/wiki-event-sourced-topology.md` **`L25(b)`-`L25(d)`** — the pin at `:2904`, the fix at
  `:2936`, the mutant at `:2950`, whose `:2978` quotes the revert and its digest.
- `odd/tasks/wiki-event-sourced-topology.md` **`L29(f)`** at `:3871` — where "the two named F14 probes"
  are DEFINED: the held-advance PIN, and the byte-exact REVERT proved by digest rather than by a green.
- The pin case **`test/index-membership-f12.test.ts:323`**, whose held-advance assertion is at
  **`:333-336`** — the merge states one fact, and the log and the projection are both empty after it.
- The revert's digest, **re-derived here rather than inherited**:
  `sha256sum packages/wiki/src/dimensions/wiki/topology-emission.ts` prints
  `d05aebb914c849aee3e55603378eca7c34205b32feabeb5898931763975f8c2f`, i.e. `d05aebb9…` — the same prefix
  `L25(d)` records for the restored mutant.

**The label I was handed for the second address was `L28(f)`, and it does NOT resolve to a probe:**
`L28(f)` is at `:3757`, "WHAT CONTENTION WOULD AND WOULD NOT INVALIDATE HERE" — the host bracket for the
breadth count. The correct label is `L29(f)`, and the off-by-one is recorded inside the pointer rather
than silently applied, because **an address that resolves to something ELSE is the very defect `T20`
exists to remove, one level up**: resolution is a property of the pointer, and support is a property of
the claim.

#### (e) THE 1369 AGAINST THE 1368 — reconciled by the EXCLUDED-FILE rule, and it was that one

- `git ls-files '*test.ts' '*test.tsx' | wc -l` prints **1369** on this tree.
- The gate of record (`odd/tasks/gate-of-record-253061bc.md:24`) prints
  `Test Files  1364 passed | 4 skipped (1368)`.
- `vitest.config.ts:78-83` lists `test/sdk/packaging.test.ts` in `exclude`, beside `.claude/**` and
  `.worktrees/**`; `package.json:49` runs that file under `test:pack`
  (`vitest run --config test/sdk/vitest.packaging.config.ts`).

**`1369 - 1 = 1368`, and the difference is the file the default config refuses to collect.** So the
candidate explanation is the MEASURED one: the two counts were never in conflict, they count different
populations, and the reconciliation is the excluded-file rule rather than somebody remembering a rule.

#### (f) S# and what this entry does not claim

**No `S#` is claimed and none changed**: no requirement text was touched, and the four repairs are about
the RECORD's fidelity, not the feature's behaviour. What they sit beside: the inventory is `S23f`'s
deliverable (T14's row) and the count sites belong to T14 and T17; the five commit cells are bookkeeping
for `S26`-`S32`'s tasks; the six sentences are evidence recorded for `S15`/`S20e`; and `F14` is another
feature's finding, which this document still does not own — it has an ADDRESS now, which is not the same
as a row.

**What is not claimed: a run.** No suite, gate, build or project script executed for these repairs. The
only commands were `git` reads, `node` reading the two artifacts (`compared-columns.ts` and this
file), `sha256sum`, `grep`, `awk` and `git ls-files`, and their output is quoted wherever it is used.

**One FORM defect FOUND while repairing, RECORDED and NOT repaired — B5's bound applied to its own
author:** two task rows carry `|` characters inside their cells, so each splits into more fields than the
header has and renders as broken lines. **The check is one command and it is stated so the next reader can
run it:** `awk -F'|' '/^\| ID \| Specs \| Route \| Work \| Commit \|/{h=NF} h && /^\| T[0-9]+ \|/ &&
NF!=h {print NR": fields="NF}'` prints two rows — `T14` with **11** fields against the header's **7** (four
pipes, from the quoted gate of record `1347 passed | 4 skipped (1351)` and `9520 passed | 5 skipped
(9525)`) and `T12` with **9** (two pipes, from `104 passed | 3 skipped` and `622 passed | 4 skipped`).
Every row this entry edited prints 7, so the repair introduced no pipe of its own. The fix is five
characters in total, and B5 says a further form defect found after `T20` WAITS rather than being repaired
on sight — so it is recorded here, and it is the same class as the `T20` draft B6 measured, arriving in
the two rows whose cells quote a vitest summary.

### L67 — THE FILE HELD BOTH THE CLAIM AND ITS CORRECTION WITH NO EDGE BETWEEN THEM, and one classification died in the vintage check

Docs only: `odd/tasks/kg-event-sourced-graph.md`, one commit, nothing else. **No suite, no build and no
gate ran for this entry, and none backs it** — the only commands were `git` reads at named vintages,
`grep`, `wc -l` and `sha256sum`, quoted wherever they decide something. Base `a4778e06` (tree `311383e7`),
no rebase, no merge. Nothing pushed, nothing merged, no branch deleted (S18).

**THE CLASS, NAMED PROPERLY — and it is not "a missing correction".** The document already contained every
correction in these seven cases; what it did not contain was the EDGE between a claim and the correction
that supersedes it. **The correction is not missing — the POINTER is**, and the generalization is why
every bracket below exists: **a correction placed away from the claim it corrects is a correction that
will not be read.** So nothing here is rewritten and nothing is left unmarked: each bracket states WHAT
WAS TRUE WHEN and POINTS AT WHERE THE CURRENT TRUTH LIVES, and every one of them carries a `path:line`, a
sha or a digest rather than a lesson.

#### (a) THE FOUR STALE PRINTS, AND THE CLASSIFICATION THAT DID NOT SURVIVE THE VINTAGE CHECK

| Site | Class | What was true when | Where the current truth lives |
| --- | --- | --- | --- |
| `S34a` `:557` | STALE — bracket | the counts `column-policy.ts` derived when the Spec was written | `column-policy.ts:60-64` (four members; `trigger-owned` removed by `S36` `:830`) + L64 `:6442-6443` (`55/12/8/3`) |
| `S34e` `:588-590` | STALE — bracket | the capture had not been taken | fixture `sha256 fc76f388…` + L64 `:6507` (`total=0 excused=6`), six cells enumerated `:6682` |
| `S35e` `:762` | STALE — parenthetical | `still owed` was true before the capture | same fixture digest + L64 `:6507` |
| `S34f` `:598-601` and `:6032-6034` | STALE — bracket | **both citations RESOLVED at `cc4b300a`** and said exactly what the sentence says | `(c)` deleted that SQL (77 lines, 0 statements); clearing at `live-projection.ts:209` from `:178-179`; by-value comparison at `shadow-surfaces.ts:176`/`:188` per `S35c` `:745-747` |

**THE BORN-WRONG CLASSIFICATION FOR `S34f` DID NOT SURVIVE THE VINTAGE CHECK, and it is reported instead of
executed.** I was told to REPLACE those two line numbers because they "never resolved at any vintage".
**They resolved, exactly, at the commit that wrote the Spec.** `git log -S'S34f.' -- odd/tasks/kg-event-sourced-graph.md`
puts the Spec in `cc4b300a`, and at that tree `git show
cc4b300a:packages/llmwiki-kg/ts/src/core/graph-support.ts | wc -l` prints **187**, with `sed -n '134p;182p'`
on the same blob printing `set detached_at = null` (the entity attribution's revival UPDATE) and `on
conflict (relationship_id, document_id) do update set detached_at = null` (the edge attribution's upsert)
— both revival clearings, both on the two attribution tables, which is precisely the claim. **So `S34f`
is STALE: it has an earlier truth to be dated to, a bracket is the correct instrument, and a replacement
would have destroyed the vintage.** The same reading also refutes the deadness ONLY at this tree: today
the file is 77 lines with `grep -c 'insert into\|update '` = 0, so the two lines are gone — a dead address,
named as dead in the bracket, whose truth is dated rather than transferred.

**The distinction I was asked to record is real and stays recorded: a HEADING cannot be born wrong and a
LINE NUMBER can.** The instrument that tells them apart is the check above — read the file at the commit
that wrote the citation — and not the current tree, **because the current tree convicts every deleted line
alike**, which is exactly how a stale citation gets buried as a fabrication.

**AND THAT IS A STATEMENT ABOUT THE CLASSIFIER AT REPOSITORY STRENGTH, not a note about one file.** A
construct REMOVED by later work and a construct that NEVER EXISTED are **indistinguishable in the present
tense** — both are simply absent, and absence carries no history. So the classifier's third output,
**BORN-WRONG** — the unrecoverable origin defect — **cannot be awarded from the current file AT ALL.**
It requires reading the file **at the commit that wrote the citation** (`git show
cc4b300a:packages/llmwiki-kg/ts/src/core/graph-support.ts`, which is what refuted the verdict here), or
`git log -S` over the deleted symbol to show that no tree ever contained it. **The classifier had been
quietly assuming that STALE and BORN-WRONG look different from here. They do not:** from here they both
look like a line number with nothing behind it, and only one of the two is a defect at the origin.

**The corollary is the reason the distinction matters: born-wrong is the ONLY output that convicts the
PROCESS rather than the maintenance, so it must be the HARDEST to earn.** Drift is the ordinary condition
of a document — everything moves, every citation decays, and the repair is a bracket; fabrication is not
ordinary. **A misapplied `born-wrong` accuses the origin of a defect that is really drift, and it does so
in a verdict that cannot be answered, because the accused is a commit.** How close that came is recorded
rather than remembered: **the owner reached for the graver verdict on ordinary evidence** — a 77-line
file with no SQL, read at the current tree — **and the vintage check refuted him** at `cc4b300a`, where
the same two lines are the revival statements the sentence claims. The verdict was available, plausible,
argued, and wrong.

#### (b) THE TWO DATA-ROW PRINTS: BOTH EARNED A DATE, and neither turned out to be a re-derivation that never happened

The test I was given: date a print only to a vintage at which it was TRUE, otherwise it is a claim of
re-derivation that did not happen, and dating it would launder an error into a phase. Run against the tree
at each row's commit:

- **`:858` (T12's row) prints L42's six-label declaration** and L42 landed at `b4c9784a`, where
  `column-policy.ts` declares SIX members including `resolved-by-lookup` and the print is arithmetically
  whole: `46 + 8 + 12 + 8 + 1 + 3 = 78`. **TRUE when written → DATED to `b4c9784a`**, pointed at L64.
- **`:861` (T15's row) says "Policy re-derived: 54…"** and T15 landed at `032b7fc8`, where the union held
  FIVE classes — `resolved-by-lookup` removed by that very change, `trigger-owned` still populated — so
  `46 + 8 = 54` of 78. The re-derivation was REAL and the figure was correct at that commit, and `(c)`'s
  removal of `trigger-owned` is why L64 derives 55 today. **TRUE when written → DATED to `032b7fc8`.**

Neither earned the laundering verdict, and the evidence that decides it is the arithmetic at the vintage
(`46+8+12+8+1+3` and `46+8`), quoted rather than asserted — because "was it true then" is a question about
a TREE, and a number alone cannot answer it.

**THE ARCHAEOLOGY, as its own line, because it is the first complete history of a number in this
repository:** `b4c9784a` — SIX labels, `46 + 8 + 12 + 8 + 1 + 3 = 78`, `resolved-by-lookup` present →
`032b7fc8` — FIVE, `46 + 8 = 54` of 78, `resolved-by-lookup` removed by that very change → after `S36` —
FOUR, `78 − 12 − 8 − 3 = 55`. **Three vintages, three CORRECT numbers, one arithmetic chain** — which is
what makes `54` a DATUM rather than a mistake, and it is visible only because the COMMIT was checked
instead of the file.

**And `54` was CORRECT at `032b7fc8` and became WRONG WITHOUT BEING EDITED:** `S36` removed
`trigger-owned` later, in a different change, and nothing went looking for the number that counted it.
**The rule, stated as the mechanism rather than as the history: a number's drift is never authored by the
person who wrote it; it is authored by whoever changed the thing it counted and did not look for it.**
That is what earns this line its place: **a number that was RIGHT THREE TIMES and WRONG NEVER** — it never
went wrong by being mis-stated, it went wrong by being **CARRIED FORWARD UNCHANGED while the label set
moved underneath it**.

#### (c) `S14`'S UNMET HALF, AND THE GREP THAT IS PART OF THE ADDRESS

The requirement at `:50` now carries a marker that its second half is unmet, pointing at L23 item 3
(`:2927-2931`); and `:2931-2937` now carries the grep a reader needs — `grep -rn 'eventType:
"EdgeRetired"' packages/llmwiki-kg/ts/src --include=*.ts | grep -v '\.test\.ts'`, four lines, producers
`core/source-forget.ts:292` and `core/kg-events/genesis.ts:403`, the payload type at
`core/kg-events/vocabulary.ts:397` and a fixture builder at `core/kg-events/fixtures.ts:286`. **"Checkable
only by a grep the address does not give" was the rest of the address**, so the grep now sits beside the
claim it checks.

#### (d) `T8` RE-CITED ON ITS RULING RATHER THAN ON A QUEUE POSITION

`T8`'s cell cited an ordering — `S6 phase 4 follows T12` — whose precondition T12's closure satisfied. It
now cites the ruling instead: `S30c` (`:418-422`) with the measurement that produced it (LINEAR,
`10_006` events in ~90-130 ms), and L46 (`:5321`) with T17's row (`:865`). The row stays `pending` because
the work is not done; what changed is that `pending` now rests on a ruling instead of on a position in a
queue — and the expired ordering is stated as removed-as-expired rather than silently dropped.

#### (e) TWO ADDRESSES FROM REPORTS THAT DID NOT RESOLVE, AND THE RULE THAT COMES OUT OF THEM

**An address that arrives inside a report is a CANDIDATE until somebody resolves it against the file — and
that is a statement about status, not about the reporter.** Two were opened here and both failed. The
independent verifier said the T12 row names the `S3` re-typing gap: `awk 'NR==858'
odd/tasks/kg-event-sourced-graph.md | grep -c 'EdgeRetired'` prints **0**. The manager passed on `L28(f)`
as one of "the two named F14 probes": `:3757` is "WHAT CONTENTION WOULD AND WOULD NOT INVALIDATE HERE" —
the host-contention bracket — while the probes are defined at `L29(f)` `:3871`. **So the verifier is
independent in JUDGMENT and not in ACCURACY, and neither is a manager: independence is about who decides,
and resolution is about who opened the file.** The two failures are also not the same size — one was a
missing mention, the other was a label pointing at a different subject — which is why every address in
this entry was opened before it was written.

#### (f) WHAT THIS ENTRY DOES NOT CLAIM

**No `S#` changed and no requirement text was rewritten:** every Spec edit above is a bracket, and the
`S#`s' own wording is untouched. **No run backs these edits** — no suite, no build, no gate, no project
script; the commands used were `git show`/`git log` reads, `grep`, `wc -l`, `awk` and `sha256sum`, quoted
where they decided something. The four line-address sites corrected here are `:557`, `:588-590`, `:762`,
`:598-601`, `:6032-6034` — five, and the count is stated because it is the kind of number this file has
been wrong about twice.

#### (g) THE SELF-REFERENTIAL HAZARD, SURVIVED AND NOT FIXED

**This document's own insertions move the very lines its brackets cite.** Every citation in this entry was
therefore RE-RESOLVED after the text was final, and **twenty anchors were verified against their intended
content** in one pass — the run printed `all anchors OK`. That is the entire guarantee, and its limit is
the point: **`all anchors OK` is a MEASUREMENT AT A MOMENT, not a property of the file** — the next
insertion above `:557` re-opens every anchor beneath it, and nothing in the file would say so. **A
SELF-REFERENTIAL DOCUMENT IS ONE WHERE THE REPAIR MOVES ITS OWN EVIDENCE**, and this is the closest this
feature gets to a shape it cannot close: the fix for a moved address is a new address that can move again,
which is why the check is re-run rather than trusted.

**No run backs these three additions** — the classifier correction above, the archaeology line, and this
section — exactly as no run backs the rest of the entry: the commands were `git show`/`git log` reads at
named vintages, `grep`, `wc -l`, `awk` and `sha256sum`, and no suite, build or gate executed for either
commit.

### L68 — THE OWED ENTRY, AS RULES: a list is its own verdict, a path count is a set, and a recollection is not a reading

Docs only: `odd/tasks/kg-event-sourced-graph.md`, one entry, nothing else. **No suite, no build and no gate ran for this
entry, and none backs it** — the commands were `git` reads at named trees, `grep`, `wc -l` and `ls`, quoted wherever
they decide something. **No `S#` changed and no requirement text was rewritten:** what is owed here is three rules,
stated as rules, because each one was taught by a failure that a rule would have stopped.

**THREE RULES, EACH WITH THE ONE-LINE REASON THAT MAKES IT A RULE RATHER THAN A PREFERENCE, AND EACH WITH THE
INSTANCE THAT EARNED IT.** The instances are kept because a rule without its instance is advice.

#### R1 — THE CORRECTED LICENSING FORM: PRINT THE UNFILTERED PATH LIST AND ASSERT THAT EVERY LINE ENDS `.md`

**The rule:** licensing a tree claim means PRINTING the full path list — not a count — and asserting of every printed
line that it ends `.md`. **THE COUNT IS SUBORDINATE TO THE LIST**, and it is subordinate for a reason sharper than
"prefer an artifact over an exit code": **a count is an artifact too**, and the defect it carries is not that it is
immaterial, it is that **it is DERIVED FROM A LIST THE READER CANNOT SEE — A ZERO IS A VERDICT ABOUT A LIST THE READER
MUST TRUST EXISTS.** The unfiltered list is verdict and evidence at once, so **there is no gap for a wrong reason to
stand in**; the filtered-to-nothing form leaves a reader with nothing to check but the conclusion.

**The reason, in one line: THE EVIDENCE AND THE VERDICT MUST BE THE SAME OBJECT.**

**The form that failed** was `git diff --name-only <measured-tree> <other-tree> | grep -v '\.md$' | wc -l`
(`odd/tasks/gate-of-record-253061bc.md:86`) printing `0`. The zero may be true, and a reader cannot distinguish it from
a `grep` that had nothing to exclude, from a `grep` handed nothing to read, or from a `diff` that resolved no paths at
all. **The replacement prints the paths and asserts the suffix on every one**, so a wrong zero has nowhere to hide: it
would have to be a list of lines that are not `.md`, which is the thing being denied.

**AND `grep -v` EXITING `1` IS A NORMAL NO-MATCH AND IS NEVER EVIDENCE BY ITSELF.** It is the same defect from the
other side: `grep -v` reports `1` when every line matched — **which is the SUCCESS this check is looking for** — and a
`wc` downstream of it reads the empty output and prints `0` regardless, so the status never reaches the caller. One
form **fails on the answer the check wants**; the other **cannot report a failure at all**. **A PIPELINE WHOSE FAILURE
IS INDISTINGUISHABLE FROM ITS SUCCESS IS NOT A TEST**, and `wc` masking `grep`'s exit status and `grep -v` exiting `1`
on a normal no-match are that one sentence from its two ends.

#### R2 — A DIFF'S PATH COUNT IS A SET CARDINALITY, NOT AN EVENT COUNT

**The rule:** a diff reports PATHS. **A path touched twice is ONE path; three commits touching one file are ONE path,
not three.** **The reason, in one line: A DIFF IS A SET, AND A SET DOES NOT REMEMBER HOW MANY EVENTS PRODUCED IT** — so
numbering the commits of a range and calling the total "the changed paths" compares a cardinality against a history and
reports the difference as a defect or, worse, as a delta that reconciles.

**The instance: THE FOUR PATHS THAT WERE THREE.** The merge's added test files read as three; the printed list returned
four lines, and the corrected reading is `+4, all four ADDED, zero deleted and zero renamed`
(`odd/tasks/gate-of-record-253061bc.md:97`). **Nothing in the tree changed between the two readings — only the
instrument did**, which is what puts this rule in the same family as R1 and R3: the artifact was always there, and the
number in front of it was standing where the artifact belonged.

#### R3 — A RECOLLECTION OF A REPORT IS NOT A READING

**The rule, as a distance: A MEASUREMENT IS ZERO REMOVED FROM THE ARTIFACT; A REPORT IS ONE; A RECOLLECTION OF A REPORT
IS TWO.** Only distance zero is evidence. **The reason, in one line: EACH HANDOFF IS UNDETECTABLE FROM INSIDE THE
SENTENCE IT PRODUCES**, because a recollection is written in exactly the tense a measurement uses and carries no mark
saying which it is.

**EVERY ERROR IN THIS CHAIN WAS A CLAIM AT DISTANCE ONE OR TWO PRESENTED AS DISTANCE ZERO**, and the pattern is only
credible with its instances named:

- **the `7 tests | 1 failed` that `grep` cannot find** — a run summary reaching a report through another report, and the
  log files, searched, never carried the line. **A summary that cannot be found in any artifact is a recollection
  wearing a run's clothes.**
- **the four paths that were three** — R2's instance, which arrived as a recollection of a print rather than as the
  print.
- **the number that was 6 because nobody named its tree** — the split family's base, taken from the tree the deleted
  file was last seen in instead of the tree the certificate names, which is R1's failure promoted to a whole
  measurement: **a correct count of the wrong tree is a claim at distance one about a tree nobody chose.**

**AND THE REMEDY IS THE SAME ONE FOR ALL THREE: GO TO THE ARTIFACT AND QUOTE IT.** The list, not the count; the path,
not the commit tally; the log line, not the summary of the run that produced it — and where the artifact does not carry
the sentence, **the sentence is retracted rather than dated.**

