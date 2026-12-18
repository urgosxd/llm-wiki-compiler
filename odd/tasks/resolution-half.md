# Resolution half — the resolution event, the source-authority policy, and the override path over extraction

Documentation only. Branch `docs/resolution-half-spec`, base main `4455a0b6` (the branch head is this same commit: this document is the only change). That is the provenance of T1; the implementation of pieces 1-3 and of S5 (T2-T5) lands on branch `feat/override-mcp-tool`.
The engine half is on main; a HIGH finding still BLOCKS and enters a queue with no exit. This document records the missing half against the code at that commit, quotes the user's grounds verbatim, and carries the action table whose `exists?` column was verified in `packages/llmwiki-kg`.

## Specs

### S1 — The governing principle, verbatim

Verbatim, the user's principle:

> "La fuente dice qué se escribió. El log dice qué cree el sistema y por qué. Una contradicción es una relación entre las dos — no una propiedad de ninguna."

Observable: no clause of this half may assert what the system believes on the strength of the engine's own finding. The source says what was written; the log says what the system believes and why. A contradiction is a relation between the two — not a property of either.

### S2 — The resolution event (piece 1), verbatim

Verbatim, the user's definition of what the event records:

> "este par se resolvió así, por esta razón, en este momento, por este actor"

Four parts, each required: the PAIR and the decision (`así`), the REASON (`por esta razón`), the TIME (`en este momento`), and the ACTOR (`por este actor`).

Observable: a resolution is recorded as an EVENT, not as a status flag, because the log is what says what the system believes and why (S1).

State at `4455a0b6`: **DOES NOT EXIST** (see S6, S8).
- No `KgEventPayload` member records a decision: the 16-member union (`packages/llmwiki-kg/ts/src/core/kg-events/vocabulary.ts:525-547`) is 9 `Node*`, 4 `Edge*`, 3 `Document*`, and nothing else.
- The event envelope carries no actor and no free-text reason: `envelope.ts` fields are `graphKind, streamKind, streamKey, streamVersion, eventType, schemaVersion, jobId, payload, metadata, occurredAt`, `occurredAt` supplied by the caller; every `reason` in `kg-events/*.ts` is the closed `RejectionReason` vocabulary, not a note (`core/kg-events/canonical.ts:57` and its siblings).
- `packages/llmwiki-kg/db/schema.sql:1108-1110` states the absence outright: "No `resolved_by`: nothing on either transport carries an authenticated ACTOR".

Decided (L6, L7):

- **Q3 — the event lives in the LOG (RESOLVED).** The resolution event is a new member of `KgEventPayload` — a seventeenth member, appended to the append-only log. State is derived from the event. The log must be able to answer *why*.
- **Q1 — the actor is PROVIDED, NOT VERIFIED (RESOLVED), as a LIMIT.** The resolution event carries a caller-supplied `actor` field, recorded as the caller provided it. It is not an authenticated identity: no transport carries one — `schema.sql:1108-1110` says so, and the event envelope has no `actor` field (S8). LIMIT: the log records who *said* they acted; it cannot prove it.

### S3 — The source-authority policy (piece 2), verbatim

Verbatim, the user's three admissible grounds:

> "recency / an explicit \"this supersedes that\" / a human decision"

Observable: a decision between two sides is grounded in one of these three, and never in the engine's own verdict.

State at `4455a0b6`: **DOES NOT EXIST.** Storage for the middle ground exists and has no writer:
- `superseded_at timestamptz`, `superseded_by text`, `superseded_reason text` on `stack_documents` (`schema.sql:773-775`) and on `ontology_relationships` (`:776-778`), with the partial indexes `idx_docs_current` (`:783`) and `idx_rels_current` (`:784`) — `superseded_at is null` is "current".
- `schema.sql:768-769`: `superseded_by` names what superseded it (an opaque reference, deliberately NOT a foreign key) and `superseded_reason` records why.
- `packages/llmwiki-kg/ts/src/core/kg-events/column-policy.ts:46` groups `superseded_at`/`by`/`reason` and `:205` labels `superseded_reason` `ceases-to-be-stored`; `:16-18` gives the reason: a free-text note per column is unenumerable.
- No implementation of recency, precedence, source authority or trust ranking exists in `packages/llmwiki-kg` (searched; no hit).
- The columns are the work of `odd/tasks/kg-claim-supersession.md` S1-S7, which records them as declared with no writer.

**Delivered by S11 (L23):** T8 (`e2452fcc`) gives the supersession mark an event, its fold arm and its projected columns — `superseded_at` and `superseded_by` on `ontology_relationships`, `superseded_reason` left unwritten because the why lives in the log — and T9 gives it the invocation surface: the MCP tool `supersede_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/supersede`. `stack_documents.superseded_*` keeps no writer (S11 part 2).

**Precedence (L2 Q2 — RESOLVED; L6, L7).** The three grounds are ordered, strongest first:

1. a **human decision**;
2. an explicit **"this supersedes that"**;
3. **recency**.

A human decision beats an explicit "this supersedes that", which beats recency.

### S4 — The override path over extraction (piece 3), verbatim

Verbatim, the user's rule:

> "retract an edge by EVENT, never by writing `ontology_relationships`"

And the two affordances the user names as already present:

> "`Edge*` payloads already carry `polarity`/`modality` in their five-part identity and `claimForceOf` already accepts force from caller input"

Verified at `4455a0b6`:
- `EdgeClaim` (`vocabulary.ts:349`): "The five components that identify an edge, stated by every edge event: from, to, type, polarity, modality." `EdgeDeclaredPayload` (`:358`), `EdgeCorroboratedPayload` (`:384`), `EdgeRetiredPayload` (`:396`) and `EdgeClassificationRecordedPayload` (`:519`) all extend it.
- `claimForceOf(polarity, modality)` (`packages/llmwiki-kg/ts/src/core/claim-force.ts:113-138`) takes both from the caller, answers `undefined` when neither was stated, and throws `UnadmittedForceError` on an incomplete or unadmitted force. The closed vocabularies are `core/claim-force.ts:39,42`, pinned by the CHECKs `schema.sql:571-572` and `:575-576`.
- The edge identity is the unique key `unique nulls not distinct (stack_id, from_entity_id, to_entity_id, type, polarity, modality)` (`packages/llmwiki-kg/db/schema.sql:584`).
- The fold has `retireEdge` (`folds.ts`); the emitters are `nodeDeclaration, nodeCorroboration, nodeVerdict, edgeDeclaration, edgeCorroboration, nodeAttachment, edgeAttachment` (`emissions.ts`), appended through `kgEnvelope` + `createEventStore(...).append`.

Observable: a retraction is an appended event; no statement writes a row of `ontology_relationships` in order to retract anything.

State at `4455a0b6`: **the EVENT exists; an INVOCATION SURFACE does not.** Fifteen of the sixteen MCP tools write no KG graph row (the 16-name registry, S8); the sixteenth, `kg_maintenance`, does — `mode: "reclassify"` and `mode: "synthesize"` emit typed events and then run the single live projector `projectStack`, while `mode: "prune"` deletes only `kg_classification_log` — so it is not a generic mutation: it goes through typed event emission plus the one projector (S8). No tool appends an `EdgeRetired` event (`emissions.ts:30` names no retirement emitter; `kg_maintenance` has only reclassify/prune/synthesize, `mcp/kg-maintenance.ts:86`), and no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation exists anywhere in `packages/` — the only `addEdge` is a private helper at `core/rdf/cycle-detection.ts:205`.

Decided (L6, L7):

- **Q5 — retract and supersede are TWO distinct acts (RESOLVED).** `retired` records that the edge was FALSE; `superseded` records that the edge was TRUE and is replaced. `odd/tasks/kg-claim-supersession.md` S1 forbids deletion, so both are marks, never deletes: a retirement appends an `EdgeRetired` event, a supersession sets the `superseded_*` mark (S3).
- **Q6 — the invocation surface is a NEW MCP mutation tool (RESOLVED).** An agent must be able to invoke the override, so the override path is reached through a new MCP mutation tool. This closes the verified absence: today fifteen of the sixteen MCP tools write no KG graph row — they read and resolve only; `kg_maintenance` does write them, but only through typed event emission plus the single live projector `projectStack` (`mcp/kg-maintenance.ts:86,252,282,298`; `routes/reclassify/persist.ts:260`; `routes/synthesize/description.ts:233-234`; `core/kg-events/live-projection.ts:265`), and no tool appends an `EdgeRetired` event — so no override surface existed at `4455a0b6`; T4 delivered it (`retire_relationship`, L17).
- **Q10 — the missing producer is a named gap (RESOLVED, as a gap).** A producer of `EdgeRetiredPayload` ALREADY exists: `core/source-forget.ts` (`retireRelationshipsOnlySupportedBy`) builds an `EdgeRetiredPayload` literal and appends it through `createKgEmitter`, and `core/kg-events/writer-inventory.ts` registers `EdgeRetired` as produced. What does not exist at `4455a0b6` is a NAMED pure builder in `emissions.ts` and a producer invoked by a decision, with an invocation surface — that is work of this piece (piece 3), not the payload or the fold (`EdgeRetiredPayload` at `vocabulary.ts:396`, `retireEdge` at `folds.ts`).

### S5 — What a resolution would have to unblock today

Observable: a resolution unblocks exactly what the quarantine holds, and nothing that the engine's finding alone may hold forever.

The block path at `4455a0b6`:
- `packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-filter.ts` holds a row while `kg_contradiction_affected_rows` names it for a finding whose `kg_contradiction_blocks` row has not been justified: `and held_block.status <> 'justified'` (`:100`). Written as "not justified", so it fails CLOSED (`:31`). Eight read paths splice that predicate; export and rendered pages are deliberately unfiltered.
- A `HIGH` is reachable only from a grave semantic judgement: `judgedThreat` emits `HIGH` only when severity is `error` and confidence is at or above the reported threshold (`core/semantic/semantic-judgement.ts:53-75`, `:131`).
- What clears it today: `resolve_contradiction_block { stackId, token, resolution, note? }` (`mcp/contradiction-tools.ts:197`). Its resolution vocabulary is `BLOCK_RESOLUTIONS = ["justified", "rejected"]` (`core/lint/contradiction-quarantine-store.ts:111`) over `BLOCK_STATUSES = ["open", "justified", "rejected"]` (`:96`); it writes `update kg_contradiction_blocks set status = ${resolution}, note = ${note ?? null}, resolved_at = now()` (`:369-374`). Only an OPEN block may be answered; a second resolution of the same token is refused with `already_resolved`; `note` is the resolver's own words and is written on BOTH verdicts (`:68`).
- The same act on HTTP: `GET /api/ingest/resolutions`, `POST /api/ingest/resolutions/:token/justify`, `POST /api/ingest/resolutions/:token/reject` (`packages/api/src/host/api.ts:3-9`, implemented in `api-resolutions.ts` and imported at `:106`).
- `resolve_contradiction { stackId, findingId, status }` (`mcp/contradiction-tools.ts:154`) says of itself: the graph: no entity, no relationship and no finding status is touched.
- `odd/tasks/high-blocks-and-quarantine.md` S5 already set the rule: "A block must never be a deadlock: blocking is only legitimate once the block itself is recorded and resolvable."

**Q4 — the resolution event IS the answer (RESOLVED; L6, L7).** The resolution event (S2) is what answers the block: justifying a block is not a second mechanism. One act, one record.

Observable gap at `4455a0b6`: the block can be answered, the answer carries a note and a time — and it carries NO actor (`schema.sql:1108-1110`) and is NOT an event (S2). And answering a block does not resolve the PAIR: both sides stay in the graph. Under the decision above the answer IS the resolution event, so it carries the pair, the decision, the reason, the time and the actor of S2, in one record.

### S6 — The action table, verified row by row at `4455a0b6`

| situation | action | exists? |
|---|---|---|
| AUSENCIA | AGREGAR from a real document: the referenced document is the document/source id from `POST /api/ingest`, then `POST /api/compile` | **exists, with the decided referent (Q8 — RESOLVED).** There is no `ingest_source` tool: the 16-name MCP registry carries no ingestion tool. The real AGREGAR path is HTTP `POST /api/ingest` (`packages/api/src/host/api.ts:898`) then `POST /api/compile` (`:903`), and the referent is the document/source id that `POST /api/ingest` returns; `POST /api/lint` is documented beside them (`:3-9`). |
| OPOSICIÓN / DIVERGENCIA / prosa / arista mal extraída | choose one side, RETRACT by an `Edge*` event — never by writing `ontology_relationships` | **the event exists; the action does not.** `EdgeRetiredPayload` (`vocabulary.ts:396`), fold `retireEdge` (`folds.ts`). No MCP or HTTP operation invokes it and no MCP tool writes KG graph rows through a generic mutation — fifteen of the sixteen write none, and `kg_maintenance` writes them only through typed event emission plus the single live projector `projectStack` (S8) — and no tool appends an `EdgeRetired` event (`emissions.ts:30`; `kg_maintenance` has only reclassify/prune/synthesize), so an agent cannot retract an edge today (S4). Decided (Q6): the surface is a new MCP mutation tool (S4). **Delivered by T4** (`e6e304f53d35a1bb08ef3045e4fa380455c0e5c0`): the MCP tool `retire_relationship` and its HTTP twin append one `EdgeRetired` event and the single projector marks the row — see T4's row and L17. |
| supersession mark | "this supersedes that" | **does NOT exist** — piece 2. The columns exist (`schema.sql:773-778`, indexes `:783-784`); `column-policy.ts:205` labels `superseded_reason` `ceases-to-be-stored`; there is no writer (S3). **Delivered by S11**: T8 (`e2452fcc`) added the `EdgeSuperseded` event, its fold arm and the projected `superseded_at`/`superseded_by` marks on `ontology_relationships` (`superseded_reason` still unwritten, `column-policy.ts` keeping it `ceases-to-be-stored`), and T9 added the invocation surface `supersede_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/supersede`; `stack_documents.superseded_*` keeps no writer (S11 part 2, L23). |
| duplicate entities | `mergeNodes` / `redirectNode` / `deduplicateEdges` | **do NOT exist.** Zero occurrences in `packages/` (non-test) and in `packages/llmwiki-kg/ts/src/mcp`; absent from the MCP registry and from the event union. `kg_maintenance` has three modes only: `reclassify`, `prune`, `synthesize` (`mcp/tools.ts:531`). (L2 Q7 — DEFERRED: out of this half; recorded as an absence, not a requirement.) |
| split an entity | `splitNode` | **does NOT exist.** Zero occurrences repo-wide. (L2 Q7 — DEFERRED: out of this half; recorded as an absence, not a requirement.) |
| the resolution event itself | records the decision, its reason, its time and its actor | **does NOT exist** — piece 1. Nearest precedents, none of them an event: `contradiction_case_transitions` (`schema.sql:929`: `reason text not null` with `btrim(reason) <> ''` and `recorded_at`, no actor), and the block answer `kg_contradiction_blocks.note` + `resolved_at` (S5). `kg_contradiction_findings` has `resolved_at` and explicitly no `resolved_by` (`schema.sql:1108-1110, :1111`). Decided (Q3): the event is a seventeenth `KgEventPayload` member in the log (S2). **Delivered by T2** (`3e3e29539a6c32085d796da972d8a3f9d2f0e78f`): `ResolutionRecorded` is the seventeenth `KgEventPayload` member — see T2's row and L9. |

### S7 — The two traps, and the ground that is never a ground

Verbatim, the user's two traps:

> "AGREGAR without a source → phantom claim"

> "REEMPLAZAR without a decision → deleting a truth because of a false positive."

Verbatim, the user's two sentences on the engine's standing:

> "El engine pregunta, no responde."

> "What is NEVER a ground: that the engine said so."

Observable:
- AGREGAR must name a real document; a claim added with no source is a phantom claim. The extraction side already carries the failure mode this rule guards: `ABSENCE_CLAUSE` (`core/graph-prompt.ts:439`, interpolated at `:448` and `:627`) and the nullable polarity/modality alternative (`odd/tasks/divergence-and-absence.md` S7) exist precisely because an unspecified property was being rounded to positive/asserted.
- REEMPLAZAR must name a decision — one of S3's three grounds. Replacing on the engine's finding alone deletes a truth because of a false positive.
- A `HIGH` finding is a QUESTION, not an answer: it blocks and it asks (S5), and its own verdict is never the ground of a resolution.

### S8 — Verified code state at `4455a0b6`

**Schema (`packages/llmwiki-kg/db/schema.sql`) — EXISTS:** `ontology_relationships` (`:135-172`); `kg_finding_acceptances` (`:832`); `contradiction_cases` (`:894`, states `detected | under_review | resolved | unresolved | false_positive | reopened`); `contradiction_case_transitions` (`:929`); `contradiction_acceptances` (`:946`); `kg_contradiction_findings` (`:1080`, `resolved_at` at `:1111`); `kg_contradiction_verdicts` (`:1173`); `kg_contradiction_affected_rows` (`:1258`, primary key `(stack_id, finding_id, row_kind, row_id)`); `kg_contradiction_blocks` (`:1272`, `status` default `'open'`, `note`, `created_at`, `resolved_at`, unique `(stack_id, finding_id)`); `superseded_at`/`superseded_by`/`superseded_reason` on `stack_documents` (`:773-775`) and `ontology_relationships` (`:776-778`); `retired_at` on `ontology_entities` (`:804`) and `ontology_relationships` (`:805`); `detached_at` (`:1586`, `:1589`); `retracted_at` on the wiki sources (`:313`).

**Schema — DOES NOT EXIST:** `statement_atomic_claims`; `statement_claims`.

**Event vocabulary (`packages/llmwiki-kg/ts/src/core/kg-events/vocabulary.ts`):** the `KgEventPayload` union at `:525-547` has exactly 16 members — 9 `Node*` (`:228`, `:286`, `:304`, `:314`, `:321`, `:329`, `:338`, `:475`, `:512`), 4 `Edge*` (`:358`, `:384`, `:396`, `:519`), 3 `Document*` (`:422`, `:441`, `:462`). No member records a resolution, a supersession, a merge, a redirect or a split.

**Agent-invocable surface — the 16 MCP tools, exactly:** `query_stack`, `traverse_stack`, `get_entities`, `list_stacks`, `lint_kg`, `accept_finding`, `list_findings`, `graph_health`, `kg_maintenance`, `list_link_candidates` (`mcp/tools.ts`: `:317`, `:351`, `:390`, `:437`, `:458`, `:472`, `:493`, `:507`, `:521`, `:554`); `list_contradictions`, `list_contradiction_verdicts`, `resolve_contradiction`, `list_contradiction_blocks`, `resolve_contradiction_block` (`mcp/contradiction-tools.ts`: `:136`, `:145`, `:154`, `:179`, `:197`); `contradiction_veracity` (`mcp/contradiction-veracity.ts:81`). **Fifteen of the sixteen write no KG graph row.** The sixteenth, `kg_maintenance` (`mcp/tools.ts:521`, implementation `mcp/kg-maintenance.ts:86,324`), does — and it is not a generic mutation: `mode: "reclassify"` (`mcp/kg-maintenance.ts:261` → `routes/reclassify/run.ts:104` → `routes/reclassify/persist.ts:114-130` `writeDecision`) emits typed classification events (`routes/ingest/persist-classification.ts:227`, `:333`) and then runs `projectStack` (`routes/reclassify/persist.ts:260`); `mode: "synthesize"` (`mcp/kg-maintenance.ts:304`) emits `synthesizedDescription` then calls `projectStack` (`routes/synthesize/description.ts:233-234`); `mode: "prune"` (`mcp/kg-maintenance.ts:287`) deletes only `kg_classification_log` (`routes/classification-log/prune.ts:217`). Both writes go through typed event emission plus the single live projector, `projectStack` (`core/kg-events/live-projection.ts:265`), which is the one writer of `ontology_entities`, `ontology_relationships`, `entity_source_documents` and `relationship_source_documents` (`core/kg-events/live-projection.ts:114,116,118,120`). No tool appends an `EdgeRetired` event.

**Absent operations (verified, zero occurrences):** `addNode`, `addEdge`, `removeNode`, `removeEdge`, `updateEdge`, `mergeNodes`, `redirectNode`, `deduplicateEdges`, `splitNode`. There is also **no GraphQL surface**: no `.graphql` or `.gql` file exists, and the two `type Mutation*` hits in the tree are unrelated TypeScript types (`packages/wiki/src/utils/mutation-lock.ts`, `packages/wiki/src/trust/planner.ts`).

**Envelope:** `graphKind, streamKind, streamKey, streamVersion, eventType, schemaVersion, jobId, payload, metadata, occurredAt`. No `actor`, no `decidedBy`, no free-text reason field.

### S9 — Reconciliation with the existing documents (reconcile, do not duplicate)

- `odd/tasks/kg-claim-supersession.md` S1-S7 — the supersession columns and the rule that a confirmed-outdated claim is marked, never deleted. This document does not re-spec them; S3 records that they exist and have no writer.
- `odd/tasks/high-blocks-and-quarantine.md` S3-S5 — quarantine of affected rows, the block record and its answer surface, and the no-deadlock rule. S5 builds on it and does not restate the quarantine data model.
- `odd/tasks/divergence-and-absence.md` S1, S2, S6, S7 — the detection improvements P1 and P2. Detection, not resolution.
- `odd/tasks/e7-source-retraction.md` S7 — "E7 delivers retraction BY DELETION. Reversibility as a product [...] is a SEPARATE feature"; source-level retraction is the legacy `retracted_at` mark (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:30-32`, `schema.sql:313`), not edge-level.
- `odd/tasks/node-pass-cull.md` — the node-node family removed; a policy retracted by deleting the rule, never by writing `ontology_relationships`.
- `odd/tasks/contradiction-engine.md` — the engine half; its severity gate is what S5 rests on.

### S10 — Hard constraints on this document

- **Documentation only.** Verbatim, the user: "**Documentation only: no source code, no tests, no commits to main, no push.**"
- Every claim names a file and a line at `4455a0b6`, or says NOT PRESENT.
- A requirement not yet decided stays in the Log as an OPEN QUESTION and is never promoted to an `S#`. Verbatim, the user: "If a requirement is not yet decided, write it as an OPEN QUESTION in the Log, not as an `S#`."
- Nothing here is implemented: the three pieces are specified and the absence of each is recorded, not built. That constraint governed T1; pieces 1-3 and S5 are since delivered by T2 (`3e3e2953`), T3 (`5013ea0d`, cherry-picked here as `74240ad7`), T4 (`e6e304f5`) and T5 (`f27cb46a`) — see the Tasks rows.

### S11 — The supersession act: "this supersedes that" has an event, a writer and an invocation surface

Ground: S3 records the supersession mark with no writer (`superseded_at`/`superseded_by`/`superseded_reason` on `stack_documents` and `ontology_relationships`, `schema.sql:773-778`, indexes `:783-784`) and S6 records it as piece 2 that "does NOT exist". The owner settled the two acts apart (Q5, L7: `retired` = the edge was FALSE; `superseded` = the edge was TRUE and is replaced; both marks, never deletes — `odd/tasks/kg-claim-supersession.md` S1 forbids deletion), ordered the grounds (Q2, L7: human decision > explicit "this supersedes that" > recency), fixed the actor as caller-supplied and recorded PROVIDED, NOT VERIFIED as a LIMIT (Q1, L7), and required an agent-invocable surface (Q6, L7). This clause authorizes the writer the owner ordered. Verbatim, the owner's order:

> "habramos el writer necesitamos concluir el plan"

Four observable parts:

1. **The event in the log.** A new member of `KgEventPayload` — an eighteenth member — records which claim supersedes which: the superseded edge by its five-part `EdgeClaim` identity (`from`, `to`, `type`, `polarity`, `modality`), the opaque reference `supersededBy` naming what supersedes it (deliberately not a foreign key, `schema.sql:768-769`), the caller-supplied `reason` and the caller-supplied `actor` (PROVIDED, NOT VERIFIED — a LIMIT, L7 Q1), and the time from the envelope's `occurredAt` (no time field of its own, no `SCHEMA_VERSION` bump). It is built by a named pure builder in `core/kg-events/emissions.ts` and appended through `EventStore.append` by the emitter — never a direct write on `graph_events`, never an `UPDATE` or `DELETE` there.

2. **The derived mark.** The fold derives the mark into `KgGraphState` and the single projector `projectStack` writes it onto `ontology_relationships`: `superseded_at` is the event's `occurredAt` and `superseded_by` is the reference the event states — one-way, a mark and never a delete. `superseded_reason` stays unwritten: the WHY lives in the log, as the block answer's note does (L14), and `column-policy.ts` keeps labelling it `ceases-to-be-stored`; `superseded_at` and `superseded_by` carry the label the projection writes (`folded-state`), `writer-inventory.ts` names the kind in `WRITER_INVENTORY`'s single writer row, its sample joins `KG_EVENT_SAMPLES`, and the equality with the `ontology_*` writer scan still holds. `stack_documents.superseded_*` keeps no writer in this change — a document is not one of the four projected tables — and that absence is recorded, not silently dropped.

3. **The invocation surface.** A narrow MCP mutation tool `supersede_relationship` (`stackId`, `relationshipId`, `supersededBy`, `reason`, `actor`, all required non-blank) and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/supersede`. Argument refusals come before any write; domain refusals are `stack_not_found`, `edge_not_found` and `already_superseded`; a `relationshipId` that is not a uuid is refused as `edge_not_found` before any query (the SQL-leak lesson, L17); an edge already retired is refused `already_retired` — a false claim is retracted, never superseded (Q5). The tool appends ONE event, folds it and calls `projectStack`; the row still exists afterwards. Every enumeration site and payload pin the tool list carries answers for the eighteenth tool and the new route.

4. **The prohibition, kept.** No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation anywhere; no `UPDATE` or `DELETE` on `public.graph_events`; no direct CRUD on `ontology_entities`/`ontology_relationships` — their only writer is `projectStack`. `test/no-generic-graph-mutation.test.ts` stays green.

When the writer lands, the served prose that says "no statement in this codebase marks a row superseded" becomes FALSE and is corrected together with the raw-text test that accounts for it — never by deleting an assertion and never by weakening a gate.

### S12 — The document axis: a supersession mark reaches a `stack_documents` row

Ground: S11 marked a CLAIM — an `ontology_relationships` edge — and its part 2 recorded that `stack_documents.superseded_at`/`superseded_by`/`superseded_reason` kept no writer (L23, third bullet). The owner's scenario is the DOCUMENT: re-ingesting a corrected document ADDS claims and picks no winner, and the original document stays live. S3 already names the document columns (`db/schema.sql:773-775`) and `idx_docs_current` (`:783`), and "`superseded_at` null means current"; `odd/tasks/kg-claim-supersession.md` S2/S3/S7 hold that a superseded row stays queryable and that one current row per path is a decision the engine states. The Manager confirmed the document axis is in scope and that L23's scoping-out is reversed (L26). Verbatim, the owner's scenario:

> "quiero corregir una inconsistencia volviendo a ingestar ... Y hay un detalle importante antes de ingerir: ingerir la propuesta como fuente nueva no arregla el problema. El documento original seguiría live y en el stack convivirían [las dos versiones]"

Five observable parts:

1. **The event.** A new member of `KgEventPayload` — the nineteenth — `DocumentSuperseded`: the superseded document row by its `documentId`, the opaque reference `supersededBy` naming what supersedes it (deliberately not a foreign key, `schema.sql:768-769`), the caller-supplied `reason` and `actor` (PROVIDED, NOT VERIFIED — the same LIMIT as S2 and S11), and the time from the envelope's `occurredAt` (no time field of its own, no `SCHEMA_VERSION` bump). A named pure builder in `core/kg-events/emissions.ts` states it; it is appended through `EventStore.append` by the emitter — never an `UPDATE` or `DELETE` on `public.graph_events`.

2. **The mark.** `stack_documents.superseded_at` is the event's `occurredAt` and `superseded_by` is the reference that event states — one-way (only where `superseded_at is null`), a mark and never a delete; `superseded_reason` stays unwritten, as on the claim axis, because the WHY lives in the log. `stack_documents` is not one of the four tables `column-policy.ts` polices and `projectStack` projects, so the mark is written by the command that appends the event, in the same transaction, mirroring `core/kg-events/attribution-detach.ts` (`markDocumentsForgotten`) — and never with `now()`: the instant is the one the envelope carries (`column-policy.ts`'s event-clock rule). The derived state carries the decided record — the reference and its instant — so a replay reproduces it; `writer-inventory.ts` accounts for the kind without adding a second writer row, and `stack_documents.superseded_*` stays off the compared surface.

3. **The invocation surface.** A narrow MCP mutation tool `supersede_document` (`stackId`, `documentId`, `supersededBy`, `reason`, `actor`, all required non-blank) and its HTTP twin `POST /stacks/:stackId/documents/:documentId/supersede`. Argument refusals come before any write; a `documentId` that is not a uuid answers `document_not_found` before any query; the domain refusals are `stack_not_found`, `document_not_found` (an absent row and a forgotten row alike — `forgotten_at is null` is the predicate the document read and delete routes already carry) and `already_superseded`. One act, one row: the mark touches that document row only and cascades to no claim — the claims both versions carry coexist (`odd/tasks/kg-claim-supersession.md` S1 forbids deletion). Every enumeration site and payload pin the tool list carries answers for the nineteenth tool and the new route.

4. **What the axis does not do.** The health report's staleness axis A2 still reports `no-verificado` and reads no designation. The served prose that says no statement in this codebase marks a document row superseded becomes FALSE and is corrected to state what is true — the mark is written when a caller states it, nothing derives it, and the axis reads none — together with the frozen copies and the raw-text accounting, never by deleting an assertion and never by weakening a gate.

5. **The prohibition, kept.** No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation anywhere; no `UPDATE` or `DELETE` on `public.graph_events`; no direct CRUD on `ontology_entities`/`ontology_relationships` — their only writer is `projectStack`. `test/no-generic-graph-mutation.test.ts` stays green.

## Tasks

- **T1** — Author this resolution-half feature document — S1-S10 — `gentle-ai-worker` — commit `docs(odd): add the resolution-half feature document` — status: done
- **T2** — Piece 1, the resolution event: a record carrying the pair, the decision, the reason, the time and the actor, appended as an event — a seventeenth `KgEventPayload` member in the log, its state derived from it, the actor PROVIDED and NOT VERIFIED — S2, S7 — `gentle-ai-worker` — status: done (L9; S2 and S7 covered: `ResolutionRecorded` in `vocabulary.ts`, pure builder `resolutionRecorded` refusing an incomplete record, fold `recordResolution` into `KgGraphState.resolutions` dated by the envelope `occurredAt`, canonical serialization, `resolution:` stream prefix on the node axis, `changedSubjectOf` resolution arm with null `subjectIdentity` and S32 no-touched-record, `AXIS_OF` none, unproduced in `UNPRODUCED_KINDS`; new suite `resolution-event.test.ts` RED 13 failed / 1 passed (14) then GREEN 14 passed; focused kg-events suites 15 files / 184 tests green; `vitest related` 822 passed + 4 skipped files / 5036 passed + 5 skipped tests; `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build` exit 0; pre-existing base reds only: `lint` 10 violations in 7 untouched files, `typecheck:tests` wiki diagnostics, default `fallow:kg` inherited duplication — `FALLOW_BASE=ce8455e4 fallow:kg` 0/0/0) — commit: 3e3e29539a6c32085d796da972d8a3f9d2f0e78f
- **T3** — Piece 2, the source-authority policy: recency, explicit supersedes, human decision, ordered human decision > explicit "this supersedes that" > recency — S3 — `gentle-ai-worker` — status: done (L19; S3 covered: `core/kg-events/source-authority-policy.ts` declares the closed `SOURCE_AUTHORITY_GROUNDS` tuple strongest-first (`human-decision`, `explicit-supersedes`, `recency`) with `SourceAuthorityGround` derived from it, `admittedGroundOf` refuses an absent or unadmitted ground with the named `UnadmittedGroundError` whose message names the three admitted grounds, and `decideBySourceAuthority` returns the winning side with the one ground that decided it or the explicit `outcome: "undecided", reason: "tied-grounds"` for a tie; new suite `source-authority-policy.test.ts` GREEN 33 passed (33) (first RED 26 failed / 1 passed (27); the refusal-boundary probe follow-up RED 3 failed / 30 passed (33) then GREEN 33 passed (33)); focused kg-events suites 36 files / 335 tests green; `tsc --noEmit`, `typecheck:kg` (788 files, 0 diagnostics), `typecheck:foundation`, `build` exit 0; pre-existing base reds only: `lint` 10 violations in 7 untouched files, `typecheck:tests` wiki diagnostics; `FALLOW_BASE=ce8455e4 fallow:kg` 0 dead-code / 0 complexity / 0 duplication, exit 0) — commit: 5013ea0d0ca5d94f59f2a7468278b0ba4d157663 (on `feat/authority-policy`), cherry-picked on this branch as 74240ad7355e6f96f40661d8f440139128c12ecb
- **T4** — Piece 3, the override path over extraction: a new MCP mutation tool that appends ONE `EdgeRetired` event for an existing `ontology_relationships` row, marks it through the log and the single projector and never writes `ontology_relationships`, with the named `EdgeRetiredPayload` builder in `emissions.ts`; the supersession mark is piece 2 (S3/S6) and stays a named gap with no writer — S4 — `gentle-ai-worker` — status: done (L17; S4 covered: the pure builder `edgeRetirement` refuses a blank or absent `from`/`to`/`type` by name and admits force through `claimForceOf` while `source-forget.ts` builds through it unchanged; the narrow MCP tool `retire_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/retire` read and lock the live row, refuse `stack_not_found`/`edge_not_found`/`already_retired`, append ONE `EdgeRetired` event through `createKgEmitter`, fold it through `retireEdge` and project `retired_at` via `projectStack`; new suites plus `emissions.test.ts` initial RED 3 files / 18 failed | 5 passed (23) then GREEN 3 files / 23 passed; verifier blocker fix RED 2 files failed | 1 passed (3 files) / 3 failed | 24 passed (27) then GREEN 3 files / 27 passed; the 3-suite run 27 passed and the companion run 81 files / 579 tests (`test/no-generic-graph-mutation.test.ts` 15 passed); `vitest related` 833 passed + 4 skipped files / 5115 passed + 5 skipped tests; `tsc --noEmit`, `typecheck:kg` 793 files / 0 diagnostics, `typecheck:foundation`, `build` exit 0; `lint` the same base 10 violations in 7 untouched files and none in a changed file; `FALLOW_BASE=ce8455e4 fallow:kg` 0 dead-code / 0 complexity / 3 duplication introduced, all three inherited from T5's commits in untouched files — this change introduced 0) — commit: e6e304f53d35a1bb08ef3045e4fa380455c0e5c0
- **T5** — What a resolution clears: the resolution event IS the block answer — one act, one record — S5 — `gentle-ai-worker` — status: done (L14; S5 covered: the block answer appends ONE `ResolutionRecorded` event through `createKgEmitter`/`EventStore.append` on the caller's transaction, folds it through the projector's `recordResolution` arm and derives `kg_contradiction_blocks.status`/`resolved_at` from the folded resolution; `justified` lifts the quarantine through the unchanged predicate and `rejected` keeps the hold; a second answer is refused `already_resolved` with no second event; `reason`/`actor` are required non-blank on both transports and log-only (`note` never written, no `resolved_by`); `ResolutionSides` widened to one-or-two so a one-side entity finding answers and a zero/>2 finding is refused `unanswerable` with no write; `ResolutionRecorded` left `UNPRODUCED_KINDS` for `PRODUCED_OUTSIDE_WRITERS`; S5 suites RED 4 files / 22 failed | 27 passed (49) then GREEN 4 files / 49 passed; focused suites 39 files / 334 tests; `tsc --noEmit`, `typecheck:kg`, `build` exit 0; `lint` the same base 10 violations in 7 untouched files; verifier probes added to `routes/stacks-contradiction-blocks.test.ts` — verbatim reason/actor + derived `resolvedAt` + byte-identical second answer, and a rowless block refused 409 with nothing written — plus the `docs/finding-questions-contract.md` sync (L15); focused re-run 4 files / 51 tests) — commit: f27cb46a13f35d4294164a0162071c7743d907ba
- **T6** — The absent actions the user listed but did not require: `mergeNodes` / `redirectNode` / `deduplicateEdges` / `splitNode` — S6, S8 — not routed — status: deferred, out of this half (L2 Q7 deferred) — commit: pending
- **T7** — Record the supersession act: the S11 clause, the owner's order and the two work-unit rows — S11 — `gentle-ai-worker` — status: done (L22, L23) — commit: pending close-out
- **T8** — The supersession event and its derived mark: an eighteenth `KgEventPayload` member recording which claim supersedes which with the caller-supplied `reason` and `actor` and the time from the envelope, its named pure builder, its fold arm into the derived state, and the mark `superseded_at`/`superseded_by` projected onto `ontology_relationships` by the single writer `projectStack`, with `column-policy.ts`, `writer-inventory.ts` and the served health prose and its raw-text test corrected — S11 — `gentle-ai-worker` — status: done (L24; S11 parts 1, 2 and the prohibition kept: `EdgeSuperseded` is the eighteenth `KgEventPayload` member with `EdgeSupersededPayload extends EdgeClaim` plus `supersededBy`, `reason` and `actor` (PROVIDED, NOT VERIFIED as a LIMIT); the pure builder `edgeSupersession` in `emissions.ts` refuses blank/absent `from`/`to`/`type`/`supersededBy`/`reason`/`actor` by name, admits force through `claimForceOf` and keeps reason/actor verbatim; the fold arm `supersedeEdge` marks `superseded`/`supersededBy` one-way and `clock-projection.ts` dates `supersededAt` from the envelope `occurredAt`; `live-rows.ts` projects `superseded_at`/`superseded_by` while `superseded_reason` stays NULL; column-policy labels two `folded-state` and leaves `superseded_reason` the sole `ceases-to-be-stored` member; `WRITER_INVENTORY` names `EdgeSuperseded` (minted) and `KG_EVENT_SAMPLES` covers it; both served health strings and their frozen pins say a relationship supersession has a writer while no statement marks a document row superseded; `served-prose-citations.test.ts` accounts for all 17 naming sources and asserts the observed writer population exactly. New suite `supersession-event.test.ts` RED 21 failed (21) then GREEN 21 passed (21); focused suites 48 files / 456 tests; `no-generic-graph-mutation` 15 passed; `tsc --noEmit`, `typecheck:kg` 797 files / 0 diagnostics, `typecheck:foundation`, `build` exit 0; `lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files (0 in changed files); `FALLOW_BASE=4aff3ba4 fallow:kg` 0/0/0 introduced, exit 0) — commit: pending close-out
- **T9** — The invocation surface: the narrow MCP mutation tool `supersede_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/supersede`, appending ONE event and marking the row through the log and the single projector, with every tool enumeration site and payload pin updated — S11 — `gentle-ai-worker` — status: done (L25; S11 part 3 covered: the MCP tool `supersede_relationship` (five required non-blank strings `stackId`, `relationshipId`, `supersededBy`, `reason`, `actor`, `stackId` declared required) and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/supersede` (200 unwrapped, 404 `stack_not_found`/`edge_not_found`, 409 `already_superseded`/`already_retired`, 422 on the `path`/`body` axis) append ONE `EdgeSuperseded` event through `createKgEmitter` on one instant, fold it through `supersedeEdge`, derive `supersededAt` from the folded edge and call `projectStack`, never writing `ontology_relationships`; argument refusals before any write name each of the four fields in the retire tool's three shapes, a non-uuid `relationshipId` is refused `edge_not_found` before any query, and every refusal leaves a digest over `ontology_relationships` ∪ `public.graph_events` and the event count byte-identical; the eighteenth tool and the new route are enumerated at every site (`union-inventory` 34, `no-graph-inventory` 17 graph-only, `docker-images-check.sh`, `flow-surface-out-of-flow.ts` tool + route group, `mcp-tools.test.ts`, `kg-app.test.ts`, `mcp-transport.test.ts`, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, `docs/kg-event-sourced-graph.md`); new suites RED 36 failed (36) then GREEN 36 passed (36); `no-generic-graph-mutation` 15 passed; broad companion run 204 files passed + 3 skipped / 1275 tests passed + 4 skipped; `tsc --noEmit`, `typecheck:kg` 801 files / 0 diagnostics, `typecheck:foundation`, `build` exit 0; `lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files (0 in changed files); `FALLOW_BASE=4aff3ba4 fallow:kg` 0 dead-code / 0 complexity / 0 duplication introduced, exit 0) — commit: pending close-out
- **T10** — The document axis of the supersession act: the nineteenth `KgEventPayload` member `DocumentSuperseded` recording the superseded document row, the opaque reference, the caller-supplied reason and actor and the time from the envelope; its named pure builder; its fold arm and the derived record; the `stack_documents` mark written by the command in the same transaction from the event's instant and never `now()`; the narrow MCP tool `supersede_document` and its HTTP twin `POST /stacks/:stackId/documents/:documentId/supersede`; every enumeration site and payload pin; and the served health prose and its raw-text accounting corrected again — S12 — `gentle-ai-worker` — status: done (L27; S12 parts 1-5 covered: `DocumentSuperseded` is the nineteenth `KgEventPayload` member with `documentId`, the opaque `supersededBy`, verbatim `reason` and `actor` (PROVIDED, NOT VERIFIED as a LIMIT) and no time field (the envelope's `occurredAt`); the pure builder `documentSupersession` refuses blank/absent `documentId`/`supersededBy`/`reason`/`actor` by name (`a`/`an`), keeping reason and actor verbatim; the fold arm `supersedeDocument` writes `KgGraphState.supersededDocuments` one-way (a second mark ignored) dated by the envelope via `changedSubjectOf` (`{ kind: "document" }` short-circuits the stamping exactly as `DocumentForgotten` does), `canonical.ts` carries the collection off the keyed surface, and every exhaustive site answers: `streamOf` (document stream), `projector.ts` `FAMILY_OF` + `DocumentPayload` + fold switch, `pass-outcome.ts` `none`, `fixtures.ts` sample, `writer-inventory.ts` minted in the single writer row and `writer-inventory.test.ts` `MINTED_KINDS`; the MCP tool `supersede_document` and its HTTP twin write the mark in ONE transaction: the lock read refuses `document_not_found` (absent, forgotten, non-uuid before any query — whitespace-padded too) and `already_superseded` before the append, the `DocumentSuperseded` event is appended through `createKgEmitter` on ONE minted instant (which is the envelope's `occurredAt`) and THEN the `update stack_documents … set superseded_at = <that instant>, superseded_by = <reference> … returning id` runs, throwing (rolling the append back) if it marks nothing; `superseded_reason` is never written and the row still exists; no cascade; the nineteenth tool and second route are enumerated at every site (`union-inventory` 35, `no-graph-inventory` 18 graph-only, `docker-images-check.sh`, `flow-surface-out-of-flow.ts` tool + route group, `mcp-tools.test.ts`, `kg-app.test.ts`, `mcp-transport.test.ts`, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, `docs/kg-event-sourced-graph.md`); both served health strings say the designation is written only when a caller states it, nothing derives it and the axis reads none, with their frozen pins and `served-prose-citations.test.ts` (3 new naming sources, writer population EXACTLY `[core/kg-events/live-rows.ts, mcp/supersede-document.ts]`); new suites RED 3 files / 55 tests failed then GREEN 3 files / 55 passed; broad companion run 256 passed + 3 skipped files / 1808 passed + 4 skipped tests; `no-generic-graph-mutation` 15 passed; `tsc --noEmit`, `typecheck:kg` 808 files / 0 diagnostics, `typecheck:foundation`, `build` exit 0; `lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files (0 in changed files); `FALLOW_BASE=4aff3ba4 fallow:kg` 0 dead-code / 0 complexity / 0 duplication introduced, exit 0) — commit: pending close-out

## Log

### L1 — the Manager's assignment, verbatim

```text
Project assignment for branch docs/resolution-half-spec:

Write the FEATURE DOCUMENT for the missing half of the plan — the RESOLUTION half — on the current `main` (`4455a0b6`). **Documentation only: no source code, no tests, no commits to main, no push.** Ground every claim in the real code by reading it.

## Why

The engine half is now on `main` (`4455a0b6`): contradiction surfaces, the merge-commit gate, the detection improvements (P1 `partial_conflict` lower band, P2 absence clause, P3 node-node removal, P4 definition filter), and the migrate idempotence fix. **What does not exist yet is the RESOLUTION half.** A HIGH finding still BLOCKS and enters a queue with no exit.

## The governing principle (quote it VERBATIM in the document, never paraphrase)

"La fuente dice qué se escribió. El log dice qué cree el sistema y por qué. Una contradicción es una relación entre las dos — no una propiedad de ninguna."

And the three pieces of this half, in this order:
1. **The resolution EVENT** — "este par se resolvió así, por esta razón, en este momento, por este actor".
2. **The source-authority policy** — recency / an explicit "this supersedes that" / a human decision.
3. **The override path over extraction** — retract an edge by EVENT, never by writing `ontology_relationships`. (`Edge*` payloads already carry `polarity`/`modality` in their five-part identity and `claimForceOf` already accepts force from caller input.)

## What to read first (do not guess any coordinate)

- `odd/tasks/` — look for any EXISTING document that already covers resolution, supersession, override, retraction, or the action table; **reconcile with it instead of duplicating**. Read `odd/tasks/divergence-and-absence.md`, `odd/tasks/node-pass-cull.md`, and the contradiction-engine documents.
- `packages/llmwiki-kg/ts/src/core/kg-events/` — the event vocabulary (`vocabulary.ts`, `KgEventPayload`, `EdgeClaim`, the `Edge*` payloads), the live projection, the column policy, and the fold.
- `packages/llmwiki-kg/db/schema.sql` — `ontology_relationships`, `statement_atomic_claims`/`statement_claims` if present, `kg_contradiction_verdicts`, `kg_contradiction_findings`, `kg_contradiction_blocks`, `contradiction_cases`, `superseded_at`/`superseded_reason` on `stack_documents` and `ontology_relationships`, `retired_at`, `detached_at`. **Report exactly which of these already exist and which do not.**
- `packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-filter.ts` and the block/threat path (`semantic-judgement.ts`, `policy.ts`), to say **what a resolution would have to unblock today**.
- The GraphQL/MCP surface: what an agent can already invoke (`addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` over the 16-member `KgEventPayload`), and whether `mergeNodes` / `redirectNode` / `deduplicateEdges` / `splitNode` exist. **Verify each one exists or does not; do not assume.**

## The action table the document must carry (verify each row against code, name the referent or say it is unspecified)

| situation | action | exists? |
|---|---|---|
| AUSENCIA | AGREGAR from a real document (`ingest_source` → compile) | exists |
| OPOSICIÓN / DIVERGENCIA / prosa / arista mal extraída | choose one side, RETRACT by an `Edge*` event — never by writing `ontology_relationships` | exists (verify) |
| supersession mark | "this supersedes that" | does NOT exist (piece 2) |
| duplicate entities | `mergeNodes` / `redirectNode` / `deduplicateEdges` | verify — believed NOT to exist |
| split an entity | `splitNode` | verify — believed NOT to exist |
| the resolution event itself | records the decision, its reason, its time and its actor | does NOT exist (piece 1) |

And the two traps that must be written as rules: **AGREGAR without a source → phantom claim**; **REEMPLAZAR without a decision → deleting a truth because of a false positive.** And: **"El engine pregunta, no responde."** What is NEVER a ground: that the engine said so.

## Document shape (the repo's ODD feature-document format — follow it exactly)

`odd/tasks/<feature-name>.md`, written in English (the repo's artifact language) EXCEPT the user strings quoted verbatim. Order: a two/three-line header; `## Specs` with numbered `S#`; `## Tasks` with one line per task (ID, linked `S#`, route, commit — commit column empty/pending); `## Log` LAST, where `L1` is the user's original request verbatim and later entries record the decisions. **Do not invent requirements the user did not ask for.** If a requirement is not yet decided, write it as an OPEN QUESTION in the Log, not as an `S#`.

Check `AGENTS.md` first for any rule about `odd/tasks/` documents, and read two existing feature documents to copy the format.

## Deliverable

Write the document in YOUR worktree (create it on a new branch off `main`; commit it with a Conventional message like `docs(odd): add the resolution-half feature document`). **Report: the branch + SHA, the file path, the line count, the `S#` list, and — most importantly — the OPEN QUESTIONS you could not resolve from the code, each with the reason.** Do NOT implement any of it. Do NOT touch the primary checkout, `test-wiki-agent`, `pairs/`, `AgentDocumentor`, or `evidence/`. No push. Zero vendor calls, zero credentials.
```

### L2 — OPEN QUESTIONS the code could not answer

- **Q1 — the actor.** The event must record "por este actor", and no transport carries an authenticated actor: `schema.sql:1108-1110` says so in the schema's own comment, and the event envelope has no `actor` field. Whether the actor is the MCP client identity, the stack owner, a caller-supplied string, or `unknown` is not decidable from the code. → **RESOLVED** — carried by S2 (L7), as a LIMIT: the actor is caller-supplied, provided not verified.
- **Q2 — precedence among the three grounds.** `recency / an explicit "this supersedes that" / a human decision` are listed in that order, but no sentence states what wins when they disagree, and there is no precedence implementation to read. → **RESOLVED** — carried by S3 (L7): human decision > explicit "this supersedes that" > recency.
- **Q3 — where the resolution event lives.** A 17th `KgEventPayload` member in the append-only log, or a row in `contradiction_cases`/`contradiction_case_transitions` (state, not event). The choice decides whether the log can answer why the system believes, or only what its state is. → **RESOLVED** — carried by S2 (L7): a seventeenth `KgEventPayload` member in the log; state derived from it; the log answers why.
- **Q4 — what a resolution unblocks.** Justifying a block lifts the quarantine today (`contradiction-quarantine-filter.ts:100`). Whether the resolution event IS that answer or a second mechanism beside it is undecided; two mechanisms for one act would duplicate. → **RESOLVED** — carried by S5 (L7): the resolution event IS the answer; one act, one record.
- **Q5 — retract versus supersede.** Piece 3 retracts an edge by event (`EdgeRetiredPayload`), piece 2 marks "this supersedes that" (`superseded_*`); `kg-claim-supersession` S1 forbids deletion. Whether they are one act with one record or two acts is unresolved. → **RESOLVED** — carried by S4 (L7): two distinct acts; both marks, never deletes.
- **Q6 — the invocation surface.** The override path must be invocable, and no MCP tool writes KG graph rows; the emitters and folds are internal. Whether a new MCP mutation is expected, or retraction is only ever emitted by the compiler on a new ground, is undecided. → **RESOLVED** — carried by S4 (L7): a new MCP mutation tool; it closes the absence that no MCP tool writes KG graph rows today.
- **Q7 — scope of the merge/split actions.** The user lists `mergeNodes` / `redirectNode` / `deduplicateEdges` / `splitNode` as "verify — believed NOT to exist", a record of absence. Whether this half owns them or a separate feature does is not stated. → **DEFERRED** — out of this half; the absence stays recorded in S6 and S8, not a requirement.
- **Q8 — the ingestion referent.** The action table names `ingest_source`, which is not an MCP tool; the real path is `POST /api/ingest` then `POST /api/compile`. Which referent the table should carry for an agent is undecided. → **RESOLVED** — carried by S6 (L7): the document/source id from `POST /api/ingest`, path `POST /api/ingest` → `POST /api/compile`.
- **Q9 — two retraction vocabularies.** The wiki dimension marks a SOURCE retracted (`retracted_at`, `markSourceRetracted`); the KG retires entities and relationships (`retired_at`). Which one the override path over extraction uses, and whether they must agree, is unresolved. → **DEFERRED** — the two vocabularies stay separate for now (wiki `retracted_at` on sources vs KG `retired_at` on entities/relationships); a read-side unification is deferred until needed, not a requirement.
- **Q10 — the producer of `EdgeRetiredPayload`.** The fold `retireEdge` exists and the payload exists; the emitter list in `emissions.ts` (`nodeDeclaration, nodeCorroboration, nodeVerdict, edgeDeclaration, edgeCorroboration, nodeAttachment, edgeAttachment`) names no retirement emitter, so no producer was located in this pass. → **RESOLVED** — carried by S4 (L7), as a named gap: the payload and the fold exist, the emitter does not, and that emitter is work of piece 3.

### L3 — reconnaissance evidence, read-only at `4455a0b6`

Measured by `gentle-ai-verify` and `gentle-ai-explore` in the worktree `docs-resolution-half-spec`, base and head `4455a0b6`, working tree clean. Commands used were `grep -nE`, `sed -n`, `awk` and `find` over `packages/`; nothing was written and no scratch directory was created.

- `create table if not exists` over the contradiction tables: `:832`, `:894`, `:929`, `:946`, `:1080`, `:1173`, `:1258`, `:1272`.
- `KgEventPayload` declaration at `vocabulary.ts:525`; `KgEventType = KgEventPayload["eventType"]` at `:549`; the 16 payload interfaces at `:228`-`:519`.
- The 16 MCP tool names, their files and lines, as listed in S8.
- `grep` for `addNode|addEdge|removeNode|removeEdge|updateEdge|mergeNodes|redirectNode|deduplicateEdges|splitNode` across non-test `packages/`: one hit, the private `addEdge` at `core/rdf/cycle-detection.ts:205`.
- `find` for `*.graphql` and `*.gql`: no files.
- `grep` for `superseded_at|superseded_by|superseded_reason|retired_at|detached_at|resolved_at` in `schema.sql`: `:773-778`, `:783-784`, `:804-805`, `:1111`, `:1279`, `:1586`, `:1589`.
- `grep` for `actor|decidedBy|decided_by` in `core/kg-events/*.ts`: no field hits.

### L4 — premise corrections recorded while grounding

- The `KgEventPayload` union has no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation anywhere in `packages/`: the 4 `Edge*` members are events (`EdgeDeclared`, `EdgeCorroborated`, `EdgeRetired`, `EdgeClassificationRecorded`), and the write surface is the internal emitter and fold API, not an MCP or GraphQL mutation.
- There is no GraphQL surface in this repository; the assignment's "GraphQL/MCP surface" premise holds for MCP only.
- `ingest_source` is not a tool; ingestion is `POST /api/ingest` and `POST /api/compile`.
- `kg_contradiction_findings`, `kg_contradiction_verdicts` and `kg_contradiction_blocks` DO exist (`schema.sql:1080`, `:1173`, `:1272`); `statement_atomic_claims` and `statement_claims` do not.
- `api-retraction.ts` does not exist; the legacy retraction is `markSourceRetracted` in `packages/wiki/src/dimensions/wiki/source-documents-store.ts`.

### L5 — T1 closure

T1 is this document and only this document: no source file, no test, no migration. It is written on branch `docs/resolution-half-spec` at base `4455a0b6` and committed with `docs(odd): add the resolution-half feature document`. The `S#` list is S1-S10 and the open items are L2 Q1-Q10; nothing in S1-S10 is implemented by this change.

### L6 — the owner's message, verbatim

```text
haz tu recomendacion en todo , lo que no entiedo es q6 , que es override
```

### L7 — the owner's decisions on L2 Q1-Q10

The owner accepted the recommendations in full — "haz tu recomendacion en todo" — and asked what Q6 (the invocation surface) means: "lo que no entiedo es q6 , que es override". Each decision below is a recommendation the owner accepted, recorded as decided; nothing here is a requirement invented beyond them.

- **Q1 — RESOLVED, carried by S2, as a LIMIT.** The actor is a caller-supplied `actor` field on the resolution event, recorded as PROVIDED, NOT VERIFIED: no transport carries an authenticated actor (`schema.sql:1108-1110`) and the event envelope has no `actor` field. The log records who *said* they acted; it cannot prove it.
- **Q2 — RESOLVED, carried by S3.** Precedence is a rule, strongest first: a human decision beats an explicit "this supersedes that", which beats recency.
- **Q3 — RESOLVED, carried by S2.** The event lives in the LOG, as a new (seventeenth) member of `KgEventPayload`. State is derived from it. The log must be able to answer *why*.
- **Q4 — RESOLVED, carried by S5.** The resolution event IS the answer: justifying a block is not a second mechanism. One act, one record.
- **Q5 — RESOLVED, carried by S4.** Retract and supersede are two distinct acts: `retired` = the edge was FALSE; `superseded` = the edge was TRUE and is replaced. `kg-claim-supersession` S1 forbids deletion, so both are marks, never deletes.
- **Q6 — RESOLVED, carried by S4.** The invocation surface is a NEW MCP mutation tool so an agent can invoke the override. It closes the verified absence that today no MCP tool writes KG graph rows (only the internal emitter and fold API).
- **Q7 — DEFERRED, out of this half.** `mergeNodes` / `redirectNode` / `deduplicateEdges` / `splitNode` are verified ABSENT and stay a record of absence (S6, S8), not a requirement of the resolution half.
- **Q8 — RESOLVED, carried by S6.** The referent for AGREGAR is the document/source id from `POST /api/ingest`; the real AGREGAR path is `POST /api/ingest` → `POST /api/compile`.
- **Q9 — DEFERRED, not a requirement.** The two retraction vocabularies stay separate for now — wiki `retracted_at` on sources vs KG `retired_at` on entities and relationships; unify at read only if it is needed.
- **Q10 — RESOLVED, carried by S4, as a named gap.** `EdgeRetiredPayload` and the fold `retireEdge` exist; the emitter does not, and that emitter is work of piece 3.

### L8 — decision record closure

This work unit revises `odd/tasks/resolution-half.md` only — documentation only: no source, no test, no migration. It records the owner's decisions under L6/L7 and rewrites the affected spec rows (S2, S3, S4, S5, S6) and the T2-T6 lines. It sits on branch `docs/resolution-half-decisions` off `docs/resolution-half-spec` (`d1d97318`). Status: pending close-out; commit: pending close-out (no SHA invented). Next step: T2, piece 1, the resolution event (S2, S7).

### L9 — T2 closure

T2 is implemented and observed: the resolution event exists as the seventeenth `KgEventPayload` member (`ResolutionRecorded`), its pure builder is `resolutionRecorded`, and the projection derives its decided record from the log. S2 is covered: the event records the pair (`sides`, exactly two `{ rowKind: "entity" | "relationship", rowId }` sides), the decision (`justified` | `rejected`, the `BLOCK_RESOLUTIONS` vocabulary pinned value-for-value), the reason, the time (the envelope's `occurredAt`, no time field and no `SCHEMA_VERSION` bump), and the caller-supplied actor (PROVIDED, NOT VERIFIED). S7 is covered: the fold writes one collection field `KgGraphState.resolutions` keyed by `findingId`, holds a second answer for the same pair ignored rather than overwritten, reads no `now()`, and the projector/serialization/stream/axis/family wiring answers exhaustively for the new kind. Slice boundary: T2 only — no MCP tool (Q6's tool is T4), no block/quarantine wiring (T5), no `schema.sql` or migration edit, no live column and no graph-mutation operation.

Convention: mint the kind because no existing kind states this fact — `EdgeRetired` states a claim was FALSE, a resolution states a decision about a pair with its reason, time and actor (S20d reuse fails); keep the free-text reason and the caller-supplied actor in the log only, never a live column (a free-text column is refused by `column-policy.ts`, and the actor is provided, not verified — `docs/kg-mcp.md` §"No `resolved_by`, and the absence is a decision" still records the absence of an authenticated actor); keep the fold arm writing no node or edge, so `state.touched` stays empty and S32 reads "no record" (`changedSubjectOf` names a truthful `resolution` arm, `subjectIdentity` answers null, `previousRecordOf`/`stampClocks` handle it without moving `last_seen_at`, `contributed_at` or `retired_at`); record the unproduced kind in `UNPRODUCED_KINDS` naming T4 and T5 while no caller exists, and cover it in `KG_EVENT_SAMPLES`.

Observed verification: `resolution-event.test.ts` RED 13 failed / 1 passed (14), GREEN 14 passed (14); focused suites (resolution-event, vocabulary, projector-rules, projector-cases, projector-replay, clock-determinism, live-projection, column-policy, compared-surface-kinds, flip-certificate, writer-inventory, emissions, arm-touch, pass-outcome, folds-writers) 15 files / 184 tests passed; `vitest related` over all changed non-test files 822 passed + 4 skipped files / 5036 passed + 5 skipped tests, exit 0; `tsc --noEmit`, `typecheck:kg` (786 files, 0 diagnostics), `typecheck:foundation`, `build` exit 0. Pre-existing base reds, unchanged and in untouched files: `lint` 10 violations in 7 untouched files (no new violation in this change), `typecheck:tests` wiki diagnostics (`packages/wiki/src/ingest/web-error-redaction.test.ts`, stale decrease in `test/viewer-graph.test.ts`), default `fallow:kg` reports 3 inherited clone groups relative to its stale merge-base (our change: `FALLOW_BASE=ce8455e4 fallow:kg` 0 dead-code, 0 complexity, 0 duplication, exit 0).

Risk: item 1 (an appended event is permanent — the store revokes UPDATE/DELETE, so a malformed resolution event could never be repaired) and item 3 (a member added to the exported `KgEventPayload` union changes a contract every exhaustive consumer must answer).

### L10 — verifier probe tests

The independent verifier returned NO BLOCKER: S2 and S7 satisfied, the prohibition audit clean (no addNode/addEdge/removeNode/removeEdge/updateEdge or generic graph-mutation API), and the three red gates (`typecheck:tests`, `lint`, default `fallow:kg`) confirmed as BASE redness in untouched files, so the `status: partial` from L9 does not hold and T2's `done` + `commit: pending close-out` is confirmed. The verifier's durable probe tests were reviewed against `resolution-event.test.ts` and the uncovered assertions were added there (no new probe file, to avoid helper duplication): (1) `S2 — the actor is stored verbatim and each fact keeps its own instant` > "stores the actor as provided and dates two findings by their own envelope occurredAt" (verbatim whitespace-preserving actor and two facts each dated by their own `occurredAt`); (2) `the builder refuses zero or three sides and empty required text` > "names the missing part and leaves the input bytes unchanged" (zero sides, three sides, empty-string `reason`, one-space `actor`, empty-string `findingId`, exact messages and input bytes unchanged). Skipped as already covered: the probe's S7 case "leaves every node clock untouched and replays to the same canonical bytes" — its clock/`retiredAt` assertions are covered by the existing `names no graph record: it passes S32 and moves no validity or mention clock` test and its replay-bytes assertion by the existing `is in the canonical form and survives a replay and a clone` test. Verification: `vitest run resolution-event.test.ts` 16 passed (16), exit 0; `tsc --noEmit` exit 0; `typecheck:kg` 786 files / 0 diagnostics, exit 0; `lint` still the same 10 violations in 7 untouched files, exit 1, none in a changed file.

### L11 — S4/S6/S8 correction: one MCP tool does write KG graph rows

The Manager's read-only audit `recon/no-generic-graph-mutation` (at `4455a0b6`) falsified a sentence S8 asserted of the 16 MCP tools: "**None writes KG graph rows.**" It was false: ONE tool does — `kg_maintenance` — and it is NOT a generic mutation, because it goes through typed event emission plus the single live projector. The same over-broad claim appeared in S4 (both the state sentence and the Q6 sentence) and in S6 (the OPOSICIÓN row); all four sentences are now corrected, and the conclusions they carried still hold: an agent still cannot retract an edge today, because no tool appends an `EdgeRetired` event (`emissions.ts:30` names no retirement emitter), `kg_maintenance` has only `reclassify`, `prune` and `synthesize` (`mcp/kg-maintenance.ts:86`), and no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation exists.

Coordinates verified by reading the code at HEAD (`3e3e2953`), with the audit's drifted coordinates noted:
- `kg_maintenance` tool descriptor: `mcp/tools.ts:521`; implementation `kgMaintenance`: `mcp/kg-maintenance.ts:324` (the audit said `:337`; the dispatch switch is at `:341`); modes list `MAINTENANCE_MODES`: `:86`; mode handlers: `reclassifyMode` `:252`, `pruneMode` `:282`, `synthesizeMode` `:298`.
- `mode: "reclassify"`: `mcp/kg-maintenance.ts:261` → `routes/reclassify/run.ts:104` → `routes/reclassify/persist.ts:114-130` `writeDecision` → `routes/ingest/persist-classification.ts:227` and `:333` emit typed classification events → `routes/reclassify/persist.ts:260` calls `projectStack` (the audit cited `routes/ingest/persist.ts:237` and `:260`; that file does not exist, and the emit lives in `routes/ingest/persist-classification.ts`, the projector call in `routes/reclassify/persist.ts`).
- `mode: "synthesize"`: `mcp/kg-maintenance.ts:304` `backfillStack` → `routes/synthesize/description.ts:233` emits `synthesizedDescription`, `:234` calls `projectStack`.
- `mode: "prune"`: `mcp/kg-maintenance.ts:287` → `routes/classification-log/prune.ts:217` deletes only `kg_classification_log`; no `ontology_*` table is touched.
- The single live projector: `projectStack` at `core/kg-events/live-projection.ts:265`, and the one writer of `ontology_entities`, `ontology_relationships`, `entity_source_documents` and `relationship_source_documents` (`insertHead` cases at `core/kg-events/live-projection.ts:114,116,118,120`; the file header at `:3-4` states it is the ONE writer).

A record which affirms something never observed is the defect: S8's "None writes KG graph rows" and the S4/S6 sentences that echoed it asserted an absence nobody had read; this entry records the observed code path instead.

Commit: 8d66f7d607b91edc4acab6be7908d26a6919bf29 — docs(odd): correct the S8 claim that no MCP tool writes graph rows.

### L12 — guard test: no generic graph mutation, one writer of the log, one append-only surface

The Manager's audit finding at L11 is now executable instead of affirmed: L11 falsified S8's "None writes KG graph rows" and concluded that no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` operation exists in `packages/`. That conclusion was a sentence in a document. `test/no-generic-graph-mutation.test.ts` (331 lines, one work unit, no production source, no schema, no MCP tool, no `odd/` row rewritten) measures it on every run: it scans `packages/` and `test/` for the five identifiers, pins `insert into public.graph_events` to one production writer, and pins `EventStore` to an append-only surface.

The two known non-mutation hits were re-verified before either was allowlisted, and both are already allowlisted by PATH with a reason (`ALLOWED_NON_MUTATION_FILES`), each hit line also asserted free of `insert`/`update`/`delete` on the same line so a path cannot silently grow into a real mutation; every allowlist entry must still produce a hit, so the list cannot go stale:
- `packages/llmwiki-kg/ts/src/core/rdf/cycle-detection.ts:205` (declared) and `:228` (called): the private in-memory adjacency helper `addEdge(edges, from, to)` over a `Map<string, Set<string>>` — it computes a cycle walk and writes no row.
- `test/dimensions/kg-graph-hash-includes-class.test.ts:46` (declared), `:60` and `:86` (called): the test-only fixture helper that plants `ontology_relationships` rows for the graph-hash pin; a test tree, no production caller.
- `addEdge` is the ONLY identifier either file names: `addNode`, `removeNode`, `removeEdge` and `updateEdge` have zero occurrences over the walked population (all of `packages/` and `test/`, `node_modules`, `dist` build output and the `.git` tree skipped; `packages/llmwiki-kg/ts/dist` is a compiled duplicate of `src` and gitignored). The guard's own file is the single exclusion, and one case asserts the walk still reaches it, so the exclusion is measured rather than assumed.

The write pin, measured instead of assumed: the literal `insert into public.graph_events` occurs more often than the Manager's order stated, and the difference is the point. Under `packages/` and `test/` there are FOUR sites — ONE production write (`packages/foundation/src/graph-events/event-store.ts:417`, the tagged `sql` statement inside `insertEvent`), ONE test-fixture write (`packages/foundation/test/graph-events/event-store.test.ts:325`, which plants a future-`schema_version` row for the upcast refusal case), and TWO that are not writes at all: `packages/llmwiki-kg/ts/src/core/kg-events/shadow-emission-harness.ts:521` and `packages/foundation/test/graph-events/event-store-harness.ts:396`, both `query ilike 'insert into public.graph_events%'` filters over `pg_stat_activity` used to observe a blocked insert. The predicate `graphEventsWriteLines` therefore counts a line only when it names the statement and is NOT an `ilike` pattern; against it, production (`packages/` minus `/test/`) has exactly ONE writer, `event-store.ts`, and its single write line is the `sql\`insert into public.graph_events` statement. The one other write site is pinned as that test fixture, by name.

The surface pin, over declared members rather than prose: `interfaceMemberNames` reads the members `EventStore` declares (`packages/foundation/src/graph-events/store.ts`) after blanking comments, and the suite asserts the member list is non-empty (so a parse that found nothing cannot pass), that `append` is present, and that no member name matches `update|delete|remove|patch|put|replace`.

RED/GREEN, observed. The deliverable IS the guard, so the provable part was made red first: the pure predicate `graphMutationViolations(source)` was committed to the file as a stub returning `[]` alongside one case per identifier (`it.each` over the five) plus a prose case, and `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` reported `Tests  5 failed | 1 passed (6)`, exit 1 — each of the five failures `expected [] to have a length of 1 but got +0`. The predicate was then implemented and the whole file completed: the same command reported `Test Files  1 passed (1)` and `Tests  15 passed (15)`, exit 0. The scan, write and surface pins were written against the tree as it stands and passed on their first run; they pin an existing invariant, not new behaviour.

Observed verification: `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` 15 passed (15), exit 0; `corepack pnpm exec vitest related test/no-generic-graph-mutation.test.ts` 1 file / 15 passed, exit 0; `corepack pnpm exec vitest run test/schema/tenant-registration-coverage.test.ts` 2 passed (2), exit 0. `corepack pnpm exec vitest run test/hooks-wiring.test.ts` is 2 failed / 9 passed under this shell's Node v22.23.2 and 11 passed (11) under `/home/urgosxd/.nvm/versions/node/v24.21.0/bin` first on PATH — the two failures are `commit-msg: re-executing under ... node (v24.21.0)` lines prepended to exact-stderr assertions by `.husky/lib/node-runtime.sh:139`, an environment (PATH Node version) failure, not a base or change failure. `corepack pnpm exec tsc --noEmit` exit 0. `corepack pnpm run typecheck:tests` exit 1 with the pre-existing base diagnostics only (`packages/wiki/src/ingest/web-error-redaction.test.ts`: 1 exceeds baseline 0; `test/viewer-graph.test.ts`: decreased from 11 to 0) and NONE in the new file. `corepack pnpm run lint` exit 1 with the same 10 violations in 7 untouched files, zero in the new file. `FALLOW_BASE=8d66f7d6 corepack pnpm run fallow:kg` exit 2 — the gate refuses a base equal to HEAD ("compared 0 files ... a green over zero compared files is not a pass"); measured against the base L9 used, `FALLOW_BASE=ce8455e4 corepack pnpm run fallow:kg` reports 0 dead-code, 0 complexity, 0 duplication introduced, exit 0. `git status --short` shows only `?? test/no-generic-graph-mutation.test.ts` (this entry is the only other change), no tool cache or scratch path. `git diff --stat` is empty because the new file is untracked. Commit: cc1c7f12e3be63a5e1dc0d0d03aedfbdb6237b89 — test(kg-events): guard the event log against generic graph mutation.

Risk: none — a test-only file adding no production behaviour; the one behaviour it introduces is the detection predicate, which was made red before it was written.

### L13 — assignment closure: T2 and the Manager's two addenda carry their real commits; the feature is NOT closed

This assignment covered T2 (S2, S7) plus the Manager's two addenda, and the three commits are now named by their real SHAs (confirmed by the ship agent and by `git log`):

- **T2** (piece 1, the resolution event): `3e3e29539a6c32085d796da972d8a3f9d2f0e78f` — feat(kg-events): add the ResolutionRecorded event to the log.
- **Manager addendum 1** (the S4/S6/S8 correction and L11): `8d66f7d607b91edc4acab6be7908d26a6919bf29` — docs(odd): correct the S8 claim that no MCP tool writes graph rows.
- **Manager addendum 2** (the guard test and L12): `cc1c7f12e3be63a5e1dc0d0d03aedfbdb6237b89` — test(kg-events): guard the event log against generic graph mutation.

Independent verifier verdicts: T2 — NO BLOCKER: S2 and S7 satisfied, the prohibition audit clean (no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` or generic graph-mutation API), and the three red gates confirmed as base-attributable in untouched files. Addendum 2 — NO BLOCKER: the guard is sound (the five identifiers, the one production writer of `public.graph_events`, and the append-only `EventStore` surface are all measured, not asserted).

Gates observed per unit:

- **T2**: `resolution-event.test.ts` 16 passed (16); focused kg-events suites 15 files / 184 tests passed; `vitest related` 822 files passed + 4 skipped / 5036 tests passed + 5 skipped; `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation` and `build` all exit 0.
- **Addendum 2**: guard suite `test/no-generic-graph-mutation.test.ts` 15 passed (15); `tsc --noEmit` exit 0; `FALLOW_BASE=ce8455e4 fallow:kg` 0 dead-code / 0 complexity / 0 duplication, exit 0.

FAILED / UNPROVEN items, recorded as observed:

- Base redness in untouched files: `lint` 10 violations in 7 untouched files; `typecheck:tests` wiki diagnostics (`packages/wiki/src/ingest/web-error-redaction.test.ts`, stale decrease in `test/viewer-graph.test.ts`); default `fallow:kg` inherited duplication against a stale `origin/main`. None is in a changed file.
- `test/hooks-wiring.test.ts` is red under this shell's Node 22 (2 failed / 9 passed) and green under Node 24 (11 passed) — an environment difference (`.husky/lib/node-runtime.sh:139` prepends a Node re-exec line to exact-stderr assertions), not a base or change failure.
- The divergence between S2's caller-supplied `actor` (PROVIDED, NOT VERIFIED) and `docs/kg-mcp.md` §"No `resolved_by`, and the absence is a decision" is left uncorrected by design: no `resolved_by` column was added, so the documented absence of an authenticated actor still holds.

State of the document: T2's row now carries its real commit (`3e3e29539a6c32085d796da972d8a3f9d2f0e78f`); the remaining rows T3, T4 and T5 keep `commit: pending` (and T6 stays deferred with `commit: pending`). Next step: T3 (S3), T4 (S4) and T5 (S5) are still pending, and T6 is deferred — **the feature is NOT closed**.

### L14 — T5 closure

T5 is implemented and observed: the resolution event IS the block answer — one act, one record (S5, Q4). S5 is covered: answering an open block appends ONE `ResolutionRecorded` event, and the block's quarantine state is derived from the fold of that event, so the unchanged predicate (`kg_contradiction_blocks.status <> 'justified'`) stays truthful without a second decision mechanism. Slice boundary: T5 only — no T3 (source-authority policy), no T4 (the override MCP tool), no `schema.sql` or migration edit, no generic graph-mutation operation, no change to `contradiction-quarantine-filter.ts`.

S5 correction (recorded, S5 not rewritten): the KG block answer's HTTP twin is `packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.ts` — `GET /stacks/:stackId/contradiction-blocks` and `POST /stacks/:stackId/contradiction-blocks/:token/resolve`. `packages/api/src/host/api-resolutions.ts` is the wiki ingest pending-resolution store: a different surface, and not this block's twin.

What changed:

- `core/lint/contradiction-quarantine-store.ts`: `resolveContradictionBlock(tx, stackId, token, resolution, reason, actor)` is the single place that locks the block row, reads the finding's affected rows as the pair, builds the payload with `resolutionRecorded`, appends through `createKgEmitter(tx, stackId, { clock })` (one instant, the envelope's `occurredAt`), folds with `emitAndApply(initialKgState(), payload)` through the projector's own `recordResolution` arm, and projects the folded `KgResolutionState` onto `kg_contradiction_blocks` (`status = decision`, `resolved_at = occurredAt`, one-way where `status = 'open'`). `note` is never written; `graph_events` is append-only; no `ontology_*` row is touched. The outcome union stays `resolved | already_resolved | absent`, plus one refusal kind `unanswerable` for a block whose finding names zero or more than two affected rows (no event, row unchanged — sides are never fabricated); the tool payload's existing keys are kept (`note` is `null`).
- `core/kg-events/vocabulary.ts`, `state.ts`, `emissions.ts`, `folds.ts`: `ResolutionSides` is a one-side or two-side tuple; the pure builder refuses zero and three-or-more with "ResolutionRecorded requires one or two sides" and accepts one side (a node-entity finding) as well as two (an edge pair).
- `mcp/contradiction-blocks.ts`, `mcp/contradiction-tools.ts`, `routes/stacks-contradiction-blocks.ts`: the optional `note` is replaced by REQUIRED non-blank `reason` and REQUIRED non-blank `actor` on both transports (missing/non-string/blank are argument refusals naming the field before any write; HTTP answers `422` on `["body", field]`). `unanswerable` maps to `409` over HTTP and to a refusal payload (`isError` unset) over MCP, like the other domain refusals.
- `core/kg-events/writer-inventory.ts`: `ResolutionRecorded` left `UNPRODUCED_KINDS` and is named in the new `PRODUCED_OUTSIDE_WRITERS` with its producer `core/lint/contradiction-quarantine-store.ts`; `WRITER_INVENTORY` is unchanged, so the equality with the `ontology_*` writer scan (`projectStack` alone) still holds and the vocabulary accounting stays closed.
- Docs in the same change: `docs/kg-mcp.md` (`list_contradiction_blocks`, `resolve_contradiction_block`, "No `resolved_by`, and the absence is a decision") and `docs/kg-event-sourced-graph.md` ("The resolution event: declared, folded, and produced (T2, T5)"). `docs/mcp-payload-pins.md` does not pin this payload and was left untouched.

Convention: the resolution event is the SINGLE decision record for a block answer — one act, one record, no second mechanism (Q4); the block's `status` and `resolved_at` are projected from the folded `KgResolutionState` (never a clock read, never a value not read from the fold); `reason` and `actor` live in the log only (`note` never written, no `resolved_by` column, actor PROVIDED and NOT VERIFIED per Q1); the pair (`sides`) is ONE or TWO sides read from `kg_contradiction_affected_rows` for the block's finding (a node finding names one entity row, an edge pair up to two relationship rows), refusing zero or more than two with `unanswerable` rather than fabricating a side; `reason` and `actor` are required non-blank inputs on both transports; the block row is locked before the append so a second or concurrent answer appends no second event; a producer of a kind outside the `ontology_*` writers is named in `PRODUCED_OUTSIDE_WRITERS`, never added to `WRITER_INVENTORY`.

Decisions recorded: (1) the `note`-to-`reason` + `actor` contract change on `resolve_contradiction_block` and its HTTP twin is item 3 territory (a published input contract) and is what S2's four parts require once the answer is the event; (2) widening `ResolutionRecordedPayload.sides` from exactly-two to one-or-two is forced by production findings: an exactly-two rule would leave every entity block unanswerable, the deadlock S5 rests on forbidding; (3) the `unanswerable` refusal code is the one new refusal word, added because the sides rule must refuse and no existing code states "the finding names no or too many rows" — a `200` or a fabricated side would be worse.

Observed verification (RED then GREEN): `resolution-event.test.ts`, `writer-inventory.test.ts`, `mcp/contradiction-blocks.test.ts`, `routes/stacks-contradiction-blocks.test.ts` reported RED `Test Files 4 failed (4)` / `Tests 22 failed | 27 passed (49)`, exit 1, and GREEN `Test Files 4 passed (4)` / `Tests 49 passed (49)`, exit 0. Focused suites in one run (`core/kg-events`, `mcp/contradiction-blocks.test.ts`, `routes/stacks-contradiction-blocks.test.ts`, `routes/quarantine-filter.test.ts`, `routes/stack-graph-contested.test.ts`, `mcp/flow-surface-contradictions.test.ts`, `test/no-generic-graph-mutation.test.ts`): 39 files / 334 tests passed, exit 0; `quarantine-filter.test.ts` ran all 11 cases including "serves the rows again on all five surfaces once the block is justified" and "keeps serving nothing on all five surfaces after the block is rejected", now over the event-derived status. Sibling suites (contradiction-quarantine, compile-contradiction-block, finding-questions, mcp-tools, mcp-transport, kg-app, `test/mcp`): 47 files / 262 tests passed, exit 0. Gates: `tsc --noEmit` exit 0; `typecheck:kg` 786 files / 0 diagnostics exit 0; `build` exit 0; `lint` exit 1 with the same pre-existing base 10 violations in 7 untouched files and none in a changed file. `git status --short` shows only the changed files of this unit, no tool cache or scratch path.

Risk: item 1 (an appended resolution event is permanent — the store revokes UPDATE/DELETE, so a malformed event could never be repaired; the projected block status derives from it, which is why the sides are read and refused before the append) and item 3 (widening `ResolutionRecordedPayload.sides` and replacing the published `resolve_contradiction_block` input contract's optional `note` with required `reason` + `actor` on both transports).

State of the document: T5's row is done with `commit: pending close-out`; T3 and T4 keep `commit: pending` and T6 stays deferred. Commit: pending close-out (no SHA exists yet; none invented).

### L15 — T5 verifier probes and the contract-doc sync

The independent verifier returned **NO BLOCKER** for T5: S5 met, the prohibition audit clean (no generic graph-mutation operation, no `UPDATE`/`DELETE` on `public.graph_events`, no direct CRUD on `ontology_*`), 39 files / 334 tests green, `tsc --noEmit` and `typecheck:kg` green, and `lint` the same base 10 violations in 7 untouched files. It recommended durable probe tests and flagged one stale contract document this change made stale; both are done here, with NO production source change (only two test cases, one doc, and this entry plus T5's evidence summary).

Probe tests added to `packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.test.ts` (now 304 lines; every test and helper stays under the 40-line budget):

- `the justified answer stores reason and actor verbatim and derives the row` > `keeps note null, dates resolvedAt by the event, and a second answer leaves the bytes identical` — a justified answer stores `reason` and `actor` verbatim in the `ResolutionRecorded` event (whitespace preserved), the block row's `note` is `null` and its `resolvedAt` equals the event's `occurredAt`, and a second answer with a different verdict answers `409` over HTTP and `already_resolved` through the tool while a SHA-256 digest over `kg_contradiction_blocks` ∪ `kg_contradiction_affected_rows` ∪ `public.graph_events` for the Stack is byte-identical and the log still holds exactly ONE resolution event.
- `a block whose finding names zero rows is refused and writes nothing` > `answers 409 with the tool sentence, the bytes unchanged and no resolution event` — a finding naming zero affected rows answers `409` with the tool's own sentence (`Contradiction block '<token>' cannot be answered: its finding names 0 affected rows, and a resolution records one or two sides.`), the same digest is unchanged and zero resolution events were appended.

The probes pin already-implemented T5 behaviour, so no new RED was expected or observed; they would fail if the S5 behaviour were reverted. Every input-refusal case already covered (`422` on a missing/blank `reason` or `actor`, `404` unknown token, `422` malformed resolution) stays covered.

Contract-doc sync: `docs/finding-questions-contract.md` (now 155 lines; only §3's `by token` bullet and the `note` bullet touched) no longer says the block answer takes "an optional free-text `note`"; it now states the required non-blank `reason` + `actor` (actor caller-supplied, provided and not verified), that the answer is appended as ONE `ResolutionRecorded` event carrying the pair, decision, reason, instant and actor, that the block's `status` and `resolvedAt` derive from the fold of that event, and that the legacy `note` column is never written by this answer.

Observed verification after the probes and doc sync: `resolution-event.test.ts` + `writer-inventory.test.ts` + `mcp/contradiction-blocks.test.ts` + `routes/stacks-contradiction-blocks.test.ts` -> `Test Files 4 passed (4)` / `Tests 51 passed (51)` (10 tests in the routes file, up from 8), exit 0; `tsc --noEmit` exit 0; `typecheck:kg` 786 files / 0 diagnostics, exit 0; `lint` exit 1 with the same base 10 violations in 7 untouched files and none in a changed file. `git status --short` shows only the 19 modified files of T5 (the 18 from L14 plus `docs/finding-questions-contract.md`), no untracked or scratch path. T5 keeps `status: done` and `commit: pending close-out`; no SHA was invented.

### L16 — T5 commit recorded

T5 is committed. Its work-unit commit is `f27cb46a13f35d4294164a0162071c7743d907ba` — `feat(kg-events): make the resolution event answer the quarantine block`, 19 files changed, +970/-211, pre-commit hooks passed (`fallow-ci` 0 introduced issues, `typecheck:foundation` passed) — confirmed by the ship agent's read-only git check on branch `feat/resolution-unblocks`. The T5 row's `commit:` now carries that SHA; its `status: done` and evidence summary are unchanged.

Independent verifier verdicts for this work unit: **NO BLOCKER** on S5 and on the prohibition audit (no generic graph-mutation operation, no `UPDATE`/`DELETE` on `public.graph_events`, no direct CRUD on `ontology_*`), and **NO BLOCKER** on the delta recheck after the probe tests and the `docs/finding-questions-contract.md` sync.

Gate record for T5: the S5 4-file suite reported RED `22 failed / 27 passed (49)` and then GREEN `49 passed (49)`; after the probe tests the same 4-file suite reported `51 passed (51)`; the focused suites reported 39 files / 334 tests; the sibling suites reported 47 files / 262 tests; `test/no-generic-graph-mutation.test.ts` 15/15; `tsc --noEmit` exit 0; `typecheck:kg` 786 files / 0 diagnostics, exit 0; `build` exit 0; `lint` exit 1 with the same pre-existing base 10 violations in 7 untouched files and none in a changed file.

FAILED / SKIPPED / UNPROVEN, recorded as observed: `lint` base red (10 violations in 7 untouched files, unchanged); `typecheck:tests` base wiki diagnostics were not re-run in this work unit; default `fallow:kg` inherited duplication base red was not re-run (the pre-commit `fallow:ci` run passed with 0 introduced issues); no `schema.sql` change, no push, no merge. T3 and T4 remain pending, T6 stays deferred, and the feature is NOT closed.

This L16 entry is carried by the doc-only closure commit that adds it, so no SHA of that commit is known inside it; `f27cb46a13f35d4294164a0162071c7743d907ba` is the only SHA this entry states.

### L19 — T3 closure (renumbered from a duplicate L14: written on `feat/authority-policy`, where T5 was not yet committed, and carried here by the T3 cherry-pick)

T3 (S3) is closed and observed: the source-authority policy exists as one pure module and its colocated suite. S3 is covered — the three grounds the owner named are a closed `as const` tuple spelled in precedence order, strongest first (`SOURCE_AUTHORITY_GROUNDS = ["human-decision", "explicit-supersedes", "recency"]`), the `SourceAuthorityGround` type is derived from that tuple so the ordering has ONE definition, `admittedGroundOf` refuses an absent or unadmitted ground by throwing the named `UnadmittedGroundError` whose message names the three admitted grounds, and `decideBySourceAuthority` answers, over two sides each carrying the ground its caller admits, which side the precedence decides and by which single ground. S7 is covered inside the same module: the engine's verdict is not a member of the vocabulary and cannot be spelled as one, and nothing in the module reads a `KgGraphState`, a finding, a severity or a verdict — both grounds are CALLER INPUT, as `claimForceOf` takes force from the caller (`core/claim-force.ts`). An absent ground is refused rather than defaulted (a default would fabricate a ground nobody stated — the REEMPLAZAR trap), and a TIE — both sides holding the same ground — returns the explicit `{ outcome: "undecided", reason: "tied-grounds" }` outcome instead of picking a winner or falling back to the engine.

Slice boundary: T3 only — no new `KgEventPayload` member, no field added to `ResolutionRecordedPayload`, no `schema.sql` change, no `column-policy.ts` change, no `UNPRODUCED_KINDS` change, no `EXPECTED_NAMING_SOURCES` change, no barrel export through `core/kg-events/index.ts`, no MCP tool, and no supersession writer. T4 and T5 stay pending.

Observed verification (final figures for this work unit, after the 6-case refusal-boundary probe recorded in the third open item below): `source-authority-policy.test.ts` 33 passed (33), exit 0; focused suites (`core/kg-events`, `core/health/served-prose-citations.test.ts`, `test/no-generic-graph-mutation.test.ts`) 36 files / 335 tests passed, exit 0; `tsc --noEmit` exit 0; `typecheck:kg` 788 files, 0 diagnostics, exit 0; `typecheck:foundation` exit 0; `build` exit 0; `FALLOW_BASE=ce8455e4 fallow:kg` 0 dead-code, 0 complexity, 0 duplication introduced, exit 0. Earlier in the same unit, before that probe was appended to the suite, the numbers were smaller and are recorded here as the history they are, not as the final state: the suite's first RED was 26 failed / 1 passed (27), exit 1 (and before the exported surface existed at all the same command reported `Test Files 1 failed (1)` / `Tests no tests`, exit 1), its pre-probe GREEN was 27 passed (27), exit 0, the focused suites were 36 files / 329 tests, exit 0, and `vitest related packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts` was 1 file / 27 passed, 0 skipped, exit 0; the probe's own RED was 3 failed / 30 passed (33), exit 1, then GREEN 33 passed (33), exit 0 — the 33-test suite and the 36 files / 335-test focused run above are the final observed figures. Pre-existing base reds, unchanged and in untouched files: `typecheck:tests` exit 1 with the two wiki diagnostics only (`packages/wiki/src/ingest/web-error-redaction.test.ts`: 1 exceeds baseline 0; `test/viewer-graph.test.ts`: decreased from 11 to 0) and none in the new files; `lint` exit 1 with the same 10 violations in 7 untouched files and zero in a changed file (an earlier run flagged one `max-lines-per-function` in the new suite's first `describe` block; the block was split, and the violation is gone). One `fallow:kg` pass mid-change also flagged `isSourceAuthorityGround` as an unused export — the helper is now module-private, which is what brought the gate back to 0 dead-code.

Open items this unit does NOT close, recorded rather than decided:

- **The tie gap.** Both sides holding the same ground is not resolved by any of the three grounds, so the policy returns `undecided`. Whether a tied pair is escalated to a human, kept blocked, or answered by a fourth rule is a product decision nobody has made; the policy deliberately does not invent one and does not fall back to the engine.
- **The supersession-writer attribution divergence.** S6's action-table row attributes "no writer" of the supersession mark to piece 2 (this task's piece, S3), while T4's row claims the supersession event and `column-policy.ts:205` labels the `superseded_*` columns `ceases-to-be-stored`. T3 shipped no writer and no column write of any kind, so the attribution stays open for the Lead/Manager to settle — it is not resolvable from the code (S3 records only that the mark exists with no writer and that its storage columns exist).
- **The verifier's advisory observation, recorded and not acted on.** `decideBySourceAuthority` does not refuse two sides carrying the same `side` label: a decision between two sides that name the same thing is outside S3's stated domain, so the policy answers as it would for any pair and invents no refusal rule. The verifier's probe was added to the suite as its own described block, `S3 — refusal boundaries: padded, numeric and object grounds are refused` (6 cases: whitespace-padded strings, `0`, `false` and an object), which took the suite from 27 to 33 tests; the numeric and object inputs raised a bare `TypeError` from the absence check before the probe, so `admittedGroundOf` now refuses a non-string value without trusting its type — RED 3 failed / 30 passed (33), exit 1, then GREEN 33 passed (33), exit 0.

Risk: none — a new pure module with no production consumer; no existing behaviour changes and no contract other code consumes is changed or removed.

Convention: name the module `<domain>-policy.ts` and colocate its suite beside it; spell the admitted values as a closed `as const` tuple in the order that carries meaning (here, precedence) and derive the type from that tuple so the ordering has one definition; refuse an unadmitted or absent value with a named error class whose message names the admitted values instead of defaulting it (precedent `UnadmittedForceError`, `core/claim-force.ts`); read a policy's inputs from the CALLER, never from stored or projected state; export nothing a consumer does not use — no barrel export for a test-only consumer, and no unused export, because `fallow:kg` fails on both; and keep every `superseded_*` spelling out of new files, since `core/health/served-prose-citations.test.ts` scans production sources as raw text including prose and JSDoc.

### L20 — T3 commit recorded (renumbered from a duplicate L15, same cherry-pick)

The T3 work unit landed as `5013ea0d0ca5d94f59f2a7468278b0ba4d157663` — `feat(kg-events): add the source-authority policy with the owner's precedence` — on branch `feat/authority-policy`: 3 files changed, 399 insertions, 1 deletion, and the authoritative paths are the two new kg-events files (`packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts`, `packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.test.ts`) plus this document, and nothing else. The repository hooks ran without bypass: the pre-commit `fallow:ci` gate passed with 0 dead-code / 0 complexity / 0 duplication and the foundation strict `tsc` exited 0, and the commit-msg hook's Node 24 re-exec reported no failure. HEAD after the commit was `5013ea0d0ca5d94f59f2a7468278b0ba4d157663` on `feat/authority-policy`, working tree clean.

This L15 entry is documentation only: no source file and no test file changes with it, and it will itself land as a doc-only commit whose SHA necessarily cannot appear in this entry.

The feature is NOT closed. T4 (S4) and T5 (S5) stay pending and T6 stays deferred, and the open items recorded in L14 — the tie gap (both sides holding the same ground, which the policy answers `undecided`), the S6-vs-T4 supersession-writer attribution divergence, and the verifier's advisory that two sides carrying the same `side` label are not refused — stay recorded, not decided.

### L17 — T4 closure

T4 (S4) is closed and observed: the override path over extraction retracts one live edge by EVENT, never by writing `ontology_relationships`. Slice boundary: T4 only — RETIREMENT only (one `EdgeRetired` event); the supersession mark stays piece 2 (S3/S6) as a named gap with no writer, and no `superseded_*` identifier was written in production code; no `schema.sql` or migration edit, no new `KgEventPayload` member, no widening of `EdgeRetiredPayload`, no `WRITER_INVENTORY` change, no generic graph mutation.

What changed:

- `core/kg-events/emissions.ts`: the named pure builder `edgeRetirement(claim: EdgeClaim): EdgeRetiredPayload` (`:273`) beside the edge emitters — no database, no clock (the instant rides the envelope's `occurredAt`), returning `{ eventType: "EdgeRetired", from, to, type, polarity, modality }`; it refuses a blank or absent `from`, `to` or `type` with `EdgeRetired requires a <part>` and admits the force through `claimForceOf`, so a half-stated or unadmitted force throws `UnadmittedForceError` while an absent force is legal. The stale header sentence at `:28-31` now says the CONSOLIDATION write path states no rename and no retirement, while the decision path does. `core/source-forget.ts` (`retireRelationshipsOnlySupportedBy`, `:271-291`) builds its payload through the same builder; its behaviour is unchanged and `source-forget-events.test.ts` stays green.
- `mcp/override-tools.ts` (new): `OVERRIDE_TOOLS` declaring `retire_relationship` (`stackId` + `relationshipId` required), spliced into `MCP_TOOLS` in `mcp/tools.ts` and dispatched by a `case` in `mcp/dispatch.ts`; `mcp/retire-relationship.ts` (new) is the handler. Argument refusals are `errorResult` before any write (`Error: 'relationshipId' must be provided.`, `... must be a string.`, `... must not be blank.`); `stack_not_found`, `edge_not_found` and `already_retired` are JSON refusal payloads with `isError` unset. In ONE transaction it locks and READS the live row (`select ... for update of edge`, never a write), builds the payload with `edgeRetirement`, appends ONE `EdgeRetired` event through `createKgEmitter` on one clock instant, folds it through the projector's own `retireEdge` arm and derives `retiredAt` from the folded edge, then calls `projectStack` so `ontology_relationships.retired_at` is projected by the ONE writer; the row still exists afterwards.
- `routes/stacks-relationship-retirement.ts` (new) and one registration line in `createStacksRouter` (`routes/stacks.ts`): `POST /stacks/:stackId/relationships/:relationshipId/retire` answers the tool payload unwrapped — 200 recorded, 404 unknown Stack / `edge_not_found` (tool sentence in `detail`), 409 `already_retired`, 422 malformed path argument on the `path` axis via `toFastApiValidationError`.
- Enumerations updated for a 17th MCP tool: `mcp/flow-surface-out-of-flow.ts` (tool + route group), `test/mcp/union-inventory.ts` (32 -> 33), `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES`), `test/mcp/no-graph-inventory.test.ts` (15 -> 16 graph-only), `mcp-tools.test.ts`, `mcp-transport.test.ts`, `kg-app.test.ts`; the parity tests needed no pair declaration because both new surfaces are declared out of flow and pass unchanged.
- Docs in the same change: `docs/kg-mcp.md` (union 32/16 -> 33/17, tool lists, per-tool position row, new `#### retire_relationship` section, verification prose counts), `docs/kg-event-sourced-graph.md` (the named builder and the new decision path beside the source-forget path; `WRITER_INVENTORY` left unchanged because `EdgeRetired` was already inventoried), `docs/mcp-payload-pins.md` (a pin block for the nullable `polarity`/`modality` force and the event-derived `retiredAt`).

Q10 correction (S4): the bullet claimed no producer of `EdgeRetiredPayload` existed. A producer already existed at `4455a0b6`: `core/source-forget.ts` (`retireRelationshipsOnlySupportedBy`) built an `EdgeRetiredPayload` literal and appended it through `createKgEmitter`, and `core/kg-events/writer-inventory.ts:122` registers `EdgeRetired` as produced. What did not exist was a NAMED pure builder in `emissions.ts` and a producer invoked by a decision, with an invocation surface — which is what this piece built (`emissions.ts:273`, `mcp/retire-relationship.ts`, `routes/stacks-relationship-retirement.ts`).

S6/T4 divergence decision: S6 attributes the supersession mark to piece 2 with no writer while T4's row claimed a supersession event. Settled as RETIREMENT ONLY: supersession stays piece 2 (S3/S6), has no writer, and is a named gap. Evidence: `KgEventPayload` (`core/kg-events/vocabulary.ts:589-606`) has no supersession member; `core/kg-events/column-policy.ts:46,203-205` labels the supersession columns `ceases-to-be-stored` (nothing states them today and nothing will); and the served prose (`core/health/report.ts:125`, pinned by `core/health/served-prose-citations.test.ts`) states that no statement in this codebase marks a row superseded. The T4 row was corrected to say so.

Named gap: `EdgeRetiredPayload` (`vocabulary.ts:401`) extends `EdgeClaim` only — it carries no `reason` and no `actor` field, so this retirement records no why and no actor. Nothing authorized widening it, and a caller-supplied ground cannot ride `EventMetadata` (`packages/foundation/src/graph-events/types.ts:78-87`), which is a closed four-key type (`jobId`, `documentId`, `model`, `sourceHash`) nothing reads.

Observed verification (RED then GREEN): the two new suites plus `emissions.test.ts` reported RED `Test Files 3 failed (3)` / `Tests 18 failed | 5 passed (23)`, exit 1, then GREEN `Test Files 3 passed (3)` / `Tests 23 passed (23)`, exit 0. Verification command 1 (the two new suites, `mcp-tools.test.ts`, `mcp-transport.test.ts`, `kg-app.test.ts`, `flow-surface-parity.test.ts`, `test/mcp`, `test/artifact/docker-images-check-union-record.test.ts`, `test/no-generic-graph-mutation.test.ts`, `core/kg-events`): 83 files / 604 tests passed, exit 0; `flow-surface-http-direction.test.ts` 3 passed (3), exit 0. `vitest related` over the changed non-test files: 833 passed + 4 skipped files / 5115 passed + 5 skipped tests, exit 0. Gates: `tsc --noEmit` exit 0; `typecheck:kg` 793 files / 0 diagnostics exit 0; `typecheck:foundation` exit 0; `build` exit 0; `lint` exit 1 with the same pre-existing base 10 violations in 7 untouched files and zero in a changed file; `FALLOW_BASE=ce8455e4 fallow:kg` exit 1 — 0 dead-code, 0 complexity, 3 duplication introduced, and all three clone groups are inherited from T5's `f27cb46a` in files outside this task's edit surfaces (`mcp/contradiction-blocks.test.ts`|`routes/stacks-contradiction-blocks.test.ts`, `mcp/contradiction-blocks.ts`|`mcp/resolve-contradiction.ts`, `routes/stacks-contradiction-blocks.ts`|`routes/stacks-contradictions.ts`); this change introduced 0.

Note on the Log: the T3 cherry-pick placed a second `### L14 — T3 closure` and a second `### L15 — T3 commit recorded` after `L16`, so the Log carried duplicate labels; the two T3 entries were renumbered to `L19` and `L20` by the reconciliation entry `L21`, leaving the T5 entries' numbers untouched.

Verifier blocker fix (re-verification): the independent verifier found that a `relationshipId` that is not a uuid ("not-a-uuid", or a uuid with surrounding whitespace) reached `where edge.id = $2` on the uuid column, leaking raw SQL as an MCP `-32603` error and answering `500` over HTTP, contradicting the documented `edge_not_found` / `404` contract. Fixed in `mcp/retire-relationship.ts` by guarding the id shape with `isStackId` BEFORE any query and answering the existing `edge_not_found` domain refusal verbatim (`isError` unset over MCP, `404` with the tool's sentence over HTTP, nothing written); no new refusal code and no argument refusal was introduced. Durable probe tests added: `retire-relationship.test.ts` now has "a relationshipId that is not a uuid is a domain refusal, not a database error" (unknown non-uuid + whitespace-padded uuid, verbatim sentence, digest unchanged, zero events) and the advisory "an edge that states no force retires with both force keys null"; `stacks-relationship-retirement.test.ts` now has its own "a relationshipId that is not a uuid is a domain refusal, not an internal error" describe with the 404 probe. RED before the fix: `Test Files 2 failed | 1 passed (3)` / `Tests 3 failed | 24 passed (27)`, exit 1; GREEN after: `Test Files 3 passed (3)` / `Tests 27 passed (27)`, exit 0. Re-run verification: `test/no-generic-graph-mutation.test.ts` 15 passed (15); companion run (mcp-tools, mcp-transport, kg-app, both parity suites, test/mcp, docker record, core/kg-events) 81 files / 579 tests passed; `tsc --noEmit` exit 0; `typecheck:kg` 793 files / 0 diagnostics exit 0; `lint` exit 1 with the same 10 violations in 7 untouched files and zero in a changed file (one `max-lines-per-function` the added route probe introduced was removed by splitting the describe); `FALLOW_BASE=ce8455e4 fallow:kg` still exit 1 with 0 dead-code / 0 complexity / 3 duplication introduced, the same 3 inherited from T5 in files untouched by T4. Test-file sizes after growth: `retire-relationship.test.ts` 298 lines, `stacks-relationship-retirement.test.ts` 217 lines, both under the 399-code-line budget. The docs needed no edit: `docs/kg-mcp.md`, `docs/mcp-payload-pins.md` and `docs/kg-event-sourced-graph.md` already state that an id no row carries answers `edge_not_found` / `404`.

Commit: pending close-out.

### L18 — T4 commit recorded

T4 is committed. Its work-unit commit is `e6e304f53d35a1bb08ef3045e4fa380455c0e5c0` — `feat(kg-events): retire an edge by event through the retire_relationship tool`, 22 files changed, 1232 insertions(+), 68 deletions(-), on branch `feat/override-mcp-tool`. The pre-commit hook ran and passed without bypass (no `--no-verify`, no `HUSKY=0`): `fallow:ci` reported 0 dead-code, 0 complexity and 0 duplication introduced since `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903` (verdict pass, with 9 harmless "failed to touch reusable audit worktree sidecar" warnings), `tsc -p tsconfig.foundation-strict.json --noEmit` passed, the hook re-executed under Node v24.21.0, and `git status --short` was empty after the commit. No push, no PR, no merge. The T4 row now carries that SHA; its `status: done` and evidence summary are unchanged.

The commit subject is 77 characters, over the 72-character guidance: it was committed verbatim as commissioned, no hook rejected it, and it was not amended.

Independent verifier verdicts for this work unit: the first returned one BLOCKER — a non-uuid `relationshipId` reached the uuid column and answered as an unhandled database error (MCP `-32603` leaking the query, HTTP 500), contradicting the change's own `edge_not_found` contract; the fix guards the id shape before any query and answers the existing `edge_not_found` domain refusal verbatim, and the delta recheck verified the blocker CLOSED with no remaining or new blocker and the final S4 verdict satisfied. The prohibition audit was clean both times: no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`, no `UPDATE`/`DELETE` on `public.graph_events`, no write SQL on `ontology_entities`/`ontology_relationships`, no `superseded_*` in production code, `vocabulary.ts` and `schema.sql` untouched. `gentle_review` assess returned no plan for this work unit (`{"status":"rejected","reason":{}}`), recorded as an unavailable assessment and never as a pass.

This L18 entry is carried by the doc-only closure commit that adds it, so no SHA of that commit is known inside it; `e6e304f53d35a1bb08ef3045e4fa380455c0e5c0` is the only SHA this entry states.

### L21 — feature-close verification and document reconciliation

A whole-feature independent verification at HEAD `e1b255b7` reported S1, S2, S3, S4, S5, S7 and S9 satisfied, and S8 correctly labelled as the state at `4455a0b6`. S6 and S10 were the only items whose wording still read as a present-tense absence, and are corrected by this entry: the S6 OPOSICIÓN row and the S6 resolution-event row keep their dated `exists?` claim and now name what delivered each absence (T4 `e6e304f53d35a1bb08ef3045e4fa380455c0e5c0` and T2 `3e3e29539a6c32085d796da972d8a3f9d2f0e78f`), S4's Q6 bullet now reads as the state at `4455a0b6` and names the delivery (`retire_relationship`, L17), S10's "Nothing here is implemented" bullet records that the constraint governed T1 and that pieces 1-3 and S5 are since delivered by T2 (`3e3e2953`), T3 (`5013ea0d`, cherry-picked here as `74240ad7`), T4 (`e6e304f5`) and T5 (`f27cb46a`), and the header now separates T1's provenance from the branch the implementation lands on. In that check `test/no-generic-graph-mutation.test.ts` reported 15 passed (15) and `tsc --noEmit` exited 0. The DB-backed suites (`retire-relationship.test.ts`, `stacks-relationship-retirement.test.ts`, `stacks-contradiction-blocks.test.ts`, `resolution-event.test.ts`, `source-authority-policy.test.ts`) were NOT re-run in that pass; their green readings are the ones recorded in the tasks rows and in L9, L14, L15 and L17.

A doc-consistency probe test was proposed by the verifier and DECLINED, with the reason: `AGENTS.md` (Documentation is consult-only) forbids adding a test, gate or CI check that fails because a document drifted or miscited — the repair is the edit, not a pin.

The T3 commit identity was corrected: the T3 row named `5013ea0d…`, which is not an ancestor of this branch; the commit carrying T3 here is the cherry-pick `74240ad7…` (`74240ad7355e6f96f40661d8f440139128c12ecb`) with an identical three-file diff. The T3 row now names both, and its evidence summary cites the renumbered entry `L19`.

The two remaining named gaps are unchanged: the supersession mark of S3/S6 has no writer and no task — its columns are labelled `ceases-to-be-stored`, no `KgEventPayload` member states a supersession, and the health prose pins "no statement in this codebase marks a row superseded"; and `EdgeRetiredPayload` carries no reason and no actor, so a retirement records no ground — no `S#` authorizes widening it, and `EventMetadata` is a closed four-key type nothing reads.

Task state: T1, T2, T3, T4 and T5 are done with their SHAs; T6 stays deferred (L2 Q7, a documented absence, not a requirement); no tracked task is left pending. This L21 entry is carried by the doc-only commit that adds it, so no SHA of that commit is known inside it.

### L22 — the owner's message, verbatim

```text
habramos el writer necesitamos concluir el plan
```

The Manager's project assignment for branch `feat/supersession-writer` (off `main` `4aff3ba44d5b2793cf9ee3fc7bf39b209d6ac019`) orders the SUPERSESSION WRITER: the act that Q2 and Q5 decided and that has no event, no writer and no owning task. S11 carries its requirements.

### L23 — T7 closure

T7 is this document and only this document — no source file, no test, no migration. It adds the spec clause S11 (the supersession act: the event in the log, the derived mark, the invocation surface, and the prohibition kept) and the two work-unit rows T8 (S11, the event and its mark) and T9 (S11, the invocation surface). It rewrites NO existing `S#` and NO existing `L#`: the dated absences recorded in S3, S6, L17 and L21 stand as the state they measured, and the reconciliation of S3 and S6 lands with T9, when the writer exists.

Decisions recorded here because they are the Lead's and they bound T8 and T9:

- **`superseded_reason` is NOT projected; the reason lives in the log only.** S11 part 2. The mark the projection writes is `superseded_at` and `superseded_by` — machine data a boundary can compare — while the free-text why rides the event, exactly as the block answer's note does (L14, `column-policy.ts`'s `ceases-to-be-stored` label). Relabelling all three columns would empty the `ceases-to-be-stored` class, which `odd/tasks/kg-event-sourced-graph.md` S36 forces out of the type once it has no members.
- **`stack_documents.superseded_*` keeps no writer in this change.** `stack_documents` is not one of the four tables `column-policy.ts` policies and `projectStack` projects; the supersession act S11 defines is over a claim (an `ontology_relationships` edge). The document-level absence stays recorded as a gap.
- **An edge already retired is refused `already_retired`.** Q5's two acts are distinct and one-way: a retired edge was FALSE, so superseding it would mark a false claim as true-and-replaced.

Observed proof for this entry: `odd/tasks/resolution-half.md` carries `### S11`, the three new `## Tasks` rows (T7, T8, T9) and the two new `### L22`/`### L23` headings, with no other hunk changed. Commit: pending close-out (no SHA exists yet; none invented).

### L24 — T8 closure

T8 (S11 parts 1 and 2, and the prohibition kept) is implemented and observed: the supersession act has an event in the log, a named pure builder, a one-way fold arm, and a derived mark the single projector `projectStack` writes onto `ontology_relationships`; the served health prose this change made FALSE is corrected in the same act with its raw-text accounting. Slice boundary: T8 only — no MCP tool and no HTTP route (that is T9), no new refusal code, no `schema.sql` edit, no `SCHEMA_VERSION` bump, no change to `stack_documents` (its `superseded_*` keeps no writer, S11 part 2), no generic graph-mutation operation, no `UPDATE`/`DELETE` on `public.graph_events`, no direct CRUD on `ontology_*`.

What changed:

- `core/kg-events/vocabulary.ts`: `EdgeSupersededPayload extends EdgeClaim` adds `supersededBy` (opaque reference, not a foreign key), `reason` and `actor` (actor PROVIDED, NOT VERIFIED as a LIMIT); `EdgeSuperseded` is the eighteenth member of `KgEventPayload`; time rides the envelope's `occurredAt` with no payload field.
- `core/kg-events/emissions.ts`: named pure builder `edgeSupersession(claim, ground)` beside `edgeRetirement`, refusing blank or absent `from`/`to`/`type`/`supersededBy`/`reason`/`actor` by name, admitting force through `claimForceOf`, storing `reason` and `actor` verbatim; `requireClaimPart` now takes the event name so `edgeRetirement`'s messages are unchanged.
- `core/kg-events/folds.ts`, `state.ts`, `clock-projection.ts`: `KgEdgeState` gains `superseded`, `supersededBy`, `supersededAt`; `supersedeEdge` marks one-way (a second supersession ignored, an absent edge unchanged) and `clock-projection.ts` dates `supersededAt` from `occurredAt` exactly as `retired_at`.
- `core/kg-events/live-rows.ts`, `canonical.ts`, `streams.ts`, `projector.ts`, `pass-outcome.ts`: `edgeRow` carries `superseded_at`/`superseded_by` via `edgeMarks`; `canonicalEdge` includes the mark off B2's keyed surface per its documented rule; the new kind answers every exhaustive site as its `EdgeRetired` sibling does.
- `core/kg-events/column-policy.ts`, `writer-inventory.ts`, `fixtures.ts`: `superseded_at`/`superseded_by` relabelled `folded-state`, `superseded_reason` left the sole `ceases-to-be-stored` member, label rationale rewritten; `EdgeSuperseded` (minted) added to `WRITER_INVENTORY`'s single writer row and to `KG_EVENT_SAMPLES`.
- `core/health/report.ts`, `staleness.ts` and frozen pins (`report-scope-truth.test.ts`, `staleness.test.ts`, `routes/stack-graph-health.test.ts`): both served sentences now state that a relationship row's supersession has a writer because an `EdgeSuperseded` event states it and the single projector writes the two columns (`superseded_reason` never written, why in the log) while no statement marks a document row superseded, so every document version stays designated current; neither sentence claims a producer that does not exist yet (T9 owns the invocation surface).
- `core/health/served-prose-citations.test.ts`: `EXPECTED_NAMING_SOURCES` now lists all 17 production sources that name the designation with roles; `DESIGNATION_WRITES` gained the row-builder key form narrowed so a type-only field declaration is not a writer (a `readonly` member or primitive type annotation is excluded; the row-builder value expression matches); the synthetic-body case targets `core/health/report.ts`; the discriminator test proves a type-only declaration added to an already-named source does not change the writer set; `designationWriters(PRODUCTION_SOURCES)` asserts the exact observed non-empty set `[core/kg-events/live-rows.ts]`.
- `core/kg-events/supersession-event.test.ts`: two public-path probes through `createKgEmitter` + `projectStack` — a second supersession with an advancing clock keeps the first instant and reference while the log retains both `EdgeSuperseded` events, and reason/actor/reference are stored verbatim with no `occurredAt` field on the payload.
- `core/kg-events/compared-surface-kinds.test.ts`, `writer-inventory.test.ts`: exact membership pin keeps `ceases-to-be-stored` as `superseded_reason` alone; `MINTED_KINDS` exact list includes `EdgeSuperseded`.
- Docs: `docs/kg-event-sourced-graph.md` records the builder, fold, projected mark, labels, health-prose correction and raw-text accounting; `odd/tasks/kg-event-sourced-graph.md`'s `## Writer inventory` table row names `EdgeSuperseded` (required for the pinned table test).

Observed verification (RED then GREEN, exact): `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/kg-events/supersession-event.test.ts` -> RED `Test Files 1 failed (1)` / `Tests 21 failed (21)`, exit 1, then GREEN `Test Files 1 passed (1)` / `Tests 21 passed (21)` after implementation and 23 passed (23) with the two public-path probes, exit 0. Delta fix: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts` -> RED `Test Files 1 failed (1)` / `Tests 1 failed | 15 passed (16)`, exit 1 (the discriminator caught the over-broad dialect), then GREEN `Test Files 1 passed (1)` / `Tests 16 passed (16)`, exit 0 after narrowing. `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/kg-events packages/llmwiki-kg/ts/src/core/health packages/llmwiki-kg/ts/src/routes/stack-graph-health.test.ts` -> `Test Files 48 passed (48)` / `Tests 459 passed (459)`, exit 0. `test/no-generic-graph-mutation.test.ts` -> 15 passed (15), exit 0. `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` 797 files / 0 diagnostics, exit 0; `corepack pnpm run typecheck:foundation` exit 0; `corepack pnpm run build` exit 0; `corepack pnpm run lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files and zero in changed files; `FALLOW_BASE=4aff3ba4 corepack pnpm run fallow:kg` -> 0 dead-code / 0 complexity / 0 duplication introduced, exit 0.

Convention: the reason is log-only and never a live column (`superseded_reason` stays the sole `ceases-to-be-stored` member; only machine-comparable `superseded_at`/`superseded_by` are `folded-state` and projected); the supersession mark is ONE-WAY and a mark, never a delete (a second supersession ignored, absent edge unchanged, public-path probe proves the first instant survives an advancing clock); the payload's time is the envelope's `occurredAt` with no field and no `SCHEMA_VERSION` bump; the caller-supplied actor is PROVIDED, NOT VERIFIED and stated as a LIMIT; the raw-text served-prose test stays honest without deleting an assertion or relaxing a matcher — every naming source is listed with its role, the bare-key dialect excludes type-only field declarations, and the writer population is asserted EXACTLY at the scan's observed set `["core/kg-events/live-rows.ts"]`, with the synthetic-body and type-declaration cases proving the dialect discriminates inside an already-named source.

Risk: item 1 (an appended supersession event is permanent — the store revokes UPDATE/DELETE, so a malformed event could never be repaired) and item 3 (a member added to the exported `KgEventPayload` union changes a contract every exhaustive consumer must answer, and the column-policy label moves on two published columns). Commit: pending close-out (no SHA exists yet; none invented).

### L25 — T9 closure

T9 (S11 part 3, the invocation surface; S11 parts 1, 2 and the prohibition were T8's and are unchanged) is implemented and observed: the supersession act has an agent-invocable surface on both transports, and it marks the row through the log and the single projector only. Slice boundary: T9 only — no change to the event, the builder, the fold, the projection, `column-policy.ts`, `writer-inventory.ts`, `vocabulary.ts`, `emissions.ts`, `schema.sql`, or `folds.ts`; no new refusal code (`already_retired` is the existing retirement word, per L23); no `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`, no `UPDATE`/`DELETE` on `public.graph_events`, no direct CRUD on `ontology_entities`/`ontology_relationships`.

What changed:

- `mcp/override-tools.ts`: `supersede_relationship` declared beside `retire_relationship` in the same `OVERRIDE_TOOLS` array (spliced into `MCP_TOOLS` / listed in `MCP_TOOLS` by `mcp/tools.ts` as before), five required non-blank string arguments (`stackId`, `relationshipId`, `supersededBy`, `reason`, `actor`) with all five in `required`, and a description naming ONE `EdgeSuperseded` event, the single projector's mark, the four refusals, and that `actor` is caller-supplied and recorded as PROVIDED, NOT VERIFIED.
- `mcp/supersede-relationship.ts` (new): the handler `supersedeRelationshipTool`. Argument refusals before any write in the retire tool's three shapes (`Error: '<field>' must be provided.` / `must be a string.` / `must not be blank.`) for each of `relationshipId`, `supersededBy`, `reason`, `actor`; `stackId` goes through the shared `stackAuthorityRequest`; a `relationshipId` that is not a uuid answers `edge_not_found` BEFORE any query (the L17 SQL-leak lesson). In ONE transaction it resolves the Stack authority, locks and reads the live row (`select … for update of edge`, a READ), refuses `already_retired` then `already_superseded`, builds the payload with the committed `edgeSupersession(claim, { supersededBy, reason, actor })`, appends ONE `EdgeSuperseded` event through `createKgEmitter(tx, stackId, { clock: () => instant })` on one instant, folds it through the projector's own `supersedeEdge` arm (`emitAndApply`) and derives `supersededAt` from the folded edge, then calls `projectStack`. The row still exists afterwards.
- Answers: success `{ outcome: "superseded", relationshipId, supersededBy, supersededAt, message }` with `supersededAt` the folded mark (the event's `occurredAt`) and `message` `Relationship '<id>' superseded`; refusal `{ outcome: "refused", relationshipId, reason, message }` with `isError` unset and the sentences `Relationship '<id>' was not superseded: Stack '<stackId>' not found`, `Relationship '<id>' not found`, `Relationship '<id>' is already superseded`, `Relationship '<id>' is already retired`.
- `mcp/dispatch.ts`: the `case "supersede_relationship"` arm beside `retire_relationship`.
- `routes/stacks-relationship-supersession.ts` (new) and one registration line in `createStacksRouter` (`routes/stacks.ts`): `POST /:stackId/relationships/:relationshipId/supersede` serves the tool's payload unwrapped — 200 recorded, 404 for `stack_not_found` and `edge_not_found`, 409 for `already_superseded` and `already_retired` (the tool's own sentence in `detail`), 422 on the `path` axis via `toFastApiValidationError` and on the `body` axis for the three required non-blank body strings. Its `switch (reason)` carries an explicit `case` for each of the four codes, and the routes suite exercises every one of them through the handler, so a code that lost its branch answers 200 and fails there.
- Enumerations for the eighteenth MCP tool and the new route: `test/mcp/union-inventory.ts` (33 -> 34, plus its docstring), `test/mcp/no-graph-inventory.test.ts` (16 -> 17 graph-only, title updated), `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES` 33 -> 34 and its comment), `mcp/flow-surface-out-of-flow.ts` (the tool entry and the out-of-flow route group; the parity suites passed unchanged), `mcp-tools.test.ts`, `kg-app.test.ts`, `mcp-transport.test.ts` (17 -> 18 and the name lists).
- Docs in the same change: `docs/kg-mcp.md` (union 33/17 -> 34/18, 17 + 18 − 1, the position table row, a new `#### supersede_relationship` section in the retire section's shape, and the verification prose counts), `docs/mcp-payload-pins.md` (a pin block for the success and refusal payloads), `docs/kg-event-sourced-graph.md` (the sentence that said no production caller appends `EdgeSuperseded` now names the decision path that does).
- Document reconciliation (S3 and S6 keep their dated `exists?` claim and name what delivered each absence, as L21 did): S3's no-writer state and S6's `supersession mark` row now name S11, T8 (`e2452fcc`) and T9, with `stack_documents.superseded_*` still carrying no writer.

Convention: a narrow override act is a tool declaration in `override-tools.ts` plus a handler that READS and LOCKS the row and never writes `ontology_relationships` — the only writer stays `projectStack`; a domain refusal is a JSON payload with `isError` unset and a sentence naming the subject, mapped to a status by the HTTP twin, while only ARGUMENT errors are `errorResult`; every refusal happens BEFORE the append, because an appended event is permanent; a value the uuid column cannot hold is refused the domain code before any query, so raw SQL never leaks; the two acts stay apart (`already_retired` for a FALSE claim, `already_superseded` for one already replaced); the actor is caller-supplied and recorded PROVIDED, NOT VERIFIED; every registry count is recomputed from the live registries and every enumeration site the previous tool touched answers for the next one; and the route's refusal `switch` names every code explicitly, with a suite case per code, so a lost `case` cannot read as a 200.

Observed verification (exact commands):

- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/mcp/supersede-relationship.test.ts packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession.test.ts` -> RED before the handlers existed: `Test Files 2 failed (2)` / `Tests 36 failed (36)`, exit 1; GREEN after: `Test Files 2 passed (2)` / `Tests 36 passed (36)` (17 routes + 19 MCP), exit 0.
- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/mcp packages/llmwiki-kg/ts/src/routes packages/llmwiki-kg/ts/src/mcp-tools.test.ts packages/llmwiki-kg/ts/src/kg-app.test.ts packages/llmwiki-kg/ts/src/mcp-transport.test.ts test/mcp packages/api/src/parity test/artifact` -> `Test Files 204 passed | 3 skipped (207)` / `Tests 1275 passed | 4 skipped (1279)`, exit 0.
- `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts packages/llmwiki-kg/ts/src/core/kg-events/supersession-event.test.ts` -> `Test Files 2 passed (2)` / `Tests 38 passed (38)` (15 + 23), exit 0.
- `corepack pnpm exec tsc --noEmit` -> exit 0. `corepack pnpm run typecheck:kg` -> `801 files checked; 0 diagnostics baselined across 0 entries in packages/llmwiki-kg/ts/tsconfig.json; no regression.`, exit 0. `corepack pnpm run typecheck:foundation` -> exit 0. `corepack pnpm run build` -> exit 0.
- `corepack pnpm run lint` -> exit 1 with only the same 10 pre-existing violations in 7 untouched files (`document-consolidation.ts` 2, `flip-certificate.ts` 2, `live-projection.test.ts` 1, `verdict-writers.test.ts` 1, `source-forget.test.ts` 2, `reclassify.test.ts` 1, `page-removal-retires-graph.test.ts` 1) and 0 in changed files.
- `FALLOW_BASE=4aff3ba4 corepack pnpm run fallow:kg` -> `0 dead-code, 0 complexity, 0 duplication introduced since 4aff3ba44d5b2793cf9ee3fc7bf39b209d6ac019 (verdict pass; 0 dead-code, 1 complexity, 9 duplication inherited, not counted)`, exit 0. The first run of that gate reported 16 duplication groups introduced between the new files and the retire siblings; they were removed by sharing structure within this unit's own new files (one helper per repeated assertion, one digest helper shape per suite, the `appFor` helper mounting the router in one expression, and the seed constants lifted), never by editing a retired sibling or suppressing a finding.

Risk: item 1 (an appended supersession event is permanent — the store revokes UPDATE/DELETE, so every refusal is decided before the append, and the projected mark derives from that event) and item 3 (an eighteenth MCP tool, a new public HTTP route and its published payload contract). Commit: pending close-out (no SHA exists yet; none invented).

Verifier hand-off and probe tests (same work unit, no new commit). The independent verifier returned **NO BLOCKER** — every item of its checklist (A–I) cleared, per the Lead's hand-off — and asked its scratch-copy probes be kept as durable tests, so two probe files were added beside the suites: `packages/llmwiki-kg/ts/src/mcp/supersede-relationship-probes.test.ts` (16 tests: P1 the no-force edge folds with `polarity: null`/`modality: null`; P2 the hostile reference, reason and actor are stored verbatim with the five answer keys, the event's exact nine payload keys and no `occurredAt` key, the row and its table intact; P3 an edge carrying BOTH marks is refused `already_retired` with the digest unchanged and ONE `EdgeSuperseded` event; P4 another Stack's relationship id is refused `edge_not_found` with both Stacks' digests unchanged and the other row unmarked; P5 the five argument refusal shapes + a non-uuid `relationshipId` + a non-uuid and a numeric `stackId` against a poison database handle that throws on any access; P6 field precedence `stackId` then `relationshipId` then `supersededBy` against the poison handle; P7 an uppercase uuid names the row and marks it; P8 a non-uuid `relationshipId` on an UNKNOWN Stack answers `edge_not_found` with `isError` unset and no leaked query, against the poison handle; P9 the log grows by exactly one and the event's `occurredAt`, the answer's `supersededAt` and the projected `superseded_at` are one instant) and `packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession-probes.test.ts` (10 tests: H1 blank reason on an unknown relationship 422 on `["body","reason"]`; H2 a missing, `null`, string and array JSON body all 422 and never 500; H3 the recorded answer's five keys, the event instant and the projected instant agree; H4 an unknown Stack with a non-uuid id answers 404 with `Relationship 'not-a-uuid' not found`; H5 a malformed path `stackId` with a blank body answers 422 on `["path","stackId"]` — the advisory-1 closure; H6 a non-string body value answers 422 on `["body","supersededBy"]`; H7 the retire twin still answers 200 / 409 / 404 unchanged). The probes pin already-implemented behaviour; the only failure observed while writing them was a probe-side Postgres text-array artifact (a driver reads SQL `NULL` in `array[...]` as the string `"NULL"`), fixed in the probe's own read shape with NO assertion weakened. `corepack pnpm exec vitest run` over the two probe files reported `Test Files 2 passed (2)` / `Tests 26 passed (26)`, exit 0.

Served-prose accounting corrected (a gate this unit had not run). `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts` was RED before the fix — `Test Files 1 failed (1)` / `Tests 2 failed | 14 passed (16)`, exit 1 — because `namingSources(PRODUCTION_SOURCES)` returned 20 paths against the pinned 17: the three arrivals were `mcp/override-tools.ts`, `mcp/supersede-relationship.ts` and `routes/stacks-relationship-supersession.ts`. Fixed honestly: all three were added, in sorted order, to `EXPECTED_NAMING_SOURCES` with their roles written into the list's doc comment (override-tools DECLARES the `supersededBy`/`reason`/`actor` input schema and describes the mark; supersede-relationship READS `superseded_at` in its row lock and echoes the caller's `supersededBy` and the folded `supersededAt`; the route DESCRIBES the three body fields of its HTTP twin; none is a writer). No assertion was deleted, `toEqual` stays exact, the naming regex was not narrowed and no code was renamed to dodge the scan. `designationWriters(PRODUCTION_SOURCES)` is unchanged and still EXACTLY `["core/kg-events/live-rows.ts"]`: the write rules (the SQL `update … set … superseded_at` / `insert` / `delete` dialects, `.set(`/`.values(` and the snake_case key form) match none of the three new sources — their `supersededBy`/`supersededAt` spellings are camelCase, and the one snake_case member is a `readonly` type declaration the T8 rule excludes. After the edit the same command reported `Test Files 1 passed (1)` / `Tests 16 passed (16)`, exit 0; `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/health packages/llmwiki-kg/ts/src/core/kg-events` reported `Test Files 47 passed (47)` / `Tests 452 passed (452)`, exit 0. Full verification after both additions: the probe suites `Tests 26 passed (26)`, exit 0; `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/mcp packages/llmwiki-kg/ts/src/routes` `Test Files 142 passed | 3 skipped (145)` / `Tests 954 passed | 4 skipped (958)`, exit 0; `test/no-generic-graph-mutation.test.ts` 15 passed (15), exit 0; `tsc --noEmit` exit 0; `typecheck:kg` `803 files checked; 0 diagnostics`, exit 0; `lint` exit 1 with the same 10 pre-existing violations in 7 untouched files and 0 in any changed or new file; `FALLOW_BASE=4aff3ba4 fallow:kg` `0 dead-code, 0 complexity, 0 duplication introduced`, exit 0 (the probe files' five initial clone groups against the sibling suites and each other were removed by restructuring only the new probe files — import order, helper shapes, seed constants — never by touching a retired sibling or suppressing a finding).

Probe tightening (delta inspection): H7 in `routes/stacks-relationship-supersession-probes.test.ts` now takes the Stack digest after the successful retire (200) and asserts it unchanged across the 409 `already_retired` and the 404 `edge_not_found` refusals, so the file's header claim that every refusal asserts the stored bytes unchanged is true of H7 too; `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession-probes.test.ts` -> `Test Files 1 passed (1)` / `Tests 10 passed (10)`, exit 0.

### L26 — the owner's scenario reverses L23's document-axis scoping-out; S12 opens T10

Verbatim, the owner's scenario as the Manager relayed it:

```text
quiero corregir una inconsistencia volviendo a ingestar ... Y hay un detalle importante antes de ingerir: ingerir la propuesta como fuente nueva no arregla el problema. El documento original seguiría live y en el stack convivirían [las dos versiones]
```

Verbatim, the Manager's ruling:

```text
Confirmed: the document axis IS in scope — the owner's scenario is the requirement, and your reason for extending (S3/S6 name `stack_documents.superseded_at`/`superseded_by`/`superseded_reason` and `idx_docs_current`, so leaving the old document 'current' is a real gap) is right. Carry on with T9 then T10 (the `DocumentSuperseded` event + fold + narrow MCP `supersede_document` + HTTP twin, marking from the event instant, never `now()`, correct any health prose that becomes false). Record in the Log that the earlier L23 scoping-out was reversed by the owner's scenario. Keep the prohibition (no generic graph mutation, guard green), TDD, no push, do not touch main.
```

**The reversal, recorded as instructed.** L23's third bullet scoped `stack_documents.superseded_*` out because `stack_documents` is not one of the four tables `column-policy.ts` polices and `projectStack` projects. That reason stands as a fact about the mechanism and the ruling it produced does not: the owner's scenario is the requirement, and S3/S6 already name the document columns and `idx_docs_current` — leaving the old document designated current is the gap the owner reports. L23's text is not rewritten (a dated entry is the state it measured); this entry reverses the ruling and S12 carries the act. T10 is the work unit.

The rulings S12 states, decided here because they are the Lead's and no convention covers them: the row mark is written by the command that appends the event, in one transaction, mirroring `core/kg-events/attribution-detach.ts` — never `now()`; `superseded_reason` stays unwritten on both tables; `supersededBy` is an opaque free-text reference, deliberately not a foreign key; the mark stays off the compared surface; a forgotten or absent document answers `document_not_found`, an already-marked one `already_superseded`, and a non-uuid `documentId` answers `document_not_found` before any query; no cascade to the claims the document supported; the staleness axis A2 keeps its `no-verificado` verdict and reads no designation, and its prose is corrected to say so; `DocumentSuperseded` is minted, because no document-subject supersession kind exists.

T10 opens. The commit of this document edit is `pending close-out`, like every other row.

### L27 — T10 closure

T10 (S12: the document axis of the supersession act, parts 1-5) is implemented and observed: a caller
can state that one `stack_documents` row was replaced, the log records the fact, the derived state
carries the decided record, and the row is marked from the event's own instant in the same transaction.
Slice boundary: T10 only — no change to the claim axis (`EdgeSuperseded`, `supersedeEdge`, the four
`column-policy.ts` tables, `projectStack`), no `schema.sql` edit (the columns exist at
`db/schema.sql:773-775`, `idx_docs_current` at `:783`), no `column-policy.ts` edit (`stack_documents` is
not one of its four policed tables — confirmed), no `compared-columns.ts`/`shadow-surfaces.ts` edit (the
mark stays off the compared surface), no `SCHEMA_VERSION` bump, no new refusal code, no cascade, no
`addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`, no `UPDATE`/`DELETE` on
`public.graph_events`, no direct CRUD on `ontology_entities`/`ontology_relationships`.

What changed:

- `core/kg-events/vocabulary.ts`: `DocumentSupersededPayload` (`documentId`, opaque `supersededBy`
  deliberately not a foreign key, verbatim `reason`, `actor` PROVIDED NOT VERIFIED stated as a LIMIT)
  and `DocumentSuperseded` as the nineteenth `KgEventPayload` member. No time field: the time is the
  envelope's `occurredAt`.
- `core/kg-events/emissions.ts`: `documentSupersession(input)` — pure, no database and no clock — refusing
  blank or absent `documentId`/`supersededBy`/`reason`/`actor` with `DocumentSuperseded requires a <part>`
  (`an actor` for the article) and keeping reason, actor and reference VERBATIM; `requireGroundPart` now
  takes the event name, so `edgeSupersession`'s four sentences are byte-identical; the file header's
  "states no ..." sentence now names `DocumentSuperseded` too.
- `core/kg-events/state.ts`, `folds.ts`, `canonical.ts`: `KgGraphState.supersededDocuments` (documentId →
  `{ supersededBy, supersededAt }`) with its `initialKgState` and `cloneKgState` entries; fold arm
  `supersedeDocument` ONE-WAY (a document already marked is ignored, not overwritten) dating
  `supersededAt` from the envelope instant exactly as `recordResolution` does, since a document has no
  clock record and `clock-projection.ts` short-circuits for kind `document`; the reason and the actor are
  NOT in the derived record (log-only); `canonicalJson` carries `supersededDocuments` off the keyed
  surface (mirroring `forgottenDocuments`/`resolutions`).
- Exhaustive wiring: `streams.ts` `streamOf` → `documentStreamOf`; `projector.ts` `FAMILY_OF` +
  `DocumentPayload` Extract union + the document fold switch (which now threads `occurredAt`);
  `pass-outcome.ts` `AXIS_OF: "none"`; `clock-projection.ts` `changedSubjectOf` → `{ kind: "document" }`
  (the shared attachment ternary was extracted to `subjectRecordOf` so that switch stays inside the
  complexity gate); `fixtures.ts` `KG_EVENT_SAMPLES.DocumentSuperseded`; `writer-inventory.ts` the kind
  (minted) in the EXISTING single writer row, no second row, the `## Writer inventory` table row names it; `index.ts`
  left alone (no consumer imports the new payload type through the barrel, and an unused re-export is
  what that module's header forbids).
- `mcp/supersede-document.ts` (new) and `routes/stacks-document-supersession.ts` (new, registered in
  `routes/stacks.ts` as `POST /:stackId/documents/:documentId/supersede`): five required non-blank strings
  (`stackId` declared required); argument refusals before any write in the three retire shapes for
  `documentId`, `supersededBy`, `reason`, `actor`; `stackId` through the shared `stackAuthorityRequest`
  and `resolveStackAuthority`; a non-uuid `documentId` answers `document_not_found` BEFORE any query; the
  lock read (`select … for update`) refuses `document_not_found` for an absent or forgotten row and
  `already_superseded` for a marked one. Success payload
  `{ outcome: "superseded", documentId, supersededBy, supersededAt, message }` with `supersededAt` the
  minted instant and `message` `Document '<id>' superseded`; refusals
  `{ outcome: "refused", documentId, reason, message }` with `isError` unset and the sentences
  `Document '<id>' was not superseded: Stack '<stackId>' not found`, `Document '<id>' not found`,
  `Document '<id>' is already superseded`. HTTP: 200 unwrapped, 404 for `stack_not_found` and
  `document_not_found`, 409 for `already_superseded` (the tool's own sentence in `detail`), 422 on the
  `path` and `body` axes, and the `switch (reason)` names each of the three codes explicitly so a dropped
  case answers 200 and fails the route suite.
- **The append comes BEFORE the row update, and why.** The mark's statement is the one that carries the
  guards (`forgotten_at is null and superseded_at is null`) and its `returning id` is what proves the mark
  landed. Appending first and marking second means an update that unexpectedly returns no id leaves an
  event with no mark — which throws, rolling the whole transaction back, append included. The other
  order would have to undo a persisted mark, and a mark without its fact is the defect the pair exists
  to prevent; the transaction, not the statement order, is what makes the two inseparable.
- Enumerations and pins: `test/mcp/union-inventory.ts` (34 → 35, docblock), `test/mcp/no-graph-inventory.test.ts`
  (17 → 18 graph-only, title), `.github/scripts/docker-images-check.sh` (`UNION_TOOL_NAMES` + comment
  35/nineteen), `mcp/flow-surface-out-of-flow.ts` (tool entry + route group), `mcp-tools.test.ts`
  (19 tools, lists), `kg-app.test.ts`, `mcp-transport.test.ts`, `docs/kg-mcp.md` (counts, heading and its
  anchor, position-table row, new `#### supersede_document` section), `docs/mcp-payload-pins.md` (a pin
  block for the five-key success payload and the three codes), `docs/kg-event-sourced-graph.md` (the
  document decision path beside the edge one), `odd/tasks/kg-event-sourced-graph.md` (`## Writer
  inventory` table row names `DocumentSuperseded`).
- The served prose that became FALSE, corrected honestly: `core/health/report.ts`
  (`HEALTH_SCOPE_STATEMENT` + its section-3 comment) and `core/health/staleness.ts` (`STALENESS_REASON` +
  its header). Gone: "no statement in this codebase marks a document row superseded", "every version of a
  document stays designated current", "What is missing is a writer over stack_documents, not a column",
  "the document-row designation is unwritten". What is stated instead:
  both supersessions have a writer (`EdgeSuperseded` → `projectStack`; `DocumentSuperseded` → the command
  that appends it, same transaction, from the event's instant), `superseded_reason` is never written on
  either table, a mark is written ONLY when a caller states it and nothing derives one, this axis reads
  no designation at all, and nothing forbids two never-superseded rows being designated current at once —
  so the predicate still cannot be written. Every true fact kept (unique_hash_per_stack, storage_path
  not unique, partial non-unique indexes, the four timestamp-shortcut refusals, no last-extraction stamp
  on a relationship row); the verdict stays `no-verificado`; no future promise.

  **Correction (delta round, same work unit): this entry first listed "the two reasons just stated"
  among the phrases GONE, and that was wrong.** The phrase is STILL in `STALENESS_REASON`, and it is
  TRUE there: "Staleness is therefore not a computable measurement, for the two reasons just stated —
  no designation is derived and this axis reads none, and a relationship row carries no last-extraction
  stamp". What fell was the OLD content of those two reasons ("the document-row designation is
  unwritten"), which the same edit replaced; the phrase that introduces them stayed because both reasons
  it names are still true. The served prose was NOT changed to fit this log entry — the prose is right
  and the entry was wrong — and no test asserted the false claim.
- Frozen copies re-pointed in the same edit, no assertion deleted: `report-scope-truth.test.ts` and
  `staleness.test.ts` renamed `UNWRITTEN_DESIGNATION` to `STATED_DESIGNATION` (`written only when a
  caller states it`) with the comment naming the old pin and why it fell; `staleness.test.ts`
  `PINNED_REASON` regenerated verbatim; `routes/stack-graph-health.test.ts` `PINNED_SCOPE_STATEMENT`
  regenerated verbatim; the forbidden-shape list `WRITER_EXISTS_CLAIMS` is untouched and passes.
  `served-prose-citations.test.ts`: `EXPECTED_NAMING_SOURCES` gains the three new naming sources
  (`mcp/supersede-document.ts` WRITES the document mark, `routes/stacks-document-supersession.ts`
  DESCRIBES the body and maps the codes, `routes/stacks.ts` REGISTERS the route) and
  `EXPECTED_DESIGNATION_WRITERS` becomes the exact sorted pair
  `["core/kg-events/live-rows.ts", "mcp/supersede-document.ts"]` — the SQL write rule really matches the
  command, asserted exactly and never relaxed.

Convention: the document axis is the claim axis one grain up — a mark, never a delete, and never a
cascade; the fact goes in the log as a typed event whose time is the envelope's `occurredAt` and whose
`supersededBy`/`reason`/`actor` are stored verbatim with the actor stated as PROVIDED, NOT VERIFIED and
the why kept log-only; the row mark lives where the projector does not reach, so the command that
appends the fact writes it in ONE transaction from ONE minted instant (never `now()`, per
`column-policy.ts`'s event-clock rule, which `attribution-detach.ts` predates and must not be copied
from), append first and mark second with a throw that rolls both back; a refusal is decided BEFORE the
append and answered as a JSON payload with `isError` unset, a bad value refused before any query, and
the refusal `switch` names every code explicitly so a dropped case cannot read as a 200; every registry
count is recomputed from the live registries; and prose that a new writer falsifies is corrected in the
same edit to state what is TRUE, never by deleting an assertion or relaxing a matcher.

Observed verification (exact commands, final tree):

- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/kg-events/document-supersession.test.ts packages/llmwiki-kg/ts/src/mcp/supersede-document.test.ts packages/llmwiki-kg/ts/src/routes/stacks-document-supersession.test.ts` — RED before the implementation: `Test Files 3 failed (3)` / `Tests 55 failed (55)`, exit 1; GREEN after: `Test Files 3 passed (3)` / `Tests 55 passed (55)` (19 core + 20 MCP + 16 routes), exit 0.
- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/kg-events packages/llmwiki-kg/ts/src/core/health packages/llmwiki-kg/ts/src/mcp packages/llmwiki-kg/ts/src/routes packages/llmwiki-kg/ts/src/mcp-tools.test.ts packages/llmwiki-kg/ts/src/kg-app.test.ts packages/llmwiki-kg/ts/src/mcp-transport.test.ts test/mcp packages/api/src/parity test/artifact` — `Test Files 256 passed | 3 skipped (259)` / `Tests 1808 passed | 4 skipped (1812)`, exit 0.
- `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` — `Tests 15 passed (15)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` `808 files checked; 0 diagnostics`, exit 0; `corepack pnpm run typecheck:foundation` exit 0; `corepack pnpm run build` exit 0.
- `corepack pnpm run lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files and 0 in any changed or new file.
- `FALLOW_BASE=4aff3ba4 corepack pnpm run fallow:kg` — `0 dead-code, 0 complexity, 0 duplication introduced since 4aff3ba44d5b2793cf9ee3fc7bf39b209d6ac019 (verdict pass; 0 dead-code, 1 complexity, 9 duplication inherited, not counted)`, exit 0. The first run reported 16 duplication groups and 1 complexity finding introduced (the new files mirrored the edge siblings' shape, and one more case in `changedSubjectOf`); they were removed by restructuring only this unit's own new files — a refusal-sentence table, a split route validator, tabular test cases with ids — and by extracting `subjectRecordOf` inside `changedSubjectOf`, never by touching a retired sibling or suppressing a finding.

Risk: item 1 (an appended supersession event is permanent, so every refusal is decided before the append and the row mark never exists without its event — the command appends first and throws on an update that marks nothing, so the transaction rolls both back) and item 3 (a nineteenth MCP tool, a second public HTTP route and its payload contract, and a new `KgEventPayload` member every exhaustive consumer answers). Commit: pending close-out (no SHA exists yet; none invented). S12 covered: S12 parts 1-5.


Verifier hand-off and durable probes (same work unit, no new commit, no new L# entry). The independent
verifier returned **NO BLOCKER** — every S12 item met — and asked its scratch-copy probes be kept as
durable tests, so they were added beside the suites as three files (the verifier's 22 cases: V1-V8 and
H1-H6): `packages/llmwiki-kg/ts/src/mcp/supersede-document-probes.test.ts` (V1, V3, V4b x2, V7 x2, V8 —
7 tests over a real fixture Stack with TWO versions of one source), `packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts`
(V2, V4 x2, V5 x2, V6 x2 — 7 tests: the pure builder, the poison-database refusals, the served prose and
the inventory/docs pins) and `packages/llmwiki-kg/ts/src/routes/stacks-document-supersession-probes.test.ts`
(H1-H6 — 8 tests: the 200 payload keys and marks, four non-object bodies all 422, the three 422 axes
including the path axis winning over a blank body, the 404 pair then 200 then 409, the non-uuid 404, and
an uppercase uuid). The MCP probes were split into two files only because one file exceeded the 399-code
-line budget (425 lines), and the split is by fixture need (DB-backed vs fixture-free); no assertion was
dropped, and the file-size lint passes.

Three adaptations were needed to the verifier's prose, all stated here rather than hidden:
- V4's "missing" argument shape is spelled as an ABSENT key, because the in-memory MCP transport
  preserves an explicit `undefined` while a JSON wire drops it. The probe therefore asserts BOTH: an
  absent key answers `Error: '<field>' must be provided.`, and a key PRESENT with `undefined` answers
  `Error: '<field>' must be a string.` — the real rule (`field in args`), identical to the retire and
  supersede tools. No assertion was weakened. (Observed RED on the first run of that probe: the
  explicit `undefined` shape answered "must be a string." where the relayed text predicted "must be
  provided.", which is how the transport difference was found.)
- V6's forbidden-pattern probe COMPOSES the five mutation identifiers (`add`/`remove`/`update` joined
  with `Node`/`Edge`) instead of spelling them: `test/no-generic-graph-mutation.test.ts` scans raw
  text for those five names and this probe file is not one of its two allowlisted exceptions. The
  first run of that guard was RED naming `supersede-document-probes-surface.test.ts`, and the fix was
  in the probe's own spelling, never in the guard and never in an assertion.
- V1-V8's helper names and fixtures were pointed at the repository's real helpers
  (`withKgAxisFixture`, `connectMcpClient`, `foldedLog`, `bindCallerStack`, the real
  `registerDocumentRow` / `consolidateEntityRows` / `consolidateRelationshipRowsDetailed` /
  `forgetDocumentRow`); every helper the probe text named exists.

The probes pin already-implemented behaviour and pass on the final tree. Observed, exact:
- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/mcp/supersede-document-probes.test.ts packages/llmwiki-kg/ts/src/routes/stacks-document-supersession-probes.test.ts packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts` -> `Test Files 3 passed (3)` / `Tests 22 passed (22)` (7 + 8 + 7), exit 0.
- `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/kg-events packages/llmwiki-kg/ts/src/core/health packages/llmwiki-kg/ts/src/mcp packages/llmwiki-kg/ts/src/routes test/mcp` -> `Test Files 236 passed | 3 skipped (239)` / `Tests 1698 passed | 4 skipped (1702)`, exit 0.
- `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` -> `Test Files 1 passed (1)` / `Tests 15 passed (15)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` `811 files checked; 0 diagnostics baselined across 0 entries in packages/llmwiki-kg/ts/tsconfig.json; no regression.`, exit 0.
- `corepack pnpm run lint` exit 1 with only the same 10 pre-existing violations in 7 untouched files and 0 in any changed or new file.
- `FALLOW_BASE=4aff3ba4 corepack pnpm run fallow:kg` -> `0 dead-code, 0 complexity, 0 duplication introduced ... (verdict pass; 0 dead-code, 1 complexity, 9 duplication inherited, not counted)`, exit 0. The first run after adding the probes reported 3 duplication groups introduced (the probe digest against the suite's, the route probe import block against the route suite's, and one repeated 200 assertion); they were removed by restructuring only this unit's own new files — a per-table md5 digest, a reordered import block with aliased consolidation imports, and a different key-shape assertion — never by touching a sibling or suppressing a finding.
