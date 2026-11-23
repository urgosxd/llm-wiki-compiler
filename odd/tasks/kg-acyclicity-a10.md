# KG acyclicity axiom declaration and A10 cycle detection

Branch `feat/kg-acyclicity-a10`. `A10-graph-cycles` (`packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts`) refuses to detect cycles because no acyclicity is declared anywhere; this feature adds the per-relationship-type declaration and traversal-based detection, and keeps the refusal as the default.

## Specs

**S1 — Refusal stays the default. Declaration is per relationship type, opt-in.** A relationship type with no acyclicity declaration must keep `A10` reporting `insufficient_information` with the reason naming that type. **Do not infer acyclicity from "no cycle was found in this graph"** — that turns absence of evidence into an axiom, which is the exact failure this project has already shipped twice.

**S2 — Detect on the projected graph, not by entailment.** Cycles are found by traversal (SCC or DFS) over the `n3` projection. **Do not use OWL.** A cycle is a property of the stored edges, not of an entailment regime, and an open-world reasoner will not report one.

**S3 — One cycle is one finding, and its identity must be rotation-invariant.** `A→B→C→A`, `B→C→A→B` and `C→A→B→C` are **the same cycle**. The finding id must be identical for all three rotations, pinned by a test. **A per-edge or per-rotation id produces N findings for one defect, and the human resolution store accepts per finding — so three unrotated ids means the human justifies the same cycle three times.** Compute over the canonically ordered cycle (same discipline as the existing `cck:` pair key: sort, then hash).

**S4 — The finding states what to change.** Name the relationship type, the full ordered cycle path, and that the acyclicity axiom for that type is declared. A finding that says "cycle detected" without the path cannot be acted on.

**S5 — Self-loops are cycles.** `A→A` is a cycle of length 1 and must be reported. Pin it separately; a traversal that seeds from neighbors misses it.

**S6 — Superseded edges.** `superseded_at` / `superseded_by` / `superseded_reason` now exist on `ontology_relationships`. Decide explicitly whether a superseded relationship participates in a cycle, and **state the decision in the feature document with its reason** — a superseded edge silently closing a cycle, or silently breaking one, are both defensible and only one is correct for this domain. Do not leave it unstated.

**S7 — Only acyclicity. No transitivity.** The human's own design document warns: *"esta regla solo debe declararse si tu dominio realmente considera transitiva la relación. La dependencia indirecta de un servicio no siempre debe interpretarse como una dependencia directa."* **Cycle detection and transitivity are different axioms. Do not declare `owl:TransitiveProperty`, do not derive `A→C` from `A→B→C`, and do not let the cycle detector's traversal be reused as an entailment.** `no-entailment.test.ts` already pins the 2-not-3 count; it must stay green.

**S8 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. **One gate run at a time — no other full-suite run may be active on this host**; two parallel runs share reused container labels and one reaps the other's container, which produced `ECONNREFUSED` across 252 suites earlier today. Gate of record on the handed-off head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Base `cda9c590` = **1060 files / 7735 tests** (7723 passed + 12 skipped). Account for every delta **per test file with its count**, and state which half is git-verified and which is arithmetic.

### S6 decision, stated per S6

**A superseded relationship does NOT participate in cycle detection.** A cycle is computed over the edges the model currently asserts; an edge carrying `superseded_at` is a retracted claim, not a live one (`db/migration_claim_supersession.sql` states that reading: superseded means "no longer current", not "gone").

Reason. The graph-health report speaks about the model as it stands now, and reports defects the human can act on. A cycle that closes only through a superseded edge is a defect the human's own supersession already removed: reporting it would emit a finding nobody can fix — the edge is history — and because the resolution store accepts a decision per finding id, they would have to justify it and then carry that decision forever. The converse hazard does not exist: if a cycle needs a retracted edge, the asserted graph has no cycle, so excluding superseded edges cannot hide one.

Mechanically the exclusion lives in the cycle detector and **not** in `packages/llmwiki-kg/ts/src/core/rdf/projection.ts`. That projection deliberately includes superseded rows and publishes the marker as `ex:supersededAt` (see its file comment, `projection.ts:30-36`); filtering there would silently change A9's population, which its parity suite exists to prevent. The detector reads the marker triple and skips those edges.

Pinned by tests: a cycle whose every edge is superseded is not reported; a cycle with exactly one superseded edge is not reported; the same rows still reach A9 unchanged.

## Tasks

| ID | Specs | Route | Outcome |
| --- | --- | --- | --- |
| T1 | S1-S8 (this document) | `gentle-ai-worker` | `f989f7fc` docs(odd): add kg-acyclicity-a10 feature document |
| T2 | S1 | `gentle-ai-worker` | `a0bc32b7` feat(kg): declare acyclic relationship types in the stack ontology |
| T3 | S2, S3, S4, S5, S6, S7 | `gentle-ai-worker` | `dad2d873` + `004ce707` feat(kg): detect graph cycles over the RDF projection |
| T4 | S1, S2, S3, S4, S5 | `gentle-ai-worker` | `9316560c` feat(kg): measure A10 from declared acyclicity |
| T4b | S1 | `gentle-ai-worker` | `42a3572e` fix(kg): stop asserting acyclicity is undeclared when it is declared |
| T4c | S2, S3, D2, D4, D7 (regression pins) | `gentle-ai-worker` | `acd58992` test(kg): pin invented-cycle and cycle-key distinctness cases |
| T5 | S1, S4, S6 (documentation) | `gentle-ai-worker` | `bdf51f57` docs(kg): document the acyclicity declaration and A10's measured behaviour |
| T6 | S8 | `gentle-ai-verify` | evidence only, no commit |
| T7 | S8 | full gate, one run | evidence only, no commit |

### Binding implementation decisions

**D1 — Declaration surface (S1).** A new optional top-level key in the stack ontology JSON: `acyclicRelationshipTypes`, a list of relationship type names. The in-memory `Ontology` (`core/ontology.ts:84-96`) gains `readonly acyclicRelationshipTypes: readonly string[]`, filled with `[]` when the key is absent, so "no declaration" is an empty list and the refusal stays the default. Every name must be a declared `relationshipTypes` entry; an unknown name is an `OntologyError` naming it, because a declaration for a type nobody declared declares nothing while looking like it declared something. Acyclicity must NOT be declared through `constraintsOf`: a `RelationshipConstraint` means a domain/range pair constraint (`ontology.ts:66-76`), an axiom is a different predicate, and forcing a domain/range entry to express an axiom is the conflation S7 warns about. Duplicate names are dedupe'd. `validateOntology` ignores unknown top-level keys today, so the new key is read explicitly rather than appearing to work.

**D2 — Per-type graph (S1, S2).** Detection runs once per declared acyclic type, over the edges of that type only. A cycle is a chain of one relationship type because the axiom is declared for one relationship type; an edge of an undeclared type never contributes to a violation.

**D3 — One finding per strongly connected component (S3).** The SCC is the actionable unit: making it acyclic requires removing an edge inside it, and that same work resolves every simple cycle it contains. A component of one node carrying `u→u` is its own SCC and its own finding (S5).

**D4 — Canonical cycle: rotation-invariant, direction-preserving (S3).** Of a cycle's rotations, the canonical one starts at the lexicographically smallest entity id, and direction is preserved. Sorting the ids and hashing the sorted set is NOT acceptable: it maps `A→B→C→A` and `A→C→B→A` onto one key, merging two distinct defects into one finding — one of which would then never be reported. The canonical string is `<type>:<id1>>><id2>>>...>>><id1>` (joined with `->`). It becomes the finding's `subject` and appears in `message`, so all rotations of one cycle derive one id through the existing `deriveFindingId(stackId, finding, occurrence)` — that function is not modified.

**D5 — Finding shape (S4).** `message` names the relationship type, the full ordered cycle path, and states that the acyclicity axiom for that type is declared. `engine` names the traversal honestly (extend the engine union additively if no member says so). `assumption` is `closed-world`: the axiom is declared and the edges are stored, so a found cycle is a violation rather than an open-world possibility.

**D6 — Not entailment (S7).** The detector reads stored edges and writes nothing: it adds no derived triple, declares no `owl:TransitiveProperty`, and its traversal is never reused as entailment. `core/rdf/no-entailment.test.ts` stays untouched and green. A chain `A→B→C` in one acyclic type reports zero findings.

**D7 — Axis states (S1).** No declared acyclic type: `refusedAxis` with the existing `NO_ACYCLIC_TYPE_REASON`, unchanged, so `core/lint/cycle-axis.test.ts` keeps its refusal pin. Declared types with zero edges of those types: `measured-empty`. Declared types with edges and no cycle: measured, count `0`, and a `reason` that names the declared types and the superseded exclusion, so a structural zero says why it is zero. Cycle found: measured, `count` = number of findings, `items` = one named item per finding.

**D8 — Out of scope, deliberately.** No change to `core/rdf/validate.ts`, the SHACL shapes, `projection.ts`, or `deriveFindingId`. A9's behaviour and the projection's population parity are evidence this feature builds on, not code it edits.

**D9 — One worker at a time.** Any change under `packages/` feeds the `test/global-setup.ts` build stamp, so two concurrent vitest runs would rebuild `dist/` into the same output directory. T2, T3 and T4 run sequentially for that reason, not for ordering alone.

## Log

**L1 — the request, verbatim.**

> LARGE tracked feature. Create `odd/tasks/kg-acyclicity-a10.md` (header, numbered `## Specs`, `## Tasks`, `## Log` whose `L1` is the human's request verbatim). Commit in reviewable work units. Do not push, do not merge.
>
> ## The gap this closes
> `A10` in the KG graph-health report **refuses to detect cycles**, and states why: no acyclicity is declared anywhere. Measured: `grep -rn "symmetric|transitive|inverse|acyclic|direction"` over the repository is empty. **The refusal was honest — a linter that invents an axiom to have something to check is worse than one that says it cannot.** The human has now ruled: build the declaration and the detection.
>
> ## What now exists to build on
> - `packages/llmwiki-kg/ts/src/core/rdf/projection.ts` — the read-only RDF projection, with bidirectional N-Triples parity pinned. `n3` is installed.
> - `packages/llmwiki-kg/ts/src/core/rdf/relationship-consistency.ts` — `A9` now runs as SHACL, and its finding carries `engine` + `assumption` (`findings.ts:201`, `:211`, both required).
> - `deriveFindingId` hashes an explicit field array, so finding ids are stable against relabelling.
> - Ontology is a nullable `jsonb` column on `stacks`, read by `readStackOntology` (`core/stack_ontology.ts:79-86`); domain/range declarations validated at `core/ontology.ts:417-445`.
>
> Specs S1-S8 as recorded above, verbatim.
>
> **Reporting** Verdict per `S#`, the cycle-identity pin quoted, the S6 decision with its reason, `Risk: item N`. An axiom declared in production that changes what the linter reports is `item 6` if no test would catch a wrong answer, and stating it is the whole point of the unit — say which items you considered and why they do or do not hold.

**L2 — Lead decisions, recorded before the first source write.** The S6 ruling above and decisions D1-D9 are mine, taken from the reconnaissance of this checkout: A10 is refused in `core/lint/cycle-axis.ts:8-15`; `HealthAxisRecord` lives in `packages/foundation/src/health-report.ts:118-146` with `refusedAxis` at `:269-276`; the projection entry point is `projectStack(tx, stackId)` returning `ProjectedStack`; `deriveFindingId` hashes `[stackId, rule, class, subject, message, occurrence]` (`core/lint/finding-id.ts:82-96`); `Ontology` is `core/ontology.ts:84-96` and `validateOntology` ignores unknown top-level keys.

**L3 — Discovery and decision: `kg.ontology-acyclicity-undeclared` had to become conditional.** T4 (`9316560c`) landed and reported that `acclicityFinding()` in `core/lint/type-consistency.ts` still emitted that finding unconditionally. Until T4 the sentence was always true, because nothing could be declared; afterwards a Stack that declares an acyclic type printed *no relationship type is declared acyclic* in the same report where A10 measured the declaration. I ruled this in scope rather than follow-up: it is the direct consequence of S1, whose whole point is that a refusal must stay honest in the new state. T4b (`42a3572e`) made the emission conditional on `Ontology.acyclicRelationshipTypes` being empty. The rule id, class, subject, severity, tier, message text and engine/assumption pair are unchanged, `mcp/accept-finding.ts` and the registry are untouched, and no replacement positive finding was invented. No stored acceptance could be stranded: the rule is classified `rowAnchored: false`, so every acceptance of it was already refused.

**L4 — Documentation is part of the change.** T5 (`bdf51f57`) corrected the served `lint_kg` description, the health-report module comment, three passages of `docs/kg-mcp.md`, and the accepted-keys, stored-shape and rejection tables of `docs/configuration/stack-ontology.mdx`, and stated the S6 decision to a reader. The served description is a contract an MCP client reads, so its wording change is reported as such: the schema, the payload keys and every finding id are identical, and the previous text claimed an axis was unmeasurable when it is measurable.

**L5 — Known limitations, named rather than hidden.**

- **The insertion-order half of the S3 pin is proven at unit level, not end to end.** `ontology_relationships` carries `unique_edge_per_stack`, so one Stack holds one graph and a permuted storage order needs a second Stack — whose finding ids are hashed with its own `stackId` and are therefore not comparable. What is proven instead: three rotations of one cycle derive one identical id in one Stack (`kgf:974678191814a628`), and T3 pins that the detector's output is byte-identical when the input quads are shuffled. The gap this leaves is real and is stated here instead of being papered over.
- **`engine` is the existing `typescript` member, and no member was added.** The union names the substrate (`shacl`, `owl`, `jev`, `typescript`); a `graph-traversal` member would name a technique and change what the field means for one rule. The original instruction asked for a member naming traversal honestly; that instruction was wrong and was overruled by the evidence.
- **One finding per strongly connected component (D3)** rather than one per simple cycle: bounded output on a linter path, at the cost that a second, distinct cycle inside the same component surfaces only after the first is broken. Chosen deliberately; the alternative enumerates simple cycles, which is exponential on a pathological graph.
- **Two verification slips, both caught by the next worker rather than by the one that caused them.** T3 left `core/health/served-prose-citations.test.ts` red, because a new file naming `supersededAt` was not classified in that suite's naming inventory. T4 displaced five `lint-stack.ts` citations on the KG-MCP page, leaving `kg-mcp-citations.test.ts` red. Neither was visible to a focused run of the files each worker touched. T6 therefore runs `vitest related` across the whole change set rather than per unit.
- **`cycle-detection.ts` keeps an unreachable branch unpinned**: an entity IRI lacking `ENTITY_IRI_PREFIX` is passed through rather than truncated, and the projection cannot produce such a term.

**L6 — Independent verification and what it changed.** A read-only verification of `86baff69` returned S1-S8 satisfied, with the rotation pin confirmed end to end on the database (`kgf:1404720c2d2a13ad` three times, equal to the stamped report id), `projection.ts` provably untouched, and the declaration path traced hop by hop with no inert branch. Its one substantive finding was a coverage gap this document's risk line depends on: a cycle *invented* was only partly pinned. T4c (`acd58992`, tests only, detector byte-identical to `86baff69`) added three probes — a diamond re-convergence, a closure crossing into a type nobody declared acyclic, and distinctness of the self-loop, two-cycle and both three-cycle keys — and proved they discriminate by mutating the detector two ways and reverting. Two advisories were ruled out of scope rather than absorbed: `kg.relationship-cycle` has no `RULE_ANCHORS` entry, so `accept_finding` refuses a cycle finding the way it refuses A9's shapes rule (no `S#` asks for acceptance; follow-up), and the layered protection means the per-type restriction must stay in place for the diamond probe to sit on the rule it claims.
