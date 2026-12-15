# contradiction-surfaces

Make contradiction state, and the evidence each verdict was formed on, REACHABLE on the serving
surfaces of the knowledge graph, derived at read time from rows that already exist: no claim store,
no stored mark. A contradicted row is today either served with no mark at all or silently withheld,
and this document measures which — and where the evidence chain breaks.

**LIMIT (a limit, not a defect).** This feature makes "why is this row absent" ANSWERABLE. It does NOT
make absent rows visible. A row under a `kg_contradiction_blocks` row with `status <> 'justified'`
keeps hiding: un-hiding a human-resolved block would change what a serving surface returns, which is
a contract change nobody requested. What this feature adds instead is reportability — the count and
the reason reachable through the existing surfaces — so absence stops being silent without becoming
a disclosure.

**OPEN DEFECT (named, NOT fixed here, has its own number).** `contradiction_cases` has NO production
writer. `openCase` (`packages/llmwiki-kg/ts/src/core/registry/case-store.ts:110`) is exported at
`core-index.ts:304` and its only caller is `core/registry/case-harness.ts:190`, a test harness, while
`routes/ingest/compile-stages.ts:172` writes verdicts and never a case. Therefore
`resolve_contradiction` (`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts:154`) and the whole
case-store path operate on a table production never populates. Fixing that here would let a surface
change carry an architecture change, so it is RECORDED, not repaired. It is also why this feature's
mark sources from `kg_contradiction_verdicts` — the table production actually writes — instead of from
`contradiction_cases`.

## Specs

**S1 — The verdict's evidence is not reachable.** Verbatim:
`entonces falta ver la evidencia del veredicto`

The user states a missing thing, not a shape for a replacement, and the measurement agrees with the
statement — and finds the chain broken EARLIER than the first reading of it suggested. MEASURED:
`list_contradiction_verdicts` (`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts:145`) emitted
exactly fourteen fields at measurement time — `stackId, candidateKey, kind, rule, classification,
severityBand, confidence, sufficiency, explanation, becameFinding, findingId, runs, firstSeenAt,
lastSeenAt` — and emits NINETEEN at this commit: those fourteen plus `claimAnchor`, `claimAId`,
`claimBId`, `claimA` and `claimB`, the anchor T4c records and T2/T3 serve (L19). The rows behind it
come from `kg_contradiction_verdicts` (`packages/llmwiki-kg/db/schema.sql:1164-1179`): fourteen
columns at measurement time, `candidate_key`, and NO claim id — the two anchor columns are T4c's
addition and did not exist when this was measured. No file under `mcp/` reads `ontology_relationships` or
`relationship_source_documents` at all (grep, 0 non-test hits, M7). And `candidate_key` is a DIFFERENT
derivation from `contradiction_cases.contradiction_key`: plaintext entity ids from `pairKey`
(`core/contradiction/candidates.ts:231-241`) versus a `cck:` sha256 over edge ids from
`contradictionKeyOfPair` -> `contradictionKeyOfIdentities`
(`packages/foundation/src/contradiction-key.ts:95-98`, L12). So NO stored route exists from a served
verdict to a claim id — no foreign key, no shared key, no lookup table — and the evidence chain is
broken at the FIRST hop. Requirement: a served verdict must name its two claims and resolve them to
the assertions and the documents behind them. That requirement is met by RECORDING the anchor at the
write site (T4c, then T2), because the derivation needs an anchor and the anchor does not exist.

**S2 — What the KG actually asserts.** Verbatim:
`para ver que afirma KG`

A requirement about the CONTENT of the evidence view, not about its plumbing. A claim is a transient
projection of one `ontology_relationships` row: `normalizeEdge`
(`packages/llmwiki-kg/ts/src/core/contradiction/normalize.ts:85`, `:93`) sets `id: edge.id` and
`provenance: { sourceId: edge.id }`, so the claim borrows the row's identity and has none of its own.
Its force is `polarity` + `modality` and NOT one scalar (`core/semantic/types.ts:61-68`; vocabularies
at `core/claim-force.ts:39`, `:42`). "What KG affirms" is therefore that row's statement carried with
both force axes, never a single confidence number. The document behind it is reachable today:
`relationship_source_documents` (`packages/llmwiki-kg/db/schema.sql:1324`, PK
`(relationship_id, document_id)` at `:1329`) is POPULATED, written by
`core/kg-events/live-projection.ts:120`.

**S3 — A view of the KG's truthfulness state.** Verbatim:
`con tendriamos forma de ver como esta el KG en cuestion de veracidad`

A requirement for a derived view of veracity state per Stack. It is NOT a score, and the scalar form
is refused on this feature's own terms: "a model that was unsure" and "a deterministic rule that was
wrong" both produce `0.6`, so one number cannot tell them apart (`types.ts:61-68` makes the same
argument for force). The six-state vocabulary it would count — `detected`, `under_review`, `resolved`,
`unresolved`, `false_positive`, `reopened` — belongs to the REGISTRY (`schema.sql:889`, `:898-899`),
and the registry has no production writer (the open defect named above). The served view therefore counts the
lint side's own state axes, `classification`, `severity_band` and `rule`, over
`kg_contradiction_verdicts`, always naming the population it read, derived and never stored (T5, L11).

**S4 — Which contradiction does retrieval use?** Verbatim:
`que pasa si hago una pregunta y el retrieve encuentra 2 contadicions cual usa ?`
`y si encuentra el retrieve cual elige ?`

THIS IS A QUESTION, NOT A REQUIREMENT. The answer is NEITHER, because the premise does not hold: no
verdict carries a score (S3), so there is no ranking to choose by, and two cases are two distinct
pairs rather than two answers to one question. Contradictions are also PULL and not PUSH (L6): no
ordinary retrieval result is ever annotated with a contradiction choice. What must change instead is
narrower and stronger — a served row must not silently look settled.

**S5 — Can retrieval detect contradiction?** Verbatim:
`realmente el retrieve puede encontrar contradicciones ? o eso lo tiene que hacer el linter ?`

THIS IS A QUESTION. The answer is the linter, offline. Similarity and opposition are orthogonal axes:
two contradictory claims are near-identical in subject and predicate and opposite in force, so a
relevance search ranks them as NEAR-DUPLICATES — conflict disguises itself as redundancy. Retrieval
must therefore never be asked to detect contradiction, and this feature builds no detection in the
read path.

**S6 — Should there be a claim store?** Verbatim:
`no seria tambien bueno tener un claim estore ?`

THIS IS A QUESTION, AND A SUGGESTION. The answer is no. A claim is a 1:1 projection of one
`ontology_relationships` row (S2), so a store would be a second source of truth that can diverge from
the first; `ontology_relationships` IS the assertion store. What is missing is a derived MARK, not
persistence of the claim (L2, L3).

## Tasks

| ID | Serves | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S6 | verify + worker (doc edit) | done | `277697a174953c3425758292f2d5c4d1ff030433` — the measurement (M1-M5, M6-M8) and this contract; then `1759e75f7e01367c27b8e68db67e08daaea58646` (T1's own cell corrected after its commit landed) and `f7965c749893e0b68b3da574fb9ab06a8553d289` + `31d2c53d0be53014cbb135af0779dd3b44b3a598` (the scope ruling, then the re-specification after the fourth premise fell) |
| T2 | S1, S4 | worker | done | `069a55c1c2da9ff4e542203862b6ad7ad0a98309` — the claim pair served; then `1984d1e321f203489d5b8b4f2ec51f25d4670ad1` (the lint fix that split two `describe` callbacks, L14) |
| T3 | S1, S2 | worker | done | `e0d957a40d5917fc83f47e80fcdfeca3806b206e` — the evidence chain on each claim (L15) |
| T4a | S1, S3 | worker | done | `6d677562730403e7dd33281d43f86362eff26752` — the index migration: three files, two indexes, re-applied twice to a byte-identical catalog (L10); then `e5056a9aade7ed7b2665e5f2d5be77be7c1c0507` (the mirror follow-up into `migration_contradiction_registry.sql`, L18) |
| T4b | S1, S3 | worker | done | `2f48afbb9e10edbafc3c26979eedcde9d3146df3` — the contested mark and the withheld summary (L16) |
| T4c | S1 | worker | done | `8ef014860e3e3719ff3f34baa79481e764fead73` — the claim anchor columns; then `e5056a9aade7ed7b2665e5f2d5be77be7c1c0507` (the mirror follow-up into `migration_contradiction_verdicts.sql`, L18) |
| T4e | S1 | none | UNBUILDABLE | — (undeliverable; reason recorded) |
| T5 | S3 | worker | done | `0b8e9ec8b17eec91de7f5509fef394fce55d4a3d` — the veracity view on both transports (L17) |
| T6 | all | worker | done | `this commit` — the close-out cannot name its own SHA (L19) |

T1 — MEASURE, do not implement. Produce the state of the four surfaces the feature touches — the KG
graph read, the wiki graph read, the evidence chain behind an edge, and the claim-identity space —
with `path:line` evidence, resolving every candidate anchor against the file before citing it. The
output is the measurement block of the Log below (M1-M8 plus the corrections entry C1), and the specs
above are written from it. Route is `verify + worker (doc edit)` because the measurement was taken
read-only and the worker wrote the record.

T2 — FILL THE CLAIM PAIR, THEN SERVE IT (S1, S4). Two halves, one change, because a served anchor that
nothing writes is the same false green as a mark over an unwritten table.

The FILL is KIND-CONDITIONAL, and that condition is the whole of it. The three `kind` values are
`edge-pair`, `node-node` and `node-ontology` (`STORED_KINDS`,
`core/lint/contradiction-verdict-store.ts`), and only the first names ids of `ontology_relationships`
rows: `row.kind === "edge-pair"` NARROWS `BilledEvaluation.candidate` to `ContradictionCandidate`
(`core/contradiction/types.ts:80-87`) — the narrowing `evaluate.ts` already relies on — whose
`touchedEdge` / `peerEdge` are the two relationship rows, so `verdictOf`
(`core/lint/semantic-contradiction.ts`) fills the two columns with those ids in that order
(touched = a, peer = b) and with NULLs for both node passes. The order is not canonicalised here:
the registry's `contradiction_cases` is what sorts a pair, and this column records which rows were
judged.

The assessment's own `claimAId` / `claimBId` (`core/semantic/assess.ts:358-359`) LOOK like the same
fact and are NOT: for the node passes they hold an `ontology_entities` id
(`nodeClaimOf`, `contradiction/node-candidates.ts`) and the literal `class:<Name>`
(`node-candidates.ts:213`), so copying them across kinds would write values that name no relationship
row. That mistake is undetectable at the database — `claim_a_id` has NO foreign key and NO CHECK,
deliberately (`schema.sql`, the `migration_contradiction_verdict_claim_anchor.sql` mirror: a verdict
must outlive the edge it judged) — so an entity id or a `class:` string written there joins to
NOTHING and renders as a false ABSENCE, which is exactly the class of defect this feature exists to
close.

The SERVE happens through `asStoredVerdict` (`core/lint/contradiction-verdict-store.ts`) over
`STORED_COLUMNS`, with the claim content resolved from `ontology_relationships` by
`claim_a_id = ontology_relationships.id::text` — T4a's measured predicate (L10): cast the UUID side,
NEVER the column, because a cast on the indexed text column is non-sargable and throws on a stored
value that is not a uuid. One statement answers every anchor of the Stack, scoped by `stack_id`, and
the content is projected with `toRelationshipEdges` + `normalizeEdge` so the served statement and
force are the ones the classifier read rather than a second reading of the same row.

The convention gate fixed the shape of this edit, and none of it may be reopened:

- ADDITIVE ONLY: a new optional field on the payload. Never rename, remove or restructure an existing
  key.
- The shape is produced by `asStoredVerdict`
  (`packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts:441`) over
  `STORED_COLUMNS` (`:138`). There is NO separate mapper for `list_contradiction_verdicts`: it
  serialises those rows directly (`mcp/contradiction-verdicts.ts:88`,
  `textResult(JSON.stringify(answer.verdicts))`), because "a projection would be a second definition of
  the row" (`:18`). The producer is that mapper and the SQL is the join site.
- The HTTP twin shares the mapper — `routes/stacks-contradiction-verdicts.ts:25` imports
  `listContradictionVerdicts` from `../mcp/contradiction-verdicts.js` and serves its answer — so ONE
  edit covers both transports.
- EVERY exact pin on that shape is updated with the new key's REAL expected value, never relaxed: the
  key-set pin (`mcp/contradiction-verdicts.test.ts:79` defines `VERDICT_KEYS`, `:204` asserts it) and
  `routes/stacks-contradiction-verdicts.test.ts:154` (`expect(response.body).toEqual(twin)`). The
  rule, quoted from `docs/mcp-payload-pins.md` (An optional field means "unknown", never zero): "Add
  the new key with its REAL expected value in every one of them and keep each assertion exact."
  `toMatchObject`, `objectContaining`, `expect.anything()` and `expect.any(Array)` are forbidden as
  relaxations.
- A NULL anchor has TWO incompatible meanings, and the payload must tell them apart. A node pass is
  NOT a claim: that is a STATED fact, and the payload says so (`claimAnchor: "not-a-claim"`). An
  `edge-pair` row written before T4c has an anchor that was never recorded: that is an UNKNOWN, and it
  says so differently (`claimAnchor: "unrecorded"`). Both carry `claimAId` / `claimBId` as `null`, so
  the discriminator is what stops one being read as the other. A recorded pair is `claim-pair`, and
  each claim then carries its own `resolution`: `stated` with the statement and both force axes, or
  `unknown` when the anchored row answers nothing — never an absent claim, an empty claim, or a
  partly-filled one, and never a zero that answers a question nobody asked. A claim object carries NO
  scalar confidence of its own: polarity and modality travel separately, and the verdict's own
  `confidence` stays the model's.
- `docs/mcp-payload-pins.md` is edited in the SAME change; `AGENTS.md` names it explicitly for a new
  MCP payload key.

T3 — THE EVIDENCE CHAIN, END TO END (S1, S2). The chain starts at the verdict's RECORDED anchor:
verdict -> `claim_a_id` -> `ontology_relationships` -> `relationship_source_documents` ->
`stack_documents` (filename, storage path, size, content type), so a served verdict reaches the
documents that stated it. DELIVERED as one ADDITIVE key on each claim object: `evidence` holding
`{ resolution, documents }`, where a document is `{ documentId, filename, storagePath, sizeBytes,
contentType }` (L15). The documents come back as a COLLECTION because the PK is
`(relationship_id, document_id)` (`schema.sql:1329`), so one claim may cite MANY; a single document
field is a defect, not a simplification. The read is ONE statement per table for the whole page —
the claims, then the attribution joined to the documents, both scoped by `stack_id` and both using
`(uuid)::text = any($1::text[])` text equality so nothing casts a stored text value (L10) — and no
new persistence: every hop already exists and is already populated (M3). `stack_documents`'
supersession columns are measured as UNWRITTEN by any path (`core/kg-events/column-policy.ts`), so
they are neither filtered nor served; the mark that IS written and DOES decide support is
`detached_at`, which the read splices through `openSupportClause` (`core/source-forget.ts`) rather
than re-spelling, because a closed attribution is not support (L15).

HARD RULE, quoted from the schema's own comment at `schema.sql:1318-1323`: `A ROW HERE IS EVIDENCE OF
SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED".` An edge with no OPEN row in
`relationship_source_documents` therefore renders as a NAMED unknown — `resolution: "unknown"` with
`documents: null` — and never as `[]`, `0`, "none" or "unsupported". A surface that reports "no
documents" for it is a RED, and so is a caller's `documents ?? []`: the empty array is a count
nobody took, wearing the shape of a measurement. The claim's own `resolution` and its
evidence's are INDEPENDENT, and that combination — a stated assertion whose support was never
recorded — is the exact false green this feature removes.

The convention gate added three constraints, each met:

- Cardinality is real: the PK of `relationship_source_documents` is `(relationship_id, document_id)`
  (`schema.sql:1329`), so ONE edge may cite MANY documents. The shape is a collection, never a
  single document field.
- A key added here is also ADDITIVE, and carries the same exact-pin obligations T2 states: the two
  claim key lists and both claim objects in `mcp/contradiction-verdicts.test.ts`, the claim objects
  in `mcp/contradiction-verdict-claims.test.ts` and the twin equality in
  `routes/stacks-contradiction-verdicts.test.ts` all carry the new key with its REAL value, and none
  was relaxed.
- The regression risk specific to this task: an edge with no rows must render as UNKNOWN. A surface
  that renders an empty array, a zero, or "unsupported" as if it were a measurement is a RED — the
  schema's own rule at `schema.sql:1318-1323`, quoted above, governs, and
  `mcp/contradiction-verdict-evidence.test.ts` pins `{ resolution: "unknown", documents: null }`
  exactly so a `?? []` default fails on the next change.

T4 — RE-SLICED by Manager ruling (L8) into **T4a** (the migration, committed ALONE so native review can
take it by itself) and **T4b** (the mark and the reportability). The split is recorded rather than
absorbed, because the two halves carry different risks: a live-data shape change, and a pinned graph
payload.

T4a — THE ADDITIVE INDEX MIGRATION, ALONE (S1, S3). Add index support for joining
`contradiction_cases` by claim id, the scan M5 measured (the only index that existed before this task
is `(stack_id, state)` at `schema.sql:907`). Measured convention, which this task MUST follow:

- THREE files change, not one: a new `packages/llmwiki-kg/db/migration_<snake_topic>.sql`; a MIRROR of
  the same idempotent statement in `packages/llmwiki-kg/db/schema.sql`; and a registration line inside
  `SCHEMA_FILES=(...)` in `scripts/apply-schemas.sh` (the list declared at `:77`), because nothing
  DISCOVERS migration files — `testing/per-run-database.ts:257-261` PARSES that list and
  `scripts/schema-parity-check.ts` reads the same marker. Precedent for the mirror rule:
  `migration_kg_retirement.sql:9-14` ("Keep both in step") and `schema.sql:794` ("Mirrors
  `migration_kg_retirement.sql`").
- NOTHING DISCOVERS A FORGOTTEN REGISTRATION, AND THE ONLY WITNESS THAT EXISTS IS A PIN.
  `testing/per-run-database.ts` reads `SCHEMA_FILES=(...)` itself, `scripts/schema-parity-check.ts:57-58`
  compares columns and not indexes, and `test/schema/merge-union-registry.test.ts:29` records that
  unpinned whole-registry membership "has no witness to assert against in this repository". What this
  repository CAN witness is a NAME: the file is added to `PINNED_SCHEMA_FILES` in that same suite
  (`CASE_CLAIM_INDEXES`), and deleting its line from `SCHEMA_FILES=(...)` makes the pinned-membership
  case FAIL. A catalog hit in a runner-built database is NOT evidence of the registration —
  `packages/llmwiki-kg/db/schema.sql` is itself an entry of `SCHEMA_FILES=(...)` and carries the same
  statements as their mirror, so `pg_indexes` there is satisfiable by EITHER path — which is what L10
  measured, and the reason this bullet no longer claims that observation proves anything (L19).
- Every statement is idempotent: `create index if not exists`.
- Test precedent to follow: `packages/llmwiki-kg/ts/src/schema-kg-retirement.test.ts` holds an
  `EXPECTED_INDEXES` list (`:70`), reads the shape back out of the CATALOG (`:102-106`,
  `select indexdef from pg_indexes where schemaname='public' and indexname in (...)`), and re-applies
  the migration twice requiring a byte-identical catalog. `scripts/schema-parity-check.ts:57-58` does
  NOT compare indexes — explicitly considered and left out — so that catalog test is the only witness.

Risk: item 1 — a migration on live data shape.

T4c — THE VERDICT'S CLAIM ANCHOR (S1). Add NULLABLE `claim_a_id` / `claim_b_id` text columns to
`kg_contradiction_verdicts`, filled at the WRITE SITE from `row.candidate`, which already holds
`touchedEdge` / `peerEdge` (`core/contradiction/types.ts:80-87`) and whose ids are `edge.id`. Before
this task the writer DISCARDED them: `core/lint/semantic-contradiction.ts:339-356` `verdictOf` read
only `candidateKey: row.candidate.key` (`:345`). The governing distinction, and it settles the argument
S6 raised against a claim store: "A foreign key naming the row that already holds the assertion is
PROVENANCE… Storing 'which two rows did the judge compare' is not storing the judgement twice; it is
recording what the judgement was about. Without it the verdict is an assertion with no referent." And
the operational form of it: "Re-deriving a discarded fact is strictly worse than recording it."

The REJECTED alternative, stated plainly so it is not revisited: deriving the pair from the plaintext
`candidate_key` would parse an UNVERSIONED composite string that is ambiguous when two edges share
from/type/objects, to recover a fact the writer had in hand.

Migration obligations are the same three files as T4a — a new
`packages/llmwiki-kg/db/migration_<snake_topic>.sql`, its MIRROR in
`packages/llmwiki-kg/db/schema.sql`, and a `SCHEMA_FILES=(...)` registration in
`scripts/apply-schemas.sh` — plus a catalog test in the shape of
`schema-contradiction-case-claim-indexes.test.ts` (catalog read plus a re-apply, byte-identical). The
columns are NULLABLE because every existing row has no referent and a backfill is NOT authorized; a
NULL anchor is a fact about the row, not a gap to be filled by guessing.

Risk: item 1 — a migration on live data shape, and this one adds COLUMNS rather than indexes.

T4b — THE DERIVED MARK AND THE WITHHELD-ROW REPORTABILITY (S1, S3). `loadNodes` and `loadEdges`
(`packages/llmwiki-kg/ts/src/core/stack_graph.ts`) already interpolate `quarantineClause` from
`core/lint/contradiction-quarantine-filter.ts`, which `not exists`-filters every row under a block
whose `status <> 'justified'`. Today such a row is HIDDEN, and hidden is indistinguishable from
never-existed — that is the defect, stated plainly. The task separates two questions instead of
three states: what a SERVED edge was judged to be, and what the response WITHHELD.

The mark is derivable for RELATIONSHIP rows ONLY, and its source is `kg_contradiction_verdicts` — the
table production writes (`routes/ingest/compile-stages.ts:172`) — and NOT `contradiction_cases`, which
has no production writer (the open defect named above). An entity row has no such source; that half is T4e, and
it closes as UNBUILDABLE rather than being fabricated.

DELIVERED as two ADDITIVE members, and the reasoning that pins each of them is in L16:

- `edges[].contested`, a NAMED state derived per page from `kg_contradiction_verdicts` through
  `idx_verdicts_claim_a` / `_b` (T4c's indexes) with `claim_a_id = <edge id>::text OR claim_b_id =
  <edge id>::text`, text equality against the rendered uuid so nothing casts a stored text value
  (L10). `{ resolution: "contested", rules }` is the ONLY assertion; `{ resolution: "unknown" }`
  covers both "no verdict row names this edge" and "rows name it and none asserts a conflict",
  because a clean evaluation of one PAIR is not a clean EDGE. `"uncontested"` is never emitted.
  NODES CARRY NO MARK (T4e), asserted as an absent key rather than a null.
- `withheld`, per row kind: `{ count, reasons: [{ finding_id, rule, count }] }`. It is computed by
  the complement of the SAME join the filter uses — same three tables, same `finding_id` link, same
  `status <> 'justified'` — and it names the FINDING and never the withheld row, which is what makes
  absence answerable without becoming a disclosure. Its population is every row of the Stack that a
  non-justified block names, with no join to `ontology_relationships` / `ontology_entities` and no
  retirement filter, so the number is Stack-wide and can exceed what one filtered page would have
  shown.
- `quarantineClause` is UNCHANGED. Its behaviour is not to be altered, wrapped, relaxed or
  bypassed; `git diff --stat` over that file must be empty, and it is.
- TEST PLAN, from the convention gate, and it is mostly about NOT duplicating: "a block whose status
  is not `justified` still hides" is ALREADY pinned on all five surfaces by the case titled "keeps
  serving nothing on all five surfaces after the block is rejected" in
  `routes/quarantine-filter.test.ts`. Cite that test as the existing guard; do NOT write a second
  copy of it. The property with NO witness was the fail-closed unknown-status arm:
  `core/lint/contradiction-quarantine-filter.ts` states that the predicate "fails CLOSED on a status
  value this build does not know", `kg_contradiction_blocks.status` carries no CHECK, and no test
  wrote a non-vocabulary status. That case is the new test this task adds, and the ONE case added to
  an existing file.

Risk: item 3 — the graph payload is pinned.

T4e — THE ENTITY HALF (UNBUILDABLE, reason recorded). `contradiction_cases` has NO entity column — its
columns are exactly `id, stack_id, contradiction_key, state, classification, confidence, claim_a_id,
claim_b_id, detected_at, updated_at` (`schema.sql:885-897`, M5) — and a claim id is an EDGE id, so an
entity row has no direct contradiction source at all. The only per-entity evidence in the tree is
`kg_contradiction_affected_rows` with `row_kind='entity'`, which is the quarantine mechanism and must
stay unchanged under the LIMIT above.

What is NOT done, and why it is not a shortcut worth taking: do NOT invent a column so a task can be
ticked. An entity would have to be marked `contested` by INFERRING a node-level conflict from an
edge-level one, which manufactures a claim the data does not contain — the same class of defect as a
zero that answers a question nobody asked. The ruling: "A task that cannot be done is recorded as
undeliverable, never as delivered — the two must be distinguishable to the next reader." The route cell
therefore reads `none` and the status reads `UNBUILDABLE`; if an entity-level contradiction source is
added later, this row is the place to reopen, with that source cited.

T5 — THE DERIVED VERACITY VIEW (S3), DELIVERED, and it FAILS LOUDLY. `contradiction_cases` is OUT as a source
(see the open defect named above), so the population is `kg_contradiction_verdicts`: counts by
`classification`, by `severity_band` and by `rule`, plus how much of the population carries an
anchor, per Stack. Never stored, and no scalar confidence anywhere in the shape (S3, L4).

DELIVERED as the `contradiction_veracity` tool (`mcp/contradiction-veracity.ts`, registered in
`mcp/tools.ts` and routed by `mcp/dispatch.ts`) and its HTTP twin
`GET /stacks/:stackId/contradiction-veracity` (`routes/stacks-contradiction-veracity.ts`, registered
in `routes/stacks.ts`), both over ONE read (`core/lint/contradiction-veracity.ts`). Measured before
writing, because the shape follows the measurement:

- The read is ONE `group by` over the four axes — `kind`, `classification`, `severity_band`, `rule`
  plus the computed `claim_a_id is null or claim_b_id is null` — folded once in code, so the
  population and all three distributions come from the same rows. `kg_contradiction_verdicts`
  carries NO index that a per-Stack aggregate can use beyond the primary key `(stack_id,
  candidate_key)`, which already leads with `stack_id`; the aggregate is therefore a scan of THIS
  Stack's rows, and no migration is proposed by this task.
- The vocabularies counted are the ones the row already holds: `classification` is
  `SemanticClassification` (`core/semantic/types.ts`, seven arms), `severity_band` is
  `SEVERITY_BANDS` (`core/semantic/questions.ts`, `none`..`critical`), and `rule` is the pass's own
  rule id (`kg.semantic-contradiction` / `kg.semantic-node-conflict` /
  `kg.semantic-type-mismatch`, `core/lint/semantic-contradiction.ts` `ruleOf`). All three columns are
  nullable and a NULL is counted under the bucket `unanswered`, never dropped: a dropped NULL would
  make the buckets under-sum the population beside them.

Three obligations on the shape, and none of them is optional — each met in the payload the
transports serve:

- It STATES ITS POPULATION explicitly in the output — `population` carries the table read
  (`kg_contradiction_verdicts`), the number of rows the answer was formed over (`verdictRowsRead`),
  and what that number counted in words (`label`) — beside the `stackId` the document is about, so a
  reader can tell what each number is a number OF.
- It FAILS LOUDLY when the population is zero. The ruling: "Zero rows read is not zero
  contradictions. A count that cannot distinguish 'I found none' from 'I read nothing' is the
  false-green class, and this repository has paid for it before." The tool answers `isError` with
  the sentence `No contradiction verdict rows were read for Stack '<id>' in
  kg_contradiction_verdicts: zero rows read is not zero contradictions.`, its HTTP twin answers `409`
  carrying that same sentence in `detail` (this router's state refusal about ROWS; `404` would claim
  the Stack is missing and `200` would be the false green itself), and NO zeroed breakdown travels
  with either. An ABSENT Stack keeps the resolver's own sentence — `Error: Stack '<id>' not found`
  over MCP, the sibling routes' `404` over HTTP — unchanged.
- It counts the anchorless rows as their own numbers, because that number is the measure of how much
  of the surface predates T4c: `anchors` carries `recordedPair` (both anchors stored, so the claim
  evidence reaches the row), `notEdgePair` (the two node passes, anchorless BY DESIGN) and
  `nullAnchor` (every row without a recorded pair), with `nullAnchor + recordedPair = population`
  and `nullAnchor - notEdgePair` the part whose anchor was never recorded.

Risk: item 3 — the payload is pinned, so any key this view adds carries the same exact-pin obligation
T2 states, up to and including the ban on `toMatchObject` and its siblings.

T6 — THE CLOSE-OUT AND RECORD AUDIT (all). `AGENTS.md` requires each record edit in the SAME change as
the behaviour it records, so the record edits are NOT collected here: T2, T3, T4b and T5 each carry
their own record edit in their own commit — `docs/mcp-payload-pins.md` for any added key, and
`docs/kg-mcp.md` (section "The tools the flow-parity work added, and the contradiction reader") for the
serving surface and the contradiction reader. Cite living documents as `path (section)`, never
`path:line` (`docs/AGENTS.md`, "Citations"). T6's job is exactly three things: (a) confirm no record
was left behind by any of those tasks; (b) update `docs/contradiction-false-positives.md` for the
doctrine the mark introduces — the LIMIT above, and that detection stays offline (L5); (c) fill every
`Commit:` cell in the table with the real observed SHA once the work is committed. The
`pending close-out` marker was what stood in for a SHA until that landed, because a document cannot
name the commit that contains it; no cell carries it any more (L19). `test-typecheck-baseline.json` is
NEVER touched: `typecheck:tests` is red on
`main` as pre-existing debt and this feature does not absorb it.

Every task above carries its own tests in its own commit, and every test must assert every observable
effect of the rule it covers: exit or status code, exact stdout, stderr or payload, AND that a
rejected input leaves stored data and counters unchanged. Tests use the public interface only — the
MCP tool, the HTTP route, the rendered graph — and never internal storage. For every existing tool or
option a task touches, one test proves its previous behaviour still holds.

## Log

**L1** (human, verbatim): `entonces como queda las claim, que pasa si hago una pregunta y el
retrieve encuentra 2 contadicions cual usa ? realmente el retrieve puede encontrar contradicciones ?
o eso lo tiene que hacer el linter ? y si encuentra el retrieve cual elige ?` followed by `entonces
genera una feature que resuelva`.

**L2** (design decision, settled — a constraint, not an open question): NO claim store. A claim is a
1:1 projection of a row, so a store would be a second source of truth that can diverge from it.
`ontology_relationships` IS the assertion store.

**L3** (design decision, settled): KEEP the claim transient. What is missing is a MARK derived from
`contradiction_cases`, not persistence of the claim.

**L4** (design decision, settled): NO scalar confidence. Polarity and modality are separate axes
because "does not require" and "may use" are close strings that are not opposites
(`core/semantic/types.ts:61-68`); the same argument kills one number for "a model that was unsure"
versus "a deterministic rule that was wrong", both of which produce `0.6`.

**L5** (design decision, settled): detection stays OFFLINE in the linter. Retrieval cannot detect
contradiction because similarity and opposition are orthogonal: two contradictory claims rank as
near-duplicates, so conflict disguises itself as redundancy.

**L6** (design decision, settled): contradictions are PULL, not PUSH. Contradiction state is never
injected into ordinary retrieval results. What must change is that a served row must not silently
look settled.

**L7** (design decision, settled): "which of two contradictions does it use" is unanswerable by
ranking, because there is no order to rank on — no verdict carries a score, and per L4 a scalar score
is the wrong instrument. Two cases are two distinct pairs, not two answers to one question.

**M1** (T1, measured): NO join to `contradiction_cases` on either KG graph read path. `loadNodes`
(`packages/llmwiki-kg/ts/src/core/stack_graph.ts:322`) and `loadEdges` (`:362`) read
`ontology_entities` / `ontology_relationships` and interpolate `quarantineClause(stackId, kind)` at
`:335` and `:376`. Command: `sed -n '322,380p' packages/llmwiki-kg/ts/src/core/stack_graph.ts`.
These four numbers are the CLOSE-OUT positions: T4b added 25 lines to that file and carried the
originals (`:224` / `:264` / `:237` / `:278`) away with them (L19).

**M2** (T1, measured): the wiki side is confirmed and unchanged by this feature.
`packages/wiki/src/dimensions/wiki/topology-rows.ts:115-124` `readEdges` selects
`from_page_id, to_page_id` from `wiki.page_links` where `valid_to is null`; there is no contradiction
join. Command:
`sed -n '110,130p' packages/wiki/src/dimensions/wiki/topology-rows.ts`.

**M3** (T1, measured): `ontology_relationships` (`schema.sql:181-204`) has NO provenance column —
`extracted_at` `:194`, `extracted_by_model` `:195`, `source_kind` `:196`, `pipeline` `:197`, and no
column names a document — so `normalizeEdge`'s `provenance: { sourceId: edge.id }` is IN-MEMORY ONLY
and cannot be an evidence path. Edge-level document provenance DOES exist:
`relationship_source_documents` (`schema.sql:1324-1330`, the table block), PK
`(relationship_id, document_id)` at `:1329`, indexed at `:1332-1333`, and POPULATED — written by
`core/kg-events/live-projection.ts:120`, rows from `core/kg-events/live-rows.ts:342`. Zero DB
triggers on the table: `grep -rn "trigger" packages/llmwiki-kg/db/*.sql` matched none selecting it.
Commands: `sed -n '181,215p' packages/llmwiki-kg/db/schema.sql`,
`sed -n '1315,1338p' packages/llmwiki-kg/db/schema.sql`, `sed -n '110,128p'
packages/llmwiki-kg/ts/src/core/kg-events/live-projection.ts`.

**M4** (T1, measured): SHARED identity space. `claim_a_id` / `claim_b_id` are TEXT
(`schema.sql:892-893`) holding the edge uuid rendered as text; `orderClaimPair`
(`core/semantic/pair.ts:54`) then `caseIdentityOf` (`core/registry/case-key.ts:61`) canonicalise the
pair. The join therefore needs `cast(claim_a_id as uuid) = ontology_relationships.id`, and MEASURED:
ZERO code casts a claim id today. Commands: `grep -n "claim_a_id\|claim_b_id"
packages/llmwiki-kg/db/schema.sql`, `sed -n '45,62p'
packages/llmwiki-kg/ts/src/core/semantic/pair.ts`.

**M5** (T1, measured): the SHAPE of `contradiction_cases` (`schema.sql:885-905`) is PK `id` `:886`,
`unique_case_per_stack unique (stack_id, contradiction_key)` `:900`, the six-state CHECK at
`:898-899`, and `claim_a_id` / `claim_b_id` at `:892-893` are NOT unique and, AT MEASUREMENT TIME,
NOT indexed — the only index then was `idx_cases_stack_state (stack_id, state)` at `:907`; T4a has
since added `idx_cases_claim_a` / `idx_cases_claim_b` at `:917-918`, which is the one clause of this
measurement the feature changed (L19). So one claim may appear in many cases, a
pair may recur under a different `contradiction_key`, and "all cases touching claim X" WAS a full
table scan. Command: `sed -n '880,910p' packages/llmwiki-kg/db/schema.sql` (`sed -n '885,920p'` to
see T4a's two indexes beside it).

**M6** (T1, measured): the serving census, with its population named. Over
`packages/llmwiki-kg/ts/src`, excluding `*.test.ts` files only: `from ontology_relationships` = 33
lines over 29 files; `from ontology_entities` = 39 lines over 31 files. The graph render payload path
is `routes/stack_graph.ts` (`:209` calls `readStackGraph`; `:184` before T4b added 25 lines above it)
-> `core/stack_graph.ts`; AKS reads at
`routes/aks/context.ts:361`, `:390`, `:417` and `routes/aks/export.ts:186`, `:215`. Commands:
`grep -rn "from ontology_relationships" --include=*.ts . | grep -v "\.test\.ts" | wc -l` (and the
`-l` variant for the file count), run inside `packages/llmwiki-kg/ts/src`. RE-MEASURED at close-out
with the same two commands: the relationship census is now 34 lines over 30 files (this feature added
exactly one read, the claim projection in `core/lint/contradiction-verdict-store.ts`), and the entity
census is unchanged at 39 lines over 31 files (L19).

**M7** (T1, measured; corrected at close-out): the verdict-payload gap. The fields of
`list_contradiction_verdicts` were exactly fourteen at measurement — `stackId, candidateKey, kind,
rule, classification, severityBand, confidence, sufficiency, explanation, becameFinding, findingId,
runs, firstSeenAt, lastSeenAt` (`core/lint/contradiction-verdict-store.ts:182-199` at the base commit
`3763f934`, the `asStoredVerdict` mapper) — and are NINETEEN at this commit: the fourteen above plus `claimAnchor`,
`claimAId`, `claimBId`, `claimA` and `claimB`, which the same mapper builds at `:441-469` (L19). And
`grep -rn "ontology_relationships\|relationship_source_documents" --include=*.ts
packages/llmwiki-kg/ts/src/mcp/ | grep -v test` = 0 hits.

**M8** (T1, measured): the five MCP tools are `list_contradictions` (`:136`),
`list_contradiction_verdicts` (`:145`), `resolve_contradiction` (`:154`), `list_contradiction_blocks`
(`:179`), `resolve_contradiction_block` (`:197`), all in `mcp/contradiction-tools.ts`. Command:
`grep -n 'name: "' packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`. This file still holds five;
the sixth contradiction tool, `contradiction_veracity`, is T5's and lives in
`mcp/contradiction-veracity.ts` (L17).

**C1** (T1, corrections to this assignment's own premises). Each is a statement that did not survive
being resolved against the file, recorded because a spec built on it would have been wrong:

- There is NO `src/` at the repository root. `ls -d src` exits 2. Every `src/dimensions/wiki/...`
  citation is `packages/wiki/src/...`.
- The brief's claim that a contradicted row is served "WITH NO MARK" is HALF TRUE: no mark is served,
  AND under a block whose status is not `justified` the row is not served at all (M1's
  `quarantineClause`). The feature must fix both halves, which is why T4 carries the withheld-row
  accounting beside the mark.
- `provenance.sourceId` is not stored evidence, so the evidence path cannot route through it (M3).
  `relationship_source_documents` is the only stored provenance, and it is edge-level.
- `status` and `row_kind` on the `kg_contradiction_*` tables carry NO CHECK constraints, deliberately
  (`schema.sql:1237-1240`, the quarantine mirror's "no CHECK constraints" paragraph): the closed
  vocabularies live in TypeScript "and a constraint over live
  rows is a migration failure waiting for the first unexpected value an older derivation left". A task
  that "fixes" that is a RED, not a cleanup.
- TWO distinct contradiction persistence surfaces exist and never meet on a serving surface: the
  registry (`contradiction_cases`, which holds the claim ids and is what M5 measures) and the lint side
  (`kg_contradiction_findings` / `_verdicts` / `_affected_rows` / `_blocks`, which the five MCP tools
  serve, M8). This is the STRUCTURAL CAUSE of S1: the evidence lives on the surface nothing serves,
  and the surface that is served was never joined to it.
- Three anchors in the brief did not resolve and are corrected with the measured line: the
  claim-id columns are `schema.sql:892-893` (given as `890-891`); the only case index is at
  `:907` (given as `:904`); and `ontology_relationships`' definition is `schema.sql:181-204` (given
  as `:89-98`, which is `document_chunks`). The `:231-236` / `:271-276` ranges for the two graph
  statements were what `sed` printed at measurement time, not where the statements begin: `loadNodes`
  starts at `:322` and `loadEdges` at `:362`, and the `quarantineClause` splices are `:335` and
  `:376` — RE-MEASURED AT CLOSE-OUT, because T4b's own edit added 25 lines above them and carried the
  first correction away with it. A correction rots exactly like the line it corrected, which is why
  this entry now carries the second measurement and not the first (L19). The
  `kg-events/live-rows.ts:238` anchor in the brief names a doc comment, not the write site; the write
  site is `:342`.

**L8** (manager, verbatim — the scope ruling; it supersedes no spec, and it BOUNDS the implementation):
``SCOPE RULING — this is the one decision I am making, and here is why. You established there are TWO
mechanisms: `contradiction_cases` (the judgement) and `kg_contradiction_blocks` (the quarantine,
resolved by a human through `resolve_contradiction_block`). They are not the same act and they must
not get the same treatment. 1. A row that appears in `contradiction_cases` is served WITH an additive
`contested` mark. Additive only — a new optional field, never a changed or removed one. 2. A row under
a `kg_contradiction_blocks` row with `status <> 'justified'` KEEPS HIDING. Un-hiding a human-resolved
block is a change to what a serving surface returns, which is a contract change nobody asked for. Do
NOT implement it in this feature. What you DO add is reportability: the count and the reason
reachable through the existing surfaces, so absence stops being silent without becoming a disclosure.
3. Consequence to state in the document: this feature makes "why is this absent" answerable. It does
not make absent rows visible. Write that limit down as a limit, not as a defect.``

**L9** (T4a/T2/T3/T4b/T5, convention gate — measured, and each item resolves an open question the
implementation must not reopen):

- Three files for one index, not one: the migration, the `schema.sql` mirror, and a `SCHEMA_FILES=(...)`
  registration in `scripts/apply-schemas.sh`. `packages/llmwiki-kg/ts/src/testing/per-run-database.ts`
  parses that list (`:257-261`); nothing discovers files.
- No gate detects a forgotten registration: `test/schema/merge-union-registry.test.ts:29` records that
  whole-registry membership "has no witness to assert against in this repository".
- `scripts/schema-parity-check.ts` does NOT catch a missing index (`:57-58`), so a catalog test is the
  only witness. Precedent: `packages/llmwiki-kg/ts/src/schema-kg-retirement.test.ts`.
- The additive-payload rule, verbatim from `docs/mcp-payload-pins.md`: "an additive change is not a
  one-file edit and not even reliably a two-file edit: it is the producer plus EVERY exact pin that
  covers that shape" and "Do not relax the pin to `toMatchObject`, `objectContaining`,
  `expect.anything()` or `expect.any(Array)`."
- `list_contradiction_verdicts` has NO projection mapper: `mcp/contradiction-verdicts.ts` serialises
  the rows `asStoredVerdict` produces, because "a projection would be a second definition of the row"
  (`:18`). The HTTP twin shares that mapper — `routes/stacks-contradiction-verdicts.ts:25` imports it —
  so one edit covers both transports.
- Tests are UNIT tier, on `perRunDatabase`; MCP tests use `connectMcpClient` and `payloadOf` from
  `mcp-harness.js`, HTTP tests use supertest and assert `expect(response.body).toEqual(twin)`
  (`routes/stacks-contradiction-verdicts.test.ts:154`).
- "Not justified still hides" is ALREADY pinned on all five surfaces at
  `routes/quarantine-filter.test.ts:174-191`. The fail-closed unknown-status arm has NO witness
  (`core/lint/contradiction-quarantine-filter.ts:36-37`), and `kg_contradiction_blocks.status` has no
  CHECK by design. That uncovered arm is the new guard.
- Anchors from the ruling re-resolved against the tree before citing, three of them off by a few lines
  and written here at their measured positions: the fail-closed statement is
  `contradiction-quarantine-filter.ts:36-37` (given as `:44-46`, which is the tenancy prose); the
  SCHEMA_FILES parse is `per-run-database.ts:257-261` (given as `:36-39`, which is the doc block that
  states the list is parsed); and the pin count in `mcp/contradiction-verdicts.test.ts` is ONE key-set
  pin (`VERDICT_KEYS`, defined `:79`, asserted `:204`), not two — no other assertion in that file pins
  the key set.

**L9 addendum (T4a, after the index landed).** L9's "Three files for one index" was written before the
DDL existed and undercounts: the unit lands TWO indexes, `idx_cases_claim_a` / `idx_cases_claim_b`
(`packages/llmwiki-kg/db/migration_contradiction_case_claim_indexes.sql:57-58`), so "three files, two
indexes" is the measured form. The "three files" half is correct and unchanged.

**L10** (T4a, worker): the index migration landed, and it corrects the predicate T2 inherits from
M4. M4 recorded `cast(claim_a_id as uuid) = ontology_relationships.id` as the join. THAT FORM IS
REJECTED for implementation. Two independent reasons, and both must be stated because either alone
would not settle it: (1) a cast on the indexed COLUMN makes the expression non-sargable, so no btree
index on `claim_a_id` can serve it and PostgreSQL falls back to the sequential scan M5 measured —
which would defeat T4a entirely, since the index is the whole point; (2) `cast(x as uuid)` THROWS on
any stored value that is not a valid uuid, and the column is deliberately `text` (`schema.sql:892-893`),
so a read path must not acquire a data-dependent runtime error from a value it merely stored. The
implemented form is text equality against the rendered uuid — `claim_a_id = ontology_relationships.id::text`,
and the same for `claim_b_id` — which is the same comparison, index-usable, and cannot throw. The cast
goes on the UUID side, never the text side. T2's join must use this form.

Three files and TWO indexes — the first two discovered by no gate, the third witnessed by the pin below:
the new `packages/llmwiki-kg/db/migration_contradiction_case_claim_indexes.sql` (`create index if not exists`
only, header quoting `migration_kg_retirement.sql`'s "MIRRORED FROM ... Keep both in step" and
`migration_claim_supersession.sql`'s no-op idempotency statement); the MIRROR beside
`idx_cases_stack_state` in `packages/llmwiki-kg/db/schema.sql`; and the registration inside
`SCHEMA_FILES=(...)` in `scripts/apply-schemas.sh`, immediately after
`migration_contradiction_registry.sql`, with a comment naming that dependency. The two indexes are
`idx_cases_claim_a` / `idx_cases_claim_b`, both `(stack_id, <claim column>)` — `stack_id` LEADS, the
same shape and the same reason as `idx_assessment_cache_claim_a` / `_claim_b` on the sibling cache
table, so each of the two indexes serves the Stack predicate and the claim predicate together.
`idx_cases_stack_state` is NOT replaced: the change is additive.

Registration is witnessed by a PIN, not by observation, and the correction matters because the first
version of this entry claimed the opposite. What the ALONE-application probe isolates is the migration
FILE — apply it alone, twice, to a throwaway database and both indexes appear — and NOT the
registration. And an index found in a runner-built database is NOT evidence that the registration works
at all: `packages/llmwiki-kg/db/schema.sql` is itself an entry of `SCHEMA_FILES=(...)` and carries the
same statements as their mirror, so `pg_indexes` on a per-run database is satisfiable by EITHER path.
Measured on a scratch copy by an independent verifier: delete both mirrored `create index` lines from
`schema.sql` while keeping the registration and the catalog test still reports `3 passed, exit 0`;
delete the registration too and it reports `2 failed | 1 passed`, `expected [] to deeply equal [ …(2) ]`.
The registration is therefore witnessed the one way THIS repository can witness an entry — by name, in
`test/schema/merge-union-registry.test.ts`, whose own header states that ordinary unpinned membership
"has no witness to assert against in this repository" and whose `PINNED_SCHEMA_FILES` list now carries
this file (`CASE_CLAIM_INDEXES`); deleting its line from `SCHEMA_FILES=(...)` in a scratch copy and
pointing `LLMWIKI_SCHEMA_RUNNER` at that copy makes the pinned-membership case FAIL, which is the proof
the observation could never give. RED was observed BEFORE the DDL: exit 1, 2 failed / 1 passed,
the assertion being `expected [] to deeply equal [ …(2) ]` on `select indexdef from pg_indexes where
schemaname = 'public' and indexname in ('idx_cases_claim_a', 'idx_cases_claim_b')`, plus the expected
ENOENT for the not-yet-written migration file. GREEN after the DDL: exit 0, `Tests 3 passed (3)`.
Idempotency is proven the way an operator meets it — the migration is re-applied TWICE and the
`contradiction_cases` catalog snapshot must be byte-identical — and the additive guard pins
`idx_cases_stack_state`'s exact `indexdef` so a later "cleanup" cannot replace it. Commands:
`npx vitest run src/schema-contradiction-case-claim-indexes.test.ts` in `packages/llmwiki-kg/ts`
(RED then GREEN); `npx vitest run test/schema/merge-union-registry.test.ts` (18 passed, the pin) and
`test/schema/tenant-registration-coverage.test.ts` (2 passed) for the registry edit. The migration file
was also applied ALONE, twice, to a throwaway database (`create index` skipped on the second pass) and
both indexes appeared, which isolates the file from the `schema.sql` mirror.

CORRECTION (L18): this entry counted THREE files, and the mirror pair is not (the new file,
`schema.sql`). `schema.sql` is ALSO paired with the PRE-EXISTING topic migration
`migration_contradiction_registry.sql`, which must carry the same two `create index if not exists`
statements, because a fresh database applying only the registered file set reaches the catalogue
through that file. `idx_cases_claim_a` / `idx_cases_claim_b` are now declared there too, beside
`idx_cases_stack_state`, with a comment naming both other copies.
Risk: item 1 — a migration on live data shape.

**L11** (manager, verbatim — the ruling on four decisions, and it CHANGES S1, T2, T4b and T5 and adds
T4c and T4e):

- ``STOP ACCEPTED. All three findings stand. You were right to refuse a mark that never fires — a green
  over an unwritten table is the same class as a green over zero files, and shipping it as satisfied
  would have been the defect, not the fix.``
- ``DECISION 1 — option (a) APPROVED. Your framing is the answer and it goes into the document
  VERBATIM: 'the derivation needs an anchor, and the anchor does not exist.' … the 'no claim store'
  argument forbids duplicating the ASSERTION — subject, predicate, object, force. A foreign key naming
  the row that already holds the assertion is PROVENANCE. Storing 'which two rows did the judge
  compare' is not storing the judgement twice; it is recording what the judgement was about. Without
  it the verdict is an assertion with no referent.``
- ``And you found the stronger reason yourself: the writer HELD the pair at :316 and discarded it one
  line later, while assess.ts:358-359 already carried claimAId/claimBId. Option (b) would re-derive,
  from an unversioned composite string that is ambiguous when two edges share from/type/objects, a fact
  that was in hand. Re-deriving a discarded fact is strictly worse than recording it.``
- ``DECISION 2 — finding 2 is a scope change AND a separate defect. Do both, separately. 1. In this
  feature: the mark sources from kg_contradiction_verdicts, the table production actually writes.
  contradiction_cases is OUT as a source. Your T4a indexes (6d677562) stay — they are correct and
  necessary under either route. 2. NOT in this feature: that resolve_contradiction
  (mcp/contradiction-tools.ts:154) and the whole case-store path operate on a table production never
  populates. That is its own defect with its own number, and fixing it here would let a surface change
  carry an architecture change. Record it in the document's limits with the two anchors above, as a
  named open defect, not as a note.``
- ``DECISION 3 — T5 redefined, and it must fail loudly. Counts over contradiction_cases are gone with
  the source. T5 reports over kg_contradiction_verdicts, states its population explicitly in the
  output, and FAILS LOUDLY when the population is zero. Zero rows read is not zero contradictions. A
  count that cannot distinguish 'I found none' from 'I read nothing' is the false-green class, and this
  repository has paid for it before.``
- ``DECISION 4 — the entity half of T4b closes as UNBUILDABLE, with the reason. contradiction_cases has
  no entity column and a claim id is an edge id. Do not invent a column so a task can be checked off.
  Close it with the measured reason in the document. A task that cannot be done is recorded as
  undeliverable, never as delivered — the two must be distinguishable to the next reader.``

**L12** (T2/T3/T4b/T5, measured — the fourth premise to fall, and the reason T2 was re-specified rather
than built):

- `kg_contradiction_verdicts` (`schema.sql:1164-1179`) has 14 columns and NO claim id — `stack_id`,
  `candidate_key`, `kind`, `rule`, `classification`, `severity_band`, `confidence`, `sufficiency`,
  `explanation`, `became_finding`, `finding_id`, `runs`, `first_seen_at`, `last_seen_at`, PK
  `(stack_id, candidate_key)`. Only `candidate_key` could carry identity, and it does not.
- The two key derivations DIFFER. `pairKey` (`core/contradiction/candidates.ts:231-241`) builds a
  plaintext composite of entity ids (`stackId|fromEntityId|type|objectA|objectB`, plus a force suffix
  when both objects are equal); `contradictionKeyOfIdentities`
  (`packages/foundation/src/contradiction-key.ts:95-98`) returns `cck:` plus the first sixteen hex of a
  sha256 over the sorted EDGE ids. So two edge pairs sharing the same subject, predicate and objects
  share ONE `candidate_key` and have TWO `contradiction_key`s.
- There is therefore NO stored route from a served verdict to a claim id: no foreign key, no shared
  key, no lookup table. Commands: `sed -n '1160,1182p' packages/llmwiki-kg/db/schema.sql`,
  `sed -n '228,244p' packages/llmwiki-kg/ts/src/core/contradiction/candidates.ts`,
  `sed -n '90,100p' packages/foundation/src/contradiction-key.ts`.
- `contradiction_cases` has no production writer: `openCase` (`core/registry/case-store.ts:110`) is
  exported at `core-index.ts:304`, called only by `core/registry/case-harness.ts:190`, and
  `routes/ingest/compile-stages.ts:172` writes verdicts and never a case.
- The claim pair WAS in memory at `semantic-contradiction.ts:345` and was discarded there: `verdictOf`
  reads `candidateKey: row.candidate.key` and nothing else from a candidate that holds `touchedEdge`
  and `peerEdge` (`core/contradiction/types.ts:80-87`), while `core/semantic/assess.ts:358-359` had
  already put `claimAId` / `claimBId` on the assessment.

**L13** (T4c, worker): the verdict now has an anchor, and it is NULLABLE with NO foreign key — both
by decision, and both stated in the migration header rather than left to be inferred.

- NULLABLE: every verdict row written before this migration has no referent and a backfill is NOT
  authorized, so `not null` would either fail on those rows or force an invented claim id. A NULL
  anchor is a FACT about the row ("this verdict predates the anchor"), to be rendered as UNKNOWN by
  the surface T2 builds, never as an absent claim.
- NO FOREIGN KEY: a verdict must OUTLIVE the edge it judged. `on delete cascade` would erase the
  record of a judgement when the asserted row is retired; `on delete restrict` would block retiring
  a contradicted edge, which is the one thing the retirement path must be able to do. The column is
  bare `text`, exactly as `finding_id` on the same table is bare `text` with no key declared.
- The two indexes were ALSO added, on instruction, and the reason is T4a's, one table over: the
  derived mark (T4b) resolves for each served row WHICH verdicts judged it, which is a lookup by
  claim id per served row. Indexing `contradiction_cases` while leaving the table production
  actually writes unindexed would reproduce the sequential-scan-per-served-row defect T4a exists to
  prevent. `idx_verdicts_claim_a` / `idx_verdicts_claim_b`, both `(stack_id, <claim column>)`, are
  the same shape as T4a's `idx_cases_claim_a` / `_b`, with `stack_id` leading for the same reason.
- Five files, three of them the T4a convention: the new
  `packages/llmwiki-kg/db/migration_contradiction_verdict_claim_anchor.sql`; the MIRROR beside the
  `kg_contradiction_verdicts` RLS block in `packages/llmwiki-kg/db/schema.sql` (`:1194-1203`, the
  comment that opens it, "Mirrors `migration_contradiction_verdict_claim_anchor.sql`"); the
  registration in `SCHEMA_FILES=(...)`
  in `scripts/apply-schemas.sh` (`:165`, immediately after `migration_contradiction_verdicts.sql`,
  the comment naming that dependency); the pin `VERDICT_CLAIM_ANCHOR` in `PINNED_SCHEMA_FILES` in
  `test/schema/merge-union-registry.test.ts` (`:175`); and the catalog test
  `packages/llmwiki-kg/ts/src/schema-contradiction-verdict-claim-anchor.test.ts` (178 lines, four
  cases: the two columns' `text`/`YES`/no-default shape from `information_schema.columns`, the two
  indexes' `indexdef` from `pg_indexes`, the fourteen pre-existing columns in declaration order plus
  `PRIMARY KEY (stack_id, candidate_key)`, and a double re-apply with a byte-identical catalog
  snapshot).
- RED then GREEN, observed. The database came from the repository's own root harness
  (`npx vitest run <path>` from the repo root, which starts the pgvector container through
  `test/global-setup.ts` and publishes `LLMWIKI_TEST_DATABASE_URL`; the package-local config has no
  such setup and refuses with ECONNREFUSED on 5434 — the same refusal the T4a test gives there, so
  the package-local command is not the witness). RED was taken with the pre-change state restored in
  place (mirror and registration at `HEAD`, migration file absent) and reported `3 failed | 1 passed
  (4)`, exit 1: `expected [] to deeply equal [ { …(4) }, { …(4) } ]` for the columns, `expected [] to
  deeply equal [ …(2) ]` for the indexes, and the expected ENOENT for the not-yet-existing migration
  file — the additive guard (fourteen columns plus the key) passed on the base schema, which is what
  proves it is an additive guard. GREEN after the DDL: `4 passed (4)`, exit 0. The pin was proven to
  bite on a scratch copy outside the worktree: with the registration line deleted and
  `LLMWIKI_SCHEMA_RUNNER` pointed at that copy, `test/schema/merge-union-registry.test.ts` reports
  `1 failed | 18 passed`, `… is missing from SCHEMA_FILES in /tmp/t4c-runner-*.sh`; unmodified it is
  `19 passed` (the 18 recorded at L10 plus this entry), and
  `test/schema/tenant-registration-coverage.test.ts` is `2 passed`.

  CORRECTION (L18): the five files are five surfaces, and the MIRROR PAIR is not (this file,
  `schema.sql`). `schema.sql` is also paired with the PRE-EXISTING topic migration
  `migration_contradiction_verdicts.sql`, which now carries the same four statements — both
  `add column if not exists` and both `create index if not exists` — because a database that applies
  only the registered file set never runs this file's own statements twice and never runs
  `schema.sql` at all. This file stays the UPGRADE path; the topic migration carries the shape for a
  fresh database.
  Risk: item 1 — a migration on live data shape, and this one adds COLUMNS plus indexes.

**L14** (T2, worker): the verdict now names the two rows it judged, and a NULL anchor has two
readings that the payload keeps apart. Both halves are in one change, because an anchor nothing
writes and a served value no writer fills are the same false green.

- **The fill is KIND-CONDITIONAL, and only `edge-pair` may carry an anchor.** The three kinds are
  `edge-pair`, `node-node`, `node-ontology` (`STORED_KINDS`,
  `core/lint/contradiction-verdict-store.ts`). `row.kind === "edge-pair"` narrows
  `BilledEvaluation.candidate` to `ContradictionCandidate` (`core/contradiction/types.ts:80-87`), so
  `verdictOf` (`core/lint/semantic-contradiction.ts`, through the new `claimPairOf`) fills
  `claim_a_id` = `touchedEdge.id` and `claim_b_id` = `peerEdge.id` — the compiler's narrowing, no
  cast, no property probe — and writes `NULL` for both node passes. The order is the candidate's,
  touched first, and deliberately NOT canonicalised: `contradiction_cases` is where a pair is
  ordered, and this column records which rows were held.
- **The assessment's `claimAId` / `claimBId` are not that fact, and copying them would have been the
  defect.** `core/semantic/assess.ts:358-359` carries those two ids, but for the node passes they
  hold an `ontology_entities` id (`nodeClaimOf`) and the literal `class:<Name>`
  (`node-candidates.ts:213`), because `evaluate.ts:604` assesses `candidate.left` / `candidate.right`.
  Measured, not assumed: the ids are kind-dependent, so the fill reads the candidate's edges instead.
- **Why that mistake would have been invisible.** `claim_a_id` is bare `text` with NO foreign key and
  NO CHECK, deliberately (`schema.sql`, the `migration_contradiction_verdict_claim_anchor.sql`
  mirror: `on delete cascade` erases a judgement when its row retires, `on delete restrict` blocks
  retiring a contradicted edge). Nothing in the database would have refused an entity id or a
  `class:` string, it joins to NOTHING, and the read would have rendered it as a false ABSENCE —
  undetectable from the payload, and the exact class of defect this feature exists to close.
- **Two distinct NULLs, one discriminator.** `claimAnchor` is `claim-pair` (both anchors recorded),
  `not-a-claim` (`kind` is a node pass: the verdict's subject is not a claim, a STATED fact) or
  `unrecorded` (`edge-pair` with a NULL anchor: every row written before T4c, an UNKNOWN). Both
  non-pair states keep `claimAId` / `claimBId` as `null`, so the discriminator is the only thing that
  stops one reading as the other, and `claimA` / `claimB` are `null` for both node states — never an
  empty claim or a zero that answers a question nobody asked. An `edge-pair` row with HALF a pair is
  `unrecorded` too: half a pair is not a pair.
- **Per-claim resolution.** For a recorded pair, `claimA` / `claimB` carry `resolution: "stated"` with
  `statement`, `polarity` and `modality`, or `resolution: "unknown"` with all three `null` when the
  anchored row answers nothing. A verdict whose anchor names a retired claim is still SERVED; only
  that claim reads unknown. The force served is the NORMALIZED force (`normalizeEdge`), i.e. the one
  the classifier read, so a row stating no force reads as `positive` / `asserted` rather than giving
  the wire a second reading of absence; there is no scalar confidence on a claim object.
- **The predicate and the read.** `relationship.id::text = any($1::text[])` scoped by
  `relationship.stack_id`, one statement for every anchor of the Stack — never one per claim — with
  `toPostgresArrayLiteral` binding and the cast on the UUID side, exactly as L10 requires, so it
  cannot throw on a stored value that is not a uuid. `retirementClause("relationship")` is spliced
  like every other read of the table: a retired row is absent as if deleted, which HERE means the
  claim reads `unknown` while its verdict is still served. Measured note: the indexes
  `idx_verdicts_claim_a` / `_b` serve the REVERSE lookup (claim -> verdicts, T4b's mark) and cannot
  serve verdict -> claim, whose witness is `ontology_relationships`' own primary key; the text
  equality is kept anyway because it is the form that cannot throw.
- **RED then GREEN, observed.** RED before any source edit: `9 failed (9)`, exit 1 — every case
  failing on the missing key (`expected undefined to be 'claim-pair'`, `… 'not-a-claim'`,
  `… 'unrecorded'`, and one `Cannot convert undefined or null to object` on the claim key list).
  GREEN after the change: `Test Files 3 passed (3)`, `Tests 19 passed (19)` over
  `mcp/contradiction-verdict-claims.test.ts` (9), `mcp/contradiction-verdicts.test.ts` (7) and
  `routes/stacks-contradiction-verdicts.test.ts` (3); `corepack pnpm exec tsc --noEmit` exits 0. The
  guards the change does not touch stay green: `mcp/contradictions.test.ts` (5),
  `routes/stacks-contradictions.test.ts` (1), `routes/quarantine-filter.test.ts` (10 at this
  measurement, 11 at this commit) — the last is the mandated "a block whose status is not
  `justified` still hides" guard, and the guard itself is unchanged; the FILE grew by one case
  after this run, T4b's fail-closed `escalated` case being the eleventh (L20). The write
  path's own suite, `routes/ingest/compile-contradiction-verdicts.test.ts` (5), is green unchanged.
  Every count in this bullet is the run at this measurement and three of them were superseded by
  later units, recorded rather than swapped: the claim suite 9 -> 12 and the verdict reader 7 -> 8
  (L15), and the quarantine filter 10 -> 11 (T4b, L20). At this commit the same seven files report
  12, 8, 3, 5, 1, 11 and 5, in the order this bullet names them.
- **Order is not pinned as identity.** Which edge retrieval STARTS from depends on the change set's
  own id order, so the tests pin the pair (both statements, both ids) and the id-to-statement mapping
  through the graph render payload, never "a before b". That is not a relaxation: every assertion is
  still an exact `toEqual` against real values.
- **Every exact pin carries the new keys.** `VERDICT_KEYS` in
  `mcp/contradiction-verdicts.test.ts` (list and assertion) grew by the five keys in the mapper's own
  order, the twin equality in `routes/stacks-contradiction-verdicts.test.ts` gained the anchor's real
  values, and `docs/mcp-payload-pins.md` records the shape in its own section ("A NULL anchor has two
  meanings, and one field cannot carry both"). No `toMatchObject`, no `objectContaining`, no
  `expect.anything()`, no `expect.any(Array)`. `docs/kg-mcp.md` also describes this tool, and it is
  updated in the same unit.
  `docs/kg-mcp.md` was updated in this same unit (its `list_contradiction_verdicts` section), after a
  grep found exactly ONE payload field list there — the "Every column the row holds is served"
  paragraph — so the record and the shipped keys cannot disagree; its one adjacent sentence about the
  read composing nothing was refined in place, and no second list existed for the HTTP twin. Three
  guard cases were added after independent verification — a half-filled pair, a non-uuid anchor and a
  node kind carrying two real ids — because a future rule that checked only whether `claim_a_id` held
  a value would satisfy the earlier suite while breaking the invariant that a node id can never be
  read as a claim. `pnpm run lint` then caught two `describe` callbacks over the 40-line cap that
  every earlier measurement missed because only `it` bodies were measured, and they were split into
  one-rule blocks in a follow-up commit because amend is forbidden.
  Risk: item 3 — the payload is pinned.

**L15** (T3, worker): a served verdict now reaches the DOCUMENTS that stated each claim, and an
attribution nobody recorded reads UNKNOWN. Measured first, because the shape follows from the
measurement rather than from taste.

- **`detached_at` HAS a writer and is operational — it is not an informational column.** Measured:
  the table block (`schema.sql:1324-1330`) declares four columns — `relationship_id` uuid not null
  `references ontology_relationships(id) on delete cascade`, `document_id` uuid not null
  `references stack_documents(id) on delete restrict`, `stack_id` uuid not null `references
  stacks(id) on delete cascade`, `contributed_at` timestamptz not null default now() — with primary
  key `(relationship_id, document_id)` at `:1329`; `detached_at timestamptz` arrives through the
  GROUP 19 mirror (`schema.sql:1579-1580`, `add column if not exists`) and is declared inline at
  `packages/llmwiki-kg/db/migration_relationship_source_documents.sql:70`; the two constraints naming `stack_documents`
  are `relationship_source_documents_document_id_fkey`, `on delete restrict`, in the create-table
  form (`schema.sql:1326`) and in the GROUP 19 drop-then-add mirror (`:1592-1595`). The COMMAND that
  closes an attribution is `kgEvents.detachDocumentAttributions`
  (`core/kg-events/attribution-detach.ts:111`, emitting one `DocumentDetached` per row), reached from
  `forgetDocumentRows` (`core/document-consolidation.ts:629`) and from the per-document route through
  `forgetDocumentRow` (`:661`), and the WRITE is the projection's: `applyClosures`
  (`core/kg-events/live-projection.ts:200`, `:209` `set detached_at = ${claim.closedAt}`). Quoted
  meaning (`packages/llmwiki-kg/db/migration_relationship_source_documents.sql:48-51`): "when this document STOPPED being
  a source of the edge, or NULL while it still is (S21, S21a). The row is closed by a mark and never
  erased, and the reads that serve attribution filter it". So a detached row is a RETRACTED
  attribution, never evidence of support, and the existing retirement rule agrees: it splices
  `openSupportClause` (`core/source-forget.ts:112-114`, `support.detached_at is null`) into both arms
  of `relationshipSupportedOnlyBy` (`:162-184`), whose own header says "An edge with NO
  `relationship_source_documents` rows satisfies neither clause, which is what makes a pre-existing or
  unattributed edge UNKNOWN rather than unsupported". DECISION FORCED: the evidence read filters
  `detached_at`, and it splices `openSupportClause` rather than re-spelling the predicate, so the
  served evidence and the retirement rule cannot disagree about what support is. A claim whose every
  row is closed therefore reads UNKNOWN — zero OPEN rows is the same absence the hard rule speaks
  about — and the same filter is what keeps a FORGOTTEN document off the payload, because forgetting
  closes the attribution in the same command that marks the document.
  MEASURED and also deciding the shape: `stack_documents` (`schema.sql:41-76`) carries `id`,
  `stack_id`, `filename`, `storage_path`, `size_bytes`, `content_type`, `source_hash`, `truncated`,
  `original_length`, `audit`, `ingested_at` plus the appended `superseded_at` / `superseded_by` /
  `superseded_reason` (`:764-766`) and `forgotten_at` (`:1628-1629`). Served: `documentId`,
  `filename`, `storagePath`, `sizeBytes`, `contentType`. The SUPERSESSION triple is NOT served and
  NOT filtered, because no path writes it — `core/kg-events/column-policy.ts:203` classifies
  `superseded_at` as `ceases-to-be-stored`, "nothing states it today and nothing will" — and a
  permanently null field on the wire is noise wearing the shape of a measurement. `source_hash`,
  `audit`, `truncated`, `original_length` and `ingested_at` are extraction internals or clocks the
  evidence question does not ask.
- **The shape is a COLLECTION on the CLAIM, and it is ADDITIVE.** Each claim object gained one key,
  `evidence: { resolution, documents }`, where `resolution` is `"stated"` or `"unknown"` and
  `documents` is the list above, or `null`. It lives on the claim and not on the verdict because the
  hop is edge level: `relationship_source_documents` is keyed `(relationship_id, document_id)`, so
  ONE claim may cite MANY documents and a single-document field would answer one source for a claim
  two sources stated. No verdict-level key was added, added up to and including the pin in
  `mcp/contradiction-verdicts.test.ts` (`VERDICT_KEYS` is unchanged; the claim shape is pinned by the
  new `CLAIM_KEYS`).
- **UNKNOWN is a NAMED state, and an empty array is a RED.** The rule is the schema's own
  (`schema.sql:1318-1323`, quoted in T3 above): absence is UNKNOWN, never "unsupported". An edge
  written before the table existed, or by a path holding no document, has ZERO rows, so `[]` there
  would be a count nobody took — the false-green class this feature exists to close. `documents` is
  therefore WITHHELD (`null`) rather than emptied, beside `resolution: "unknown"`, and the two
  signals agree. The two resolutions are INDEPENDENT, and that is the whole point: a claim the graph
  still states reads `claimA.resolution: "stated"` with `evidence.resolution: "unknown"` whenever its
  support was never recorded, which is the exact combination no earlier surface could express.
  A caller's `documents ?? []` converts "not measured" into "measured zero" and typechecks, so the
  test pins `{ resolution: "unknown", documents: null }` exactly (`mcp/contradiction-verdict-evidence.test.ts`),
  never `not.toBeDefined()` or a truthiness check.
- **ONE statement per table for the whole page.** `readClaimDocuments`
  (`core/lint/contradiction-verdict-store.ts`) joins `relationship_source_documents` to
  `stack_documents` ONCE for every anchored claim of the Stack, with
  `support.relationship_id::text = any($1::text[])` — text equality against the rendered uuid, the
  cast on the UUID side, so it is index-usable and cannot throw on a stored value that is not a uuid
  (L10) — scoped by `support.stack_id` AND by `document.stack_id`, the second scope being what keeps
  a sibling tenant's filename off this payload. No cast touches a text column and nothing is written:
  every hop was already populated (M3).
- **RED then GREEN, observed.** RED before any source edit: `Test Files 1 failed (1)`,
  `Tests 7 failed | 1 passed (8)`, exit 1 — the six rule cases (two documents, zero rows, a
  detached document, a claim whose only document was detached, one claim in two verdicts, a foreign
  Stack's document) plus the HTTP twin, every one of them on the missing key (`expected undefined to
  deeply equal { resolution: 'stated', …(1) }`), while the PRESERVE case ("a node verdict gains no
  evidence") already passed, which is what makes it a guard rather than a restatement. GREEN after
  the change: `Tests 8 passed (8)` — and 9 at this commit, because the corrective round recorded at
  the end of this same entry added the ROUTE-level unknown-state pin to that file; the 8 is the run
  taken BEFORE that case existed, not a miscount. The additive change then broke exactly the five exact pins that restate the
  claim object — every one updated with the new key's REAL value, none relaxed: the claim objects and
  the claim key list in `mcp/contradiction-verdict-claims.test.ts` (12 passed) and the claim key
  lists in `mcp/contradiction-verdicts.test.ts` (8 passed), whose `compiledStack` now also returns
  the document id the compile attributed the edges to, plus the twin equality in
  `routes/stacks-contradiction-verdicts.test.ts` (3 passed). `routes/quarantine-filter.test.ts`
  stays green unchanged at 11 passed at this commit and was 10 when this unit measured it — T4b's
  fail-closed `escalated` case is the eleventh and landed after this run, so neither the measurement
  nor the guard was wrong (L20) — it is the mandated "a block whose status is not `justified`
  still hides" guard. `corepack pnpm run typecheck:kg` exits 0, "778 files checked; 0 diagnostics
  baselined across 0 entries … no regression".
- **The house limit caught this unit in the act, again.** `corepack pnpm run lint` (exit 1) first
  reported THREE violations attributable to this change and none of them was an `it` body: the file
  `mcp/contradiction-verdict-claims.test.ts` over `max-lines` (409 > 399), the `describe` titled "the
  verdict reader serves every column a row holds" in `mcp/contradiction-verdicts.test.ts` (51 lines)
  and the `describe` titled "GET /stacks/:stackId/contradiction-verdicts" in
  `routes/stacks-contradiction-verdicts.test.ts` (41 lines) — every one of them the ENCLOSING arrow,
  exactly the shape L14 recorded. Fixed by pinning the claim key set in one named
  `CLAIM_KEYS` list, moving the evidence case into its own `describe`, and compacting the expected
  evidence helper; the re-run reports ZERO violations in any file this unit touched, and the ten it
  does report are the pre-existing population in files this unit does not touch
  (`core/document-consolidation.ts` ×2, `core/kg-events/flip-certificate.ts` ×2,
  `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`,
  `core/source-forget.test.ts` ×2, `routes/reclassify/reclassify.test.ts`,
  `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`).
  THE LIMIT IS ONLY HALF OF THAT SENTENCE'S EVIDENCE, and the other half is a lesson: the two
  `describe` callbacks were first recorded here by LINE NUMBER inside
  `mcp/contradiction-verdicts.test.ts` and `routes/stacks-contradiction-verdicts.test.ts`, and BOTH
  numbers were already false by the end of the same unit — the lint fix itself added helpers above
  them, so the first of the two now lands on the closing `});` of a `beforeEach` rather than on a
  `describe` at all. A record that cites a line into a file its own fix rewrites decays before it is
  even committed, so both are named by their TITLE and the file, which is what `docs/AGENTS.md`
  ("Citations") asks for: quote the heading or name the structure, and reserve `path:line` for a
  construct that is stable while prose is not.
- **The record moved with the behaviour.** `docs/mcp-payload-pins.md` gained the section
  "ABSENCE IS UNKNOWN, NEVER \"UNSUPPORTED\": a claim's evidence is a named state and a list", and
  `docs/kg-mcp.md` extended its `list_contradiction_verdicts` section in that section's own idiom,
  both citing living documents by `path (section)` and code by path. ONE corrective round followed,
  and it is recorded here because it is the same hazard twice: a `path:line` this entry itself made —
  the `describe` callback it originally named by number in `mcp/contradiction-verdicts.test.ts` — was
  invalidated by our OWN lint-fix commit, which added helpers above it, so that citation was
  re-pointed to a named structure (path plus the `describe` title) rather than to a number, and the
  HTTP transport's unknown-state pin was added because mutating `UNKNOWN_EVIDENCE.documents` to `[]`
  escaped every route assertion on the twin equality, which compares the two transports and therefore
  let both be wrong together.
  Risk: item 3 — the payload is pinned.

**L16** (T4b, worker): the render payload now states what a served edge was judged to be, and how
many rows of the STACK a non-justified block is holding. Both members are derived at read time and
both are ADDITIVE.

- **Only `contested` is an assertion, and absence of a verdict is UNKNOWN, not clean.** The linter
  buys one evaluation per CANDIDATE PAIR, so `kg_contradiction_verdicts` holds a row only for a pair
  that was actually judged. An edge with no row naming it was therefore either never considered or
  considered and found compatible, and nothing in this tree can tell those apart. The mark is a NAMED
  state — `{ resolution: "contested", rules }` or `{ resolution: "unknown" }` — and `"uncontested"` is
  emitted nowhere; the tests assert both the exact object and the absence of that string from the
  whole payload, so a `?? { resolution: "uncontested" }` default fails rather than ships.
- **A compatible verdict is not an assertion either, and this is the one judgement the brief left
  open.** MEASURED, and it is why the mark filters on `classification`: `semantic-contradiction.ts`
  writes a verdict for every BILLED evaluation (`row.reported` decides the FINDING, not the row), so
  a pair the classifier called `compatible` leaves a verdict row behind. Matching on the claim id
  alone would then have stamped `contested` on an edge whose only judgement found it clean — a false
  assertion, which is the same defect class as `uncontested` and forbidden by the same sentence
  ("only `contested` is an assertion"). The predicate filters by the reporting gate's own set — one
  member, `direct_contradiction` — which is IMPORTED from `core/contradiction/severity.ts`
  (`CONTRADICTORY_CLASSIFICATIONS`, exported in this unit so the serving surface classifies by the
  vocabulary the judgement uses). CORRECTION, with its reason: the first draft declared a local copy
  of that set while the constant was private, and review rejected it, because a second definition of
  a shared vocabulary agrees today and drifts the first time a classification is added with nothing
  failing. A clean evaluation of one PAIR is still not a clean EDGE (every other pair is
  unevaluated), so that case reads
  `unknown` as well; the two lies this forbids are `contested` and `uncontested`, and the test names
  the second one explicitly.
- **NODES CARRY NO MARK AT ALL (T4e).** A verdict anchors `ontology_relationships` rows and nothing
  else, so an entity mark would have to be inferred from incident edges — a claim the data does not
  contain. The guard asserts the node key list EXACTLY and `Object.hasOwn(node, "contested")` false,
  so the property is "absent", never "present and null". That guard PASSED on the pre-change tree,
  which is what makes it a guard rather than a restatement of the mark.
- **The withheld count is computed by the same predicate as the filter, and the two must stay in
  step.** `quarantineClause` is not edited, wrapped, relaxed or bypassed — `git diff --stat` over
  `core/lint/contradiction-quarantine-filter.ts` is empty. The summary read is its COMPLEMENT: the
  same three tables, the same `stack_id` scope, the same `finding_id` link and the same
  `status <> 'justified'`, selecting the rows the clause's `not exists` refuses. That choice of
  status predicate is also what keeps the summary honest about rows this build cannot explain: a
  status it cannot interpret stays hidden, so it must also be counted. The agreement is PROVEN by a
  case that lifts one hold and watches the rows and the count change in the same response — a
  summary computed by a second query would be free to disagree there, and that is exactly what it
  must not be able to do. Population, stated so the number cannot be misread: every held row of the
  Stack, NOT a diff against the page — a row the caller's `limit`, `min_confidence`, `accepted_only`
  or retirement would have excluded anyway is still counted, so the number can exceed what one
  filtered page would have shown.
- **The summary is answerable, not visible.** It names the FINDING id and the rule, never the row:
  no withheld id, label or type appears in the payload, and the test asserts the absent keys and the
  absent ids/labels explicitly. A client takes a finding id to `list_contradiction_blocks` and asks
  what is being held; the payload itself discloses nothing. `count` is DISTINCT ROWS while a reason
  is per judgement, so the reasons out-sum the count when one row is held twice — the row was
  withheld once and is attributable twice, and that is stated in the shape's own comment rather
  than left to be discovered.
- **A zero here is a measurement, not a fabricated one — the honest reading of T5's rule for this
  payload.** Every member is built inside the request transaction AFTER `resolveStackAuthority`
  succeeded, so a Stack that does not exist answers that resolver's `404` and never reaches the
  object; a served Stack always comes from a statement that ran. `0` therefore means "read and found
  none" and cannot mean "not read", which is why the counters are bare integers: an optional field
  would collapse the two back into one value, and that is the defect T5 forbids.
- **The fail-closed arm now has its witness, and the existing guard was cited rather than copied.**
  `router`/MCP `quarantine-filter.test.ts` already pins "a block whose status is not `justified` still
  hides" on all five surfaces ("keeps serving nothing on all five surfaces after the block is
  rejected"), so no second copy was written. The uncovered property was the unknown STATUS: the new
  case writes `status = 'escalated'` — outside `open | justified | rejected`, through the database
  because the only writer refuses it — and proves the row STILL HIDES on two of the surfaces, with a
  comment saying it fails closed BY DESIGN. It passed before the change as well, which is the point:
  the property was true and unwitnessed, not broken. A tenth case in the graph mark's own suite pins
  the COUNT under the same uninterpretable status — the edge stays hidden AND the summary still
  reports `{ count: 1, reasons: [{ finding_id, rule, count: 1 }] }` — because hiding without counting
  would be the false zero this feature removes; the suite is 10 cases and the four-file battery is
  38 passed.
- **Every exact pin on the graph payload was updated with its real value.** `GRAPH_KEYS` and
  `EDGE_KEYS` in `routes/stack-graph.test.ts` grew by the new members in declaration order and the
  exact edge object literal gained `contested: { resolution: "unknown" }` for a fixture that writes no
  verdicts. No `toMatchObject`, no `objectContaining`, no `expect.anything()`, no `expect.any()`. New
  cases live in `routes/stack-graph-contested.test.ts` rather than in the envelope suite, because
  every one of them needs a row of a different table and mixing them would make the payload pin depend
  on the contradiction subsystem in both directions.
- **RED then GREEN, observed.** RED with the pre-change `core/stack_graph.ts` restored in place and
  the new tests present: `Test Files 2 failed | 1 passed (3)`, `Tests 10 failed | 20 passed (30)`, exit
  1 — the eight mark/reportability cases plus the two updated pins, each on the missing member
  (`expected [ 'stack_id', …(4) ] to deeply equal [ …(5) ]`, `expected { …(7) } to deeply equal
  { …(8) }`). GREEN after the change: `Test Files 3 passed (3)`, `Tests 30 passed (30)`. The mandated
  battery `npx vitest run routes/quarantine-filter.test.ts routes/stack-graph.test.ts
  routes/stack-graph-health.test.ts` is `28 passed (28)` — the health report is untouched and
  unaffected, and it was MEASURED to be a different payload family: `mcp/graph-health.ts` and
  `core/health/report.ts` serialise aggregate AXES built by their own SQL under `core/health/*`, never
  `readStackGraph` and never `quarantineClause`, so `mcp/graph-health.ts` is deliberately NOT edited.
  `corepack pnpm run typecheck:kg` exits 0, "779 files checked; 0 diagnostics baselined across 0
  entries … no regression". `corepack pnpm run lint` exits 1 with TEN violations, all in files this
  unit does not touch (`core/document-consolidation.ts` ×2, `core/kg-events/flip-certificate.ts` ×2,
  `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`,
  `core/source-forget.test.ts` ×2, `routes/reclassify/reclassify.test.ts`,
  `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`) — ZERO attributable to any
  file this unit touched, and the one `max-lines-per-function` allowance inside
  `routes/stack-graph.test.ts` is the pre-existing baselined entry, count unchanged at 1.
  The contradictory-classification vocabulary is IMPORTED from `core/contradiction/severity.ts`
  (`CONTRADICTORY_CLASSIFICATIONS`, now exported) rather than restated, for the same reason the
  support predicate is imported from `core/source-forget.ts` instead of re-spelled: two definitions
  of one shared set agree today and drift later, and the drift here would be silent.
  Risk: item 3 — the graph payload is pinned.

**L17** (T5, worker): the derived veracity view is served on both transports, and a Stack with no
verdict row is REFUSED rather than answered a table of zeros.

- **The source is the verdict table, not the case table.** `contradiction_cases` has no production
  writer (the OPEN DEFECT at the top of this document), so `openCase`
  (`core/registry/case-store.ts:110`) is reached only by `core/registry/case-harness.ts:190` while
  `routes/ingest/compile-stages.ts:172` writes verdicts and never a case. A count over it would
  report zeros for a Stack nobody wrote — the precise false green this task exists to remove — so
  every figure is counted over `kg_contradiction_verdicts`, the table the engine fills.
- **The population is stated in the output, and the read is ONE statement.** `population` carries
  the table (`kg_contradiction_verdicts`), `verdictRowsRead` and a `label` saying what that number
  counted in words, beside the `stackId` the document is about. One `group by` over
  `kind, rule, classification, severity_band, has_null_anchor` produces the population and all
  three distributions together — a query per bucket would read the same rows three times and could
  disagree with itself. MEASURED, and reported rather than acted on: `kg_contradiction_verdicts`
  carries no index beyond its primary key `(stack_id, candidate_key)`, which already leads with
  `stack_id`, so the aggregate is a scan of THIS Stack's rows and no migration is proposed here.
  The vocabularies counted are the ones the row holds — `SemanticClassification`
  (`core/semantic/types.ts`, seven arms), `SEVERITY_BANDS`
  (`core/semantic/questions.ts`, `none`..`critical`) and the pass's own rule id (`ruleOf`,
  `core/lint/semantic-contradiction.ts`) — and a NULL judgement is counted under the bucket
  `unanswered` rather than dropped, because dropping it would make the buckets silently under-sum
  the population beside them.
- **The loud refusal, verbatim, on both transports.** For a Stack with ZERO verdict rows the tool
  answers `isError` with
  `No contradiction verdict rows were read for Stack '<id>' in kg_contradiction_verdicts: zero rows
  read is not zero contradictions.`, and the twin answers `409` carrying that same sentence in
  `detail` — `409` because the Stack exists and the ROWS are what refuse the answer (`404` would
  claim the Stack is missing, `200` would be the false green itself). The sentence is built once
  (`noVerdictRowsRefusal`, `core/lint/contradiction-veracity.ts`) and both transports take it from
  there, so they cannot drift. NO zeroed breakdown travels with either, which the tests assert by
  the exact body and by the absence of every key name from the refusal text. An ABSENT Stack keeps
  the resolver's own answer unchanged — `Error: Stack '<id>' not found` over MCP, the sibling
  routes' `404` over HTTP — because "there is no such Stack" and "there is nothing to count" are
  two facts.
- **No scalar, and what is served instead.** The document carries neither `confidence` nor
  `sufficiency` — not even averaged, since an average over rows whose `confidence` may be NULL is a
  number nobody gave — and the distribution over the existing `classification` is the answer
  instead, per S3 and L4. The anchor facts are three counts named apart rather than one number:
  `recordedPair` (both anchors stored, so the claim evidence reaches the row), `notEdgePair` (the
  node passes, anchorless BY DESIGN) and `nullAnchor` (every row without a recorded pair), with
  `nullAnchor + recordedPair = population` and `nullAnchor - notEdgePair` the part whose anchor
  was never recorded. The kind is narrowed through the store's own `storedKind`, now exported
  (`core/lint/contradiction-verdict-store.ts`), so this count and that reader can never disagree
  about what a pass is.
- **RED then GREEN, observed.** RED before any source edit: `Test Files 2 failed (2)`,
  `Tests 8 failed (8)`, exit 1 — the tool did not exist (`Unknown tool: contradiction_veracity`) and
  the route answered Express' own `404`. GREEN after the change: the MCP suite `5 passed (5)` and
  the twin suite `3 passed (3)`, `Tests 8 passed (8)`. The six required rules are one case each:
  population + three breakdowns with real values (whole-document `toEqual`), the anchorless counts
  cross-checked against the `claimAnchor` states a sibling reader serves, the exact key sets plus
  the absence of both scalar words from the serialised document, the loud refusal with its exact
  text and no breakdown, and the resolver's `404` sentence for an absent Stack; the twin suite adds
  `expect(response.body).toEqual(twin)` plus the `409` body. No `toMatchObject`, no
  `objectContaining`, no `expect.anything()`, no `expect.any()`.
- **Every pin the new NAME touches was updated, not bypassed.** A tool is an additive contract
  change, so the censuses grew by one: `mcp-tools.test.ts` (the registry-order array, `toHaveLength`
  15→16 twice and the prose), `mcp-transport.test.ts` (the `tools/list` array),
  `kg-app.test.ts` (`EXPECTED_TOOLS`), and the union inventory the spawned-image suites share,
  `test/mcp/union-inventory.ts` plus `test/mcp/no-graph-inventory.test.ts` (`GRAPH_ONLY_TOOLS`),
  which is where the union's NAME list is pinned.
- **CORRECTION, and the first draft of this bullet is kept as the falsified claim it was.** The
  draft said `mcp/flow-surface.ts` needed no edit because the register's completeness "is asserted
  in the other direction only", and that was FALSE. DECISION: the register DOES assert completeness
  in the missing direction too — `packages/api/src/parity/flow-surface-parity.test.ts`
  (`undeclaredToolProblems`) requires every registered tool to be either a flow operation's tool or
  an explicit out-of-flow entry, and `flow-surface-http-direction.test.ts` requires every live route
  to be a flow route or an out-of-flow route group. MEASURED before deciding, and the register's
  own precedent settled the shape: a DERIVED READ over rows the flow already produced is declared
  OUT OF FLOW — `list_link_candidates` is exactly that, with the reason "a read path over the rows
  the flow already produced, not a step" — so `contradiction_veracity` went to
  `KG_OUT_OF_FLOW_TOOLS` and its route to a new out-of-flow route group, rather than into the
  `contradiction_cases` operation, whose `HIGH` tier would have claimed a tier consumer this
  aggregate read does not have. The route group is declared in `flow-surface-out-of-flow.ts` and
  spliced in, because a group written inline pushed `flow-surface.ts` from 399 code lines to 400 and
  the house `max-lines` rule caught it; that module's header records the reason.
  CORRECTION, and the same hazard twice: the registry splice was ALSO the wrong shape on the first
  pass — a BARE IDENTIFIER element, which the union walk
  (`test/mcp/union-inventory-matches-registries.test.ts`) refuses, because it reads an object
  literal or a spread and nothing else. The module now exports `CONTRADICTION_VERACITY_TOOLS`, an
  ARRAY spread into `MCP_TOOLS` exactly as `...CONTRADICTION_TOOLS` is. The walk was NOT loosened to
  accept the identifier: it is a guard, and accommodating a shape by relaxing its reader is the
  relaxation this feature forbids.
- **A third census the first sweep could not see, because it used `--include=*.ts`.**
  `.github/scripts/docker-images-check.sh` holds `UNION_TOOL_NAMES`, the image gate's own copy of the
  union record, and `test/artifact/docker-images-check-union-record.test.ts` compares it with
  `EXPECTED_UNION_TOOLS` in both directions. The name was added at the END, which is the order the
  array has always used (each arrival appended), and the file's two stale counts — "the 30 names"
  and the `all 28 union tool names` / `exactly the 28 recorded names` failure messages — were
  corrected to the measured 32 in the same edit. The sweep was then re-run across
  `--include=*.ts --include=*.sh --include=*.md --include=*.json --include=*.yml --include=*.yaml`
  and every hit judged: the remaining `31`/`fifteen` hits are line citations and unrelated counts,
  not censuses.
- **The record moved with the behaviour.** `docs/kg-mcp.md` gained the `contradiction_veracity`
  subsection in its contradiction section, and `docs/mcp-payload-pins.md` gained the section "A view
  that states its population, and refuses a population of zero". Both cite living documents as
  `path (section)`. The union section's TWO counts were stale before this unit — "the wiki's 16
  tools" and "**31 names**" — and this unit had edited that sentence and carried them forward, so
  they are corrected to the measured 17 and 32. Measured, not assumed: 17 is the length of the
  `WIKI_MCP_TOOL_NAMES` array in `packages/wiki/src/mcp/tool-names.ts`, and 32 is the length of
  `EXPECTED_UNION_TOOLS` in `test/mcp/union-inventory.ts`, which
  `test/mcp/union-inventory-matches-registries.test.ts` derives from both live registries with
  `UNION_YIELDS_TO_WIKI` applied (17 + 16 − 1), plus the mode table's "the union of all 30 tools",
  which was the same off-by-two carried in a second paragraph of the same page.
- Validation, re-run as one round after the corrective pass:
  `corepack pnpm run build` exits 0. The three census suites the first pass never ran are GREEN —
  `test/mcp/union-inventory-matches-registries.test.ts` `4 passed (4)`,
  `test/artifact/docker-images-check-union-record.test.ts` `2 passed (2)`,
  `packages/api/src/parity/flow-surface-parity.test.ts` `15 passed (15)` — and so is the route
  direction of the same register, `packages/api/src/parity/flow-surface-http-direction.test.ts`
  `3 passed (3)`, plus `test/mcp/no-graph-inventory.test.ts` `1 passed (1)` and
  `routes/stacks-flow-http.test.ts` `8 passed (8)`. This unit's own suites:
  `contradiction-veracity` (5), `stacks-contradiction-veracity` (3), `mcp-tools` (11),
  `mcp-transport` (14), `kg-app` (7) = `40 passed (40)`. The regression set — `quarantine-filter`,
  `stack-graph-contested`, `contradiction-verdict-claims`, `contradiction-verdict-evidence` —
  `42 passed (42)`. `corepack pnpm run typecheck:kg` exits 0, `784 files checked; 0 diagnostics
  baselined across 0 entries ... no regression`. `corepack pnpm run lint` exits 1 with TEN
  violations, every one of them the pre-existing population in files this unit does not touch
  (`core/document-consolidation.ts` ×2, `core/kg-events/flip-certificate.ts` ×2,
  `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`,
  `core/source-forget.test.ts` ×2, `routes/reclassify/reclassify.test.ts`,
  `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`) — ZERO attributable to any
  file this unit touched, including `flow-surface.ts`, which the first shape of the register edit
  had pushed to 400 code lines.
  Risk: item 3 — the payload is pinned.

**L18** (schema-mirror gate, worker): the mirror pair is `schema.sql` and the PRE-EXISTING TOPIC
migration, not `schema.sql` and the new file a task adds — and five tests on this branch were red
because two units mirrored into a new file and into `schema.sql` and left the topic migration behind.

- **THE CONVENTION, measured from the gates rather than assumed.** Two suites compare a real
  `pg_catalog` between copies, not file text, and neither one knows the names of the files a later
  task created: `test/schema/kg-contradiction-findings-mirror.test.ts` drops
  `kg_contradiction_findings` / `kg_contradiction_verdicts` / the two quarantine tables and re-creates
  them from `schema.sql` alone, then from the CONCATENATION of
  `migration_contradiction_findings.sql`, `_resolution`, `_judgement`, `_verdicts` and `_quarantine`
  in `scripts/apply-schemas.sh` order, and compares columns, primary key, foreign keys, constraints,
  indexes, row security and policies; `schema-contradiction-registry.test.ts` drops the four registry
  tables and re-creates them from `migration_contradiction_registry.sql` ALONE, and then checks the
  registered file set agrees. So the file that must carry a table's shape is the topic migration the
  table already had. A NEW migration file is an UPGRADE PATH for a database that predates a column;
  it is never the file a fresh file-set-only database reads.
- **THE FIX, additive in both files and in the same idempotent form.**
  `migration_contradiction_verdicts.sql` gained T4c's four statements — `add column if not exists
  claim_a_id` / `claim_b_id`, `create index if not exists idx_verdicts_claim_a` / `_b` — appended
  after its RLS block with a comment naming `schema.sql`'s own mirror and stating that
  `migration_contradiction_verdict_claim_anchor.sql` stays the upgrade for a pre-existing database.
  `migration_contradiction_registry.sql` gained T4a's two `create index if not exists
  idx_cases_claim_a` / `_b` right after `idx_cases_stack_state`, with a comment naming both other
  copies (`schema.sql` and `migration_contradiction_case_claim_indexes.sql`). Nothing was deleted: an
  operator who already ran the anchor or the index migration is untouched, and every copy is
  `if not exists`, so no ordering of the registered file set can fail.
- **WHY EVERY PER-UNIT DIFFERENTIAL MISSED IT, stated as the lesson.** Each unit ran its own
  catalog test and its own slice of the suite, and nothing in any of them reads another task's
  migration file. The schema-mirror gates are not in the per-unit battery either — `T4a` ran
  `schema-contradiction-case-claim-indexes.test.ts`, `T4c` ran
  `schema-contradiction-verdict-claim-anchor.test.ts` and the registry pin, and both PASSED, because a
  NEW file's statements are exactly what those tests assert. The drift lives in the THIRD copy of the
  same DDL, which only the full suite exercises. A task that adds DDL has to run the mirror gate of
  the table it altered, and the count recorded in L10/L13 was itself wrong in the same direction
  (three files, five files) — corrected in place there.
- **THE PROSE-CITATION GATE, resolution (b), and why not (a).**
  `core/health/served-prose-citations.test.ts` scans production sources for the words that name the
  supersession designation and requires every source that mentions one to be classified in
  `EXPECTED_NAMING_SOURCES` with the role it plays. T3's comment in
  `core/lint/contradiction-verdict-store.ts` named `superseded_at` while explaining why those columns
  are neither filtered nor served — prose about a DECISION, not a claim that the column names
  anything, and that module reads no designation column at all (one hit in the whole file, inside the
  comment). Extending the table would have recorded it as a declarer, describer or reader, none of
  which it is, and the table's meaning is the accounting of roles. So the sentence was REWORDED to
  "the SUPERSESSION triple on `stack_documents`", which names no column and keeps the fact. The gate
  was NOT weakened and `EXPECTED_NAMING_SOURCES` was NOT extended.
- **Validation.** `test/schema/kg-contradiction-findings-mirror.test.ts` 12 passed (was 2 failed);
  `schema-contradiction-registry.test.ts` 5 passed, the catalogue case included (was 1 failed);
  `core/health/served-prose-citations.test.ts` 15 passed (was 2 failed). The earlier catalog witnesses
  stay green with the third copy in place: `schema-contradiction-verdict-claim-anchor.test.ts` (4),
  `schema-contradiction-case-claim-indexes.test.ts` (3), `test/schema/merge-union-registry.test.ts`
  (19) = 26 passed. `corepack pnpm run typecheck:kg` exits 0, `784 files checked; 0 diagnostics
  baselined across 0 entries ... no regression`. `corepack pnpm run lint` exits 1 with the same TEN
  pre-existing violations in files this unit does not touch; ZERO attributable to it. The FULL suite,
  twice: first run `Test Files 1 failed | 1381 passed | 4 skipped (1386)`, `Tests 1 failed | 9702
  passed | 5 skipped (9708)`, exit 1 — the single red was
  `test/commands/host-command.test.ts > rejects a host flag supplied without --allow-lan`, whose
  message is `viewer never printed its readiness line: measured 25012ms of readiness wait, against a
  25000ms readiness budget`, i.e. a 12 ms overrun in a suite that SPAWNS `dist/api.js` and waits for
  its readiness line; it passes in isolation (`3 passed (3)`, exit 0) and it passed on the second full
  run. Second run `Test Files 1382 passed | 4 skipped (1386)`, `Tests 9703 passed | 5 skipped (9708)`,
  exit 0. Both counts are non-zero (1386 files, 9708 tests) and the 4/5 skipped are the repository's
  own opt-in skips, unchanged by this unit. Nothing is committed; the red this round started from was
  OURS and is closed.
  Risk: item 1 — three copies of one DDL is a migration on live data shape, and the copy nobody tests
  per unit is the one that drifted.

**L19** (T6, close-out and record audit — documentation only; this entry commits nothing): every
`Commit:` cell now names the commit that holds its task, every citation was re-resolved against the
tree at `e5056a9a`, and two statements that were true when written are no longer true at this commit.

- **The ledger, verified against `git log --oneline 3763f934..HEAD`.** All twelve commits the ledger
  enumerated exist and every subject matches character for character, including the two `docs(odd)`
  clause/contract commits and the `e5056a9a` mirror follow-up. The brief called the ledger THIRTEEN
  commits and then enumerated twelve; the log holds twelve, so the COUNT in the brief was wrong and
  its enumeration was right. T6 is the thirteenth commit of the feature and is the only one this
  document cannot name: its cell reads `this commit`.
- **Every status is `done` except the one that is not delivered.** T1, T2, T3, T4a, T4b, T4c, T5 and
  T6 read `done`; T4e keeps `UNBUILDABLE` and no SHA, so undeliverable stays distinguishable from
  delivered to the next reader. The cells carry the ledger's own forty-character ids and nothing else
  — no invented hash, no truncated one — and where a task took two commits (T2, T4a, T4c) the cell
  names both, the mirror follow-up included.
- **Every `path:line` was extracted and re-measured, and what moved is the finding.** The commands
  were `grep -oE '[A-Za-z0-9_./-]+\.(ts|sql|sh):[0-9]+(-[0-9]+)?' odd/tasks/contradiction-surfaces.md
  | sort -u`, then `sed -n` on each one. Re-pointed: `relationship_source_documents`' block, key and
  indexes (`1297`/`1302`/`1305-1306` -> `1324`/`1329`/`1332-1333`; M3, S2); the two graph reads and
  their `quarantineClause` splices (`224`/`264`/`237`/`278` -> `322`/`362`/`335`/`376`; M1, C1); the
  `readStackGraph` call in the route (`184` -> `209`; M6); `asStoredVerdict` and `STORED_COLUMNS`
  (`329`/`111` -> `441`/`138`; T2); M7's mapper range (`182-199` -> `441-469`, the same function,
  further down the file); `verdictOf` and its `candidateKey` read (`311-326`/`316` ->
  `339-356`/`345`; T4c, L12); the verdict key-set pin (`74`/`158`/`168` -> `79`/`204`; L9, T2); the
  twin equality (`125` -> `154`; L9, T2); the quarantine case's span (`171-188` -> `174-191`; L9);
  the claim-anchor mirror comment (`1204-1208` -> `1194-1203`; L13); the "no CHECK constraints"
  paragraph (`1210-1213` -> `1237-1240`; C1); `SCHEMA_FILES=(...)` (`:77`, now described as the
  declaration it is rather than as a registration line; T4a); and the
  `migration_relationship_source_documents.sql` PATH, which was `db/...` at the repository root and is
  `packages/llmwiki-kg/db/...` (L15, two hits). The rest of the citations were checked one by one and
  left unchanged because each already lands on the construct it names; `mcp/contradiction-tools.ts`'
  five tool registrations, `schema.sql:885-905`'s registry block and the L13 registration line
  `:165` among them.
- **A CORRECTION ROTS TOO, and this is the second measurement of the same four numbers.** C1 exists
  because the brief's anchors did not resolve; its own replacement for the graph reads was
  `:224`/`:264`/`:237`/`:278`, and T4b's 25 added lines carried them away, so the paragraph that
  promised the corrected position was wrong by the end of the feature. Both C1 and M1 now carry the
  close-out position AND the reason it moved. That is L15's lesson one level up: a `path:line` this
  document writes about its own subject is the citation most likely to expire, because the feature
  is what rewrites the file.
- **The payload sentence had to state NINETEEN, not fourteen.** S1 and M7 both said "exactly" over
  the fourteen keys the verdict mapper emitted before T2 and T3. The shipped verdict carries nineteen:
  those fourteen plus `claimAnchor`, `claimAId`, `claimBId`, `claimA` and `claimB`. The original
  observation was NOT deleted — both sentences now say what was measured, what it is at this commit,
  and which keys were added — because a record that silently rewrites its own measurement cannot be
  trusted about anything else. The same correction was applied to S1's "fourteen columns ... NO claim
  id" for `kg_contradiction_verdicts`, whose two anchor columns are T4c's addition.
- **The doctrine record now describes the behaviour it did not describe.**
  `docs/contradiction-false-positives.md` had ZERO mentions of the derived mark, `contested`,
  `unknown`, the withheld accounting or `contradiction_veracity`, so `AGENTS.md`'s "a behaviour change
  updates the record that describes it, in the same change" was unmet by T3, T4b and T5. It now
  carries the section "What a serving surface asserts, and what it withholds": the mark asserts
  `contested` and nothing else while everything unjudged reads `unknown`; detection stays offline in
  the linter and no read path detects or chooses; a claim's evidence is a NAMED state, absence being
  `unknown` and never `unsupported`; and a held row keeps hiding while the payload reports only the
  count and the judgement. It cites `docs/mcp-payload-pins.md` and `docs/kg-mcp.md` as
  `path (section)` and code by path, and `docs/README.md`'s index row for that record was widened to
  cover the new material. No content pin, no test: a record gates nothing on purpose.
- **The test prose count was measured, not copied, and the brief's number did not survive the
  measurement.** `test/schema/merge-union-registry.test.ts` said "the 35 file paths"; the brief said
  the real count is 48. MEASURED with that file's own parsing rule — find `<NAME>=(`, stop at the `)`
  in column zero, drop whole-line and trailing comments, count the double-quoted literals —
  `SCHEMA_FILES` holds **41** entries at `e5056a9a` and held **39** at `3763f934`, which is exactly
  the +2 this feature registered; the same measurement over `REQUIRED_TENANT_TABLES` gives **49**
  (49 at the base too), so the adjacent "44 table names" in the same sentence was stale by five. Both
  figures were corrected in the header PROSE and nowhere else, with the method stated beside them: no
  assertion, no const and no list was touched, and the file's own cases still pass.
- **Repo-state defects this close-out RECORDS and does NOT fix**, none of them caused by this feature:
  (1) `corepack pnpm run lint` exits 1 with TEN pre-existing violations in files no unit of this
  feature touches — `core/document-consolidation.ts` ×2, `core/kg-events/flip-certificate.ts` ×2,
  `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`,
  `core/source-forget.test.ts` ×2, `routes/reclassify/reclassify.test.ts`,
  `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` — which is also the
  evidence that the BASE COMMIT `3763f934` is lint-red, since every one of them sits in a file this
  feature never edits; (2) one flaky case, `test/commands/host-command.test.ts > rejects a host flag
  supplied without --allow-lan`, which overran its 25000 ms readiness budget by 12 ms in one full
  run and passed both in isolation and on the next full run — a spawned-process timing budget rather
  than a logic failure; (3) `contradiction_cases` still has NO production writer, the OPEN DEFECT
  named at the top of this document, unchanged and deliberately not absorbed (L11, DECISION 2).
- **A CORRECTION IN THE LOG DOES NOT AUTOMATICALLY REACH THE CONTRACT THAT MADE THE CLAIM.** T4a's
  bullet still said the registration "is therefore proven by observation, never assumed" while L10 had
  already established the opposite — that it is witnessed by a PIN, and that a catalog hit in a
  runner-built database is not evidence of it because `schema.sql` carries the same statements as
  their mirror — so the task text kept carrying a claim its own Log had refuted, unmarked. It is
  corrected in place here rather than in the round that fixed M5's index clause, M8's census and
  T4a's own index count, and that is the finding rather than the tidiness: a correction recorded in the
  Log does not automatically reach the task contract that made the claim, so a close-out must
  re-read every task's ASSERTIONS against the Log, not only every citation against the tree.
  Risk: item 6 — no gate watches a record, so every falsifiable claim in this document is witnessed
  by a hand measurement that expires the next time a file above it grows.

**L20** (final documentation corrections — documentation only; this entry commits nothing): three
corrections, one obligation recorded, and the distinction this record must keep between a property
that was verified and a suite that was gated.

- **A TEST COUNT AGED BY ONE, AND IT IS CORRECTED BY SAYING SO RATHER THAN BY CHANGING A DIGIT.**
  L14 and L15 both cite `routes/quarantine-filter.test.ts` as `10 passed`. MEASURED at this commit
  from the repository root: `npx vitest run
  packages/llmwiki-kg/ts/src/routes/quarantine-filter.test.ts` reports `Test Files 1 passed (1)`,
  `Tests 11 passed (11)`, exit 0. The eleventh case is T4b's fail-closed `escalated` case, so the
  earlier reading was RIGHT for the tree it was taken on and the file grew after it. Both sentences
  now say 10 at their measurement and 11 at this commit, with the reason named, because a silent
  digit swap would erase the fact that a case was ADDED — which is the fact the next reader needs,
  and the same defect as a record that quietly rewrites its own measurement.
- **Every other test count in this document was swept against the tip, and the sweep is the
  evidence.** Re-measured and HOLDING at this commit: `mcp/contradictions.test.ts` 5,
  `routes/stacks-contradictions.test.ts` 1, `routes/ingest/compile-contradiction-verdicts.test.ts`
  5, `routes/stacks-contradiction-verdicts.test.ts` 3, `mcp/contradiction-verdict-claims.test.ts`
  12, `mcp/contradiction-verdicts.test.ts` 8, `mcp/contradiction-veracity.test.ts` 5,
  `routes/stacks-contradiction-veracity.test.ts` 3, `mcp-tools.test.ts` 11, `mcp-transport.test.ts`
  14 and `kg-app.test.ts` 7 — which is L17's own-suite figure of 40, still 40 — plus
  `routes/stack-graph-contested.test.ts` 10, `routes/stack-graph.test.ts` 10 and
  `routes/stack-graph-health.test.ts` 7, which is L16's three-file battery of 28 and, with the
  quarantine filter, its four-file battery of 38; `routes/stacks-flow-http.test.ts` 8,
  `test/mcp/union-inventory-matches-registries.test.ts` 4,
  `test/artifact/docker-images-check-union-record.test.ts` 2, `test/mcp/no-graph-inventory.test.ts`
  1, `flow-surface-parity.test.ts` 15, `flow-surface-http-direction.test.ts` 3,
  `test/schema/kg-contradiction-findings-mirror.test.ts` 12,
  `schema-contradiction-registry.test.ts` 5, `core/health/served-prose-citations.test.ts` 15,
  `schema-contradiction-verdict-claim-anchor.test.ts` 4,
  `schema-contradiction-case-claim-indexes.test.ts` 3 and `test/schema/merge-union-registry.test.ts`
  19, which is L18's 26 with the two catalog witnesses beside it;
  `test/schema/tenant-registration-coverage.test.ts` 2; and L17's regression set is still exactly
  42, now as 11 + 10 + 12 + 9. THREE did not hold and are corrected here or beside it: the
  quarantine filter 10 -> 11 in L14 and L15, and
  `mcp/contradiction-verdict-evidence.test.ts` 8 -> 9 in L15, whose ninth case is the ROUTE-level
  unknown-state pin that entry's own corrective round added. L10's `merge-union-registry` 18 was
  already corrected to 19 by L13 with its reason, and that pair is left as the model: the old number
  kept, the new number stated, the cause named. NOT RE-MEASURABLE by construction, and therefore
  left as the run records they are: the RED lines (`10 failed | 20 passed (30)`; `3 failed | 1
  passed (4)`; `7 failed | 1 passed (8)`) were taken against pre-change trees that no longer exist,
  and the full-suite lines belong to the gate of record named below.
- **THE `e5056a9a` FILE COUNT, MEASURED, AND THE PREMISE THAT DID NOT SURVIVE RESOLUTION.** The
  correction brief stated that this record claims `e5056a9a` touched three
  `migration_contradiction_*.sql` files. A sweep of the whole document for that claim returns
  NOTHING: the two cells that name `e5056a9a` (the T4a and T4c rows) each name exactly ONE topic
  migration, and the only "three files" phrase in the document is T4a's DDL-surface count, which
  L10's own correction already bounds. So there was no false count to re-count, and the measurement
  is recorded anyway, as the evidence a later reader can re-run instead of trusting a number:
  `git show --stat e5056a9a` reports `4 files changed, 134 insertions(+), 4 deletions(-)` over
  `odd/tasks/contradiction-surfaces.md`, `packages/llmwiki-kg/db/migration_contradiction_registry.sql`,
  `packages/llmwiki-kg/db/migration_contradiction_verdicts.sql` and
  `packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts`, and `git show --name-status
  e5056a9a` prints those same four paths, every one of them `M`. TWO migrations, and NEITHER
  standalone upgrade file — `migration_contradiction_case_claim_indexes.sql` and
  `migration_contradiction_verdict_claim_anchor.sql` — appears, which is precisely what L18 says the
  follow-up was for: it added the TOPIC-migration copies and left the upgrade paths alone. The count
  is stated as the command's own output shape, never as a number to take on trust: re-run either
  command and the shape comes back.
- **THE DISCLOSURE THE TWO GRAPH KEYS OBLIGE, RECORDED AS AN OBLIGATION AND NOT AS A DEFECT.**
  `edges[].contested` and `withheld` landed as REQUIRED members of the served shape while the
  authorization said "add an optional field". The shape is ACCEPTED, and the reasoning is recorded
  here because it is sharper than the advisory it replaces: OPTIONALITY DOES NOT PROTECT A
  CLOSED-SCHEMA CONSUMER — a new KEY of any kind breaks `additionalProperties: false`, whether it is
  required or optional — so the risk is the KEY and not its requiredness, and nothing in this
  repository validates this payload against a closed schema. The obligation is therefore OURS and it
  is not a defect: **an out-of-repo consumer that validates against a closed schema must be told
  before it reads this stack.** It is written into `docs/mcp-payload-pins.md` (section "A mark that
  asserts one state, and a summary that names a judgement instead of a row") in that record's own
  idiom, and it was NOT weakened into "consumers may need to update": an obligation a consumer can
  discover after the fact is not an obligation, it is a surprise.
- **"VERIFIED" AND "GATED" ARE TWO CLAIMS, AND THIS RECORD KEEPS THEM APART.** The independent
  verification of this unit executed PROPERTIES — the targeted suites and the measurements listed
  above — and did NOT re-run the FULL suite. The gate of record therefore remains the OWNER'S full
  run at `23805681`, whose population is the one L18 records (1386 files, 9708 tests, 9703 passed, 5
  skipped, exit 0 on the second run), and this entry adds no full-suite figure of its own. The two
  words are not interchangeable: "verified" says a named property was executed and its outcome
  observed, "gated" says the whole suite ran green at a named commit. A documentation-only change
  executes no property beyond the re-measurement of its own sentences, so it is verified in that
  narrow sense and NOT gated at all — and saying "the suite is green" on the strength of a targeted
  battery is the false green this whole feature exists to remove, one level up.
  Risk: none (documentation only)
