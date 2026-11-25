# Contradiction channel — the seam, and nothing that emits a finding

Feature: the contradiction channel. The channel terminates inside KG; the wiki dimension is out of
scope by human decision. State of this slice: **seam only — nothing emits a finding**, and the pair
source is blocked on a domain decision, not on code.

## Specs

### S1 — The definition

> A contradiction pair is **two claims about the same entity and the same attribute, in the same
> stack, carrying different values.** That is the whole definition. Do not invent semantic
> similarity, do not call `assessSemanticConflict`'s model path, do not add a threshold that needs
> tuning.

### S2 — Tier and cost

> **Tier: `MEDIUM`. Non-blocking.** `BLOCKING_DIMENSIONS` stays `["kg"]` and
> `kg.relationship-cycle` stays the only `HIGH` producer.

> **Production cost: zero.** If any step of your design needs a billed call, stop and report instead
> of building it.

This slice asserts no tier: nothing here emits a finding (S5), and `KgTier` carries
`"deterministic" | "provider-judgement" | "derived-view"` with no `MEDIUM` member (L6). The tier
question belongs to T4, not here.

### S3 — The wiki dimension is out of scope, permanently

> CANCELLED BY HUMAN DECISION — the wiki dimension will not handle contradiction and will not produce
> `HIGH`, ever. The channel terminates inside KG.

The earlier transport slice is cancelled, not deferred (L3). No part of it survives in this document.

### S4 — The predicate needs a real cardinality source

> The relationships predicate is acceptable ONLY with a real cardinality source. Do not guess it.

> If nothing declares cardinality, do not invent a functional-type list.

### S5 — The seam, and nothing that can emit a finding

> build the seam, and **nothing that can emit a finding**.

### S6 — Zero DDL

> Zero DDL. No claims table, no migration.

## Tasks

- **T1** feature document — S1-S6 — done — `f8f99cf5`.
- **T2** seam: declared allowlist + parameterised predicate + guard test — S1, S4, S5 — done inside
  `packages/llmwiki-kg` as the declared-cardinality allowlist plus a pure parameterised predicate and
  its guard test — `f8f99cf5`.
- **T3** deterministic stack-scoped pair-source query — S1 — CANCELLED — blocked on domain metadata
  that does not exist and will not be invented here
- **T4** KG lint rule + `list_findings` visibility proof — S2, S5 — CANCELLED — blocked on domain
  metadata that does not exist and will not be invented here
- **T5** wiki transport — **cancelled (S3)**.

## Survey evidence

Every row asks one question: does anything in this repository declare that the relationship type is
single-valued, and has any fixture ever exercised multiplicity for it?

| Relationship type(s) | Cardinality declared? | Observed multiplicity | Verdict |
| --- | --- | --- | --- |
| `executes` / `reviews` / `requires` / `governs` / `supports` | no — the catalog declares domain and range only (`core/catalog/default_catalog.ts:80-120`), and `CONSTRAINTS` pins one `(from, relation, to)` type pairing per relation (`:129-135`) | 0 rows | unknown |
| `requires` | no (`testing/kg-axis-suite.ts:120`, one row per relationship type between the first two entities) | 1 per (subject, type) | unknown |
| `uses`, `caps` | no (`routes/pages-harness.ts:294-297`) | 1 each | unknown |
| `includes`, `produces` | no (`core/health/evidence-presence.test.ts:144-152`) | 1 each | unknown |
| `foreign-edge` | no (`core/lint/orphan-entity.test.ts:131`) | 1 | unknown |

**The contradiction detector is blocked on a domain decision, not on code: which relationship types
are single-valued in this ontology.**

The schema and the engine agree with the survey, and neither supplies a cardinality source:

- `ontology_relationships.type` is free text with no CHECK and no enum
  (`packages/llmwiki-kg/db/schema.sql:188`; the table is `:181-204`). Any verb phrase a classifier
  emits is a legal type.
- The unique constraint is `(stack_id, from_entity_id, to_entity_id, type)`
  (`packages/llmwiki-kg/db/schema.sql:203`), so **many objects per `(subject, type)` are permitted**:
  the constraint forbids the same edge twice, never a second object.
- A9's sentence is stated in `core/rdf/rules.ts` (`relationshipDomainRangeFinding`, `:66-95`) and it
  is a domain/range judgement. The shapes engine carries no at-most-one axiom at all: `maxCount`,
  `minCount` and any other cardinality term appear nowhere in `core/rdf/shapes.ts`,
  `core/rdf/validate.ts` or `core/rdf/projection.ts`.
- `Ontology.acyclicRelationshipTypes` (`core/ontology.ts:90-104`) is the in-repo precedent for
  exactly this situation and states the rule the allowlist follows: *"Empty means nothing is declared
  acyclic, which is the DEFAULT and not a permission"* — and *"Every consumer must treat an absent
  type as unknown, never as acyclic."*

No fixture in this repository has ever inserted two relationship rows of the same type from the same
subject, so multiplicity is unobserved for every type in the table. Unobserved is not the same as
forbidden, and it is not evidence that the relation is single-valued.

## Log

**L1** — the assignment's decision block, verbatim:

> **Option A: deterministic pair source. Zero vendor calls, zero embeddings, zero model inference.**
> A contradiction pair is **two claims about the same entity and the same attribute, in the same
> stack, carrying different values.** That is the whole definition. Do not invent semantic
> similarity, do not call `assessSemanticConflict`'s model path, do not add a threshold that needs
> tuning. **Tier: `MEDIUM`. Non-blocking.** `BLOCKING_DIMENSIONS` stays `["kg"]` and
> `kg.relationship-cycle` stays the only `HIGH` producer. Prove with a test that a contradiction
> finding cannot block. **Production cost: zero.** If any step of your design needs a billed call,
> stop and report instead of building it.

**L2** — slices, verbatim:

> Slices: 1 pair source in KG; 2 detection (one KG lint rule, `KgFinding`, tier MEDIUM); 3 transport
> via `portFindings` into `LintResult.contradiction`, additive only, with a differential proof.

**L3** — scope changed by the human, verbatim:

> SCOPE CHANGED BY THE HUMAN. The wiki dimension will not handle contradiction and will not produce
> `HIGH`, ever. The channel terminates inside KG. Drop slice 3 entirely — cancelled by human
> decision, not deferred. Do not touch `packages/wiki` at all.

**L4** — first ruling, verbatim:

> Ruling: zero DDL confirmed; no claims table, no migration. The relationships predicate is
> acceptable only with a real cardinality source; do not guess it. The finding must be reachable
> through KG's own findings surface (`mcp/list-findings.ts` / the `list_findings` tool) — prove
> visibility there, not in wiki.

**L5** — second ruling, verbatim:

> Ruling: build the seam, and nothing that can emit a finding. Allowlist starts empty with a
> docstring citing the survey as evidence. Empty because nothing declares cardinality, NOT because
> the answer is 'none'.

**L6** — verified corrections to the assignment, verbatim:

> Verified corrections to the assignment: `KgTier` is `"deterministic"|"provider-judgement"|"derived-view"`
> (no MEDIUM); blocking is `lintVerdict` returning `"review"` iff `threatOf(x) === "HIGH"`
> (`packages/foundation/src/lint-verdict.ts:121`), not `BLOCKING_DIMENSIONS` alone;
> `threatForSeverity` never returns HIGH (`packages/foundation/src/lint-threat.ts:50-56`). No claims
> table exists; `contradiction_cases`/`semantic_assessment_cache` hold opaque `claim_a_id`/`claim_b_id`
> text only.

**L7** — citation corrections observed while writing this document. The survey's rows, claims and
verdicts are unchanged; only the line references moved to where the evidence actually is, because a
document whose job is to justify an empty allowlist cannot cite lines that say something else:

- `db/schema.sql:538-543` → `:181-204`, with the free-text `type` at `:188` and the unique constraint
  at `:203`. Lines 538-543 are the `unique_edge_identity_per_stack` migration block, not the table.
- `core/catalog/default_catalog.ts:92-97` → `:80-120` (the five relation declarations, `executes`
  at `:84`).
- `core/catalog/default_catalog.ts:103` (`CONSTRAINTS`) → `:129-135`.
- `core/rdf/rules.ts:33-44` → the file states A9's sentence at `:66-95` and enforces nothing; the
  shapes engine is `core/rdf/shapes.ts` + `core/rdf/validate.ts`, and it declares no cardinality
  term (`maxCount`/`minCount` absent).
- `core/health/evidence-presence.ts:60` → `core/health/evidence-presence.test.ts:144-152`. There is
  no `evidence-presence.ts` source module; only the two test files exist, and their fixtures are the
  observation.
- `kg-axis-suite.ts ~:315` → `testing/kg-axis-suite.ts:120`, the line that actually builds one
  relationship row per type between the first two entities.
- `pages-harness.ts:296-298` → `routes/pages-harness.ts:294-297`.
- `orphan-entity.test.ts:33` → `core/lint/orphan-entity.test.ts:131`, the line naming
  `'foreign-edge'`.

**L8 — the seam landed as a pure addition (`f8f99cf5`, T1/T2), and what that does and does not
exercise.** Commit `f8f99cf5` is **4 files, 471 insertions, 0 deletions**, and no file outside
`odd/tasks/contradiction-channel.md`,
`packages/llmwiki-kg/ts/src/core/lint/functional-relation-types.ts`,
`packages/llmwiki-kg/ts/src/core/lint/contradiction-pairs.ts` and
`packages/llmwiki-kg/ts/src/core/lint/contradiction-pairs.test.ts`.

Because it adds code and changes no existing line, **S2 and S6 are recorded but UNEXERCISED**:
nothing emits a finding — no lint rule is registered, and neither module has an importer outside this
commit — and no DDL was written, so the `MEDIUM`/non-blocking and zero-production-cost claims of S2
and the zero-DDL claim of S6 have nothing yet to be observed against. This is the seam (S5), stated
as such rather than as a working channel. **T3 and T4 remain blocked on the cardinality domain
decision** (`## Survey evidence`), not pending, and **T5 is cancelled** (S3, L3).

`functional-relation-types.ts` has **no colocated test file**, and that is acceptable **only because
branch (b) of the guard test exercises the empty-production path**: the second assertion in
`contradiction-pairs.test.ts` is `expect(declaredContradictionPairs(ASSERTIONS)).toEqual([])`, which
calls the production allowlist — empty by S4/L5 — so it goes red the moment that list gains a type
without a test justifying it. The declaration module is therefore tested through its only caller,
not left untested; a future reader must not read "no test file" here as an oversight.

**L9 — the human answered the cardinality question: the answer is "none". T3 and T4 are CANCELLED,
and the second premise, checked, is REFUTED.** This entry closes the open question L5 and L8 left
standing; nothing below is still waiting on it.

1. **HUMAN ANSWER: no relationship type is functionally single-valued today.** This is a DECISION,
   not an open question, so the allowlist's emptiness is **"decided none"**, never "unknown". L5's
   framing — empty *because* nothing declares cardinality, not because the answer is "none" — is
   superseded here by the human who was being waited on, and `functional-relation-types.ts` now states
   the decision in its header. The `## Survey evidence` table's `unknown` verdicts stay as written:
   they record the pre-decision survey accurately, and this entry is the decision that resolves them.
2. Therefore **T3 (pair-source query) and T4 (lint rule + `list_findings` visibility) are CANCELLED**,
   and **the detector is not built**. Cancelled, not deferred: there is no missing metadata to
   discover, only a statement that the ontology does not make.
3. **The seam and the guard STAY.** They are the only reason a future declaration becomes a one-line
   change, and branch (b) of the guard — `expect(declaredContradictionPairs(ASSERTIONS)).toEqual([])`
   — is what prevents multiplicity-only crying wolf: two different objects under one subject and type
   produce nothing until someone declares that type functional.
4. **S2 and S6 stay recorded but UNEXERCISED, and that is the INTENDED END STATE.** Nothing consumes
   the pair predicate, and shipping a rule that cannot be exercised is the defect this programme
   exists to remove — so this feature ends at the seam rather than at a rule with no witness.
5. **VERIFICATION of the human's second claim — "relation types are consumed only by the wiki concepts
   side" — verdict: REFUTED.** The evidence, verbatim: `readonly acyclicRelationshipTypes: readonly
   string[]` is declared per stack at `packages/llmwiki-kg/ts/src/core/ontology.ts:104` (parsed
   `:365`, populated `:510`), and relationship `type` is compared against it in
   `packages/llmwiki-kg/ts/src/core/rdf/cycle-detection.ts:182`
   (`!node.acyclicTypes.includes(declared)`) and `:226` (`!node.acyclicTypes.includes(type)`), and
   read in `packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts:122`, `graph-cycles.ts:153`,
   `type-consistency.ts:265`. **Consequence:** relation-type semantics already matter to KG's `HIGH`
   cycle producer, so relation semantics are NOT confined to concepts; but this does NOT change the
   cardinality ruling, because acyclicity is not cardinality.

   Citation correction, on L7's rule that this document may not cite lines that say something else:
   the handoff placed the declaration at `:97-98`, which is the middle of the docstring paragraph
   explaining why the field is an axiom rather than a `RelationshipConstraint`. The declaration
   itself is `:104`, inside the docstring block `:90-104` that the module header already cites.
6. **DESIGN NOTE for whoever revisits:** functionality, if ever declared, belongs beside
   `acyclicRelationshipTypes` in the per-stack ontology declaration (`ontology.ts:104`), not in a
   module constant — cardinality is a property of one stack's ontology, and a module constant can
   only describe every stack at once.
