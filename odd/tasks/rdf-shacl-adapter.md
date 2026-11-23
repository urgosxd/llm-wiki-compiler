# RDF/SHACL adapter for the knowledge-graph typed subset

Feature of branch `feat/rdf-shacl-adapter`. Delivers a read-only RDF projection, the first SHACL shapes for formally declared types, and A9 migrated onto them. No OWL, no SPARQL, no triplestore.

## Specs

**S1 — The adapter is read-only and must be provably faithful before anything validates against it.** Project the typed subset to triples. Pin a **round-trip parity test**: every entity and relationship the SQL path reads is present in the projection, with counts asserted against a population you name. **A projection that silently drops rows is the failure mode that makes every later validation a lie.**

**S2 — No parallel validator.** `A9` must **migrate** to SHACL, not be duplicated beside it. If both exist for one moment, one is authoritative and the other is deleted in the same commit. **Two validators that disagree is the exact fault class this repository has already shipped twice today** — a second name fold in SQL beside `normalizeCatalogName` that disagreed on 5/25 inputs, and graph reads honouring a different DSN than graph writes.

**S3 — Every finding names its engine and its assumption.** Each emitted finding carries which engine produced it (`shacl` | `owl` | `jev` | `typescript`) and which assumption it rests on — **closed-world presence** (`sh:minCount` reports a missing value as a violation) versus **open-world entailment** (OWL does not: an unknown owner may exist). The human's own document states this difference is the most important one. **Mixing them in one report without labelling is how a missing-owner bug becomes an "inferred" fact.** Put the engine and the assumption **in the finding**, not in the docs.

**S4 — Typed subset only.** Entities and relationships that carry a declared type or a declared domain/range get shapes. Free-form ones keep their existing general validation and are **not** forced into an ontology.

**S5 — OWL is not in this unit, and one axiom is forbidden without the human's ruling.** Their document warns: *"esta regla solo debe declararse si tu dominio realmente considera transitiva la relación. La dependencia indirecta de un servicio no siempre debe interpretarse como una dependencia directa."* **Do not declare `dependsOn`/relationship transitivity.** If you find an axiom you believe is obviously correct, write it as a proposal in the feature doc and do not apply it.

**S6 — Dependencies are a delivery decision.** `N3.js` and `shacl-engine` are new dependencies — `item 5`. Declare them in the commit body with why each is necessary, and add no Java service, no triplestore, no SPARQL endpoint. **If you conclude a shape is better expressed against `buildConstraintIndex` than against RDF, say so with the measurement rather than silently choosing RDF** — but the human has authorized the RDF path, so the default is RDF and a deviation needs evidence.

**S7 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. Gate of record on the handed-off head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Base `6f9015f6` = **1056 files / 7690 tests** (1051 passed + 5 skipped; 7678 passed + 12 skipped). Account for every delta **per test file with its count**, and state which half is git-verified and which is arithmetic.

**S8 — One gate run at a time.** Do not run the suite while any other full-suite run is active on this host; two parallel runs share reused container labels and one reaps the other's container, producing `ECONNREFUSED` across hundreds of suites.

## Tasks

| ID | Specs | Route | What | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S6, S7 | gentle-ai-worker | Feature document plus `n3` and `@types/n3` declared following the pattern of a library `@repo/kg` imports at runtime. | 68760c39 |
| T2 | S1 | gentle-ai-worker | Read-only projection `core/rdf/projection.ts` (stack rows plus declared ontology to RDF/JS quads) and its round-trip parity test over a named population. | ff2d7ca6+34ea5fd9 |
| T2b | S1 | gentle-ai-worker | Split the projection's entity and relationship type IRIs into two namespaces, so no shape can reach the other kind through RDF punning. | 34ea5fd9 |
| T2c | S1 | gentle-ai-worker | Count the RDF projection among the superseded readers the served-prose pin accounts for. | 4505dccb |
| T3 | S3 | gentle-ai-worker | `KgFinding` gains `engine` and `assumption`; every producer states them; finding ids stay stable for unchanged inputs. | 878b69eb |
| T4 | S2, S5, S6 | gentle-ai-worker | First SHACL shapes for declared types and domain/range; A9 re-implemented on the SHACL engine and its TypeScript comparison deleted in the same commit. | f4a4b7e7+f7611852 |
| T4b | S7 | gentle-ai-worker | Bring the tests T4 added inside the house-rule lint ratchet, so the new files meet the size rules the gate enforces rather than freezing a violation. | 5a8eb9ad |
| T5 | S4 | gentle-ai-worker | Free-form stack pin: no declarations means no shapes and no new findings; superseded rows keep participating as the SQL path does today. | b45cae1f |
| T6 | S5, S6, S7 | gentle-ai-worker | Documentation for the new engine/assumption fields and the shape set, plus the OWL axiom proposals section (proposals only, nothing applied). | 4d10cc97+73ac7054 |
| T7 | S7, S8 | gentle-ai-verify | Gate of record on the handed-off head with per-file delta accounting. No commit of its own: the gate produced evidence, not code, and the only commit after that head is this documentation one. | done: gate on 6666e742 |
| T8 | S5, S7 | gentle-ai-worker | Pay all ten `fallow:kg` findings at the cause with no suppression, and pin the S5 no-entailment rule. | 6666e742 |

## Log

**L1 — the request, as it reached this Lead (Manager assignment, verbatim).**

> The human authorized the RDF/OWL/SHACL integration into AKS. Their priority table is the plan: **SHACL `alta` if typed restrictions are defined · RDF adapter `media` · OWL `media-baja` initially · SPARQL `opcional` · LLM+JEV stays the semantic engine.** Their words: *"empezaría con un conjunto pequeño de reglas SHACL para los tipos formales. Las entidades libres conservarían validaciones generales, sin obligarlas a adoptar una ontología."*
>
> **This unit is the RDF adapter plus the first SHACL shapes. Not OWL, not SPARQL.**

**L2 — measured baseline of the validation layer (Lead, read-only fact extraction).**

- `KgFinding` — `packages/llmwiki-kg/ts/src/core/lint/findings.ts:135`: `rule`, `severity`, `tier`, `class`, `subject`, `message`, `threat?`; `KgIdentifiedFinding` extends it with `id` (`:176`). This is the record S3 extends; `HealthAxisRecord` lives in `packages/foundation/src/health-report.ts:132` and is not the extension point.
- A8 detector — `core/lint/type-consistency.ts:293` `detectTypeConsistency(tx, stackId): Promise<readonly KgFinding[]>`; axis `type-consistency-axis.ts:126`.
- A9 detector — `core/lint/relationship-consistency.ts:203` `detectRelationshipConsistency(tx, stackId): Promise<readonly KgFinding[]>`; axis `relationship-consistency-axis.ts:102`. Its pair query (`:103-109`) reads `ontology_relationships` joined to `ontology_entities` twice, filtered by `stack_id` only.
- A10 — `core/lint/cycle-axis.ts`, an unconditional refusal; no acyclicity is declared anywhere.
- Composition — `core/lint/lint-stack.ts`: four finding lists (orphan, missing, type, pair) are stamped by `stampFindingIds` and returned beside nine axis records.
- Declarations — `RelationshipConstraint` (`core/ontology.ts:66`: `type`, `domains`, `ranges`), `Ontology` (`:76`, `constraintsOf` built by the six-line `buildConstraintIndex`), read per request by `readStackDeclaration(tx, stackId): Promise<Ontology | undefined>` (`type-consistency.ts:159`, `select ontology from stacks where id = $1`).
- Tables — `ontology_entities` has no supersession columns; `ontology_relationships` has `superseded_at`/`superseded_by`/`superseded_reason` (`db/migration_claim_supersession.sql`, mirrored at `db/schema.sql:672-677`). **No lint query filters superseded relationships today**, so a projection that dropped them would change A9 silently: parity follows the SQL path, and supersession stays readable rather than becoming absence.
- Fixtures — `testing/kg-axis-suite.ts` `withKgAxisFixture(slug, body)` on a per-run database.

**L3 — dependency measurement and the substitution it proposes (item 5).**

Read from npm registry metadata: `n3@2.13.12` 930 KiB, 11 packages, no shipped types. `shacl-engine@1.1.3`: **376 packages, 34.31 MiB, zero `.d.ts`**, Comunica pulled in for its optional SPARQL plugin. `rdf-validate-shacl@0.7.0`: **31 packages, 4.70 MiB** (2.65 MiB of it `@types/node`), types for every module, own engine, default RDF/JS environment. Default for T4 is therefore `rdf-validate-shacl`, with the substitution and its measurement stated in the commit body as S6 requires; escalated to the Manager before the T4 commit lands.

**L4 — OWL axiom proposals (never applied in this unit, per S5).**

One proposal is recorded and nothing is applied: no axiom is declared, no reasoner is invoked, and the
shapes graph states no hierarchy the declaration does not already carry.

- **P1 — transitivity for a dependency-like relationship.** The one axiom worth naming, and the one
the human already ruled on. Their warning, verbatim from L1: *"esta regla solo debe declararse si tu
dominio realmente considera transitiva la relación. La dependencia indirecta de un servicio no
siempre debe interpretarse como una dependencia directa."* What the tree holds at this head: a
constraint is `{ type, domains, ranges }` and no more (`core/ontology.ts:66-74`), so nothing in a
declaration can name a type transitive, symmetric or inverse — `core/lint/cycle-axis.ts:8-13` states
the same fact from the rule that has to refuse because of it, and `assertNoCycle` walks the
declaration's own subtype hierarchy, never graph data. **Evidence needed before this could be
declared**, all of it domain evidence rather than code evidence: (a) a named relationship type in a
real Stack whose declaration asks for transitivity per type, not as a default for every relationship;
(b) a measurement over that Stack's rows of what the closure would add — how many direct edges the
entailment asserts that no source document ever stated — because each invented edge is a claim the
wiki cannot cite, and `kg_evidence` records per candidate while a relationship row is the merge of
every candidate that asserted it (so provenance could not say where the edge came from); (c) the
human's ruling that a chain of that relation IS a direct assertion of it, which is the only authority
that can settle a domain question; and (d) a consumer that reads the closure, because an entailment
nothing reads is a cost with no evidence behind it.
- **P2 — none.** No other axiom is obviously correct on the evidence this unit read, and that is
recorded here rather than filled with one. The declaration vocabulary carries no cardinality, no
inverse, no disjointness and no symmetry, and nothing in the repository states any of them; proposing
one would be an implementer inventing a domain claim, which is what S5 forbids. The one hierarchy
that does exist — declared `subtypes` — is reproduced as `rdfs:subClassOf` for the shapes engine
(`core/rdf/shapes.ts:215`) and reproducing a declaration is not proposing an axiom.

**L5 — rulings after T1, and the projection's scope.**

- Manager ruling on the substitution (verbatim intent): `n3` + `rdf-validate-shacl` approved, `shacl-engine` rejected. The maintainer column the ruling demanded, added symmetrically: `rdf-validate-shacl` — Zazuko, **3 maintainers**, latest `0.7.0` published 2026-11-17; `shacl-engine` — **single maintainer** (bergos), `1.1.3` published 2026-10-11. Size and shipped types carry the decision; maintainer count does not differ in the substitute's disfavour.
- Manager ruling: the migration needs a **differential**, not a code review. Because `rdf-validate-shacl` runs its own engine rather than wrapping `shacl-engine`, its A9 verdicts are a different implementation's verdicts, so both implementations run over one shared corpus and their findings are compared node by node **before** the TypeScript A9 is deleted. T4 therefore ends in a single commit that makes SHACL authoritative; a differential that disagrees stops T4 without deleting anything.
- Manager ruling: `sh:ValidationReport`/`sh:ValidationResult` stays the finding's carrier; a field that is missing is added **beside** the report, never inside a rewritten one.
- Ruling on T1's R2: accepted. The `@types/node` 25.6.0 -> 24.19.2 re-dedupe is dev-only, reproduced from a pristine base, and the resolver's doing; T7's gate is the proof it is inert.
- Ruling on T1's R1: the root `n3` entry is **deferred to T4**, in the same commit as the first import reachable from the published bundle, together with the `.fallowrc.json` ignore entry and the `test/declared-dependencies-wiring.test.ts` update. Measured reason: a root entry today makes `fallow:ci` report "Unused dependencies (1): n3", and adding it earlier only moves that failure into a task that cannot justify it.
- Quad factory: `n3`'s `DataFactory`. `n3` is already a direct `@repo/kg` dependency, so `@rdfjs/data-model` is not added as a fourth package.
- Scope decision (Lead): the projection covers **every row the SQL path reads** — the data graph. S4's "typed subset" governs which **shapes** are emitted over that projection, not which rows are projected. Projecting only typed rows would make S1's parity unprovable: the rows left out would be exactly the ones nobody counts.

**L6 — the migration's differential, and the measurement that changed a shape.**

- A9 does use subtype closure: `endpointOutside` (`core/lint/relationship-consistency.ts:142-148`) → `isEntityTypeAllowed` (`core/ontology.ts:530-536`) → `ancestorsOf` (`:505-518`). The shapes reproduce exactly that and add no other axiom (S5).
- Measured, not assumed: `rdf-validate-shacl` evaluates `sh:class` closure in the **data** graph, not the shapes graph. With the hierarchy only in the shapes graph, one false `ex:from` violation appears on a subtype-permitted row; with it in the data graph, none. So the subtype quads are emitted into both, from one function.
- The differential over one shared corpus produced **3 findings from each implementation, node for node identical** (`rule|class|subject|severity|tier|message`), 0 unattributed; the only difference is `engine`. The differential harness is deleted with the TypeScript comparison it validated, in the same commit; the corpus survives as the surviving engine's fixture.
- An unattributable `sh:ValidationResult` no longer disappears into a counter: it surfaces.

---APPEND-BEGIN---
**L7 — the corpus wrote what the served sentence denies.**

- `core/rdf/differential-corpus.ts` (T4a) issued `update ontology_relationships set superseded_at = …` from the production source tree, so the served health sentence — "Nothing ever writes it: no statement in this codebase marks a row superseded" — became literally false, and the pin that protects it (`core/health/served-prose-citations.test.ts`) reported six naming sources where it accounts for five. The pin did its job: it reopened the sentence instead of letting it rot.
- Ruling: neither widen the pin nor rewrite the served prose. Seeding a row is test work, so the corpus now **describes** the superseded edge (`RETIRED_AT`, `SeededCorpus.retiredRelationshipId`) and the consuming **test** issues the one write. The served sentence is true again with its expectations untouched, and the only non-test sources naming the designation are the two schema maps declaring it and `projection.ts` reading it.
- Consequence measured while doing it: with the production write removed, every other case stayed green — nothing else would have noticed the lost stamp. So the proof that supersession is not deletion became two assertions in one case: the row is the one stamped in storage, **and** its violation is still judged. Findings alone cannot show it, because the shapes engine filters nothing by supersession and a current row yields the identical finding.
- S4's pins were stated as S4's pins at the level of the shape set, the serialised Turtle, the engine report, the findings and the NULL-ontology stack. They went green on first run: the behaviour they pin was implemented in T4, so no RED was observable for that half — recorded as a gap rather than dressed up as a failing-first test.
---APPEND-END---

**T6's reconciliation of the records above (appended with L7):** every commit in the Tasks table was
re-measured against `git log --oneline` on this branch and each was confirmed an ancestor of the
tip, because the branch was rebased after the table was first written and three of the recorded
shas named commits that are no longer in it. Corrected: **T1** `e5980284` -> `68760c39`; **T2**
`bed6d1c8` -> `ff2d7ca6` (its rebased twin, same subject; `34ea5fd9` was already right); **T4**
`c1313eb6` -> `f7611852` (same subject, rebased; `f4a4b7e7` was already right); **T5** `pending` ->
`b45cae1f`, because T5 ran and its commit is on the branch. **Added:** T4b, the house-rule lint
repair `5a8eb9ad`, which was in the history and in no row. T6 and T7 stay `pending`.

**L8 — the gate of record, and the red static gate it did not hide.**

- First run, head `73ac7054`: the suite was **green** (`turbo run test --filter=//`, exit 0, 1059 files / 7733 tests, 7721 passed + 12 skipped, `1 successful`, `Cached: 0`, no container reap) while `gates:static` exited **1** on `fallow:kg`: 7 dead-code and 3 duplication findings, all attributed `introduced`. That is a partial outcome, so S7 was returned as a failure rather than as a pass with a note.
- T8 paid all ten at the cause with no suppression — four symbols un-exported, one corpus constant deleted because nothing read it, three needless `export` keywords dropped, and the three clone groups resolved by named helpers; the cross-file pair was resolved by making the two helpers genuinely different (projection pins emission order as a fact, a generated class list has none), which measured `duplicated_lines: 0`, `clone_groups: 0`.
- Final gate, head `6666e742`: `BUILD_EXIT=0`, `STATIC_EXIT=0` (`tsc`, `typecheck:kg`, `typecheck:tests`, `fallow:ci`, `fallow:kg`, `lint` — all ok), `GATE_EXIT=0`, **1060 files / 7735 tests, 7723 passed + 12 skipped, `1 successful`, `Cached: 0`**.
- Delta against base `6f9015f6` (1056 files / 7690 tests): **+4 files, +45 tests**, reconciled per file with counts, remainder 0 — new `projection.test.ts` 8, `shapes.test.ts` 9, `validate.test.ts` 12, `no-entailment.test.ts` 2; modified `served-prose-citations` +1, `lint-stack` +3, `missing-relation` +1, `orphan-entity` +1, `relationship-consistency` +2, `type-consistency` +1, `accept-finding` +1, `declared-dependencies-wiring` +4; six files unchanged in count. Files and case lines are the git-verified half; absolute totals are arithmetic from the run's own summary. `differential.test.ts` is absent from the final delta by design.
- Skips: 12, unchanged from base, none in a changed file. `jev/vendor-contract.test.ts` reports **SKIPPED** with `TYPESAFE_API_KEY absent — the vendor contract is UNVERIFIED in this run`; it is never a pass, and CI must never be given that key.
- Independent of the suite, an external probe over the projection, shapes and engine returned 28/28 passing checks, including disjoint entity/relationship type classes and an unattributable result surfacing as `kg.relationship-unattributed-result` rather than a counter.
- S5 is the only spec whose behaviour predates the pin, so its two cases went green on first run — recorded as a characterization pin, not as a failing-first test.

**L9 — the durable properties this feature installs.**

The three results below outlive the week they were measured in. Each one is a property the repository
now holds and a later change must keep, so each is stated as the invariant it is — not as a report of
what happened during this feature. Recorded as incident reports they would read as history; recorded as
invariants they bind the next change. Each entry names the invariant, what it forbids, where its pin
lives, and, where there is one, the literal value that must not move.

1. **Finding identity is independent of the engine and of the assumption (S3's other half).**
`deriveFindingId` (`core/lint/finding-id.ts`) hashes an explicit field array —
`[stackId, rule, class, subject, message, occurrence]` — and not the whole record, so `engine` and
`assumption` sit outside the hash by construction rather than by luck. Consequence, measured: the same
content relabelled `shacl`/`open-world` derives the identical id `kgf:1616bc7301a1b9a7`. **Invariant:
adding or changing `engine`/`assumption` can never orphan an existing acceptance record.** It forbids
the refactor that would look harmless — making the id a function of the whole record — and it forbids
it as a *behaviour* change, not as a style objection. The pin is `core/lint/lint-stack.test.ts`, which
holds the exact literal: a change that makes the id a function of the whole record must **fail that
test**, not merely be noticed in review. Literal that must not move: `kgf:1616bc7301a1b9a7`.

2. **The engine judges stored rows and infers nothing (S5).** `core/rdf/no-entailment.test.ts` drives
a two-row chain whose endpoints **and** whose *would-be entailed* pair are all violations, and requires
**2 findings, not 3**: the pair no row states is never judged, so absence of a stored edge is absence
of a judgement rather than a gap the engine fills. Its second case inspects the serialised shapes and
requires no `owl:` term, no `TransitiveProperty`, no `symmetric`, no `inverseOf`, and exactly one
`rdfs:subClassOf` edge — the one the declaration states, and none the shapes supply. **Invariant: no
axiom, no transitivity, no inferred edge enters the graph without a shape change and a test that says
so.** It forbids declaring transitivity for a dependency-like relationship (P1 in L4 stays a proposal,
never a permission) and forbids any closure computed over data instead of declared over types. Pin:
`core/rdf/no-entailment.test.ts`, whose counting assertion is the part that moves if entailment ever
arrives unannounced.

3. **The projection neither loses nor invents a quad (S1).** The parity test
(`core/rdf/projection.test.ts`) asserts the projection's subject sets **bidirectionally** against the
SQL population it names — every entity and every relationship row is present, **and** no subject exists
that is not a row — and it requires the N-Triples round-trip to compare quad sets for **set equality in
both directions**. **Invariant: a projection that silently drops a row is a test failure, and so is one
that adds a quad nobody stores.** It forbids a projection that filters rows out (supersession included)
or mints a quad no row backs. Pin: `core/rdf/projection.test.ts`. Every later validation rests on this
one, which is why the assertion is symmetric: with the data graph wrong in either direction the shapes
judge a graph nobody stores, and a clean report over the wrong graph is worse than a red one over the
right graph.

Two reasons this feature's process is itself a standing requirement, one sentence each:

- **Why the differential is kept.** `rdf-validate-shacl` evaluates `sh:class` closure in the **data**
graph, so a hierarchy present only in the shapes graph emitted a false domain violation that would have
shipped had S2 been executed as "delete the old validator and trust the new tests" — the differential,
not the review, is what made a second implementation's disagreement visible before the first was
deleted.
- **Why a red static gate is reported as a failure.** `fallow:kg`'s ten findings were paid at the cause
with no suppression, because a green suite beside a red static gate is a partial outcome and this
feature returns it as a failure rather than as a pass with a note.
