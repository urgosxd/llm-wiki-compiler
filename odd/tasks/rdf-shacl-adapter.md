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
| T1 | S1, S6, S7 | gentle-ai-worker | Feature document plus `n3` and `@types/n3` declared following the pattern of a library `@repo/kg` imports at runtime. | e5980284 |
| T2 | S1 | gentle-ai-worker | Read-only projection `core/rdf/projection.ts` (stack rows plus declared ontology to RDF/JS quads) and its round-trip parity test over a named population. | pending |
| T3 | S3 | gentle-ai-worker | `KgFinding` gains `engine` and `assumption`; every producer states them; finding ids stay stable for unchanged inputs. | pending |
| T4 | S2, S5, S6 | gentle-ai-worker | First SHACL shapes for declared types and domain/range; A9 re-implemented on the SHACL engine and its TypeScript comparison deleted in the same commit. | pending |
| T5 | S4 | gentle-ai-worker | Free-form stack pin: no declarations means no shapes and no new findings; superseded rows keep participating as the SQL path does today. | pending |
| T6 | S5, S6, S7 | gentle-ai-worker | Documentation for the new engine/assumption fields and the shape set, plus the OWL axiom proposals section (proposals only, nothing applied). | pending |
| T7 | S7, S8 | gentle-ai-verify | Gate of record on the handed-off head with per-file delta accounting. | pending |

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

Empty at the start. Any axiom a task author believes obviously correct is written here as a proposal with its evidence, and not declared.
