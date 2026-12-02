# Claim polarity on the graph path

Make an ingested relationship able to state a **negation** — `polarity` and `modality` as its own
properties — so the semantic engine can judge a denial against an affirmation instead of comparing two
positive assertions that differ only in a word inside an entity name.

Recon was read-only; no source, test, migration or lane was run to produce this document.

> **Order:** this spec is the LATER step. The deterministic-HIGH route was verified first and needs no
> production code — see `odd/tasks/kg-shape-high.md`. Take that slice before this one.

## Specs

**S1 — the authorization, verbatim.** *"A — make the graph claim path able to express polarity/modality,
so the semantic engine can judge a negation as a negation and HIGH becomes reachable on the ingest path."*

**S2 — the defect this closes, as measured.** A live run (2026-12-02) asked the real engine about
`servicio-pagos` `REQUIERE` `redis-obligatorio` vs `servicio-pagos` `REQUIERE` `redis-no-obligatorio`
**nine times across two instruments** and got `findings: 0`, `tiers: []` every time, with `decisions: 1`
each attempt — so the pair *was* judged, and judged compatible. The payload carried two claims that are
both `polarity: "positive"`, `modality: "asserted"` (`core/contradiction/normalize.ts:84`,
`:163`, `:211`), because the graph cannot express anything else. The vendor is per contract (green,
`jev-1.14.0`, 9 cases). **The payload, not the engine, is why HIGH never appeared.**

**S3 — the engine is untouched.** No change under `core/semantic/` that alters judgement: no new
classification, no new guard, no threshold change to `DEFAULT_REPORTED_CONFIDENCE_THRESHOLD = 0.7`
(`core/contradiction/severity.ts:74`), no vendor request/response change (`core/semantic/questions.ts`
already carries `polarity`/`modality` at `:191-192`). This feature only feeds the engine an honest claim.

**S4 — the stored claim carries its own force.** A relationship row states its `polarity`
(`positive` | `negative`) and `modality` (`asserted` | `possible` | `required` | `prohibited`) as row
properties, not as wording inside an entity name, and those two values reach
`SemanticClaim.polarity` / `.modality` unchanged.

**S5 — the four structural constants stop being constants.** `normalize.ts:84` and
`node-candidates.ts:163`, `:211` currently assert `polarity: "positive", modality: "asserted"` by
construction. Edge claims read the row; NODE claims (`nodeClaimOf`) keep the constants and say why in
place — a class declaration has no force to express.

**S6 — the corpus lanes declare an ontology.** Both billed corpus fixtures write a Stack ontology
(`fixture.ontology(...)` in `testing/kg-axis-suite.ts:385`, and a declaration for the ingest lane's
harness) instead of leaving `stacks.ontology` NULL. A declared `REQUIERE` must NOT be declared
multi-valued — that would settle the pair `compatible` by guard (`core/semantic/guards.ts:37-38`,
`isDeclaredMultiValued` at `:377`) and make the judgement unreachable.

**S7 — no new wire member.** The JEV request/response shape is untouched (S3). Any new field lives in
our graph and our record, never in the vendor envelope.

**S8 — no `partially_failed`.** A compile whose relationship rows carry a polarity value the validator
does not admit fails the graph write outright (`KgCompileRefusal` path) — never a partial write with a
finding count that contradicts it.

**S9 — the billed lanes stay opt-in and invisible.** `test/vendor-e2e` and `test:engine-e2e` keep their
suffixes (`*.vendor-e2e.ts`, `*.e2e.ts`), their globs and their preflights; `scripts/test-partition.ts`
enumerates `*.test.ts` only, so no tier may name them.

**S10 — behaviour on rows that predate the change.** An edge row without the new values reads exactly as
today (`positive`/`asserted`), so existing Stacks keep their current verdicts and no backfill is required.

## Tasks

**Total authored estimate: ≈ 830 lines (code ≈ 480, test ≈ 250, docs ≈ 100).** Under the ~1,000 ceiling
but close to it; the largest single task (T2) is ~190 and is split below the ~150 rule into T2a/T2b.
The human may slice at any task boundary — T1–T3 are the minimum that makes a HIGH reachable.

| ID | S# | Task | Route | Code | Test | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | S4, S10 | Store the force: `polarity`/`modality` columns on `ontology_relationships` (`db/schema.sql:174-205` + `db/migration_relationship_polarity.sql`), CHECK constraints, NULL default = today's meaning | worker | 35 | 20 | 10 |
| T2a | S4 | Extraction emits it: `ExtractedRelationship` gains the two fields (`core/extraction-types.ts:35-56`), the tool schema declares them (`core/graph-prompt.ts` relationship properties), the parser validates against the closed vocabularies | worker | 70 | 45 | — |
| T2b | S4, S8 | Consolidation persists it: `document-consolidation.ts:779-790` writes the values, the upsert keeps them, an unknown value refuses the write | worker | 60 | 40 | — |
| T3a | S4, S5 | The edge carries it: `RelationshipEdge` gains the two fields (`core/contradiction/types.ts:53-61`), `neighbourhood.ts` projects them from the row | worker | 45 | 25 | — |
| T3b | S5 | `normalizeEdge` reads the edge instead of the constants (`core/contradiction/normalize.ts:76-88`); `statementOf` unchanged; `nodeClaimOf` keeps the constants with the reason stated | worker | 30 | 30 | — |
| T4 | S2, S6 | Prove the guard fires: a deterministic case where one claim is `required:positive` and its peer `required:negative` settles `direct_contradiction` through `opposed_polarity` (`guards.ts:54-58`), without asserting anything about the model | worker | 15 | 55 | — |
| T5 | S6 | Both corpus fixtures declare an ontology and seed/emit the negative force; `test/vendor/vendor-e2e` stays one attempt per arm | worker | 45 | 25 | 20 |
| T6 | S2, S9 | Update the two operator docs: the ingest lane's "what the live run refuted" gains the payload cause; `docs/vendor-integration-tests.md` records the claim shape the engine now receives | worker | — | — | 45 |
| T7 | S8 | The refusal path: a polarity value outside the vocabulary refuses the graph write with a named reason, pinned by a database fingerprint | worker | 25 | 30 | — |
| T8 | S2 | Close the loop on the billed lanes: the seeded lane's floor (`ingest-compile-corpus.e2e.ts:178`) is the acceptance check, re-run by the human; no assertion about the model is added anywhere | human + verifier | — | — | — |

## Open decisions

**O1 — does `polarity` join the uniqueness key?** `unique_edge_per_stack (stack_id, from_entity_id,
to_entity_id, type)` (`db/schema.sql:200`) collapses two rows that differ only in force, so
"requires X" and "does not require X" **cannot both exist for one object**.
- **A: extend the constraint** to include `polarity` (and `modality`). Cost: T1 becomes ~55 code, the
  upsert in T2b must key on them, and every existing `on conflict` site is re-read. Truthful model.
- **B: keep the key, require distinct objects.** Cost: zero, but "not required" can only ever be said
  about a *different* object than the one required — which is exactly the corpus shape we have, and
  exactly the limitation a reader will hit next.

**O2 — who decides a relationship's polarity?**
- **A: the extraction model emits it** (T2a's schema fields). Cost: one prompt/schema change, and the
  value is non-deterministic like every other extracted field.
- **B: a deterministic rule derives it** from the predicate or the object name (`NO_*`, `no-`). Cost:
  no schema change and fully reproducible, but it invents meaning from spelling — the very inference
  `normalize.ts:1-20` refuses — and it would classify `redis-no-obligatorio` by its name, which is what
  fails today.

**O3 — which modality values are admitted to storage?** All four (`asserted`, `possible`, `required`,
`prohibited`) or only the two the opposition table can use (`required`, `prohibited`)?
- **A: all four.** Cost: the vocabulary must be validated in T1/T2b; `possible` enables the one
  compatibility entry (`guards.ts:268-274`).
- **B: only the two.** Cost: smaller CHECK; forecloses `possible:positive` vs `required:negative`.

**O4 — does the node claim ever gain force?** No (S5 says why). Confirming this keeps
`node-candidates.ts:163`, `:211` untouched; the alternative is a class declaration that carries
polarity, which no ontology in this repository declares today.

**O5 — which ontology do the corpus lanes declare?** The declared type set must name the entities the
fixtures store (`servicio`, `componente`, `insumo` / `cache-*`) or extraction will drop them under
enforcement (`parseTripletsWithOntology`).
- **A: a minimal fixture-local declaration** (three entity types, one relationship type). Cost: ~20
  lines per fixture, and the enforcement path becomes exercised by the lanes for the first time.
- **B: the generated default catalog.** Cost: zero new fixture lines, but the catalogue declares none of
  these types today, so it would reject every triplet.

**O6 — is the acceptance criterion "a HIGH appears" or "the pair is judged `direct_contradiction`"?**
- **A: `direct_contradiction` from the guard** (T4, deterministic, no vendor). Cost: proves the payload;
  leaves the model's severity band untested.
- **B: `HIGH`, i.e. band ∈ {severe, critical} and confidence ≥ 0.7** on the billed seeded lane
  (`decisions: 3`). Cost: three billed decisions, and the answer is the model's opinion on the day.

## Log

**L1 — the human's request, verbatim.** *"A — make the graph claim path able to express
polarity/modality, so the semantic engine can judge a negation as a negation and HIGH becomes reachable
on the ingest path."*

**L2 — the recon this document rests on, with path:line.** Edge identity is
`RelationshipEdge { id, stackId, fromEntityId, toEntityId, type, fromName?, toName? }`
(`core/contradiction/types.ts:53-61`); the row is `ontology_relationships` (`db/schema.sql:174-205`)
whose force column does not exist — the header of `core/contradiction/normalize.ts:1-20` says so in
prose and cites the schema as the reason; the two constants are `normalize.ts:84` and
`node-candidates.ts:163`, `:211`; the claim text is `statementOf` (`core/lint/semantic-contradiction.ts:127-131`);
the wire already carries both values (`core/semantic/questions.ts:191-192`); `judgedThreat` maps
`severe`/`critical` + confidence ≥ 0.7 to HIGH and everything else to MEDIUM
(`core/lint/semantic-judgement.ts:75-81`, `:129-131`), and a finding exists at all only when
`CONTRADICTORY_CLASSIFICATIONS.includes(classification) && confidence >= 0.7`
(`core/contradiction/severity.ts`, `keepsFinding`).

**L3 — what the recon refuted about option (ii).** An ontology-only route — "declare the negative
counterpart of a relationship type" — cannot reach `opposed_polarity`, because the guard requires the
SAME predicate (`guards.ts:54-58`) and our two edges both carry `REQUIERE`; and it cannot fix our corpus
at all, where the difference lives in the OBJECT NAME. Option (ii) is cheaper (no migration, `stacks.ontology`
is already `jsonb`, `db/migration_stack_ontology.sql`) but it expresses a fact about a *type*, while the
fact we must state is about *this assertion*. It stays available as a later fold (declared
`NO_REQUIERE` → predicate `REQUIERE` + polarity negative) and is NOT part of this feature.

**L4 — blast radius, counted.** 21 files mention `polarity`/`modality`; the ones that change behaviour
when a real value arrives are `core/contradiction/normalize.ts` (7), `node-candidates.ts` (8),
`core/semantic/guards.ts` (39 — read-only consumer), `core/semantic/questions.ts` (10 — the wire),
`core/contradiction/neighborhood` projection, plus `document-consolidation.ts`, `graph-prompt.ts`,
`extraction-types.ts` and the two corpus fixtures. Test files that pin the current constants and will
need a case each: `core/contradiction/normalize.test.ts` (5 mentions), `guards.test.ts` (57),
`questions.test.ts` (5), `pair.test.ts` (6), `assess.test.ts` (4). No deterministic KG rule reads
polarity today (`core/lint/` has no occurrence), so the deterministic lint's findings are unchanged.

**L5** — 2026-12-02, the job-level acceptance this feature never had, and the correction it forces on the registered two-door claim. Recorded here rather than in `per-dimension-compile-lint.md` because what it proves is THIS document's subject — a stored force reaching a judgement (`S2`, `S4`, `S6`) and the acceptance criterion `O6` asked about — and the per-dimension Specs own the ORDER of the steps, not the force; it merely reads their settled record as evidence.

**What now exists, at the place an operator and the panel actually read.** `packages/api/src/host/ingest-job-kg-polarity.test.ts` (`e3c0a382`) drives the real job runner with only the extraction (`prepare`) and the model replaced — the graph write, the deterministic lint over it, retrieval, candidate selection, the guard and the store are production's own — and the settled record is read back:

- **The pair survives the compile as TWO rows.** Two `prepare`-supplied assertions over ONE object (`REQUIERE`, `required:positive` against `required:negative`) are written by the compile's own upsert, and the read-back through `toRelationshipEdges` — the projection `relationshipEdgesOnTransaction` itself calls, so the selector is asked the same question retrieval asks it — sees `["negative/required", "positive/required"]` (`expectOpposedPairConsidered`, `:396-401`).
- **Retrieval admits it and the guard decides it with ZERO vendor calls.** `selectCandidatePairs` reports `totalCandidates: 1` over that projected graph, and the ask that follows is answered by the scripted JEV double (`enabledRuntime` → `scriptedJevClient`, `core/contradiction/contradiction-test-fixtures.ts:270-281`, `core/jev/doubles.ts:124`), so `direct_contradiction` is reached inside the process: no network, no credential, no billed decision.
- **The engine is asked exactly ONCE** — `requests: 1` beside `totalCandidates: 1` (`:401`) — which is what makes the appearance a judgement rather than a repeat ask.
- **The settled record carries it.** `lint.byDimension.kg.contradictions.status` is `evaluated` and `.questions` holds exactly one entry: `threat: "HIGH"`, `KG_SEMANTIC_CONTRADICTION_RULE`, a `kgf:` finding id and a `res_` token the store minted, with `reported: []` beside it — a HIGH is ASKED and never also listed in the capped frequent list (`expectOneQuestion`, `:365-373`).
- **Both halves are green, in two fields**: `ingest.status = "succeeded"` AND `compile.dimensions.kg.state.status = "succeeded"`, with the kg lint step `complete` (`expectSettledSuccess`, `:348-352`). A HIGH is therefore reachable on a job that SUCCEEDED, and that is the fact the two-door claim is about.

**The correction it forces: the registered claim is wrong as stated.** `odd/tasks/agentdocumentor-ui-plan.md:266` registers, as the operator-facing conclusion:

> **So: today every `HIGH` is an ABORT-style refusal, and the ASK arm has no producer.**

Its FIRST half is falsified by the entry above: a token-bearing HIGH exists on a finished run. The paragraph's second half — *"the run a question belongs to does not continue from the answer"* — still holds: nothing consumes the `res_` token to resume, so the run is finished before an answer could matter. **The sentence that replaces it, registered here:** *"today a `HIGH` can carry a `res_` token on a finished run, and no run continues from the answer."* The two-door question is therefore **"does the run wait?"**, not **"is there a token?"** — a panel that omits the ASK arm because no token exists would now omit a token it could render, and a panel that draws an answerable arm because a token exists would be inventing a consumer. Both errors stay available; the correction removes only the excuse that the token is unreachable.

**The zero, and the two grounds it rests on — both ASSERTED, neither inferred.** Arm B is the SAME fixture with identical force on both rows, and it carries no question, no reported entry, and `evaluated` status. A zero is not evidence by itself, so the suite earns it at both steps:

1. **The graph never held the pair.** Two rows stating the same force are ONE stored row, because the force is part of an edge's identity: `unique_edge_per_stack` now names `polarity` and `modality` under `nulls not distinct` (`packages/llmwiki-kg/db/schema.sql:562-565`, mirrored at `packages/llmwiki-kg/ts/src/schema-kg-ontology.ts:349-354`). Arm B's read-back is `edges` length 1 (`:447`).
2. **The selector would refuse the pair anyway.** Granted both rows, `selectCandidatePairs` reports `candidates: 0, totalCandidates: 0` for that graph (`:437-441`), so nothing was billable.

So the empty list means "never admitted", not "judged compatible", and the engine's request count of `0` (`:442`) is what distinguishes the two. That is the same distinction the record's own `status` arm exists to make: `evaluated` beside empty lists is a VERIFIED clear only while the counts around it agree.
