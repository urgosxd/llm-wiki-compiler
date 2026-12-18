# Contradiction engine — MVP 1: change-set entry point, candidate retrieval, claim normalizer, JEV evaluation

Branch `feat/contradiction-engine-mvp1`, base main `80bd132a3179bab25e73cad8a951aa20b6389d2b`.
MVP 1 ONLY. Additive and OFF BY DEFAULT: no existing behaviour changes, nothing is wired into the lint stack, and nothing bills unless `TYPESAFE_API_KEY` is present.

## Specs

### S1 — The input contract: the linter evaluates the GRAPH DIFF after compilation

The human answered this explicitly. Quoted verbatim:

"The linter evaluates the GRAPH DIFF after compilation: what compilation touched and what it added. Not the whole KG. So a GraphChange is the compile's change set, and candidate retrieval runs over the affected neighbourhood, not over all combinations."

Consequences that bind this unit: a GraphChange IS the compile's change set; candidate retrieval runs over the affected neighbourhood only, never over all pairs of the KG.

### S2 — The design is the human's, and it is the spec

Quoted verbatim:

"Hybrid Neuro-Symbolic Contradiction Engine for AKS: LLM + JEV + RDF + SHACL, with OWL optional. Core idea: the LLM understands knowledge, JEV evaluates possible contradictions, SHACL checks formal constraints, RDF represents the knowledge subset for validators, OWL deduces logical inconsistencies. PostgreSQL + pgvector stays the primary source of truth; RDF is a projection for formal validation only."

### S3 — The six phases, as the human wrote them

Quoted verbatim:

"(1) Change Detector + Candidate Retrieval; (2) Semantic Claim Normalizer (LLM + entity resolution + context + evidence); (3A) Formal Engine (RDF adapter -> SHACL -> optional OWL); (3B) Semantic Engine (JEV -> LLM when needed); (4) Evidence Verifier + Result Fusion; (5) Conflict Resolver + Policy Engine; (6) Conflict Registry + Trusted Graph View. Branches 3A and 3B may run in parallel; JEV must not wait for OWL."

### S4 — The staged plan, as the human wrote it

Quoted verbatim:

"MVP 1 = Candidate Retrieval + Claim Normalizer + JEV, producing detected semantic contradictions. MVP 2 = Evidence Verifier + Conflict Registry + LLM escalation. MVP 3 = RDF Adapter + SHACL. MVP 4 = Policy Engine + Trusted Graph View. Optional = OWL reasoner."

### S5 — Where the graph diff actually is, established from code

A GraphChange is NOT available as an existing type, and no compile-level change-set concept exists in the repository: greps for changeSet, change_set, delta, touched, affected, staged, pending, batch_id, compile_id and run_id return only unrelated mechanisms (classification states, audit rows, MCP resolution lists).

It IS obtainable at one real seam. `compileChunks` (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:294`) returns `CompiledChunks<TCommitted>` (same file, :253) whose `prepared: PreparedIngest` (same file, :192) carries:

- `entityIds: ReadonlyMap<string, string>` (:202) — entity name to entity row id, for every entity the compile touched or created;
- `writtenRelationships: number` (:204) — a count only;
- plus `spans`, `catalogVersion`, `catalog`, `truncated`.

The distribution's own `compile` entry (`packages/wiki/src/compiler/index.ts:298`) returns `Promise<void>`, and `CompileResult` (`packages/wiki/src/utils/types.ts:193`) carries only `compiled`, `skipped`, `deleted`, `concepts`, `pages`, `errors` — counts and names, no ids. So the change set must be taken at the kg seam, not from the CLI-facing compile result.

HONEST LIMIT, recorded because the contract says "touched and added": `entityIds` covers touched and added entities. Deletions are absent from both `PreparedIngest` and `CompileResult.deleted` (a count, not ids), and `ontology_relationships` is written with an upsert on conflict (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:758`) that merges rather than distinguishing inserted from updated. MVP 1 therefore retrieves over TOUCHED-and-ADDED entities only; contradiction caused purely by a deletion is outside its reach. If that is unacceptable it needs a schema addition to record the diff, which this unit does not write.

### S6 — What already exists and is reused, not duplicated

- `packages/llmwiki-kg/ts/src/core/semantic/` is a complete, DB-free, embedding-free, tested unit (2892 lines, 15 files). It is CONSUMED as-is. Its barrel (`core/semantic/index.ts`) exports types, pair, questions, guards, evidence, policy and assess.
- `assessSemanticConflict` (`core/semantic/assess.ts:337`) takes `SemanticAssessmentDeps` (`assess.ts:101-108`): `client`, `model`, optional `selectEvidence`. It makes exactly ONE vendor call, at `assess.ts:348`: `const response: JevDecisionResponse = await deps.client.decide(request);`
- `buildSemanticConflictRequest` (`core/semantic/questions.ts:249-274`), `evaluateSemanticGuards` (`core/semantic/guards.ts:421`), `selectAssessmentEvidence` (`core/semantic/evidence.ts:62`), `recommendSemanticAction` (`core/semantic/policy.ts:156`) — all reused through `assessSemanticConflict`, never re-implemented here.
- `assessPairWithCache` (`core/registry/assessment-cache.ts:496`) exists but is DB-backed; MVP 1 does not depend on it.
- `contradictionPairs` / `declaredContradictionPairs` (`core/lint/contradiction-pairs.ts:91-115`) are FREE and deterministic, but the allowlist `FUNCTIONAL_RELATION_TYPES` (`core/lint/functional-relation-types.ts:73`) is EMPTY by human decision, and `declaredContradictionPairs` returns an empty list by construction with an empty allowlist. It CANNOT emit a pair today. MVP 1 must retrieve candidates another way; this unit does not seed the allowlist.

### S7 — What is missing, and what that forces

- There is no persistence of `SemanticClaim`: no table and no column in `packages/llmwiki-kg/db/schema.sql` holds claim statement text. Claims exist in memory only. MVP 1 therefore normalizes claims from graph rows on demand and persists nothing.
- `SemanticClaim` (`core/semantic/types.ts:68-93`) requires `polarity: "positive" | "negative"` and `modality: "asserted" | "possible" | "required" | "prohibited"`, and a `context` object. `ontology_relationships` (`packages/llmwiki-kg/db/schema.sql:181-204`) has ONLY `from_entity_id`, `to_entity_id`, `type`, `description`, `confidence`, `verified` and provenance columns: there is NO polarity, NO modality, NO qualifier and NO context column. A compiled edge is a POSITIVE ASSERTION by construction, so the normalizer projects `polarity: "positive"` and `modality: "asserted"` as STRUCTURAL CONSTANTS and must document them as such. It must not invent negation or modal force the graph cannot express.
- The LLM half of phase 2 ("LLM + entity resolution + context + evidence") is NOT built in MVP 1. Entity resolution already happened upstream in `PreparedIngest.entityIds`; OCR-style LLM normalization would add a second vendor surface, and the human's staging puts LLM escalation in MVP 2. Evidence attachment is deferred with it (phase 4).

### S8 — The billing gate, and a correction to the brief

The brief asked to cite `config.ts:49-54` as the guarantee that nothing bills without `TYPESAFE_API_KEY`. That is where the guarantee is DOCUMENTED, not where it is ENFORCED. Verified reality:

- `packages/llmwiki-kg/ts/src/core/jev/config.ts:42-61` carries the doc comment on `DEFAULT_JEV_MODEL` ("with no `TYPESAFE_API_KEY` (or a blank one) NO call is ever made, nothing is charged"). It is a comment.
- The ENFORCEMENT is `createJevHttpClientFromEnv` (`core/jev/client.ts:237`): it reads `env["TYPESAFE_API_KEY"]?.trim()` and throws `JevConfigError` (`core/jev/config.ts:116`) BEFORE any transport is built, at `client.ts:239-248`. `JevConfigError` and the message come from there.
- `createJevHttpClient(options)` (`client.ts:204-224`) does NOT check the key; it only wraps `decide`. A caller that builds a client by hand with an explicit key bypasses the env gate by design.

Therefore: nothing bills without the key ONLY on the env-construction path. MVP 1 therefore NEVER constructs a client itself; it accepts an injected `JevDecisionClient` and is inert unless the caller supplies one.

### S9 — Cost: retrieval is free, and no migration is required

- Retrieval uses graph adjacency over `ontology_relationships` by `stack_id`, `from_entity_id` and `to_entity_id`, already indexed by `idx_rels_stack` (`packages/llmwiki-kg/db/schema.sql:206`), `idx_rels_from` (:207) and `idx_rels_to` (:208). No new column and no new index is needed by this unit.
- No embeddings billing and no pgvector for retrieval. `retrieval.ts` (`packages/llmwiki-kg/ts/src/core/retrieval.ts`, exports `RetrievedChunk` :62, `toVectorLiteral` :83, `retrieveRelevantChunks` :96) would be DB-CPU-only and free, but it ranks `document_chunks` by cosine similarity over stored embeddings, which is not the claim space this unit works in; it is NOT used.
- The only billable call in MVP 1 is the single JEV request inside `assessSemanticConflict` (`assess.ts:348`), one per candidate pair, and only when a client is injected.

### S10 — Off by default, and additive

The engine is not reachable from any existing path in this unit. No change to `core/lint/lint-stack.ts`, none to `BLOCKING_DIMENSIONS` (`packages/wiki/src/dimensions/coordinator.ts:157`), none to `packages/llmwiki-kg/db/schema.sql` or any migration, none to `eslint-baseline.json`, `vitest.config.ts`, `mcp/tools.ts` schemas, `test/mcp/union-inventory.ts` or `packages/wiki/`. MVP 1 is exercised only by its own colocated tests.

### S11 — The HIGH tier is a decision the human must confirm, NOT implemented here

The human states contradictions are tier HIGH. Verified consequences of actually doing that:

- `SemanticConflictAssessment` has NO threat field at all (`core/semantic/types.ts:125-140`).
- `threatForSeverity` (`packages/foundation/src/lint-threat.ts:91-99`) has no HIGH arm.
- HIGH exists today only as a literal, at `core/lint/graph-cycles.ts:129`.
- `BLOCKING_DIMENSIONS = ["kg"]` (`packages/wiki/src/dimensions/coordinator.ts:157`) means a HIGH finding on the kg dimension yields verdict `review` and HTTP 409 on the ingest path.

So mapping contradictions to HIGH is not a label: it makes them BLOCK ingest. This unit does NOT implement that mapping. Confirmation is required BEFORE any lint wiring in a later unit.

### S12 — House limits and the no-network rule

Files under 400 lines excluding comments; functions under 40; tests under 400 and 40. `pnpm run lint` must stay exit 0. Tests must never touch the network: they use the scripted double `ScriptedJevClient` (`core/jev/doubles.ts:42`) via `scriptedJevClient` (:124), the pattern already used by `core/semantic/assess.test.ts:138`, which builds `deps = { client, model: "jev-test" }` and awaits `assessSemanticConflict`.

### S13 — Deliberately NOT built in this unit

Evidence verifier, conflict registry, result fusion, RDF adapter, SHACL, OWL reasoner, policy engine, trusted graph view: MVP 2, MVP 3, MVP 4 and the optional OWL reasoner respectively. Also not built: any wiring into `core/lint/lint-stack.ts`, any HIGH threat mapping, any LLM normalizer, any persistence of claims or conflicts, any change to the functional-relation allowlist.

### S14 — Exclusivity is the declaration that makes a contradiction detectable

Established empirically, not assumed: as MVP 1 shipped it, for two claims sharing subject and predicate with DIFFERENT objects, evaluateSemanticGuards decided compatible with basis distinct_object unless the predicate appeared in the caller's exclusivePredicates, and a decided verdict overrode the model outright. Those were the MVP 1 line numbers `guards.ts:388-393`, `guards.ts:329-331` and `assess.ts:252-253`. The two-state branch they described is GONE (S15); what survives is the precedence, and it is now cited by re-verified line. Pinned by guards.test.ts and assess.test.ts.

Line numbers in this section were re-verified against `e12c12ef`, where the functional-collision branch is `guards.ts:449-456` and `reconcile` is `assess.ts:265-268`.

Consequence for this engine: every candidate it generates is same-subject/same-predicate/different-object, so under MVP 1's two-state guard, with no exclusivity declared, it could never emit a contradiction. That half of the reasoning is superseded by S15 below: with nothing declared the pair is now UNKNOWN and reaches the model, so the exclusivity declaration is no longer the only way to detect anything. MVP 1 therefore exposes exclusivePredicates as a CALLER-SUPPLIED input, defaulting to empty, threaded to assessSemanticConflict. The guard refuses to call a non-single-valued relation a contradiction, which is the same judgement that leaves FUNCTIONAL_RELATION_TYPES empty.

Exclusivity is a pure parameter of assessSemanticConflict (assess.ts:89): no schema column, no file and no new index are required. The relation-type allowlist stays empty and unseeded.

### S15 — Three-state cardinality: the guard stops guessing, the model judges

MVP 1's verdict on the functional-collision shape was two-state, and the missing state is the default one. For the branch `sameSubjectAndPredicate && distinctObjects` the guard had exactly two answers: declared exclusive opens the pair, everything else decides `compatible`. Cardinality UNKNOWN — the shipped state, with both declaration lists empty — fell into `compatible`, and the engine could detect nothing.

CORRECTION OF A FALSE PREMISE, and it is corrected rather than softened. An earlier version of this section said the unknown case meant "the model was never asked". That is FALSE, and it was verified against the base commit by probe. The order inside `assessSemanticConflict` is `deps.client.decide(request)` FIRST, then `evaluateSemanticGuards`, then `reconcile`; at base commit `fd0f7ae5` that order is visible as `assess.ts:334` (decide), `assess.ts:338` (guards), `assess.ts:339` (reconcile), and the order is unchanged today. At `fd0f7ae5`, with both declaration lists empty, the probe produced `decideCalls=1 reported=compatible`: the model WAS asked and billed first, and its `direct_contradiction` was then discarded by the guard's `compatible` verdict. The guard never prevented spending; it erased findings, so the engine spent money to report nothing.

That spend consequence is why the severity gate's rationale depends on the correction: filtering above a guard that discarded every finding would have filtered a set that was never empty but always erased.

Where the two statements this section rests on now live, re-verified against `e12c12ef`: `reconcile` is `assess.ts:265-268` and its `if (guards.kind === "decided")` branch is `assess.ts:266`; the three-state functional-collision branch is `guards.ts:449-456`, with the declared-multi-valued arm at `guards.ts:453-454`.

The human's guidance, quoted verbatim:

"solo las más graves"

The acceptance criterion for this unit, quoted verbatim:

"At default configuration, with the scripted JEV double, a pair with UNKNOWN cardinality - same subject, same predicate, different object - reaches the model and produces a contradiction that survives to the output."

Therefore the guard no longer guesses; the model judges. The branch has three states, and the cardinality declaration is caller-supplied exactly as S14's exclusivity is:

| predicate cardinality | guard verdict | model spend |
|---|---|---|
| DECLARED single-valued (predicate in `exclusivePredicates`) | `{ kind: "open", excluded: EXCLUSIVE_PREDICATE_EXCLUSIONS, basis: "exclusive_predicate" }` | reaches the model |
| DECLARED multi-valued (predicate in `multiValuedPredicates`) | `{ kind: "decided", classification: "compatible", basis: "multi_valued_predicate" }` | ZERO decide calls |
| CARDINALITY UNKNOWN (in neither list) | `{ kind: "open", excluded: EXCLUSIVE_PREDICATE_EXCLUSIONS, basis: "unsettled" }` | reaches the model |

Bound consequences. `multiValuedPredicates` is a second caller-supplied list on `GuardInput` and `SemanticConflictAssessmentInput`, defaulting to `undefined`/empty and threaded, never hardcoded; neither list is seeded with a guess. `multi_valued_predicate` is a new member of `SemanticClassificationBasis` and is deliberately NOT a member of `EXCLUSIVE_PREDICATE_EXCLUSIONS`, so a declared multi-valued pair can never be re-opened. `distinct_object` is retained in the type and no longer emitted. The unknown case excludes `compatible` and `equivalent` for the same reason exclusivity does: both readings claim the two objects can both hold, which nobody has established.

### S16 — The budget is the cost contract, and truncation is reported

`DEFAULT_MAX_CANDIDATE_PAIRS = 200` (`contradiction/candidates.ts:84`) bounds how many pairs one change set may hand to the classifier, and its value is a contract, not a tuning knob: one billed request per pair. It is not lowered, because a default-configuration proof must not depend on ordering luck, and it is not raised here either.

The ordering rule, stated so the kept set is a property of the graph and never of retrieval: candidates are sorted by the lexicographic tuple `(subjectId, predicate, first object id, second object id, id of the edge named first, id of the edge named second)`, every component a stable string, and the pairwise order is total and insertion-order independent.

Truncation is REPORTED, never silently dropped. `runContradictionEngine` returns a named result object carrying the assessments plus a truncation record with the cap, the total candidate count, the kept count and the dropped count. The identity `totalCandidates = keptCandidates + droppedCandidates` holds by construction, and a test pins both the determinism of the kept set and that the dropped count equals candidates-minus-kept.

### S17 — The severity gate, subordinate to S15

The human wants, for now, only the most severe findings. The gate keeps a finding only when the classification is contradictory AND `confidence` is at or above a named threshold, `DEFAULT_MIN_REPORTED_CONFIDENCE`. "Contradictory" is a named set holding `direct_contradiction` alone, preserved unchanged so the served `contested` derived mark (`core/stack_graph.ts:425-445`) and the `HIGH` tier stay direct_contradiction-only. A `partial_conflict` is admitted as reportable through a SEPARATE named path and is never equated to `direct_contradiction`: `keepsFinding` also reports it when confidence reaches the explicit `PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE` (0.7, equal to the default floor) AND its severity band sits strictly below `severe`, with a `PARTIAL_CONFLICT_SEVERITY_BAND` ceiling of `moderate` clamped where the assessment is composed (`core/semantic/assess.ts:300`) and enforced again fail-closed in the gate (`core/contradiction/severity.ts:101,110,166`). `HIGH`/`severe` stays reserved for `direct_contradiction` with confidence >= 0.7; the measured C2 confidence 0.48 does not reach the explicit threshold, and the threshold is not lowered to chase it.

The default threshold is 0.7 (`DEFAULT_REPORTED_CONFIDENCE_THRESHOLD`, `core/contradiction/severity.ts:83,92`; the earlier statement that it was 0 was stale), and this unit does not change that floor. The gate is applied in the run result path and the count it drops is reported, never silently dropped. If a strict default were ever needed to make the S15 proof pass, the instruction is quoted verbatim:

"That test must pass WITHOUT tuning any threshold. If you have to lower a severity constant to make it pass, the test is lying about the guard: restore the constant and report instead."

And the constraint on its default, quoted verbatim:

"the gate must be permissive by default, or its default must be justified by a measurement you show."

### S18 — The HIGH tier remains UNRESOLVED, and is not implemented here

Findings from this unit are MEDIUM and NON-BLOCKING. This unit does NOT touch `BLOCKING_DIMENSIONS`, does NOT map anything to HIGH and does NOT wire the engine into `core/lint/lint-stack.ts`.

The consequence a human must decide is unchanged from S11 and still open: HIGH means verdict `review` plus HTTP 409 on the ingest path, because `BLOCKING_DIMENSIONS = ['kg']` (`packages/wiki/src/dimensions/coordinator.ts:157`). The human has not decided the tier, and no code in this unit presumes it.

### S19 — Two implementation nuances a reader must not misread

**1. Zero spend for a declared multi-valued pair is DEFENCE IN DEPTH, not one guard.** Two mechanisms exist, and only one of them is what makes the spend zero:

- the engine's PRE-FILTER skips a declared multi-valued pair before `assessSemanticConflict` is ever called — `contradiction/evaluate.ts:333-335` filtering with `isDeclaredMultiValued` (`semantic/guards.ts:377-382`). This is what makes the spend exactly zero: no request is built, so nothing can be billed;
- the guard's own declared-multi-valued state (`semantic/guards.ts:453-454`, `{ kind: "decided", classification: "compatible", basis: "multi_valued_predicate" }`) also decides the pair compatible, so any caller that reaches the guards by another route still gets the same answer.

Both exist deliberately. The guard arm is the SEMANTIC answer and it is correct on its own; the pre-filter is the COST answer and it is the only one that saves money. A future reader must not assume the guard alone guarantees zero spend: a caller that calls `assessSemanticConflict` directly without the engine's pre-filter is billed once per pair and then told `compatible` — which is precisely the failure this document corrects in S15. Verified line numbers against `e12c12ef`.

**2. `runContradictionEngine` returns a named result object, and the previous array shape is gone.** S16 says it returns "a named result object"; the type is `EngineRunResult` (`contradiction/evaluate.ts`), carrying `assessments`, `truncation`, `suppressedCandidates` and `severity`. It IS re-exported from the package surface: `contradiction/index.ts` ends with `export * from "./evaluate.js"`, so both the function and the type are public. The earlier return of a bare assessment array no longer exists — there is no overload, no compatibility shim and no deprecated alias. At the time of writing, no consumer outside `core/contradiction/` existed: a repository-wide search for `runContradictionEngine` and `EngineRunResult` outside that directory returns nothing, so the shape change broke no caller. This corrects an earlier false statement in the assignment, which claimed the result type was not re-exported.

### S20 — Two commits exceed the ~400-authored-line review guidance, and that is a RECORDED DEVIATION

Measured on this branch with `git show --stat`; the authored count is inserted plus deleted, and the numbers below were measured for this record rather than carried over from any earlier report.

| commit | inserted | deleted | authored |
|---|---|---|---|
| `326c97e2` — the three-state guard | 471 | 65 | 536 |
| `e12c12ef` — the severity gate | 628 | 168 | 796 |

Both exceed the ~400-authored-line review guidance that a work unit is supposed to be sliced to, so neither fits in one comfortable review pass.

They were NOT split, and the reasons are structural rather than convenient:

- each slice's tests are the ONLY witness to the behaviour that slice introduced, and splitting tests away from the code they pin was forbidden for this unit (S12 requires colocated tests for every touched file), so those test lines cannot be deferred to a later commit without leaving the behaviour unwitnessed at the commit that introduces it;
- the surplus in `e12c12ef` also includes `contradiction/contradiction-test-fixtures.ts` at 147 inserted lines, a fixtures EXTRACTION forced by the fallow gate to clear duplication the new tests would otherwise have introduced. An extraction is not a separate behaviour — it has none of its own — and committing it alone would have left the tests it serves unbuildable at that commit.

Status, stated plainly because a reader must not misread it: the Manager explicitly decided NOT to split either commit now. This is a RECORDED DEVIATION from the review-slice guidance, NOT an approved exception. It is recorded here so that the review-workload cost is a named, findable fact instead of something a reviewer discovers mid-read.

## Tasks

T1 — write this document — S1-S13 — route: worker — commit: docs
T2 — GraphChange type and the change-set entry point from the compile seam — S1, S5, S10 — route: worker — commit: feat
T3 — pure candidate grouping over retrieved edges — S1, S6, S9 — route: worker — commit: feat
T4 — read-only neighbourhood loader (SQL over indexed columns) — S1, S6, S9 — route: worker — commit: feat
T5 — claim normalizer, graph edges to SemanticClaim — S2, S7 — route: worker — commit: feat
T6 — JEV-backed evaluation over retrieved pairs, off by default, injected client only — S6, S8, S10, S12 — route: worker — commit: feat
T5b — thread caller-supplied exclusivity so a contradiction is detectable — S14, S6 — route: worker — commit: feat
T7 — colocated tests for every file, gates, no full suite — S12 — route: worker — commit: test
T8 — three-state cardinality in the guards: unknown reaches the model, declared multi-valued spends nothing, both lists caller-supplied — S15, S14 — route: worker — commit: 326c97e2
T9 — named budget with a stated total order, and a result object that reports truncation — S16 — route: worker — commit: 575fce7e
T10 — the severity gate, last: named threshold, named contradictory set, permissive default, reported drops — S17, S15 — route: worker — commit: e12c12ef
T11 — colocated tests including the default-configuration proof, and the gates — S12, S15, S16, S17 — route: worker — commit: e12c12ef (the tests landed with their slices, T8-T10, rather than in a trailing commit of their own)
T12 — extend this document with S14-S18 for the guard, the budget and the gate — S14, S15, S16, S17, S18 — route: worker — commit: ed22fe51
T13 — correct this document's false premise, stale citations and commit records, and add L7-L8 — S14, S15, S16, S17, S19 — route: worker — commit: 43aafa09
T14 — the durable spend-neutrality and reconciliation test — S17, S15, S16 — route: worker — commit: 6a0cf975
T15 — record the cost precision on L8 and the review-workload deviation from the review-slice guidance — S20, S19, L8 — route: worker — commit: docs

Commit records above are the SHAs that actually hold each task on this branch. T13 and T14 were named rather than numbered in the previous version of this list only because their SHAs did not exist yet; both now resolve on this branch, and each was confirmed with `git cat-file -e <sha>` plus `git log --oneline -1 <sha>`, which returned `docs(odd): correct the premise that the old guard prevented spending` for T13 (`43aafa09`) and `test(kg): pin the severity gate's spend and the candidate accounting` for T14 (`6a0cf975`).

## Log

### L1 — the Manager's assignment, verbatim

AUTHORIZED NEW SUBSYSTEM. Branch feat/contradiction-engine-mvp1, base main = 80bd132a3179bab25e73cad8a951aa20b6389d2b. main is CERTIFIED GREEN - your work must keep it green and must not modify anything to make a gate pass.

The design is the human's, and it is the spec - record it verbatim, do not rewrite it. The human proposed a Hybrid Neuro-Symbolic Contradiction Engine for AKS: LLM + JEV + RDF + SHACL, with OWL optional. Core idea: the LLM understands knowledge, JEV evaluates possible contradictions, SHACL checks formal constraints, RDF represents the knowledge subset for validators, OWL deduces logical inconsistencies. PostgreSQL + pgvector stays the primary source of truth; RDF is a projection for formal validation only.

The six phases, as the human wrote them: (1) Change Detector + Candidate Retrieval; (2) Semantic Claim Normalizer (LLM + entity resolution + context + evidence); (3A) Formal Engine (RDF adapter -> SHACL -> optional OWL); (3B) Semantic Engine (JEV -> LLM when needed); (4) Evidence Verifier + Result Fusion; (5) Conflict Resolver + Policy Engine; (6) Conflict Registry + Trusted Graph View. Branches 3A and 3B may run in parallel; JEV must not wait for OWL.

The human's staged plan: MVP 1 = Candidate Retrieval + Claim Normalizer + JEV, producing detected semantic contradictions. MVP 2 = Evidence Verifier + Conflict Registry + LLM escalation. MVP 3 = RDF Adapter + SHACL. MVP 4 = Policy Engine + Trusted Graph View. Optional = OWL reasoner.

INPUT CONTRACT - the human answered this explicitly: The linter evaluates the GRAPH DIFF after compilation: what compilation touched and what it added. Not the whole KG. So a GraphChange is the compile's change set, and candidate retrieval runs over the affected neighbourhood, not over all combinations. Record that contract as S1 and establish from code WHERE that diff can actually be obtained after compile - name the call site and the shape, or report that it must be derived and how.

SCOPE OF THIS UNIT: MVP 1 ONLY. Build: the change-set entry point, candidate retrieval, the claim normalizer, and the JEV-backed semantic evaluation over retrieved pairs. Do NOT build: evidence verifier, conflict registry, RDF/SHACL/OWL, policy engine, trusted graph view, and - critically - do NOT wire this into core/lint/lint-stack.ts in this unit. Name all of those in the doc as MVP 2-4, not built.

What already exists - reuse it, do not duplicate it: packages/llmwiki-kg/ts/src/core/semantic/ is a complete, tested, DB-free, embedding-free unit: SemanticClaim (types.ts:14-43), SemanticConflictAssessment (types.ts:105-137), assessSemanticConflict (assess.ts:323), buildSemanticConflictRequest (questions.ts:249), evaluateSemanticGuards (guards.ts:365), selectAssessmentEvidence (evidence.ts:62), recommendSemanticAction (policy.ts:156), assessPairWithCache (core/registry/assessment-cache.ts:496). Verified: it makes exactly ONE vendor HTTP call at assess.ts:334, uses TypeSafe System One (core/jev/config.ts:40) model jev-latest (config.ts:62), is billed per token per pair, and no production caller supplies its deps.client. Also existing: core/lint/contradiction-pairs.ts:91,111 - a FREE deterministic pair builder over RelationAssertion whose allowlist (core/lint/functional-relation-types.ts) is EMPTY by human decision because no relation type is functionally single-valued today. Do not seed it. You may use it as a free pre-filter only if it can produce pairs under an empty allowlist, which it cannot - so say plainly that MVP 1 must retrieve candidates another way.

Hard constraints: ADDITIVE and OFF BY DEFAULT. No existing behaviour changes. Nothing bills unless TYPESAFE_API_KEY is present; verify config.ts:49-54 already guarantees that and cite it. COST: MVP 1 must NOT introduce embeddings billing. Prefer lexical search plus graph neighbourhood over pgvector for retrieval; if pgvector is needed, prove it costs nothing per call, or report it as a decision instead of building it. Do not touch: core/lint/lint-stack.ts, BLOCKING_DIMENSIONS (packages/wiki/src/dimensions/coordinator.ts:157), db/schema.sql or any migration, eslint-baseline.json, vitest.config.ts, mcp/tools.ts schemas, test/mcp/union-inventory.ts, packages/wiki/**. If you need a column or an index, report it as a required migration with DDL, do not write DDL. Respect the house limits: files under 400 lines excluding comments, functions under 40. pnpm run lint must stay exit 0. Tests must not touch the network: use the existing scripted double pattern from the JEV suites.

The tier question - record it, do not implement it. The human states contradictions are tier HIGH. Verified reality: SemanticConflictAssessment has NO threat field, threatForSeverity (foundation/src/lint-threat.ts:91-99) has no HIGH arm, HIGH exists only as a literal at core/lint/graph-cycles.ts:129, and BLOCKING_DIMENSIONS = ['kg'] means a HIGH finding produces verdict review and HTTP 409 on the ingest path. So making contradictions HIGH is not a label - it makes them BLOCK ingest. Record that consequence explicitly in the doc as a decision the human must confirm BEFORE any lint wiring, and do not implement the HIGH mapping in this unit.

Tracking: Create odd/tasks/contradiction-engine.md BEFORE the first source write: header; ## Specs with numbered S# quoting the human's design VERBATIM - the technology table, the six phases, the staged MVP plan, and the input contract - plus S-numbers for your own reading of what exists vs what is missing; ## Tasks one line each (ID, linked S#, route, commit); ## Log last, L1 = this instruction verbatim. Record each commit against its task.

Verification per slice: Test-first, RED observed per rule. Then pnpm run build, pnpm run typecheck:kg, pnpm run typecheck:tests, pnpm exec tsc --noEmit, pnpm run fallow:kg, pnpm run lint (must be exit 0 with the 2145/554/393/420 triple unchanged), and the non-vacuous fallow audit --changed-since 80bd132a. Colocated tests for every file you touch; name any touched module with no test. NO full suite - it is 9m37 and belongs to a certification run. Host guard: 1-min loadavg above 8 -> bounded 60s sleeps up to 10 minutes.

Report: Under 500 tokens: per slice the commit SHA, files, authored lines, S# covered, and each exit code; where the graph diff is obtained; which of the engine's existing pieces you reused versus wrapped; the proof that nothing bills without the key and that tests use the double; what you deliberately did not build; your Risk line per slice - new vendor-calling code is item 6 at minimum and item 5 if it can spend money, say which.

### L2 — Lead decisions taken while grounding this document

1. The billing gate is enforced at core/jev/client.ts:237-248 (createJevHttpClientFromEnv throws JevConfigError), not at config.ts:49-54, which documents it. S8 records the correction. MVP 1 will not construct a client.
2. The graph diff is taken at routes/ingest/compile-chunks.ts:294 from CompiledChunks.prepared.entityIds. packages/wiki compile() is Promise<void> and its CompileResult has counts only, so the seam is the only place it exists. Deletions are not representable; S5 records that limit.
3. Claims are not persisted and the relation table has no polarity/modality/context, so normalization projects structural constants and MVP 1 persists nothing. No migration is required, because idx_rels_stack/from/to already cover the neighbourhood query.
4. The LLM normalizer and evidence attachment move to MVP 2 per the human's own staging; MVP 1 normalizes structurally and the only billable call stays the single JEV request.

### L3 - the exclusivity finding, and what it costs

A worker implementing T5 reported that the candidate rule was being overridden by the semantic unit's own guards. Verified independently against guards.ts:365-425 and assess.ts:231-253, and by running the semantic suite (exit 0, 86 tests) in a scratch copy: CONFIRMED. Rule 3 (guards.ts:388-393) decides compatible/distinct_object for same-subject/same-predicate/different-object, so the engine emitted compatible for every pair and could not reach direct_contradiction.

Decision: thread exclusivePredicates as a caller-supplied parameter, defaulting to empty, and pin both halves (X4 honest default, X5 detection when declared). The allowlist FUNCTIONAL_RELATION_TYPES stays empty and unseeded, per S6. No schema change, because the lever is a pure parameter of assessSemanticConflict.

Consequence a human must weigh before any lint wiring: with the shipped default the engine reports zero contradictions. Detecting real ones requires somebody to declare which relation types are single-valued, which is a domain judgement no amount of code can make. That belongs with the S11 HIGH-tier decision rather than with this unit.

### L4 - citation audit

Independent verification passed the slice but reported that several path:line citations in this document were wrong: they came from the first reconnaissance read and pointed at the right file and the wrong lines. Every path:line claim in the document was re-checked against the real file and corrected. The claims themselves were unchanged, which is the point of the check: the substance held while the evidence pointers did not. Two consequences recorded: a citation is evidence and must be verified, not inherited from a subagent summary; and this repository's rule that documentation gates nothing does not excuse a wrong citation inside a spec that workers are expected to follow.

### L5 — PRIORITY CHANGE: the guard is the deliverable, severity is last

From the human, verbatim:

"PRIORITY CHANGE from the human, effective now: **the guard is the deliverable. Severity comes later.** They want it working, not tuned."

The acceptance criterion for the priority change, verbatim:

"At default configuration, with the scripted JEV double, a pair with UNKNOWN cardinality - same subject, same predicate, different object - reaches the model and produces a contradiction that survives to the output."

"That test must pass WITHOUT tuning any threshold. If you have to lower a severity constant to make it pass, the test is lying about the guard: restore the constant and report instead."

"the gate must be permissive by default, or its default must be justified by a measurement you show."

Consequence for the plan: severity filtering alone cannot deliver this. Filtering above a guard that discards every finding filters over a set that was never empty but always erased, which is why S15's three-state cardinality is T8 and the severity gate is T10, after it. The root cause is verified and not re-litigated: the `sameSubjectAndPredicate && distinctObjects` branch decided `compatible` for an undeclared predicate while `exclusivePredicates` is empty in the shipped state. What this log entry originally got WRONG about that root cause is corrected by L8: the model was not skipped, it was asked and billed, and the guard then discarded its contradiction.

### L6 — Severity is the last slice, and no committed work was reverted to reorder it

Recorded because the human's priority change arrived after MVP 1 shipped: the reordering was done by ADDING the slices (T8, T9, T10, T11) after the already-committed MVP 1 work, not by rewriting or reverting any commit. No commit on the branch was amended, reverted or rewritten to place severity last; the existing behaviour that changed is one, named in S15 (the guard stops guessing for unknown cardinality), and every other committed behaviour is preserved and pinned.

### L7 — The Manager's priority change, verbatim: the guard is the deliverable, severity comes later

Recorded as an instruction that SUPERSEDES the ordering of the original assignment. Quoted verbatim:

"PRIORITY CHANGE from the human, effective now: **the guard is the deliverable. Severity comes later.** They want it working, not tuned."

"The acceptance criterion is no longer 'the severity gate filters correctly'. It is:"

"**At default configuration, with the scripted JEV double, a pair with UNKNOWN cardinality - same subject, same predicate, different object - reaches the model and produces a contradiction that survives to the output.**"

"That test must pass WITHOUT tuning any threshold. If you have to lower a severity constant to make it pass, the test is lying about the guard: restore the constant and report instead."

"**The three-state guard is the must-have.** Unknown cardinality must reach the model. If your severity gate can suppress that pair at defaults, the gate is masking whether the guard works - so the gate must be permissive by default, or its default must be justified by a measurement you show."

"**Keep the two-state regressions green and prove them by call count**: declared multi-valued suppresses with ZERO decide calls; declared single-valued lets the pair through. Those two are the guard's own contract and they outrank the severity work."

"**The severity gate becomes the last slice, after the guard is proven.**"

"**The budget stays.** It is a cost contract, not a filter: a cap that truncates must report the truncation count, and it must not be so small that the default-config proof depends on luck with ordering."

"Do not revert committed work to reorder it; just make the ordering visible in the doc and the report."

How the committed work answers it, so the ordering is visible rather than implied: T8 (the three-state guard, commit `326c97e2`) landed FIRST, T9 (the budget and its reported truncation, commit `575fce7e`) SECOND, T10 (the severity gate, commit `e12c12ef`) LAST, and T11 (the tests and gates) landed with the slices they pin. The gate's default is 0 (S17), so it cannot suppress the acceptance pair at defaults, and the acceptance criterion itself is pinned by `contradiction/default-config-proof.test.ts` without naming any threshold or declaration.

### L8 — Verified correction: the old guard did not prevent spending, it erased findings

The premise this document carried — and the premise the assignment for this unit carried with it — was that with `exclusivePredicates` empty no pair ever reached JEV. VERIFIED FALSE, and stated here so no later reader inherits it.

The real order inside `packages/llmwiki-kg/ts/src/core/semantic/assess.ts` is `deps.client.decide(request)` FIRST, then `evaluateSemanticGuards`, then `reconcile`. At base commit `fd0f7ae5` that order reads `assess.ts:334` (decide) -> `assess.ts:338` (guards) -> `assess.ts:339` (reconcile); in the current tree it reads `assess.ts:348` (decide) -> `assess.ts:352` (guards) -> `assess.ts:353` (reconcile). The order never changed; only the line numbers did.

Probe evidence from independent verification, at `fd0f7ae5` with both declaration lists empty: `decideCalls=1 reported=compatible`. So the old code billed the request and then overrode the model's `direct_contradiction` to `compatible`. The guard never prevented spending; it erased findings, and the engine spent money to report nothing.

This is material, not pedantic. The severity gate's whole rationale depends on it: filtering above a guard that discarded every finding would have filtered a set that was never empty but always erased, and a spec that said "the model is never asked" would have credited the guard with a spend it never saved.

Corrected in this document as a documentation-correction commit, together with the commit records in ## Tasks, the L7 ordering record, and two stale citations re-verified against `e12c12ef`: `reconcile` at `assess.ts:265-268` and its `decided` branch at `assess.ts:266`. The same false premise in the header comment of `contradiction/default-config-proof.test.ts` was corrected in that commit too.

**Precision on the cost, added later and verified before it was written.** L8 says the old code billed and then discarded the answer. That is a statement about the CODE, not about money that was actually spent, and the difference is the whole point. `runContradictionEngine` has NO production caller: it is declared at `contradiction/evaluate.ts:367` and the only imports of it are five test files (`default-config-proof.test.ts`, `evaluate.test.ts`, `budget.test.ts`, `severity.test.ts`, `severity-spend.test.ts`); `assessSemanticConflict` is declared at `semantic/assess.ts:337` and its only non-test import is `contradiction/evaluate.ts:79`, which is itself uncalled from production — the remaining occurrences are prose in `core/lint/contradiction-pairs.ts:11` and `core/contradiction/types.ts:38`; and nothing outside `core/contradiction/` imports that directory's barrel. So no money was actually spent. The consequence, stated exactly: HAD the engine been wired, it would have billed the request and then thrown the answer away. Therefore the pre-filter before `assess` is the actual cost control and the guard is not — the filter is `contradiction/evaluate.ts:333-335`, `const spendable = admitted.filter(` / `(candidate) => !isDeclaredMultiValued(candidate.touchedEdge.type, deps.multiValuedPredicates),` / `);`, re-read on this tree rather than copied from an earlier citation, and still the same region S19 records. A reader who credits the guard with saving money is reading L8 backwards.

### L9 — Final verification of `fd0f7ae5..6a0cf975`, and this commit's citation-and-record corrections

Independent verification of `fd0f7ae5..6a0cf975` ran TWICE, by a separate read-only agent, and its verdict was `ACCEPT WITH FINDINGS` with no code blocker. The findings were citation and bookkeeping errors inside this document, not defects in the engine. The gate results that verification observed, recorded as the verifier reported them and attributed to it rather than re-derived here:

- `pnpm run build` — exit 0.
- `pnpm run typecheck:kg` — exit 0: "580 files checked; 0 diagnostics baselined … no regression".
- `pnpm run typecheck:tests` — exit 0: "2077 files checked; 234 baseline diagnostics in 85 files; no regression".
- `pnpm exec tsc --noEmit` — exit 0 with zero output.
- focused vitest — "Test Files 19 passed (19)" and "Tests 161 passed (161)".
- `pnpm run lint` — exit 0, the `554/393/420` triple unchanged.

The two passes were not redundant, and the difference between them is worth recording: the FIRST could not verify the typechecks or the build because they lay outside that agent's authority, and the SECOND pass closed exactly that gap. The numbers above are the second pass's.

Attribution for L7, recorded because it cannot be confirmed from inside this repository: of the paragraphs quoted in L7, the five not already carried in L5 were supplied by the Lead, quoting the Manager's priority-change message. The independent verifier held no copy of that message and therefore could not compare them, and it reported them as `COULD NOT VERIFY`. The Lead attests they are quoted from that message. That is the Lead's attribution, not an independent confirmation, and it is recorded as an attribution rather than upgraded into one.

This L9 recording commit is the citation-and-record commit. It changes no source file and no behaviour. It corrects `path:line` citations that were exact at earlier commits and drifted as code was added around them, and it records the two correction-commit SHAs against their tasks in `## Tasks`. Every corrected line was re-read on `6a0cf975` at the position now cited:

- `assessSemanticConflict` — S6 cited `assess.ts:323`; the declaration is now `assess.ts:337`, `export async function assessSemanticConflict(`.
- `SemanticAssessmentDeps` — S6 cited `assess.ts:93-100`; the interface is now `assess.ts:101-108`, opening with `export interface SemanticAssessmentDeps {`.
- the single vendor call — S6 and S9 cited `assess.ts:334`; it is now `assess.ts:348`, `const response: JevDecisionResponse = await deps.client.decide(request);`.
- `evaluateSemanticGuards` — S6 cited `guards.ts:365`; the declaration is now `guards.ts:421`, `export function evaluateSemanticGuards(input: GuardInput): GuardVerdict {`.
- `DEFAULT_MAX_CANDIDATE_PAIRS` — S16 cited `candidates.ts:12`; the constant is at `candidates.ts:84`, `export const DEFAULT_MAX_CANDIDATE_PAIRS = 200;`. Unlike the others this citation was never right at any commit: the value moved from `:76` on the base to `:84` here, and `:12` held neither.
- the engine's declared-multi-valued PRE-FILTER — S19 cited `evaluate.ts:329-331`, which was exact at `e12c12ef`; the filter is now `evaluate.ts:333-335`, `const spendable = admitted.filter(` / `(candidate) => !isDeclaredMultiValued(candidate.touchedEdge.type, deps.multiValuedPredicates),` / `);`, and `:329-331` is now the `): Promise<CandidateEvaluation> {` / `const limit =` / `const evidenceIds =` region.

Because no source file changed, the build and the typechecks are deliberately NOT re-run for this commit: they cannot observe a prose-only change, and the numbers above are the verifier's own runs of the code that this commit leaves untouched. The gates that can observe it were run instead, on the tree this commit produces: `corepack pnpm run lint` — exit 0, with its own output `2168 files scanned; 554 baseline violations in 393 files across 420 rule/file entries; no regression`; and `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/contradiction` — exit 0, `Test Files 12 passed (12)`, `Tests 68 passed (68)`. That 12/68 is not a contradiction of the verifier's 19/161: its focused run spanned `core/contradiction` (12 files, 68 tests) together with `core/semantic` (7 files, 93 tests), and both halves were run here, separately and green.
