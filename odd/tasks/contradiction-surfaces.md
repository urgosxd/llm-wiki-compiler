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

## Specs

**S1 — The verdict's evidence is not reachable.** Verbatim:
`entonces falta ver la evidencia del veredicto`

The user states a missing thing, not a shape for a replacement, and the measurement agrees with the
statement. MEASURED: `list_contradiction_verdicts`
(`packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts:145`) emits exactly `stackId, candidateKey,
kind, rule, classification, severityBand, confidence, sufficiency, explanation, becameFinding,
findingId, runs, firstSeenAt, lastSeenAt` — no claim ids, no claim content, no document. And no file
under `mcp/` reads `ontology_relationships` or `relationship_source_documents` at all (grep, 0
non-test hits, M7). The evidence chain is broken at the FIRST hop, before any join could be wrong.
Requirement: a served verdict must name its two claims and resolve them to the assertions and the
documents behind them.

**S2 — What the KG actually asserts.** Verbatim:
`para ver que afirma KG`

A requirement about the CONTENT of the evidence view, not about its plumbing. A claim is a transient
projection of one `ontology_relationships` row: `normalizeEdge`
(`packages/llmwiki-kg/ts/src/core/contradiction/normalize.ts:85`, `:93`) sets `id: edge.id` and
`provenance: { sourceId: edge.id }`, so the claim borrows the row's identity and has none of its own.
Its force is `polarity` + `modality` and NOT one scalar (`core/semantic/types.ts:61-68`; vocabularies
at `core/claim-force.ts:39`, `:42`). "What KG affirms" is therefore that row's statement carried with
both force axes, never a single confidence number. The document behind it is reachable today:
`relationship_source_documents` (`packages/llmwiki-kg/db/schema.sql:1297`, PK
`(relationship_id, document_id)` at `:1302`) is POPULATED, written by
`core/kg-events/live-projection.ts:120`.

**S3 — A view of the KG's truthfulness state.** Verbatim:
`con tendriamos forma de ver como esta el KG en cuestion de veracidad`

A requirement for a derived view of veracity state per Stack. It is NOT a score, and the scalar form
is refused on this feature's own terms: "a model that was unsure" and "a deterministic rule that was
wrong" both produce `0.6`, so one number cannot tell them apart (`types.ts:61-68` makes the same
argument for force). The view is counts by case state — the six the schema admits, `detected`,
`under_review`, `resolved`, `unresolved`, `false_positive`, `reopened` (`schema.sql:889`,
`:898-899`) — and counts by rule, derived on read, never stored.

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
| T1 | S1-S6 | verify + worker (doc edit) | done | `pending close-out` — the measurement (M1-M5, M6-M8) and this contract; the SHA is filled by the feature's close-out commit, because the document cannot name the commit that contains it |
| T2 | S1, S4 | worker | pending | `pending close-out` |
| T3 | S1, S2 | worker | pending | `pending close-out` |
| T4a | S1, S3 | worker | pending | `pending close-out` |
| T4b | S1, S3 | worker | pending | `pending close-out` |
| T5 | S3 | worker | pending | `pending close-out` |
| T6 | all | worker | pending | `pending close-out` |

T1 — MEASURE, do not implement. Produce the state of the four surfaces the feature touches — the KG
graph read, the wiki graph read, the evidence chain behind an edge, and the claim-identity space —
with `path:line` evidence, resolving every candidate anchor against the file before citing it. The
output is the measurement block of the Log below (M1-M8 plus the corrections entry C1), and the specs
above are written from it. Route is `verify + worker (doc edit)` because the measurement was taken
read-only and the worker wrote the record.

T2 — SERVE THE CLAIM PAIR (S1, S4). Extend the verdict-listing MCP tools and their HTTP twins so a
verdict returns `claimAId` / `claimBId` read from `contradiction_cases` (`schema.sql:892-893`), plus
each claim's resolved force fields (`polarity`, `modality`, `statement`) read from
`ontology_relationships`. The join predicate is
`cast(contradiction_cases.claim_a_id as uuid) = ontology_relationships.id`: the claim ids are
uuid-as-text canonicalised by `orderClaimPair` (`core/semantic/pair.ts:54`) then `caseIdentityOf`
(`core/registry/case-key.ts:61`), and ZERO code performs that cast today (M4). The id columns stay
text; the cast is on the read side and is the whole point of M4. Risk: item 3 — the served payload is
pinned in `docs/mcp-payload-pins.md` (An optional field means "unknown", never zero), and adding a
key to a payload is a contract change that pin must be updated with.

The convention gate fixed the shape of this edit, and none of it may be reopened:

- ADDITIVE ONLY: a new optional field on the payload. Never rename, remove or restructure an existing
  key.
- The shape is produced by `asStoredVerdict`
  (`packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts:182-199`) over
  `STORED_COLUMNS` (`:64-67`). There is NO separate mapper for `list_contradiction_verdicts`: it
  serialises those rows directly (`mcp/contradiction-verdicts.ts:88`,
  `textResult(JSON.stringify(answer.verdicts))`), because "a projection would be a second definition of
  the row" (`:18`). The producer is that mapper and the SQL is the join site.
- The HTTP twin shares the mapper — `routes/stacks-contradiction-verdicts.ts:25` imports
  `listContradictionVerdicts` from `../mcp/contradiction-verdicts.js` and serves its answer — so ONE
  edit covers both transports.
- EVERY exact pin on that shape is updated with the new key's REAL expected value, never relaxed: the
  key-set pin (`mcp/contradiction-verdicts.test.ts:74` defines `VERDICT_KEYS`, `:158` asserts it) and
  `routes/stacks-contradiction-verdicts.test.ts:125` (`expect(response.body).toEqual(twin)`). The
  rule, quoted from `docs/mcp-payload-pins.md` (An optional field means "unknown", never zero): "Add
  the new key with its REAL expected value in every one of them and keep each assertion exact."
  `toMatchObject`, `objectContaining`, `expect.anything()` and `expect.any(Array)` are forbidden as
  relaxations.
- `docs/mcp-payload-pins.md` is edited in the SAME change; `AGENTS.md` names it explicitly for a new
  MCP payload key.

T3 — THE EVIDENCE CHAIN, END TO END (S1, S2). Resolve claim id -> `ontology_relationships` row ->
`relationship_source_documents` -> `stack_documents` (filename, storage path, superseded mark), so a
served verdict reaches the documents that stated it. HARD RULE, quoted from the schema's own comment
at `schema.sql:1291-1296`: `A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER
"UNSUPPORTED".` An edge with no row in `relationship_source_documents` must therefore render as
UNKNOWN and never as unsupported; a surface that reports "no documents" for it is a RED. No new
persistence is introduced: every hop already exists and is already populated (M3).

The convention gate added three constraints:

- Cardinality is real: the PK of `relationship_source_documents` is `(relationship_id, document_id)`
  (`schema.sql:1302`), so ONE edge may cite MANY documents. The shape must be a collection, never a
  single document field.
- A key added here is also ADDITIVE, and carries the same exact-pin obligations T2 states.
- The regression risk specific to this task: an edge with no rows must render as UNKNOWN. A surface
  that renders an empty array, a zero, or "unsupported" as if it were a measurement is a RED — the
  schema's own rule at `schema.sql:1291-1296`, quoted above, governs.

T4 — RE-SLICED by Manager ruling (L8) into **T4a** (the migration, committed ALONE so native review can
take it by itself) and **T4b** (the mark and the reportability). The split is recorded rather than
absorbed, because the two halves carry different risks: a live-data shape change, and a pinned graph
payload.

T4a — THE ADDITIVE INDEX MIGRATION, ALONE (S1, S3). Add index support for joining
`contradiction_cases` by claim id, the scan M5 measured (only `(stack_id, state)` exists today at
`schema.sql:907`). Measured convention, which this task MUST follow:

- THREE files change, not one: a new `packages/llmwiki-kg/db/migration_<snake_topic>.sql`; a MIRROR of
  the same idempotent statement in `packages/llmwiki-kg/db/schema.sql`; and a registration line inside
  `SCHEMA_FILES=(...)` in `scripts/apply-schemas.sh` (`:77`), because nothing discovers migration
  files — `testing/per-run-database.ts:257-261` PARSES that list and `scripts/schema-parity-check.ts`
  reads the same marker. Precedent for the mirror rule: `migration_kg_retirement.sql:9-14` ("Keep both
  in step") and `schema.sql:794` ("Mirrors `migration_kg_retirement.sql`").
- NO GATE DETECTS A FORGOTTEN REGISTRATION: `test/schema/merge-union-registry.test.ts:29` records that
  whole-registry membership "has no witness to assert against in this repository". The registration is
  therefore proven by observation, never assumed.
- Every statement is idempotent: `create index if not exists`.
- Test precedent to follow: `packages/llmwiki-kg/ts/src/schema-kg-retirement.test.ts` holds an
  `EXPECTED_INDEXES` list (`:70`), reads the shape back out of the CATALOG (`:102-106`,
  `select indexdef from pg_indexes where schemaname='public' and indexname in (...)`), and re-applies
  the migration twice requiring a byte-identical catalog. `scripts/schema-parity-check.ts:57-58` does
  NOT compare indexes — explicitly considered and left out — so that catalog test is the only witness.

Risk: item 1 — a migration on live data shape.

T4b — THE DERIVED MARK AND THE WITHHELD-ROW REPORTABILITY (S1, S3). `loadNodes` and `loadEdges`
(`packages/llmwiki-kg/ts/src/core/stack_graph.ts:224`, `:264`) already interpolate `quarantineClause`
from `core/lint/contradiction-quarantine-filter.ts` (`:89`, `:100`), which `not exists`-filters every
row under a block whose `status <> 'justified'`. Today such a row is HIDDEN, and hidden is
indistinguishable from never-existed — that is the defect, stated plainly. The mark must separate
three states: present-but-contested, withheld-and-why, and never-existed. `contradiction_cases`
carries NO index on `claim_a_id` / `claim_b_id` (M5), so any per-row mark join is a table scan; that
index is T4a's work, which is why T4a exists and is committed first.

What this task does under the LIMIT stated at the top of this document:

- The mark is ADDITIVE on the served row: a new optional field, never a changed or removed one.
- `quarantineClause` is UNCHANGED. Its behaviour is not to be altered, wrapped, relaxed or bypassed.
  Any behaviour change to that predicate is out of scope and is a RED.
- TEST PLAN, from the convention gate, and it is mostly about NOT duplicating: "a block whose status is
  not `justified` still hides" is ALREADY pinned on all five surfaces at
  `routes/quarantine-filter.test.ts:171-188`. Cite that test as the existing guard; do NOT write a
  second copy of it. The property with NO witness today is the fail-closed unknown-status arm:
  `core/lint/contradiction-quarantine-filter.ts:36-37` states that the predicate "fails CLOSED on a
  status value this build does not know", `kg_contradiction_blocks.status` carries no CHECK
  (`schema.sql:1236`; grep for a CHECK over the table finds none), and no test writes a non-vocabulary
  status. THAT is the new test this task must add.

Risk: item 3 — the graph payload is pinned.

T5 — THE DERIVED VERACITY VIEW (S3). Counts by case state and by rule, per Stack, derived on read
from `contradiction_cases` and the `kg_contradiction_*` side. Never stored, and no scalar confidence
anywhere in the shape (S3, L4). A view that reports a number for a Stack it never read is the
"measured zero that was never measured" failure, so an empty population and an unreadable one must be
distinguishable. Risk: item 3 — the payload is pinned, so any key this view adds carries the same
exact-pin obligation T2 states, up to and including the ban on `toMatchObject` and its siblings.

T6 — THE CLOSE-OUT AND RECORD AUDIT (all). `AGENTS.md` requires each record edit in the SAME change as
the behaviour it records, so the record edits are NOT collected here: T2, T3, T4b and T5 each carry
their own record edit in their own commit — `docs/mcp-payload-pins.md` for any added key, and
`docs/kg-mcp.md` (section "The tools the flow-parity work added, and the contradiction reader") for the
serving surface and the contradiction reader. Cite living documents as `path (section)`, never
`path:line` (`docs/AGENTS.md`, "Citations"). T6's job is exactly three things: (a) confirm no record
was left behind by any of those tasks; (b) update `docs/contradiction-false-positives.md` for the
doctrine the mark introduces — the LIMIT above, and that detection stays offline (L5); (c) fill every
`Commit:` cell in the table with the real observed SHA once the work is committed. The
`pending close-out` marker is what stands in for a SHA until then, because a document cannot name the
commit that contains it. `test-typecheck-baseline.json` is NEVER touched: `typecheck:tests` is red on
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
(`packages/llmwiki-kg/ts/src/core/stack_graph.ts:224`) and `loadEdges` (`:264`) read
`ontology_entities` / `ontology_relationships` and interpolate `quarantineClause(stackId, kind)` at
`:237` and `:278`. Command: `sed -n '231,276p' packages/llmwiki-kg/ts/src/core/stack_graph.ts`.

**M2** (T1, measured): the wiki side is confirmed and unchanged by this feature.
`packages/wiki/src/dimensions/wiki/topology-rows.ts:115-124` `readEdges` selects
`from_page_id, to_page_id` from `wiki.page_links` where `valid_to is null`; there is no contradiction
join. Command:
`sed -n '110,130p' packages/wiki/src/dimensions/wiki/topology-rows.ts`.

**M3** (T1, measured): `ontology_relationships` (`schema.sql:181-204`) has NO provenance column —
`extracted_at` `:194`, `extracted_by_model` `:195`, `source_kind` `:196`, `pipeline` `:197`, and no
column names a document — so `normalizeEdge`'s `provenance: { sourceId: edge.id }` is IN-MEMORY ONLY
and cannot be an evidence path. Edge-level document provenance DOES exist:
`relationship_source_documents` (`schema.sql:1297-1303`, the table block), PK
`(relationship_id, document_id)` at `:1302`, indexed at `:1305-1306`, and POPULATED — written by
`core/kg-events/live-projection.ts:120`, rows from `core/kg-events/live-rows.ts:342`. Zero DB
triggers on the table: `grep -rn "trigger" packages/llmwiki-kg/db/*.sql` matched none selecting it.
Commands: `sed -n '181,215p' packages/llmwiki-kg/db/schema.sql`,
`sed -n '1288,1310p' packages/llmwiki-kg/db/schema.sql`, `sed -n '110,128p'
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
`:898-899`, and `claim_a_id` / `claim_b_id` at `:892-893` are NOT unique and NOT indexed — the only
index is `idx_cases_stack_state (stack_id, state)` at `:907`. So one claim may appear in many cases, a
pair may recur under a different `contradiction_key`, and "all cases touching claim X" is a full table
scan. Command: `sed -n '880,910p' packages/llmwiki-kg/db/schema.sql`.

**M6** (T1, measured): the serving census, with its population named. Over
`packages/llmwiki-kg/ts/src`, excluding `*.test.ts` files only: `from ontology_relationships` = 33
lines over 29 files; `from ontology_entities` = 39 lines over 31 files. The graph render payload path
is `routes/stack_graph.ts` (`:184` calls `readStackGraph`) -> `core/stack_graph.ts`; AKS reads at
`routes/aks/context.ts:361`, `:390`, `:417` and `routes/aks/export.ts:186`, `:215`. Commands:
`grep -rn "from ontology_relationships" --include=*.ts . | grep -v "\.test\.ts" | wc -l` (and the
`-l` variant for the file count), run inside `packages/llmwiki-kg/ts/src`.

**M7** (T1, measured): the verdict-payload gap. The fields of `list_contradiction_verdicts` are exactly
`stackId, candidateKey, kind, rule, classification, severityBand, confidence, sufficiency, explanation,
becameFinding, findingId, runs, firstSeenAt, lastSeenAt`
(`core/lint/contradiction-verdict-store.ts:182-199`, the `asStoredVerdict` mapper). And
`grep -rn "ontology_relationships\|relationship_source_documents" --include=*.ts
packages/llmwiki-kg/ts/src/mcp/ | grep -v test` = 0 hits.

**M8** (T1, measured): the five MCP tools are `list_contradictions` (`:136`),
`list_contradiction_verdicts` (`:145`), `resolve_contradiction` (`:154`), `list_contradiction_blocks`
(`:179`), `resolve_contradiction_block` (`:197`), all in `mcp/contradiction-tools.ts`. Command:
`grep -n 'name: "' packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts`.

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
  (`schema.sql:1210-1213`): the closed vocabularies live in TypeScript "and a constraint over live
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
  statements are what `sed` prints, not where the statements begin: `loadNodes` starts at `:224` and
  `loadEdges` at `:264`, and the `quarantineClause` splices are `:237` and `:278`. The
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
  (`routes/stacks-contradiction-verdicts.test.ts:125`).
- "Not justified still hides" is ALREADY pinned on all five surfaces at
  `routes/quarantine-filter.test.ts:171-188`. The fail-closed unknown-status arm has NO witness
  (`core/lint/contradiction-quarantine-filter.ts:36-37`), and `kg_contradiction_blocks.status` has no
  CHECK by design. That uncovered arm is the new guard.
- Anchors from the ruling re-resolved against the tree before citing, three of them off by a few lines
  and written here at their measured positions: the fail-closed statement is
  `contradiction-quarantine-filter.ts:36-37` (given as `:44-46`, which is the tenancy prose); the
  SCHEMA_FILES parse is `per-run-database.ts:257-261` (given as `:36-39`, which is the doc block that
  states the list is parsed); and the pin count in `mcp/contradiction-verdicts.test.ts` is ONE key-set
  pin (`VERDICT_KEYS`, defined `:74`, asserted `:158`), not two — no other assertion in that file pins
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
both indexes appeared, which isolates the file from the `schema.sql` mirror. Risk: item 1 — a migration
on live data shape.
