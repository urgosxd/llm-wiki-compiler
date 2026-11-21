# feat/kg-ontology-health — `lint_kg`, the KG's report-only ontology lint

Branch `feat/kg-ontology-health`. The artefact is a **lint**, twin to `lint_wiki`, not a second health report.
`GET /domain/kg/stacks/:stackId/graph/health` already exists and keeps its records; this feature adds findings and re-derives three of the existing axes from those findings.

## Specs

S1 **Report-only, provably.** `lint_kg` reads and never writes. No `--fix`, no `--apply`, no correction mode, no writer path. The property is pinned, not promised: a test fingerprints every table the lint reads before and after a run and asserts byte equality, mirroring `test/lint-report-only.test.ts` and `expectLintWritesNothing` (`test/fixtures/report-only.ts:118-144`, table set `LINT_READS_TABLES` at `:45-48`).

S2 **One finding shape, twin to the wiki's.** A KG finding carries exactly: `rule` (string id), `severity` (`"error" | "warning" | "info"`), `class` (`"entity" | "relationship"`), `subject` (the row's identity: entity name or relationship type plus endpoints), `message`. Deliberate divergence from `LintResult` (`packages/wiki/src/linter/types.ts:34-52`): `class` and `subject` replace the wiki's `file` and `line`, because a graph row has no file. No finding may be emitted without a `class`; a count without a named class is a lie by omission, and the KG schema carries no class column (`packages/llmwiki-kg/ts/src/core/health/class-composition.ts:114-132`, `:134-152` — each axis names its own population).

S3 **`A8` type consistency — TWO records, one per direction.** The shared shape carries no `direction` by contract decision, quoted verbatim at `packages/foundation/src/health-report.ts`: `minus that report's wiki-specific `direction`: the graph axes have one direction each, and S7 forbids a field nothing consumes`. The KG precedent is explicit: `attribution.ts:84-87` states `Three directions, three records`, and `class-composition.ts:28-32` emits two records. So:
  - `A8-type-undeclared` — population: the distinct type VALUES present in the Stack's rows. Findings here are violations.
  - `A8-type-unused` — population: the number of DECLARED types. Findings here are declared types with zero rows.
  - Rule `kg.type-undeclared`, severity `warning`: `entity type "<TYPE>" is not declared in the index ontology` and `relationship type "<TYPE>" is not declared in the index ontology`.
  - Rule `kg.type-unused`, severity `info`: `ontology declares entity type "<TYPE>" but no entity in this index uses it` and `ontology declares relationship type "<TYPE>" but no relationship in this index uses it`.
  - Unset ontology (`stacks.ontology` null; `readStackOntology` returns `undefined`, `packages/llmwiki-kg/ts/src/core/stack_ontology.ts:79-86`): NO findings, and BOTH records refused with reason `the index declares no ontology, so declared-versus-used types cannot be compared`.
  - `HealthMeasurementState` (`packages/foundation/src/health-report.ts:100-110`) has exactly THREE values — `measured`, `measured-empty`, `no-verificado` — and `measuredAxis` derives `measured-empty` from `population === 0`. That third state is why the unreachable branch is worth naming: `no-verificado` is the refusal, and a reader must not confuse it with a real measurement of nothing. `readTypeList` (`packages/llmwiki-kg/ts/src/core/ontology.ts:229-249`) requires BOTH `entityTypes` and `relationshipTypes` to be non-empty, so an ontology declaring zero types is UNREACHABLE from a stored declaration: the `measured-empty` path is exercised only by an empty STACK, never by an empty ontology. Do not claim otherwise.

S4 **`A9` relationship consistency — rule.** For each relationship `type` that the ontology CONSTRAINS (`Ontology.constraintsOf`), the `(from_class, to_class)` pair must fall inside the declared `domains` and `ranges`. Rule id `kg.relationship-domain-range`, severity `warning`: `relationship type "<REL>" connects <FROM> to <TO>, which the ontology does not permit: "<REL>" allows domains [<D1>, <D2>] and ranges [<R1>]`. A relationship type the ontology does NOT constrain produces NO finding — silence is not a violation. When `constraintsOf` is empty for the Stack, the axis record is refused with reason: `the index declares no relationship domain or range, so no pair can be judged`. Raw declaration shape: top-level `"relationships"` array of `{ "type", "domains", "ranges" }` (`packages/llmwiki-kg/ts/src/core/ontology.ts:417-445`), validated at load (`:490-493`, `:496-501`, `:506-509`), defaults at `packages/llmwiki-kg/ts/src/core/default_ontology.ts:185-188`.

S5 **`A10` graph cycles — REFUSED, no engine (ruled).** The ontology declares no acyclicity, symmetry, directionality, transitivity or inverse field per relationship type: `RelationshipConstraint` carries only `type`, `domains`, `ranges`; `grep -i "symmetric\|transitive\|inverse\|acyclic\|direction" packages/llmwiki-kg/ts/src/core/ontology.ts` returns empty; the only cycle guard is `assertNoCycle(subtypes)` over the ontology's own subtype hierarchy (`core/ontology.ts:452`), never over graph data. A cycle in a symmetric relation is not a defect, and nothing selects which types are acyclic. The axis record is refused with reason `the ontology declares no acyclic relationship type, so cycle validation is unavailable`. No DFS is built: an engine whose only possible output is one constant `info` per Stack is not an engine.

S5a **The ontology's silence is a finding, not a silence.** One finding per Stack, in `A8`'s family: rule `kg.ontology-acyclicity-undeclared`, severity `info`, class `relationship`, subject `ontology:acyclicity`, message `no relationship type is declared acyclic, so cycle validation is unavailable`. One finding per Stack, never one per type, and no module of its own.

S6 **`A11` type composition — measurement, never a rule.** Entity and relationship counts per DECLARED type, population named (`ontology entity rows`, `ontology relationship rows`). Field-only report; it emits no per-type finding, because `declared type at zero` is already S3's `kg.type-unused` `info`. Two rules over one fact is the C3 defect this campaign already deleted once.

S7 **The one-detector rule for `A5`/`A6`/`A7`.** Their axis records are re-derived FROM the lint findings, never detected a second time, and the shipped `core/health` detectors for those three axes are DELETED rather than left standing beside the new ones (`A7` briefly has no detector at all: it is a refusal). The convention is the transaction handle first, `(tx, stackId, ...)`, matching every other measurement in the package:
  - `measureOrphanEntities(tx, stackId, findings)`, `measureMissingRelations(tx, stackId, findings)`, `measureRelationshipConsistency(tx, stackId, findings)`, `measureTypeConsistency(tx, stackId, findings)`.
  - `measureDuplicateEntities(tx, stackId)` takes NO findings: a uniqueness constraint makes a duplicate unrepresentable, so there is nothing to detect.
  - `measureGraphCycles(tx, stackId)` returns a bare refusal, no query and no DFS.
  - ONE aggregate entry point composes everything: `lintKgStack(tx, stackId)` returns `{ findings, axes }`, running each detector once and passing its findings to its own measurement, with axes in the fixed order `A5-orphan-entity`, `A6-missing-relation`, `A7-duplicate-entity`, `A8-type-undeclared`, `A8-type-unused`, `A9-relationship-domain-range`, `A10-graph-cycles`, `A11-type-composition/entities`, `A11-type-composition/relationships`.
  - Axis identities and reasons live in one module (`core/lint/axis-identity.ts`) and are imported, never retyped, so the served report's records cannot change identity silently.
  - Mirror of `measureBrokenWikilinks(pages, findings)` (`packages/wiki/src/linter/links-axis.ts:154-170`), whose call site `packages/wiki/src/linter/index.ts:423` feeds it the detector's own output.

S8 **No second envelope, no second shape, no second route.** Findings ride the existing route family. Axis records use the shape declared once at `packages/foundation/src/health-report.ts:119-137` (`HealthAxisRecord`: `axis`, `state`, `count`, `population`, `populationLabel?`, `reason?`, `items`), still pinned field-for-field by `packages/api/src/health-report-shape-compatibility.test.ts:50`. A new axis joins by one producer call plus one array spread in `packages/llmwiki-kg/ts/src/core/health/report.ts:64-77` — there is no registry and no discriminated union.

S9 **The MCP twin is required.** Tool name `lint_kg`, reachable from the MCP client, serving the same findings as the route. A lint only an HTTP caller can reach is a lint the agent never sees.

S9a **The tier is a contract obligation, not an affordance.** Every KG finding carries a `tier` field; today every finding is `deterministic`, which is informative because it tells the consumer the finding is reproducible — a missing tier says nothing. Allowed values are `deterministic`, `provider-judgement`, `derived-view`. The union CANNOT be reused by import: `wiki -> kg` and `kg -> wiki` are both forbidden by the boundary rule, so it is declared locally in `core/lint/findings.ts` and kept identical to the wiki's `LintTierV1` by an agreement pin in `@repo/api`, the sanctioned joiner (`api -> {wiki, kg}` permitted; `packages/api/package.json` devDependencies list `@repo/foundation`, `@repo/kg`, `@repo/wiki`, and `packages/api/src/health-report-shape-compatibility.test.ts` imports the wiki by relative path for the same reason). Reuse here means ONE PINNED DECLARATION, not one shared import.

S9b **Where the KG finding shape lives, and how it is pinned.** The finding shape is declared beside its rules in the KG package, mirroring where the wiki's `LintResult` lives (`packages/wiki/src/linter/types.ts:34-52`) — NOT in `@repo/foundation`, whose own docstring states it `may not name a wiki or a KG type` and whose `HealthNamedItem` is only `{ id, detail }`. The pin lives in `@repo/api` and imports BOTH sides, exactly as `packages/api/src/health-report-shape-compatibility.test.ts` does for the axis shape (it imports the wiki by relative path because no linter subpath is published, and documents that `packages/api` is the sanctioned joiner). `class` needs no database column: it is carried by the table a rule reads (`ontology_entities` vs `ontology_relationships`) and by the ontology field a declaration comes from (`entityTypes` vs `relationshipTypes`/`constraintsOf`), the second being what covers `A8`'s unused direction, which has no row at all.

## Premises settled in Phase 1 (quoted, not inferred)

P1 **The ontology lives in `stacks.ontology`, a nullable jsonb column.** `packages/llmwiki-kg/db/migration_stack_ontology.sql`: `alter table stacks add column if not exists ontology jsonb;` plus `constraint valid_ontology_is_object check (ontology is null or jsonb_typeof(ontology) = 'object')`. No NOT NULL, no default: a Stack may carry no ontology. Read in code by `readStackOntology(stored: unknown): Ontology | undefined` (`packages/llmwiki-kg/ts/src/core/stack_ontology.ts:79-86`), returning `undefined` when unset.

P2 **Declared sets: yes in the ontology, no in the schema — and that is what makes A8 fire.** `Ontology` declares `entityTypes: readonly string[]` and `relationshipTypes: readonly string[]` (`packages/llmwiki-kg/ts/src/core/ontology.ts`). The columns are unconstrained: `type: text("type").notNull()` for entities (`packages/llmwiki-kg/ts/src/schema-kg-ontology.ts:132`) and for relationships (`:245`). A free-text column is not an obstacle to A8 — it is the condition that lets a row hold a value the ontology cannot describe. The earlier reading that `A8` cannot fire inverted the `A7` precedent, where a uniqueness constraint made duplication UNREPRESENTABLE.

P3 **Domain and range: declared, validated at load, stored as JSON.** Top-level `"relationships"`, an array of `{ type, domains, ranges }` (`packages/llmwiki-kg/ts/src/core/ontology.ts:417-445`), folded into `constraintsOf` by `buildConstraintIndex` (`:461-462`, `:484-488`). Load-time validation throws when a constrained type is not declared in `relationshipTypes` (`:490-493`), when a domain or range names an undeclared entity type (`:496-501`), and when one type is constrained twice (`:506-509`). Live defaults: `DEFAULT_CONSTRAINTS` at `packages/llmwiki-kg/ts/src/core/default_ontology.ts:185-188`.

P4 **Acyclicity: not declared, anywhere.** The only cycle guard in the codebase is `assertNoCycle(subtypes)` over the entity-type SUBTYPE hierarchy (`packages/llmwiki-kg/ts/src/core/ontology.ts:452`) — a constraint on the ontology itself, never on graph data. `RelationshipConstraint` holds only `type`, `domains`, `ranges`.

P5 **Class is not a column; it is table identity.** Entity rows live in `ontology_entities`, relationship rows in `ontology_relationships`; no discriminator column exists. Every axis names its population explicitly. Findings therefore CARRY a class (S2) rather than inferring one.

**A8 and A9 fire on production data even though writes are guarded.** `rejectTriplet` rejects a violating triplet before persistence (`SUBJECT_TYPE_NOT_IN_DOMAIN` / `OBJECT_TYPE_NOT_IN_RANGE`), so the extraction path cannot create a violation. But validation runs only at write time against the ontology then in force, and the ontology is mutable and nullable. A row written while `stacks.ontology` was null, or before a declaration was tightened, violates the CURRENT declaration with no code path ever crossing the guard. That is precisely the ontology drift this feature reports. Test fixtures are not the argument for reachability; a nullable, editable declaration is.

## Tasks

Every task routes to a writer Agent; behaviour changes are test-first (observe RED, then GREEN with focused output).

- T1 — DONE: this document. S1-S9. Route: worker. Risk: none (documentation).
- T2 — DONE: the finding shape is declared in `packages/llmwiki-kg/ts/src/core/lint/findings.ts`, beside its rules, mirroring where the wiki's `LintResult` lives (`packages/wiki/src/linter/types.ts:34-52`) — NOT in `@repo/foundation`, whose own docstring states it may not name a KG type (`packages/foundation/src/health-report.ts:112-116`, and its `HealthNamedItem` is only `{ id, detail }`). The agreement pin against the wiki linter lives in `packages/api/src/kg-lint-shape-compatibility.test.ts`. S2, S8, S9a, S9b. Route: worker.
- T3 — DONE, `A8`: two rules plus two records — `kg.type-undeclared` (`warning`) and `kg.type-unused` (`info`) behind the records `A8-type-undeclared` and `A8-type-unused`. S3. Route: worker.
- T4 — DONE, `A9`: rule `kg.relationship-domain-range` (`warning`) behind the record `A9-relationship-domain-range`. S4. Route: worker.
- T5 — DONE, `A10`: the refusal with its reason and no engine, plus the `S5a` `info` silence finding `kg.ontology-acyclicity-undeclared`. S5, S5a. Route: worker.
- T6 — DONE, `A11`: shipped as a measurement — two records with their population named, no per-type finding. S6. Route: worker.
- T7 — DONE: the three shipped `core/health` detectors (`orphan-entity.ts`, `missing-relation.ts`, `duplicate-entity.ts`) and their suites retired, and every axis composed through the single `lintKgStack(tx, stackId)` entry point. The shipped report now serves SIXTEEN records: `A1a`, `A1b`, `A1c`, `A2`, `A3`, `A4/entities`, `A4/relationships`, `A5`, `A6`, `A7`, `A8-type-undeclared`, `A8-type-unused`, `A9-relationship-domain-range`, `A10-graph-cycles`, `A11-type-composition/entities`, `A11-type-composition/relationships`. S7. Route: worker. Depends on T2.
- T8 — DONE: the report-only pin, `core/lint/lint-report-only.test.ts`. S1. Route: worker.
- T9 — DONE: MCP tool `lint_kg` over the same findings. S9. Route: worker.
- T10 — DONE, see L8: help text and docs for the new rules, severities and MCP tool. Route: worker.

## Deferred (rejected by rule, not by difficulty)

- **pgvector, embeddings, any similarity threshold.** A threshold is an indefensible magic number; rejected by campaign rule.
- **JEV / TypeSafe AI / any LLM call.** No axis here may depend on a model's answer.
- **NLI, DeBERTa, Ragas, MiniCheck.** Ragas needs a model for most metrics and all are Python in a node container (`Risk: item 5`).
- **Graphology.** Orphan entities is a `left join` (`packages/llmwiki-kg/ts/src/core/health/orphan-entity.ts:36-42`) and cycle detection is a DFS over rows already held. No library for one traversal.
- **Contradiction detection.** Its prerequisite is an assertion layer, per the human's decision; not this feature.
- **Per-claim source grounding.** `A1c` is evidence presence, which is what exists.
- **Any staleness axis — RE-MEASURED, and the brief's stated cause is WRONG.** `extracted_at` is indeed never written: `grep` for it in `packages/llmwiki-kg/ts/src/core/document-consolidation.ts` returns empty. But `entityUpdateSql` sets `last_seen_at = now()` and `updated_at = now()` on every upsert, and `db/schema.sql:162-194` gives both tables `last_seen_at timestamptz not null default now()` and `extracted_at timestamptz not null default now()`. So `extracted_at` is CREATION time, and `last_seen_at` is a real last-looked timestamp. The claim that `no timestamp says when the graph last looked` is false. `A2` stays `no-verificado` only if the DOCUMENT-side comparison is unavailable, which is unmeasured. Out of scope here; the premise is corrected, the axis is not built.
- **Staleness/drift as a versioned metric.** There is no version history to drift against; `A11` reports composition only.

## Log

L1 — the assignment, verbatim:

> Project assignment for branch feat/kg-ontology-health:
>
> # feat/kg-ontology-health — the four deterministic axes the KG is missing
>
> ## Context you must read before anything else
> **The KG health report already exists and is live on `main`.** It is `GET /domain/kg/stacks/:stackId/graph/health`, it composes axis records into a shape **declared once in `@repo/foundation`** and pinned field-for-field against the wiki linter's shape from `@repo/api`, and it currently serves **ten records**:
>
> - `A1a` — direct attribution as a **structural 0** (no document column on the relationship row)
> - `A1b` — transitive coverage through `entity_source_documents`
> - `A1c` — evidence presence through `kg_evidence` (presence-never-ownership, stated in the field)
> - `A2` — staleness, **`no-verificado`**
> - `A3` — attribution/evidence integrity
> - `A4/relationships` — relationship-level checks
> - `A5-orphan-entity` — **measured**
> - `A6-missing-relation` — **measured**, deterministic co-occurrence through `kg_evidence`, no embeddings
> - `A7-duplicate-entity` — **refusing**, through the shipped `refusedAxis`
> - class composition — one record per table
>
> **A second module, a second envelope, a second shape declaration or a second route is a DEFECT, not a variant.** This campaign spent an entire day removing exactly that kind of duplication. **You extend the existing union and the existing route.**
>
> ## What you build — four axes, all deterministic, no model
> 1. **`A8` type consistency.** Entity `type` and relationship `type` values actually present in the Stack versus the values the ontology declares. Two directions: declared-but-unused, and used-but-undeclared. `warning` if a used-but-undeclared type exists (it is a real defect: the graph contains something the ontology cannot describe), `info` for declared-but-unused.
> 2. **`A9` relationship consistency.** For each relationship `type`, does the `(from_class, to_class)` pair it connects fall inside the domain and range the ontology declares for that type? `warning` when a declared domain/range is violated.
> 3. **`A10` graph cycles.** Cycles over relationship paths, **per relationship type, and only where the ontology declares that type acyclic**. A cycle in a symmetric or unspecified relation is not a defect.
> 4. **`A11` type composition.** Entity counts per declared type within the Stack, with population named. This is the **measurable** half of "ontology drift": a type at zero or a type carrying most of the graph is a fact worth reporting. **It is not a drift metric** — there is no version history to drift against.
>
> ## The premise Phase 1 MUST settle, and it can kill three of the four
> **A8, A9 and A10 all depend on the ontology DECLARING something.** **`A7` shipped as a refusal because the constraint made the defect unrepresentable; you must establish the same way whether these declarations exist at all.**
>
> **Answer with `path:line` quoted, or write UNVERIFIED with the command whose output was empty. Do not fill a gap with a plausible sentence.**
> 1. **Where does the ontology live?** Table, jsonb column, code constant, migration — quote the DDL or the declaration.
> 2. **Does it declare a closed set of entity types and relationship types?** If the set is open, **A8 cannot fire** and ships as a refusal with that reason.
> 3. **Does it declare domain and range per relationship type?** If not, **A9 cannot fire.**
> 4. **Does it declare any relationship type acyclic?** If not, **A10 cannot fire.**
> 5. **Is the class (`entity` / `relationship`) carried per row in a way every axis must name?** A count without a named population is a lie by omission; this report has two classes in one graph.
>
> **A check that cannot fire is a false zero. Ship the refusal with the reason before you ship a plausible number.**
>
> ## What is explicitly REJECTED — do not build, do not scaffold, do not provision
> - **pgvector, embeddings, any similarity threshold.** A threshold is an indefensible magic number and this campaign rejects it by rule.
> - **JEV / TypeSafe AI / any LLM call.**
> - **NLI, DeBERTa, Ragas, MiniCheck.** Ragas needs a model for most metrics and all are Python in a node container (`Risk: item 5`).
> - **Graphology.** Orphan entities is a `left join` and cycle detection is a DFS over rows you already have. Do not add a library for one traversal.
> - **Contradiction detection**, per the human's own decision: its prerequisite is an assertion layer, not this.
> - **Per-claim source grounding.** `A1c` is evidence presence, which is what exists.
> - **Any staleness axis.** `A2` is `no-verificado` **because it was measured**: `extracted_at` is never advanced by either upsert (`document-consolidation.ts:704-716`, `:188-215`), so no timestamp says when the graph last looked.
>
> ## Rules, all learned the hard way today
> - **`comm -12` compares changed-path sets**: zero means the diffs are disjoint and **nothing** about whether trees agree. Build unions with a real merge, verify with `git merge-tree --write-tree`, never copy blobs from a sibling branch.
> - **Every premise needs a fresh `path:line` you quoted.** An absence claim needs the command whose output was empty.
> - **When you state a gate count, name the LIST, never the number.** `AGENTS.md`'s pre-commit checklist and `STATIC_GATES` (`scripts/static-gates.ts:123-130`) are different sets of six; the checklist omits `typecheck:kg`, which is how a branch reports clean while `main` reddens.
> - **Do not write a second name fold.** The one real fold is `normalizeCatalogName`; a SQL copy of it disagreed on 5 of 25 stress inputs and produced a false finding while every test was green (the trigger was a non-breaking space). There is a structural pin asserting no second fold exists — it will catch you.
> - **A number in a document must carry the tip it was measured at**, or it expires silently when a sibling rebases.
> - **`Risk:` on every commit.** `Risk: none` is not a default. `tsc`, `typecheck:tests`, `typecheck:kg`, `lint`, `fallow:ci`, `fallow:kg` — all six, reported **separately**, and a vacuous `fallow:ci` is not a green.
>
> ## Deliverable order
> 1. **Phase 1: the five premise answers, with `path:line` or UNVERIFIED.** **Write `odd/tasks/kg-ontology-health.md`** — 2-3 line header, `## Specs` with numbered `S#` quoting every exact string emitted, `## Tasks` one line per task with linked `S#` and route, `## Deferred` naming each rejected check with its reason, `## Log` with `L1` as this task verbatim.
> 2. **Report Phase 1 and stop.** I will rule on which of the four survive their premises before you write behaviour.
> 3. **Nothing pushed, no PR, no merge, and no full suite** — the gate of record is mine, one branch at a time, because a machine under load reddens a wall-clock budget in `test/module-graph-crawl.test.ts` (30 s cap; true `crawlMs` ~8.3 s, 21.7 s headroom).
>
> ## Report back
> **The five premise answers, then every place this brief is wrong.** A sibling unit corrected four of my premises in one turn and that was the most useful thing it did. If three of these four axes cannot fire, say so plainly rather than building something adjacent.

L2 — scope reframed mid-Phase-1 by the Manager, verbatim:

> **The human's correction: this is the KG's **lint**, not another health report**
> **The twelve checks are a **lint surface** — findings with severities an agent can act on — not a set of axis measurements.** **The KG has `graph/health`; it has **no lint at all**. The wiki has both, and that split is the precedent you must follow rather than invent around.**
>
> **So the product surface is `lint_kg`, twin to `lint_wiki`. The branch name stays; the artefact is a linter.**
>
> **The one-detector rule — and I enforced the opposite an hour ago on the wiki**
> **In the wiki: `checkBrokenWikilinks` **detects**, and `measureBrokenWikilinks(pages, findings)` **measures the findings it already produced** — an axis over a rule, never a second detector.** **That is why A4 never double-reports.**
> **This morning a sibling unit built C3 as a second rule measuring what a shipped `error` rule already measured. Every verbatim collision was reported twice, at two severities, inside one report. I made it delete its rule and become an axis over the existing one.**
> **So: A5, A6 and A7 must become **measurements over the new rules' findings**, not stay independent detectors that happen to agree.** **One detector, one severity, one set of findings, one measurement.**
> - **The lint emits findings**: rule id, severity, class (`entity` / `relationship`), subject, detail. **Severity is the wiki's three — `error`, `warning`, `info` — and not a provenance tier.**
> - **`A8`, `A9`, `A10`, `A11` become rules**, pending their premises. **A check that cannot fire ships as a **refusal with its reason**, never as a zero** — `A7` is the precedent.
> 1. **The linter REPORTS, never corrects.** **No `--fix`, no `apply`, no writer.**
> 2. **A report-only linter must be **provably incapable of writing** — pinned by a test that proves the tables are byte-identical before and after a lint run.**
> 3. **The MCP twin is required, not a follow-up.** **`lint_wiki` is reachable from the client that consumes the product; `graph/health` is HTTP-only.**
>
> **And the four premises now have a sharper question**
> **For each of `A8`, `A9`, `A10`: not only "does the ontology declare it" — but "if it does not, is the **rule** inexpressible (a refusal) or merely **unavailable** (an `info` finding that the ontology is silent)?"**

L3 — Phase 1 findings recorded as evidence: the shape declared once in `@repo/foundation` is `HealthAxisRecord` (`state`, `reason`) and carries NO `direction` and NO `unmeasurableReason`, contrary to L2's description; `A4` is class composition emitting two records, not relationship-level checks; the wiki finding shape is `rule, severity, file, message, line?, entityType?`, so `class` and `subject` are additions this twin owns; `LintTierV1` (`deterministic`, `provider-judgement`, `derived-view`) exists beside severity in the wiki linter.

L4 — four questions established before behaviour, and the three rulings:
- The two directions of `A8` ship as two records, because the foundation contract omits `direction` deliberately and every two-direction fact in the KG already ships as two records (`A1a`/`A1b`/`A1c`, `A4/entities`+`A4/relationships`).
- `class` needs no column: table identity plus the ontology field that declared the type, the latter covering the unused direction where no row exists.
- `lint_wiki` is MCP-ONLY (tool `lint_wiki`, `packages/wiki/src/mcp/wiki-read-tools.ts:367-392`, description `No LLM call, and nothing is written.`). No HTTP route exists for it, and `.llmwiki/last-lint.json` is written by the CLI refresh (`writeLintCache`, `packages/wiki/src/linter/cache.ts:210-227`), not by `lint()`. So `lint_kg` is an MCP tool and adds no route.
- RULED: `A10` is a refusal with its reason and no engine, plus one `info` finding per Stack recording the ontology's silence (S5a).
- RULED: `A11` is a measurement; a per-type finding would duplicate `A8`'s `info`, which is the C3 defect in a new module.
- RULED: every finding carries a tier; the KG union is declared locally and pinned equal to the wiki's from `@repo/api`, because the boundary rule forbids the import that would make reuse literal.

L5 — evidence conflict, unresolved and NOT relied upon: one writer inventory placed `insertEntity`'s `insert into ontology_entities` at `document-consolidation.ts:307-319`, a later read placed the same function at `:188`. Both cannot hold for one file. No spec depends on those line numbers.

L6 — corrections and measured facts established by the parent after L5. These supersede the corresponding earlier wording; no earlier entry is rewritten.

- MEASURED, not inherited: `last_seen_at = now()` and `updated_at = now()` DO advance on every upsert (`entityUpdateSql` in `packages/llmwiki-kg/ts/src/core/document-consolidation.ts`), so `extracted_at` is creation time. The brief's sentence that no timestamp says when the graph last looked is false; `A2` remains out of scope and its blocker is the missing DOCUMENT-side comparison, which is unmeasured.
- ROOT TYPECHECK BLIND SPOT: `corepack pnpm exec tsc --noEmit` at the repository root includes only `packages/{wiki,api,foundation}/src` and cannot typecheck any KG file. KG work is verified with `tsc -p packages/llmwiki-kg/ts/tsconfig.json --noEmit` and `typecheck:kg`. A green root `tsc` proves nothing about this package.
- S7 SIGNATURES CORRECTED: the branch convention is `(tx, stackId, ...)` with the transaction handle first, matching every other measurement in the package. `A7` has NO detector, so its measurement takes no findings parameter. `measureOrphanEntities`, `measureMissingRelations`, `measureRelationshipConsistency`, `measureTypeConsistency` all take `(tx, stackId, findings)`.
- S3 CORRECTION: `readTypeList` (`packages/llmwiki-kg/ts/src/core/ontology.ts:229-249`) requires BOTH `entityTypes` and `relationshipTypes` to be non-empty, so an ontology declaring zero types is unreachable from a stored declaration. The `measured-empty` branch is therefore exercised only by an empty STACK, not by an empty declaration.
- A11 `count` SEMANTICS: `count` is the number of ROWS carrying a declared type and `population` is all rows in the table, because `measuredAxis` asserts `count <= population`; a numerator of types over a denominator of rows would throw on any Stack declaring more types than it holds rows.
- A6 DENOMINATOR RULED: findings are one per `(pair, document, chunk)` for actionability, but the axis counts DISTINCT PAIRS over the shipped pair denominator, so `A6`'s reported numbers are unchanged from the shipped detector. The alternative — changing the denominator — was rejected as an unrequested change to a shipped measurement.
- A9 JUDGEMENTS: a subtype of a declared domain satisfies it, reusing `isEntityTypeAllowed` exactly as `rejectTriplet` judges; an empty `domains` or `ranges` means any declared type and never violates; one finding per distinct `(type, from-type, to-type)` pair, not per row.
- TIER RULING AMENDED: the KG package may not import the wiki's `LintTierV1` because `wiki <-> kg` imports are forbidden, so the union is declared locally in `core/lint/findings.ts` and kept identical by an agreement pin in `@repo/api`. Reuse here means one pinned declaration, not one shared import.
- FINDING SHAPE PIN LIMIT: strict mutual assignability between `KgFinding` and the wiki's `LintResult` is impossible — the wiki carries `file`/`line`/`entityType`, the KG carries `class`/`subject`, and the KG's `tier` is required while `LintResult` has none. Only severity equality, tier equality, the shared `rule`/`severity`/`message` core and the documented divergences are assertable; no cast may fake the rest.
- INCIDENT, resolved: a worker created a stray tree at `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat/` by building a path from the BRANCH name `feat/kg-ontology-health` instead of the WORKTREE directory `feat-kg-ontology-health`. It held two superseded drafts (one non-runnable) and was deleted only after proving subsumption; the registered worktree was verified intact by hash. Scratch logs `/tmp/tsc-kg.log` and `/tmp/tsc-kg-2.log` were left outside the worktree.
- PROCESS: every unit so far is UNTRACKED in git — the feature document and every file under `packages/llmwiki-kg/ts/src/core/lint/` exist only in the working tree.

L7 — implementation evidence and the consumer-visible consequences, recorded after L6. No earlier entry is rewritten.

- THE ONE-DETECTOR RULE IS ENFORCED IN CODE: `core/health/orphan-entity.ts`, `missing-relation.ts` and `duplicate-entity.ts` and their suites were DELETED, their assertions ported to the lint path, and `graphHealthAxes` now spreads ONE `lintKgStack(tx, stackId)` call along with the seven records it still owns.
- CONSUMER-VISIBLE CHANGE: `A5` item ids are now the entity NAME (the finding's subject) instead of the entity UUID, and `A6` item ids are `'A' and 'B'` instead of `missing-relation:<uuid:uuid>`. Axis ids, population labels, counts and populations are unchanged. This follows from keying findings by what a reader can act on.
- THE REPORT-ONLY PIN'S MUTATION EVIDENCE: with a deliberate write placed INSIDE the fingerprint bracket, the equality assertion failed naming only `ontology_entities` while both fingerprints still read `3 rows` — a count-only pin would have passed while the lint mutated a column.
- THE ROUTE SUITE PINS SIXTEEN RECORDS, and a separate case declares an ontology and proves `A8-type-undeclared`, `A8-type-unused` and `A9-relationship-domain-range` are MEASURED through the served report — with four RED probes isolating the state, the derived unused count, the exact item text, and `A9`'s count. `A9`'s population is 2 relationship rows because a permitted row sits beside the violating one, so the denominator is not the numerator.
- `A8`'S TWO DIRECTIONS ship as two records because the shared shape omits `direction` by contract. The shipped agreement pin's `Extends` helper was DISTRIBUTIVE and blind to a union drifted by one member, and was hardened to the tuple form `[A] extends [B]`, proven by a probe in which the old helper resolved the drift to `boolean` (and `true` is assignable to `boolean`) while the new one resolves `false`.
- `lint_kg` IS MCP-ONLY and adds no route, matching `lint_wiki`. Its registration lives at `packages/llmwiki-kg/ts/src/mcp/tools.ts:273-286`, dispatched at `dispatch.ts:49-52`, handled by `src/mcp/lint-kg.ts`. Five inventory pins elsewhere list the tool count and must be updated wherever they live.
- OPEN DEPLOYMENT RISK, unverified fix: `packages/api/src/host/mcp-union.ts:126` passes only `{ baseUrl }` to the KG union surface, so `lint_kg` resolves its database handle from the KG package's own `config.DATABASE_URL` default rather than `AKS_DATABASE_URL`. `docker-compose.yml:95-101` sets both equal, so it is correct there; a deployment setting only `AKS_DATABASE_URL` would fall back to a local default DSN.
- STRICT MUTUAL ASSIGNABILITY between the KG finding and the wiki's `LintResult` is impossible (the wiki carries `file`/`line`/`entityType`; the KG carries `class`/`subject`; `tier` is required on the KG side only). The pin asserts severity equality, tier equality and the exact shared `rule`/`severity`/`message` set, and pins the non-fit as a deliberate `false`.
- SCRATCH PATHS LEFT OUTSIDE THE WORKTREE, for cleanup: `/tmp/tsc-kg.log`, `/tmp/tsc-kg-2.log`, `/tmp/gpHzkaRu/tmp.rFEwuJwnvm`, `/tmp/gpdMMBzZ/tmp.0Hq6iUxSC2`, `/tmp/sgh-baseline.ts`.

L8 — close-out record, appended after L7. No earlier entry is rewritten.

- CLOSED: `T10` is done. `docs/kg-mcp.md` gained a `lint_kg` section (`docs/kg-mcp.md:205`) stating **the six rules and the severity each rule's own source declares**: `kg.orphan-entity` (`info`), `kg.missing-relation` (`info`), `kg.type-undeclared` (`warning`), `kg.type-unused` (`info`), `kg.relationship-domain-range` (`warning`), `kg.ontology-acyclicity-undeclared` (`info`). No rule ships `error`, which the page says in those words. `docs/kg-mcp-stdio-entrypoint.md` and `packages/llmwiki-kg/README.md` were corrected, and the upstream Python tool table (`packages/llmwiki-kg/README.md:462`) was marked **historical** rather than given a `lint_kg` row: no Python module exists in this tree, so such a row would have documented a tool no Python code can serve.
- THE UNION ADVERTISES 18 NAMES AND `--no-graph` ADVERTISES 14. The graph contributes five names and still yields `list_stacks` to the wiki, so the union is 18 and not 19 (`test/mcp/union-inventory.ts:20-21`). `--no-graph` removes exactly the graph-only set — `get_entities`, `lint_kg`, `query_stack`, `traverse_stack` (`test/mcp/no-graph-inventory.test.ts:43-46`) — leaving the wiki's 14. **Five inventory pins and their prose moved with it**: `test/mcp/union-inventory.ts`, `test/mcp/no-graph-inventory.test.ts`, `test/mcp/mcp-auth-policy.test.ts`, `test/mcp/one-image-both-mcp-surfaces.test.ts`, `test/mcp/stdio-self-served-kg.test.ts`. `packages/llmwiki-kg/ts/src/kg-app.test.ts` was **the last stale pin**, and it sat on the KG package's OWN wire surface, not on the union: its `EXPECTED_TOOLS` still enumerated four tools for a server that now registers five.
- **OPEN DEFECT, NOT THIS FEATURE'S TO FIX: the union host's graph READ surface ignores `AKS_DATABASE_URL`.** `packages/api/src/host/server.ts:579` mounts `createApp()` with no dependencies, so nothing a host could pass reaches it; `packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:70` falls back to `dependencies.database ?? db`; `packages/llmwiki-kg/ts/src/db.ts:118` creates that pool from `config.DATABASE_URL`, whose only declaration is `packages/llmwiki-kg/ts/src/config.ts:74` with the default `postgresql://aks:aks@localhost:5432/aks`; and writes go through `createDimensionsDatabase` (`packages/wiki/src/dimensions/activation.ts:183-184`, over the constant at `:61`), which honours `AKS_DATABASE_URL`. `docker-compose.yml:95-101` sets **both** names to the same DSN and carries a comment saying why, so the asymmetry is correct there and unmeasured anywhere else. Consequence: a deployment that sets ONLY `AKS_DATABASE_URL` writes graph rows to one database and reads them from another. `lint_kg` is NOT divergent — it reads the same pool as its HTTP twin, which is the whole reason it was built that way. `packages/api/src/first-stack-acceptance.test.ts:67` already states the graph app resolves its pool from `DATABASE_URL`. **Deferred, with the rejected alternative named**: threading the DSN into `lint_kg` alone was REJECTED because it would make the MCP lint and the HTTP health report of one Stack read different databases — a silent disagreement inside one report. Fixing the host-wide read/write split is a separate operational decision, not this feature's.

L9 — the pre-commit gate repair, measured before the four delivery commits. Recorded because two of the six gates were RED on this branch and the repair changed source files, not just prose.

- WHAT WAS RED, verbatim, from the first close-out run: `lint` exit 1 with five `max-lines-per-function` violations (`core/health/health-mutates-nothing.test.ts:94` 41, `core/lint/missing-relation-axis.test.ts:100` 45, `core/lint/relationship-consistency-axis.test.ts:131` 45, `core/lint/type-consistency.test.ts:119` 54, `core/lint/lint-kg.test.ts:95` 47 — all against a maximum of 39), and `fallow:kg` exit 1 with `dead_code_introduced 6`. The six are three unused exports (`NO_ONTOLOGY_REASON`, `KG_ONTOLOGY_ACYCLICITY_RULE`, `ACYCLICITY_SUBJECT`), one unused type (`RelationshipPair`), and two duplicate EXPORT NAMES.
- THE DUPLICATE NAMES WERE NOT DUPLICATE STRINGS, and that changes the fix. `NO_ONTOLOGY_REASON` was `"the index declares no ontology, so declared-versus-used types cannot be compared"` in `type-consistency-axis.ts:61` and `"the index declares no ontology, so no domain or range can be judged"` in `relationship-consistency-axis.ts:48`; `RELATIONSHIP_POPULATION_LABEL` was A9's judged-pair label and A11's per-type-count label, different sentences again. Folding either pair into ONE declaration, as the analyzer's message suggests, would have changed a served `reason` or `populationLabel` on one of the two records. So the names were disambiguated instead — `NO_ONTOLOGY_DOMAIN_RANGE_REASON` and `RELATIONSHIP_CONSISTENCY_POPULATION_LABEL`, A9's, with A8's `NO_ONTOLOGY_REASON` un-exported because nothing outside its own module reads it — and every string stayed byte-identical, which the verbatim pins in both axis suites keep checking.
- THE TWO REMAINING UNUSED EXPORTS BECAME USED, not suppressed: `type-consistency.test.ts` gained a case asserting `KG_ONTOLOGY_ACYCLICITY_RULE` and `ACYCLICITY_SUBJECT` equal the exact bytes of the `ACYCLICITY` finding literal that was already pinned, so a reworded rule id cannot leave a stale constant green. `RelationshipPair` was un-exported: it is a module-internal shape.
- THE FIVE OVERSIZED FUNCTIONS WERE SPLIT AT SEAMS, never shortened. `health-mutates-nothing.test.ts` gained `expectPopulatedAxes` (the sixteen populations and states, asserted exactly, moved with their comment); `missing-relation-axis.test.ts` gained `seedDocument`, `seedEntities` and `seedSpans` around a four-line `seedChunkedStack`; `type-consistency.test.ts`, `relationship-consistency-axis.test.ts` and `lint-kg.test.ts` each split one `describe` into two named after what each case asserts. `lint-report-only.test.ts` split `seed` into `entitiesOf`, `documentOf`, `coObservedOf` and `relationshipsOf`, which also cleared both CRAP complexity findings (`seed` 37.1, and the 31.6 that had moved into `seedChunkedStack` with the first extraction). No assertion, figure, population or reason was removed and no case was skipped.
- GREEN, re-measured after the repair: `lint` exit 0 (`1928 files scanned; 556 baseline violations in 394 files; no regression`), `fallow:kg` exit 0 (`verdict warn; dead 0, complexity 0, duplication 27`). The 27 introduced duplication instances sit in 35 clone groups and NOT ONE group is fully inside this task's authorized paths — they pair `core/lint` suites with `core/health` suites, `type-composition-axis.test.ts`, `type-consistency-axis.test.ts`, `stack-graph-health.test.ts`, `mcp-transport.test.ts` or the production `mcp/handlers.ts`, all outside the granted surfaces. The gate treats them as a warning, not a failure; they are reported as a remainder rather than suppressed, because every suppression option the tool offers was forbidden.
- `.github/scripts/docker-images-check.sh` was still asserting the OLD inventory: its `UNION_TOOL_NAMES` list held 17 names and its four prose mentions said 17. Corrected to 18, with `lint_kg` added to the presence list — the one line beyond pure text, because a message reading "all 18" beside a 17-name list would be a lie in the gate's own failure output. No control flow, no assertion logic changed; `bash -n` exit 0. It asserts PRESENCE, never an exact set, so it would have gone on passing with the stale list.
- NOT FIXED, and named: `fallow:ci` exits 0 while stating that `refs/heads/main` already contains this checkout, so it compared nothing. It is a VACUOUS run and is recorded as such, never as a green.
