# KG maintenance checks — three deterministic checks, Phase 1 map (merged shape)

Feature: the KG twin of `feat/wiki-maintenance-checks`. Phase 1 is a read-only map; nothing under `packages/` was touched.
Base: `02dc51c8280f53120b67ba185dc571a8210ef127` — `feat/kg-graph-health` merged into `main`, and this worktree was fast-forwarded onto it from `26d7c500` (`git merge --ff-only`, 24 files, 5045 insertions).
Outcome: **K1 is buildable. K2 is buildable and now has a shipped precedent. K3 as specified is NOT buildable** and is reported, not built. Eight assignment premises are wrong; see `## Premise corrections`.

## Specs

**S1 — Three checks, and nothing else.**
Assignment, verbatim: "**Three deterministic checks, and nothing else.**"
Forbidden, verbatim: "no contradiction detection, no NLI, no DeBERTa, no embeddings, no pgvector, no similarity threshold, no provider call, no LLM, no `jev`, and **no scaffolding for any of them**."
Acceptance: no file this feature adds names contradiction, NLI, embeddings, pgvector, similarity scoring, `jev` or a provider call outside `## Deferred`. Semantic duplicate detection is deferred with its reason, not stubbed.

**S2 — K1: orphan entity, an observation and never a defect.**
Definition, assignment verbatim: "An `ontology_entities` row in the Stack with zero rows in `ontology_relationships` on either side."
Relationships are directed — two directional foreign keys — so the orphan test counts **both** sides; an entity with only incoming edges is not an orphan:
~~~
schema.sql:80-81
    from_entity_id uuid not null references ontology_entities(id) on delete cascade,
    to_entity_id uuid not null references ontology_entities(id) on delete cascade,
~~~
Edge identity is per Stack: `unique_edge_per_stack unique (stack_id, from_entity_id, to_entity_id, type)` (`packages/llmwiki-kg/db/schema.sql:201-203`), confirmed live in the catalogue, which also carries `unique_edge_identity_per_stack UNIQUE (stack_id, from_entity_id, to_entity_id, identity_key)`.
Population: every `ontology_entities` row in the Stack, both verdict classes. The population label says "entities", in words, and says that it is every verdict class.
**No side of the check filters by verdict.** This report states the STORED graph: its pinned scope statement declares every figure to be the graph before any verdict filter, and the six shipped axes obey it, so which rows an ontology verdict refused is A4's statement rather than this axis's excuse. An entity whose only edge was refused is CONNECTED here, and that refused edge stays A4's finding; read the other way, a rejected entity belongs to A5's population and is an orphan only when no row at all touches it. The alternative — filtering both sides — was this map's own recommendation, and it was withdrawn during T3 (D3): an axis that filtered its own population would put two notions of "in the graph" into one report, and a reader comparing A4's refused edge against A5's silence would have no way to tell which record was lying. The intra-record consistency concern is real, but it belongs one level up, at the report, which answers it by stating the split instead of applying it.
There is no severity field (S6), so the ruling that an orphan is an observation is carried by the axis id, the population label, and the S8 pin — not by a field.

**S3 — K2: missing relation, deterministic, and it must agree with A1c about what a `kg_evidence` row means.**
Definition, assignment verbatim: "Two entities that co-occur in the same source document (and, if `kg_evidence` carries it, the same chunk) but have no relationship row between them."
The evidence ref carries the entity's identity key, so resolution needs no model:
~~~
packages/llmwiki-kg/ts/src/routes/ingest/candidates.ts:94-97
/** The run-scoped ref of one entity candidate: its identity, inside this document. */
export function entityRef(documentId: string, identityKey: string): string {
  return `entity:${documentId}:${identityKey}`;
}
~~~
It is persisted verbatim (`routes/ingest/persist-classification.ts`, the insert of `provenance.candidateRef`) and pinned empirically at `routes/ingest/classification.test.ts:387` (`toMatch(new RegExp(...))` over the `entity:<documentId>:` prefix).
**Resolution compares a stored ref; it never parses one.** A1c resolves a candidate ref to a row by suffix equality, which is a consequence of where it starts and not a form K2 may reuse:
~~~
packages/llmwiki-kg/ts/src/core/health/attribution.ts:236-248
  for (let start = 0; start < keys.length; start += EVIDENCE_KEY_BATCH) {
    const batch = keys.slice(start, start + EVIDENCE_KEY_BATCH);
    const matches = sql.join(
      batch.map((key) => sql`right(e.candidate_ref, char_length(${key}) + 1) = ${":" + key}`),
      sql` or `,
    );
    const refs = await tx.execute<{ candidate_ref: string }>(sql`
      select distinct e.candidate_ref
      from kg_evidence e
      where e.stack_id = ${stackId}
        and e.candidate_kind = 'relationship'
~~~
K2 resolves an evidence row to its entity by rebuilding the ref and comparing it exactly: `e.candidate_ref = 'entity:' || e.document_id::text || ':' || en.identity_key`, within the same `stack_id`. Suffix equality is NOT sound here, and the reason is measurable: an entity whose identity key is `legal` compares equal to the tail of `entity:<doc>:jordan#ctx:legal`, because the colon guard only prevents a partial-word match, not a key that follows an interior colon — and anchored keys carry colons by design (`core/identity/key.ts:36-42`). A1c uses suffix equality because it starts from relationship rows and never sees a document id; K2 starts from `kg_evidence` rows, which carry `document_id`, so exact equality is available and is used. No string is parsed or inverted.
**Two axes read `kg_evidence` and they must not disagree about a row.** They do not, and the reason is structural: they read disjoint halves of the same `candidate_kind` partition. A1c asks, of a **relationship** row, whether any evidence row resolved to it — presence, never ownership (`core/health/attribution.ts:160-176`). K2 asks, of **entity** rows, which entities share a document or chunk. Neither can contradict the other about a row because neither reads the other's rows.
Chunk grouping follows the shipped reader, which pairs on `document_id` and `chunk_index`, not on `chunk_id` (`routes/reclassify/select.ts:172-174`, `join document_chunks dc on dc.document_id = e.document_id and dc.chunk_index = e.chunk_index`). `document_id` is NOT NULL; `chunk_id` and `chunk_index` are nullable (live catalogue), so document-level co-occurrence is the always-available signal and the chunk refinement is best-effort. Which level the axis groups at is D2.
Exclusion: a pair is linked if **any** `ontology_relationships` row joins the two entities in **either** direction, whatever its verdict — a refused edge is a stored row and the refusal is A4's business, not this axis's (S2's rule, now unfiltered: D3 is withdrawn); direction is identity here because there are two edge-identity constraints on the table.
Co-occurrence is not evidence of a relation, and the axis says so in words.

**S4 — K3: exact duplicate entity. Ships as a REFUSED record — not a counting check, and not an omission.**
Assignment, verbatim: "Two entities in the Stack whose normalized identity (name and/or label and/or alias, case- and whitespace-folded) is identical. Severity `warning`."
Ruling (D1, resolved and recorded in L17): duplication here is not a deferred feature, it is an inexpressible one, so the report must say so rather than imply a search that found nothing — **"A check that cannot fire is a false zero."** K3 is therefore **not built as a counting check** and **not omitted either**: it ships as `A7-duplicate-entity`, a `no-verificado` record whose count and population are fixed at 0 by the shared constructor, with a reason that quotes the constraint and the trigger below rather than describing them. No query, no read, no fold, no severity, nothing written (`core/health/duplicate-entity.ts`, one export per axis, unread `(tx, stackId)` parameters following `staleness.ts`).
1. There is no `label`, no `aliases`, no normalized column. A catalogue query for `%label%|%alias%|%normal%` on `ontology_entities` returned nothing; the table is `id, stack_id, name, type, description, properties, confidence, verified, last_seen_at, extracted_at, extracted_by_model, source_kind, pipeline, created_at, updated_at` plus later `identity_key`, `ontology_verdict`. "name and/or label and/or alias" collapses to `name`.
2. A bare-name duplicate is forbidden by constraint:
~~~
schema.sql:522-526
alter table ontology_entities drop constraint if exists unique_name_per_stack;
alter table ontology_entities drop constraint if exists unique_identity_per_stack;
alter table ontology_entities add constraint unique_identity_per_stack
    unique (stack_id, identity_key);
create index if not exists idx_entities_stack_name on ontology_entities (stack_id, name);
~~~
with `identity_key` filled by `if new.identity_key is null or btrim(new.identity_key) = '' then new.identity_key := lower(btrim(new.name));` inside `create trigger fill_identity_key before insert or update of name, identity_key on ontology_entities` (`schema.sql:550-559`, `:572-574`). Two rows cannot differ only by case or surrounding whitespace. The check could never fire — the same conclusion the wiki sibling reached for slugs.
3. The only representable duplicate is a name with a **distinct** identity key, and the schema records that as a deliberate fix:
~~~
schema.sql:519-521
-- Identity instead of spelling: `unique (stack_id, name)` merged homonyms, so the
-- identity key replaces it. The plain `(stack_id, name)` index keeps the `lower(name)`
-- lookups the read paths perform fast.
~~~
`idx_entities_stack_name` is non-unique, so nothing forbids it. Two `Jordan`s in one Stack are two rows `jordan#ctx:legal` and `jordan#ctx:sports` by design.
Consequence: a COUNT over normalized `name` could only fire on deliberately disambiguated homonyms — false positives by construction — and would still never report the exact duplicate it names. So no count is produced at all: A7 refuses, its reason states the constraint and the trigger, names `db/schema.sql:519-521` for the homonym case, and ends by saying that **"A count of zero here would claim a search that could not have found anything."** The severity question dissolves with the count — there is no severity field (S6), and a record that measured nothing cannot claim one. Pinned by `core/health/duplicate-entity.test.ts`: state `no-verificado`, both figures 0, `items` empty, the reason verbatim, the key set exactly the refused shape's (no severity), and a fingerprint proving the call touched no table.
**A DDL-only reader reaches the opposite conclusion**: `schema.sql:172` still declares `constraint unique_name_per_stack unique (stack_id, name)` and `:522` drops it. The live catalogue is the only reliable source — 9 constraint rows on `ontology_entities`, `unique_name_per_stack` absent. Recorded because that trap produced a wrong claim during this map.

**S5 — One shape, one route, no closed union to extend, classes named per record.**
Compose into the shape declared once in `@repo/foundation` and the route already on the stack-graph router. No second envelope, no second shape, no second route.
~~~
packages/foundation/src/health-report.ts:132-152
export interface HealthAxisRecord {
  /** Which axis this is, named by the dimension that measured it. */
  readonly axis: string;
  /** Derived by the constructors below, never written by a caller. */
  readonly state: HealthMeasurementState;
  /** What the axis found; `0` when `state` is `no-verificado`. */
  readonly count: number;
  /** How much it was measured against; `0` when `state` is `no-verificado`. */
  readonly population: number;
  /** What `population` counted, in words, whenever there is a population to describe. */
  readonly populationLabel?: string;
  readonly reason?: string;
  /** The named findings, never only their number. */
  readonly items: readonly HealthNamedItem[];
}
~~~
**`axis` is a plain `string`.** The only closed union in the shape is the state union, `measured | measured-empty | no-verificado` (`:96-110`). There is no closed axis-id union anywhere in `@repo/foundation`, `packages/llmwiki-kg` or `packages/api` — a repo-wide grep for `HealthAxisIdV1` returns 23 hits, all in `packages/wiki/src/linter/`, where that union is wiki-only and today carries `A1`–`A5` (`packages/wiki/src/linter/health.ts:61-63`).
Gate: `measuredAxis` asserts whole non-negative `count` and `population` and `count <= population`; `refusedAxis` demands a stated, non-blank reason. The interface asks for named items — "never only their number" — so a positive count supplies them as a contract matter.
Measured-and-empty is already correct and needs no work: `state: population === 0 ? "measured-empty" : "measured"`. The wiki defect at `packages/wiki/src/linter/health.ts` (`emptyPopulationReason` refuses any population that is not a positive integer, so a measured-and-empty wiki renders unmeasurable) is **not** inherited by this shape. Named, not fixed, and not in this feature's path.
**Every record names its class** through the axis id and the population label, following the shipped precedent `A4-class-composition/entities` and `/relationships` (`core/health/class-composition.ts:226`). There is no class field and none is added.
Axis ids for this feature: `A5-orphan-entity` and `A6-missing-relation`. Ids are per-module string constants, one home each (`A1a`/`A1b` in `attribution.ts`, `A1c-evidence-presence` at `attribution.ts:118-119`, `A2-staleness` at `staleness.ts:69-70`, `A3`, `A4`), and `A5` and above are unused today.

**S6 — There is no severity field, so severity is a ruling, not a value.**
~~~
packages/foundation/src/health-report.ts:18-22
 * This module deliberately declares no `verdict`, no severity, no `direction` and no
 * `deterministicErrors`. ... a field nothing consumes is a claim nobody checks.
~~~
Zero grep hits for severity in `packages/foundation/`, `core/health/`, `routes/stack_graph.ts` or `packages/api/`; the single foundation hit is that comment. `state` cannot carry it — the state union is closed to three members.
So no check may claim to set a severity. What a check's ruling becomes instead: its axis id, the axis scope statement in words, and each item's `detail`. Wiki contrast, for the record: severity is a field of the *finding* (`packages/wiki/src/linter/types.ts:7-20`, `severity: "error" | "warning" | "info"`) and no axis there carries one either.

**S7 — Consumer-visible surface is the route's pinned axis list, and it is Risk item 3.**
The route is `STACK_GRAPH_HEALTH_PATH = "/domain/kg/stacks/:stackId/graph/health"` (`routes/stack_graph.ts:229`), composed by `core/health/report.ts` into **ten** records. The list is pinned, in order, by test:
~~~
packages/llmwiki-kg/ts/src/routes/stack-graph-health.test.ts:83-95
/** The ten axis ids, in the order a report must carry them. */
const AXIS_ORDER = [
  "A1a-direct-attribution",
  "A1b-transitive-attribution",
  "A1c-evidence-presence",
  "A2-staleness",
  "A3-endpoint-integrity",
  "A4-class-composition/entities",
  "A4-class-composition/relationships",
  "A5-orphan-entity",
  "A6-missing-relation",
  "A7-duplicate-entity",
] as const;
~~~
asserted further at `:149` `expect(body.axes).toHaveLength(10)`, `:156` `expect(body.axes.map((axis) => axis.population)).toEqual([5, 5, 5, 0, 5, 5, 5, 5, 0, 0])` with the matching state array at `:157-168`, and `:207-210` the exact-order and no-duplicate pins plus `expect(second).toEqual(first)`.
Adding axes changes the serialized report for every consumer of that route: **ten** records in total, and both pinned arrays move. That is `Risk: item 3` and it gets independent verification, not a self-review. A7's entry in both arrays is **0 / `no-verificado`**, which is the record's fixed shape and not a fact about the fixture: the tenth record breaks nothing else in either suite.
The shape-compatibility pin that compares this shape field-for-field with the wiki linter's (`packages/foundation/src/health-report-shape-compatibility.test.ts`) should NOT move, because adding axes adds no field. If it moves, the change has gone wrong.

**S8 — Tests.**
Bisected pair per axis: a fixture carrying the condition produces the finding with its population; a clean fixture produces silence with its population. For K1 the pair is an entity with no edge on either side versus an entity that appears only as `to_entity_id` — the direction pin. For K2 the pair is two entities sharing a chunk with no edge versus the same two with an edge in one direction only — also a direction pin.
The fold pin, and it is not optional: **import `normalizeCatalogName` (`core/catalog/names.ts:40-42`) and write no fold.** A1c's sibling suite is the precedent for why — a second fold in SQL disagreed with the real one on non-breaking space and U+0130 and produced a false finding while every behavioural test was green, and the structural pin that replaced it asserts the module source contains no `regexp_replace` and imports the one real fold (`core/health/evidence-presence-fold-parity.test.ts:167-180`). K2 compares identity values that the same code path produced, so it needs no fold at all; any name-based check that appears later inherits this rule.
The soundness pin: an entity keyed `legal` must not absorb the evidence of an entity keyed `jordan#ctx:legal`, and a pair involving only the first must be judged on its own evidence. The anchored-key requirement stands, restated in the same terms: an anchored key (`jordan#ctx:legal`) must still resolve — through exact ref equality — so the case that proves the guard must not also silence the anchored entity. Suffix equality passes the first half and fails the second.
Gate invisibility is a test obligation, never a premise — there is no lint or health exit-status site to cite. `grep -rn "process\.exit" packages/ src/ test/ --include=*.ts` returned only `packages/api/src/serve-bind.ts:121-145` (HTTP serving), `packages/api/src/main.ts:564` (CLI usage) and `packages/llmwiki-kg/ts/src/index.ts:21,38,90` (config and database setup). The test asserts the route answers 200 with the axis present on a stack full of orphans, and the absence claim carries its command.
Read-only pin: a KG precedent exists — `core/health/health-mutates-nothing.test.ts` — so the new axes extend that suite rather than inventing a shape.

**S9 — Constraints.**
`wiki → kg` and `{wiki, kg} → api` stay forbidden. No `.env`, no keys, no credentials, no provider spend. Nothing pushed, no PR, no merge. Work-unit slices of about 400 authored lines. A `Risk:` line on every commit; the axis-addition commit carries `Risk: item 3`.
**Do not build a staleness axis on `extracted_at`.** A2 is `no-verificado` because `extracted_at` keeps the FIRST extraction and a re-extraction leaves it untouched on both tables, as does a second document corroborating the same row (`core/health/staleness.ts:111-113`, pinned at `staleness.test.ts:141-156`). There is no timestamp that says when the graph last looked.

**S10 — Evidence obligations.**
Every premise carries `path:line`. An absence claim carries the command whose output was empty. A claim about which commit code sits in quotes the commit — this map needed that twice, because the branch head moved twice under it (`95243cd` → `658adf14` → merged `02dc51c8`), and one earlier reading of "six axis records" was stale by the time it was written. When a gate count is stated, name the list, never the number. "Six gates" is worth nothing; `STATIC_GATES` is a fact. This is the same family as a count without a named population: the two sixes in this repository differ by four members, and stating the number instead of the list is what let a unit report its gates clean while the gate that sees its defect never ran.
**A zero intersection proves the diffs are disjoint, never that the trees agree.** `comm -12` compares changed-path SETS, so a zero count says nothing about whether two trees carry the same content on the same paths; and a branch cut from an older base carries the UNFIXED content of every path it never touched, so two trees can disagree precisely where the intersection is empty. This was measured, not argued: a zero intersection in this unit hid that a sibling branch's tree carried the pre-fix `[index, name]` line in `core/health/health-harness.ts` while this branch carried `[, name]`, because the base commit is the fix. Therefore a union is built with a real merge and verified with `git merge-tree --write-tree`; it is never reconstructed by copying blobs from a sibling branch, which would revert an ancestor's fix. Same family as naming a list instead of a count: a measurement whose scope is narrower than the claim resting on it.

## Map

| # | Question | Answer |
| --- | --- | --- |
| 1 | Entity identity for K3 | `name` exists; no `label`, no `aliases`, no normalized column (catalogue query empty). Identity is `identity_key`, trigger-filled as `lower(btrim(name))`, constrained unique per stack. Bare duplicates unrepresentable; anchored homonyms representable **by design** (`schema.sql:519-521`). K3 cannot fire as specified. |
| 2 | Relationship identity, denominator, directedness | `unique_edge_per_stack (stack_id, from_entity_id, to_entity_id, type)` plus live `unique_edge_identity_per_stack (stack_id, from_entity_id, to_entity_id, identity_key)`. **Directed** (two directional FKs). K1 counts both sides; K2 treats an edge in either direction as linked. |
| 3 | The two classes | Not one graph: two tables, `ontology_entities` and `ontology_relationships`. The CHECKs are verdicts (`ontology_verdict IN ('accepted','rejected')`), not class discriminators. Class is named per record by the axis id, as `A4-class-composition/entities` already does. |
| 4 | `kg_evidence`, measured | 16 columns (live catalogue). `document_id` NOT NULL; `chunk_id` and `chunk_index` nullable; offsets nullable behind `valid_evidence_offsets`; `candidate_kind` CHECK `('entity','relationship')`; `candidate_ref` text, **no FK**. K2 can attribute document, chunk index and — through suffix equality — the entity identity key. It cannot attribute an entity UUID directly, a guaranteed char range, or why a pair occurs together. Measured distribution: the live `test` database holds **0** `kg_evidence` rows, so columns are measured and data shape is not. |
| 5 | The existing shape | `HealthAxisRecord` requires `axis, state, count, population, items`; `populationLabel` and `reason` optional (`health-report.ts:132-152`). Gate: whole non-negative count and population, `count <= population`, stated reason when refused. Measured-and-empty is already correct (`population === 0 → "measured-empty"`); the wiki refusal is not inherited. |
| 6 | Tier vs severity | No severity exists on this side. Tier exists only as `LintTierV1 = "deterministic" \| "provider-judgement" \| "derived-view"` in the wiki package (`packages/wiki/src/linter/tiers.ts:46`). No closed severity union gains members. |
| 7 | Exit semantics | No decision site ties a finding severity to an exit status (the three grep hits are HTTP serving, CLI usage, config). Recorded as a test obligation. |
| 8 | Is there a closed axis-id union to extend? | **No.** `axis: string`; the only closed union is the three-member state union; `HealthAxisIdV1` is wiki-only and stops at `A5`. The surface that actually changes is the route's pinned `AXIS_ORDER`. |

## Open decisions

**D1 — K3 has no honest form. RESOLVED (L17).**
The three options were: (a) drop K3 and deliver two axes, naming the reason; (b) redefine it as an explicit observation over same-name entities with distinct identity keys; (c) replace it with a different third check.
The ruling: **"A check that cannot fire is a false zero."** Duplication is inexpressible rather than deferred, and the report says so: `A7-duplicate-entity` reports **`no-verificado` rather than `0`**, with a reason quoting `unique_identity_per_stack` and `fill_identity_key`. So the third axis ships — as a refusal, which is why neither (a) nor (b) was taken. (a) would leave the fact out of the report entirely, and (b) would report a design intent as a defect. (c) has no candidate left: everything measured is either already `A3-endpoint-integrity`'s or unfireable.

**D2 — K2's grouping level.** Document-level is what the assignment says; chunk-level is the shipped precedent and the tighter signal, and it bounds each group to one chunk's entities where document-level pairs are quadratic with no defensible cap. Recommendation: group at chunk level, say so in the population label, defer document-level with the pair-explosion reason. Needs a ruling because it narrows the assignment's words.

**D3 — population filters. WITHDRAWN (L12).** The recommendation was to filter both sides by `ontology_verdict = 'accepted'`, so rejected candidates would not manufacture orphan and co-occurrence noise. Withdrawn during T3, because the report's pinned scope statement declares its figures unfiltered and the six shipped axes obey it: the right resolution was to drop the filter rather than amend a contract string in four places to fit a recommendation made during the map. The concern it answered — two notions of "in the graph" in one record — is real, but it belongs one level up, at the report, which answers it by stating the class split instead of applying it.

## Tasks

Implementation now follows immediately; the merge dependency is resolved at `02dc51c8`. Every task below names the commit that delivered it, by the hash that commit carries after the rebase onto `da749ef5` rewrote the whole branch (L19). The first commit carried this document plus T1.

- T0 — Phase 1 map (this document). No source change. Specs S1-S10. Delivered in `de38fca7`, in the same commit as T1.
- T1 — K1: axis `A5-orphan-entity` module plus bisected test including the direction pin. Specs S2, S5, S6. Surfaces: `packages/llmwiki-kg/ts/src/core/health/`. Delivered in `de38fca7`: `A5-orphan-entity`, 9 tests, RED then GREEN, both correction pins present.
- T2 — K2: axis `A6-missing-relation`, exact-ref-equality resolution over `candidate_kind='entity'`, the anchored-key soundness pin and the one-direction-linked pin. Specs S3, S5, S8. Surfaces: `packages/llmwiki-kg/ts/src/core/health/`. Delivered in `8a51ec1c`: `missing-relation.ts` plus its test, 10 tests, RED then GREEN, chunk-level grouping per D2 (L10).
- T3 — Integration: compose both axes in `core/health/report.ts`, re-pin `AXIS_ORDER` and the length and population arrays in `routes/stack-graph-health.test.ts`, update the docs that describe the axes, and leave `health-report-shape-compatibility.test.ts` untouched. Specs S5, S7. Surfaces: `packages/llmwiki-kg/ts/src/core/health/`, `packages/llmwiki-kg/ts/src/routes/`, `docs/`. Risk: item 3. Delivered in `483b0fe6`: nine records composed, `AXIS_ORDER` plus the population and state arrays re-pinned at 9, `docs/kg-mcp.md` updated (L11).
- T4 — Gate-invisibility and read-only pins at route level, extending `health-mutates-nothing.test.ts`. Spec S8. Surfaces: `packages/llmwiki-kg/ts/src/routes/`, `packages/llmwiki-kg/ts/src/core/health/`. Delivered in `483b0fe6`; the same pin file was extended again in `e2168129`.
- T5 — Close: the gate set, and re-verification that `## Deferred` was not scaffolded. Specs S1, S9. Delivered in `7e997993`: the six gates ran in order, each reported per gate in L15 and L16, `## Deferred` re-checked with no scaffolding found, and the four lint violations this feature introduced fixed in its own test files rather than baselined.
- Record-only slices after T5, no code: `c3316322` (L16, the measured correction of L15), `d9710b93` (L17-L18, the K3 ruling and the gate-list measurement), `69319200` (S10's naming rule, the checklist omission and pin scope). The two test-only slices between T3 and T5 are `cc479862` (the axes pinned above their unit suites) and `0e604608` (the no-fold pin), and the A7 implementation slice, which carries `Risk: item 3` alone, is `e2168129`.

## Deferred — named, with the reason, nothing scaffolded

- **K3 exact duplicate entity** — NOT deferred: it ships as the refused record `A7-duplicate-entity` (S4, D1 resolved in L17), because the condition is inexpressible under `unique_identity_per_stack` and the representable case is a deliberate design state (`schema.sql:519-521`).
- **Contradiction detection** — explicitly out of scope here and in the sibling unit. No NLI, no DeBERTa, no Ragas, no MiniCheck.
- **Semantic duplicate detection** — needs embeddings and a declared threshold, and a threshold is an indefensible magic number.
- **Document-level co-occurrence in K2** — quadratic pairs with no defensible cap; see D2.
- **A staleness axis over `extracted_at`** — the timestamp does not advance on re-extraction (`staleness.ts:111-113`), so there is nothing to measure.
- **MCP twin of the health surface** — already a named follow-up of the sibling unit, not this one's.
- **The wiki `emptyPopulationReason` refusal** — a real defect one layer up, outside this feature's path. Named, not fixed.
- **`candidate_ref` as a decoded field** — it is a string convention, not a column with structure; a decoded key is stored nowhere and adding one is a schema change nobody asked for.

## Follow-ups

- **The documented pre-commit checklist omits `typecheck:kg`.** `AGENTS.md`'s Pre-Commit Checks list `tsc`, `typecheck:tests`, `build`, `test:affected`, `fallow:ci`, `lint`; `STATIC_GATES` (`scripts/static-gates.ts:123-130`) instead carries `typecheck:kg` and `fallow:kg` and omits `build` and `test:affected`. A unit that follows the documented checklist to the letter therefore **never runs `typecheck:kg`**, which is the mechanical cause of a merged branch reporting its gates clean while `main` went red on that gate. It is a documentation defect with a mechanical consequence and gets its own unit; fixing it here would enlarge a delivery that is not about the procedure.
- **Pin scope, one pattern, three instances.** Three pins in this repository hold narrower ground than the claim made about them: `core/health/evidence-presence-fold-parity.test.ts` reads one source file (`ATTRIBUTION_SOURCE`), so a fold born in a new module passes it — proven in this unit by planting one; a digest taken over a slice of a file is evidence about the window rather than the content; and this unit's own no-fold pin cannot cover `A7-duplicate-entity`, because `A7`'s reason quotes `lower(btrim(name))` inside a string literal and the pin's source stripper drops comments only, so a module could carry a fold in a string and pass. The remedy for the third is to strip string literals in that shared helper; the remedy for the first is to read the directory rather than one path. Both belong to the unit that owns those files.
- **Widen the shipped fold pin from one file to the health directory.** Named here so it is not lost: the shipped pin belongs to `feat/kg-graph-health`'s surface, and mixing it into this branch's consumer-visible slice would blur a commit review should be able to take alone. This unit's per-module pin stands as the local guarantee until then.

## Premise corrections found by this map

1. **K3 cannot work as written.** No `label` or `alias` exists to fold, and case/whitespace-normalized duplicates are already forbidden by `unique_identity_per_stack` plus the `fill_identity_key` trigger. What remains is deliberate homonym disambiguation, recorded in the schema as the fix rather than the bug.
2. **"This graph holds entity and relationship verdicts in one graph via a CHECK constraint" is not what the schema does.** Two tables; the CHECK is `ontology_verdict in ('accepted','rejected')`, a verdict. The requirement it was meant to serve — every record names its class — is met by the axis id, as the shipped `A4` records already do.
3. **There is no closed axis-id union to extend, on `main` or anywhere else on this side.** `axis` is `string`; `HealthAxisIdV1` is wiki-only. The instruction guarded a symbol this feature would never touch, and the surface that actually changes is the route's pinned `AXIS_ORDER`.
4. **There is no severity field, so "severity `info`" and "severity `warning`" are rulings with no representation.** The shape declares their absence deliberately.
5. **The measured-and-empty defect is not in this path.** The KG shape answers `population === 0` with `measured-empty`; only the wiki refuses it.
6. **`candidate_ref` is not one shape.** The relationship form is `relationship:<documentId>:<foldedFrom>|<foldedPredicate>|<foldedTo>` (`candidates.ts:100-108`), but the **entity** form — the one K2 needs — is `entity:<documentId>:<identityKey>` (`candidates.ts:94-97`), where the third segment is a possibly colon-bearing identity key and not a folded triple. Treating the relationship format as the format would have made K2 look unbuildable.
7. **The pinned commit drifted twice.** The assignment named `95243cd`; the branch head was `658adf14`; the merged commit is `02dc51c8`. Anything that quoted "six axis records" was already stale at `658adf14` (seven there) and is wrong at the merge.
8. **A1c is not in `evidence-presence.ts`.** There is no such module: the axis lives in `core/health/attribution.ts:118-119` and only its test files carry the `evidence-presence` name. Its `kg_evidence` read has zero joins, and it resolves by suffix equality, not by a join to `ontology_relationships`.

## Log

L1 — The assignment received for this turn. Check definitions, verbatim: "**K1 — orphan entity.** An `ontology_entities` row in the Stack with zero rows in `ontology_relationships` on either side. Severity `info`: the human has already ruled that an orphan is not a defect, it is an observation." / "**K2 — missing relation.** Two entities that co-occur in the same source document (and, if `kg_evidence` carries it, the same chunk) but have no relationship row between them. **Deterministic: `kg_evidence` records `document_id`, `chunk_id` and char offsets — that is the co-occurrence source of truth, not an embedding.** Severity `info`: co-occurrence is not evidence of a relation." / "**K3 — exact duplicate entity.** Two entities in the Stack whose normalized identity (name and/or label and/or alias, case- and whitespace-folded) is identical. Severity `warning`: a collision of exact identity is a real defect with zero false positives by construction." Prohibition, verbatim: "**FORBIDDEN, and it is not negotiable**: no contradiction detection, no NLI, no DeBERTa, no embeddings, no pgvector, no similarity threshold, no provider call, no LLM, no `jev`, and **no scaffolding for any of them**." Order, verbatim: "**Write the map into it. Do not commit yet**".

L2 — Phase 1 executed read-only in three evidence passes with disjoint scope (repository source; git plus the live database catalogue; then two follow-ups on the conflicts the first passes produced). No source file was created or edited. Nothing committed, staged or pushed.

L3 — Two conflicts were adjudicated rather than averaged. (a) One pass read `constraint unique_name_per_stack unique (stack_id, name)` at `schema.sql:172` and concluded bare-name duplicates were impossible; the same file drops it at `:522` and the live catalogue confirms it is absent. Both are true about different lines; only the catalogue is a statement about the database. (b) Two passes disagreed on whether `kg_evidence.candidate_ref` can be reconnected to an entity. Traced to the end: `entityRef` builds `entity:<documentId>:<identityKey>`, it is persisted verbatim, one test pins the prefix, and A1c now ships the very resolution K2 needs. The "unreachable" verdict was wrong, and its own quotes disproved it.

L4 — Soundness hazard recorded instead of discovered in review: identity keys contain colons by design, so the natural "decode after the last colon" shortcut silently returns a fragment. The spec mandates suffix equality, which is exact for every key shape, and S8 pins anchored keys so the shortcut cannot return.

L5 — Document first written at base `26d7c500`, uncommitted, per instruction.

L6 — Manager, verbatim, mid-Phase-1: "**`feat/kg-graph-health` is merged into `main` at `02dc51c8280f53120b67ba185dc571a8210ef127`.**" / "**Your branch is based on `26d7c500`, so rebase onto `02dc51c8` and read the shape **as merged**, not as your Phase 1 read it.**" / "**The closed union you must extend is live on `main` now.** **Your three checks compose into it and into the existing `GET /domain/kg/stacks/:stackId/graph/health` route. Still no second envelope, no second shape, no second route.**" / "**`A1c` is now an **existing** direction in that family** — attribution through `kg_evidence` rather than through endpoints … **Read it before designing K2's co-occurrence axis, because K2 uses the same table and a different question, and two axes reading `kg_evidence` must not disagree about what a row means.**" / "**A1c also established something you need: `candidate_ref` is NOT an id.** **It is `relationship:<documentId>:<foldedFrom>|<foldedPredicate>|<foldedTo>` (`candidates.ts:100-107`), and it is resolved through the shipped reclassify reader's folded-triple suffix.** **If K2 needs to join evidence to a relationship, use that path — do not invert or parse the string yourself.**" / "**And it found a live trap in exactly your territory: a second name fold in SQL beside `normalizeCatalogName` disagreed with it on 5 of 25 stress inputs and produced a **false finding** while every test was green … **K3 normalizes identity, so K3 is the next thing that would grow a second fold. Import the one real fold; do not write a normalizer.**" / "**A2 stays `no-verificado`, measured: `extracted_at` does not advance on re-extraction on either table … Do not build a staleness axis on top of it.**" / "**Proceed with Phase 1 as briefed — the map is still the deliverable for this turn, and the implementation now follows immediately after it rather than waiting on me.** **Report the map, and name every place my brief is wrong.**"

L7 — Acted on L6 in order: fast-forwarded onto `02dc51c8` (`git merge --ff-only`, 24 files, 5045 insertions, exit 0, untracked document preserved at 129 lines), then re-read the shape as merged and revised this document against it. One instruction landed on the wrong check: the second-fold warning names K3, but K3 is measured unbuildable and normalizes nothing as specified — the axis that touches identity is **K2**, whose resolution compares stored identity values through suffix equality and therefore needs no fold at all. The rule is kept and widened in S8 because the next name-based check would be the one to grow a second fold, and A1c's structural pin is the precedent to copy.

L8 — This document remains uncommitted. Its first commit carries this file plus T1.

L9 — T1 delivered as `A5-orphan-entity` (8 tests, RED then GREEN, and a mutation that deleted the `to_entity_id` clause failed 4 of 8 — the direction pin bites). One ambiguity in T1's own delivery was resolved against the code: the edge existence test had been left unfiltered by `ontology_verdict` while the entity population was filtered, so the record held two notions of "in the graph"; both sides are now `accepted`. Reviewing S8's soundness pin against S3's rule showed the rule itself was wrong: suffix equality matches a bare key `legal` against the anchored key `jordan#ctx:legal`, so S3 now mandates exact ref equality, which is available to K2 because a `kg_evidence` row carries its `document_id` and A1c's suffix form is a consequence of not carrying one.

L10 — T2 delivered as `A6-missing-relation`. The resolution is exact ref equality, not A1c's suffix form, and the difference is now pinned by a test: a bare key `legal` and an anchored `jordan#ctx:legal` no longer share evidence. Grouping is chunk-level per D2, with document-level deferred for its quadratic pair count, and the chunk pin makes that ruling testable rather than asserted. Two contradictions the sibling task flagged are closed here: S3's exclusion sentence and T2's own task line both said the older thing.

L11 — T3 composed both axes into the report: nine records, the two new ids appended so no existing position moved. The pinned arrays were derived from the harness fixture first and confirmed against the suite second, and every fixture-blind zero is labelled as such rather than counted as proof. This is the unit's consumer-visible change and carries Risk item 3.

L12 — T3 surfaced a contradiction the map had created for itself: composing accepted-only axes falsified the report's pinned scope statement, which declares every figure to be the graph before any verdict filter. Rather than amend a contract string in four places to fit a recommendation of mine, the recommendation was withdrawn: A5 and A6 now report the STORED graph, unfiltered, and D3 is recorded as withdrawn with its reason. The verdict cases in both suites were inverted rather than deleted, so the unfiltered rule is pinned by a test that asserts the opposite of what the filtered rule asserted.

L13 — Independent verification returned ten PASS with no blocker and four advisories. Acted on two: A6 was fixture-blind at route level because the shared harness records no `entity`-kind evidence, so a self-contained `maintenance-axes.test.ts` now pins the self-pair guard, A5's two-sidedness and A6's chunk scope where a broken module would fail; widening the harness was rejected because seven shipped axes pin numbers over it. S7's citations were stale after composition and now resolve. Not acted on, both named: the typecheck is red at base on two unrelated `TS6133` errors in files this feature does not touch, and A6's join constrains `stack_id` only, so a hand-written evidence row could cite another Stack's document — unreachable through ingest, and the same shape the shipped A1c already accepts.

L14 — Two campaign standards adopted. Slice size is now measured on non-test authored lines, and this unit reports the split per commit from `git diff --numstat` rather than by estimate. A digest over a slice of a file is evidence about the window and not the content, so nothing here pins a document by hash: the one verbatim pin in this feature is a string constant asserted by value. The fold rule was applied three times over. Nothing in this unit normalizes at all — A5 compares ids and A6 rebuilds an exact ref — and a structural block in `maintenance-axes.test.ts` now asserts both modules contain no `regexp_replace`, no `toLowerCase` and no SQL `lower(`. The claim that the shipped fold pin would catch a second fold anywhere is wrong as scoped: `evidence-presence-fold-parity.test.ts` reads one source file, so a fold born in a new module passes it. Widening that pin to the whole health directory is a named follow-up for the unit that owns it; until then each module carries its own pin, which is why this one exists.

L15 — Close: all six gates ran and were reported per gate rather than as one verdict, and this record follows the measurement, not the expectation. `tsc`, `typecheck:tests`, `fallow:ci` and `build` passed; `test:affected` declined with exit 78 and its own instruction to run what CI runs, and the full suite was not run because it is CI's gate. The briefing expected `tsc` and `typecheck:tests` to be red; measured, that expectation is false — neither root config sets `noUnusedLocals`, so `TS6133` cannot fire in either runner. Those two errors are real and pre-existing, and they live in `typecheck:kg`, which **IS** one of the six gates `gates:static` runs — so `gates:static` therefore exits non-zero on this base for a reason that predates this feature, red on `class-composition.test.ts:38` and `health-harness.ts:226`, and both are still files this feature never touches. They are named here, not silenced. `lint` was the only gate this feature broke: four `max-lines-per-function` violations in test files, fixed in the code with no baseline edit and no `lint:update`. Everything this feature introduced is covered by its own suites, by the re-pinned route arrays, and by the per-module no-fold pin. The unit ships two axes out of three: K3 is not built, and D1 is the decision that says so.

L16 — L15 is kept verbatim as the closing instruction wrote it, with one correction measured rather than argued, because a record that states an unobserved result is the defect this campaign keeps finding. The two `TS6133` errors are real and pre-existing, but they do NOT make gates 1 and 2 red: `corepack pnpm exec tsc --noEmit` and `corepack pnpm run typecheck:tests` both exit 0 here, because the root `tsconfig.json` and the `tsconfig.test.json` that extends it set no `noUnusedLocals`, and `TS6133` cannot fire without it. The two errors surface in `corepack pnpm run typecheck:kg`, the package's own ratchet, which exits 1 on `class-composition.test.ts:38` and `health-harness.ts:226` — neither file touched by this branch (`git diff --stat 02dc51c8..HEAD` on both is empty), and `kg-typecheck-baseline.json` carries an empty `counts`, so that gate is red on them at base as well. So: gates 1 and 2 PASS, the named pre-existing red exists one gate over, and nothing was fixed or silenced to make any of it green. Gate 3 was the one gate this feature actually broke — four `max-lines-per-function` violations at `health-mutates-nothing.test.ts:71`, `maintenance-axes.test.ts:219`, `missing-relation.test.ts:228` and `orphan-entity.test.ts:186` — and it was fixed in the code: the three oversized `describe` callbacks were split into describes of at most thirty-nine lines and the 'nothing moved' loop was hoisted into `expectNoTableMoved`, with every assertion and every case preserved (34 tests before and after, same per-file counts). No baseline was touched, `lint:update` was not run. Gate 6 exits 78 by design with `affected: scope resolves to the full unit tier; run what CI runs instead`, and the full suite was not run because it is CI's gate.

**Correction, measured from the script (L17):** the clause above that puts the pair beyond the six gates is wrong, and quoting the script is what settles it. `package.json:36` reads `"gates:static": "node scripts/static-gates.ts"`, and that script's one source of truth for the set — `scripts/static-gates.ts:123-130`, the array exported "so the pinned contract in `static-gates.test.ts` reads the same list the runner executes" — is:
~~~ts
export const STATIC_GATES: readonly StaticGate[] = [
  { label: "tsc", args: ["exec", "tsc", "--noEmit"] },
  { label: "typecheck:tests", args: ["run", "typecheck:tests"] },
  { label: "typecheck:kg", args: ["run", "typecheck:kg"] },
  { label: "lint", args: ["run", "lint"] },
  { label: "fallow:ci", args: ["run", "fallow:ci"] },
  { label: "fallow:kg", args: ["run", "fallow:kg"] },
];
~~~
So `typecheck:kg` is gate 3 of the six `gates:static` runs: it is INSIDE the set, not outside it. `gates:static` therefore exits non-zero on this base for a reason that predates this feature, on `class-composition.test.ts:38` and `health-harness.ts:226`, files this feature never touches. Two different sixes have been in play here, and conflating them is what produced the error: the six L15 enumerates are the closing instruction's — `tsc`, `typecheck:tests`, `lint`, `fallow:ci`, `build`, `test:affected` — while `build` and `test:affected` are not `STATIC_GATES` members at all, and `typecheck:kg` and `fallow:kg` are. Under `gates:static` the gate this feature actually broke is `lint`, which is gate 4 there and was gate 3 in the other numbering.

L17 — The ruling landed: K3 is inexpressible rather than deferred, and the report now says so. `A7-duplicate-entity` returns `no-verificado` with a reason quoting `unique_identity_per_stack` and `fill_identity_key`, so the report carries ten records and no false zero. The disputed gate-list claim was settled by quoting the `gates:static` script rather than by reading either document twice, and the document records the quote and which of the two statements it falsifies.

L18 — The ruling was accepted upward: A7 as a refusal record is stronger than removal, because the report cannot be read as "we looked and found none" and the inexpressibility is visible where a reader asks the question. The root cause the measurement exposed is mechanical, not clerical: the documented pre-commit checklist and `STATIC_GATES` are two different sets of six that differ by four members, so following the documentation to the letter never runs `typecheck:kg` — which is how a branch reports its gates clean while `main` goes red on exactly that gate. The rule adopted from it is recorded in S10: name the list, never the number. Two follow-up units are named and not built here: the checklist omission, and pin scope as one pattern with three instances — a fold pin that reads one file, a digest that proves a window rather than content, and this unit's own pin being unable to cover A7 because its stripper keeps string literals. Implementation is on hold until the corrected base SHA arrives; no rebase and no suite run was attempted against a base known to be red.

L19 — The rebase onto `da749ef5` rewrote all ten commits of this branch, so the record was re-pointed by measurement rather than by assumption. Step 1, extraction: `grep -nEo '[0-9a-fA-F]{7,40}' odd/tasks/kg-maintenance-checks.md` returned exactly four distinct tokens — `02dc51c8280f53120b67ba185dc571a8210ef127` (:4, :229), `26d7c500` (:4, :227), `658adf14` (:153, :214), `95243cd` (:153, :214) — and **not one hash of the rewritten set**. So there was nothing to re-point: every hash in this document is a historical base reference, and all four still resolve (`git cat-file -t` → `commit`) and are still ancestors of `HEAD` (`git merge-base --is-ancestor` → yes for all four), which is why all four stand untouched. Step 2, the ten old objects: each of `b633e84b`, `0988d80c`, `32cb2037`, `06374f25`, `dca9227a`, `7c7e3f73`, `f0c9f543`, `b8cbda3c`, `d380eb08`, `5165dc88` still answers `git cat-file -t` with `commit` — the object store keeps them — and each fails `git merge-base --is-ancestor <hash> HEAD`, i.e. it is reachable from no ref of this branch. Step 3, what was actually stale: the delivery state. Every task line said "Done, uncommitted" or "Delivered uncommitted" while ten commits existed, and one line recorded a delivery "in this commit" with no hash. Those lines now name the delivering commit by its rewritten hash, derived from `git log --name-only da749ef5..HEAD`, never from memory. The complete mapping, oldest first: `b633e84b`→`de38fca7` (A5 orphan entity, with T0's document), `0988d80c`→`8a51ec1c` (A6 missing relation), `32cb2037`→`483b0fe6` (both maintenance axes served in the report), `06374f25`→`cc479862` (axes pinned above their unit suites), `dca9227a`→`0e604608` (the no-fold pin), `7c7e3f73`→`7e997993` (gate run plus the four lint fixes), `f0c9f543`→`c3316322` (L16, the correction of L15), `b8cbda3c`→`e2168129` (A7 duplicate entity as `no-verificado`), `d380eb08`→`d9710b93` (L17-L18), `5165dc88`→`69319200` (S10 and the two follow-ups). Step 4, the collateral claim this record also carried: L13, L15 and L16 put two `TS6133` errors at `class-composition.test.ts:38` and `health-harness.ts:226` in "files this feature never touches", and that is still true of this branch (`git diff --stat da749ef5..HEAD` on both is empty) and now true of the base as well, because `da749ef5` is the commit that removed exactly those two unused bindings. Those two paths do appear in the sibling wiki branch's changed-file list, but as a base artifact and not as an edit: `git diff $(git merge-base da749ef5 9c98aeab)..9c98aeab -- packages/llmwiki-kg/ts/src/core/health/` is empty and `git log` over that range lists no commit, while `git diff da749ef5..9c98aeab` over the same path shows a one-line reverse of `da749ef5`'s own fix in each file — `[, name]` back to `[index, name]`, and a `twoEntities` import that exists and is unused. A shared gate run must therefore not treat those two files as an area either branch edits, and must not reconstruct the union by checking the wiki branch's blobs out over this branch, which would restore both `TS6133` errors and red `typecheck:kg` on a reason nobody asked for. Nothing else in the record changed: the specs, the deferred list, the premise corrections and the earlier log entries are historical statements and stay verbatim.

L20 — Two metric rules now sit together in S10. The second came from a measurement that falsified a warning of mine: a `comm -12` count of zero was being read as merge safety, and it hid that a sibling branch's tree carried the pre-fix content of two files while this branch carried the fix, because the older base is where the fix lives. The rule records all three halves — what an intersection compares, why an older base makes trees disagree where the sets do not overlap, and that a union is verified by a real merge with `git merge-tree --write-tree` and never by copying blobs, which would revert an ancestor's fix and redden `typecheck:kg`.
