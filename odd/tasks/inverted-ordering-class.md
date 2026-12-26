# inverted-ordering-class

**Branch:** `feat/inverted-ordering-class` · **Base:** `main` @ `75aa2968d12c1781f91ebaf85ed5ab72d6383b5c` · **Unit:** U3 — ordering-inversion contradiction class + directional description for antisymmetric types.

Close the loop opened by U2: an unordered endpoint-set candidate pair of a type declared antisymmetric whose edges point in opposite directions must become a classified ordering contradiction, named in every exhaustive classification site and carried through the verdict/finding contract; and every declared antisymmetric type's description must state the direction convention `subject happens BEFORE / precedes object` with an example in that order.

## Specs

S1. Verbatim from the assignment request:

Implement UNIT U3 — ordering-inversion contradiction class (CONTRACT CHANGE). Base: new `main` @ `75aa2968d12c1781f91ebaf85ed5ab72d6383b5c` (contains U2: unordered candidate key + declared antisymmetric relationship types + PRECEDES antisymmetric in default + firmas->firma). Own branch/worktree, **no push**.

S2. Required outcome 1, verbatim:

**Guard arm for inverted ordering**: a candidate pair of the SAME type `T` declared antisymmetric with **opposite directions** (`A->B T` and `B->A T`, same unordered endpoint set) must be classified as an ordering contradiction. Decide: which module/arm (`semantic/guards.ts` `evaluateSemanticGuards` `:445-514` currently arms context_divergence, temporal_divergence, cardinality, opposed_polarity, compatible_modality, unsettled), the detection basis (e.g. `basis: "inverted_ordering"`), and what the guard needs from the candidate/claims (does the unordered-key candidate carry both edge directions? does `SemanticClaim` need a direction marker or the ordered pair? `normalizeEdge` `contradiction/normalize.ts:82-95` sets predicate = edge.type — design the minimal carrier).

S3. Required outcome 2, verbatim:

**New `SemanticClassification`** (e.g. `inverted_ordering`) — update ALL FOUR exhaustive places (`semantic/types.ts:53-60` union · `semantic/questions.ts:114-129` `CLASSIFICATION_CRITERIA` + the question for it · `semantic/policy.ts:119-136` switch · `contradiction/severity.ts:70-72` `CONTRADICTORY_CLASSIFICATIONS` / `keepsFinding :157-164`). **Propose** severity/band (e.g. equivalent to direct_contradiction for exclusives) and whether it enters `CONTRADICTORY_CLASSIFICATIONS`; justify from the existing severity model (`severity.ts`, band clamp `assess.ts`).

S4. Required outcome 3, verbatim:

**Contract surface**: verdict/finding DTO, API, MCP (`mcp/contradiction-verdicts.ts` etc.), persisted rows (`db/migration_contradiction_verdicts.sql` / contradiction-store) and docs (`docs/kg-mcp.md`, `docs/ingest-api-contract.md`, any contradiction-engine doc).

S5. Required outcome 4, verbatim:

**Tests (RED→GREEN, deterministic):** inverted pair of a declared antisymmetric type -> finding with the new classification (through the public evaluation path, not internal storage); pair of a NOT-declared type (e.g. `PART_OF`) -> no ordered finding; same direction (agreement) -> no finding; duplicates/dedupe still produce one candidate; the existing 2 functional pairs of the current key still work; whatever severity/policy you propose is asserted.

S6. Manager scope extension, verbatim:

AMPLIACION DE ALCANCE (Chief; commit aparte si preferis): la DESCRIPCION/guia de direccion.
Que la descripcion de `PRECEDES` — y de TODO tipo declarado antisimetrico (en el default y en la declaracion del stack, si el stack aporta descripcion) — diga explicitamente la convencion de direccion: **'subject happens BEFORE / precedes object'**, con un ejemplo EN ESE ORDEN.
Motivo: T4 de U2 midio que hoy el texto de PRECEDES NO dice subject=earlier/object=later (el open prompt ya renderiza la descripcion y 1 ejemplo `EVENT Backup PRECEDES EVENT Deployment`, pero la direccion es la unica senal y es ambigua) — causa probable de la inversion de CU-01 en open.
Implementacion: donde viven las descripciones (default-ontology-descriptions.ts para PRECEDES y los tipos antisimetricos del default; para declaraciones de stack, considerar un campo opcional de descripcion o una frase de direccion generada para todo tipo en antisymmetricRelationshipTypes). Agrega tests del prompt: texto direccional presente en default (PRECEDES) y cuando el stack declara un tipo antisimetrico; docs actualizadas (stack-ontology.mdx etc.).

S7. ODD duties, verbatim:

Feature doc `odd/tasks/inverted-ordering-class.md` (header; `## Specs` `S#`; `## Tasks`; `## Log` L1 = this request verbatim). Commit slices; the contract-change commit must be its own reviewable commit (Risk item 3) **plus independent `gentle-ai-verify` verification**. Docs with behavior. Never touch ratchet baselines; never `--no-verify`/`HUSKY=0`; no generic graph mutation; `graph_events` append-only.

S8. Scope extension notice, verbatim:

El resto del alcance de U3 sigue igual (guard arm, nueva SemanticClassification en los 4 exhaustivos, severidad/banda propuesta, contrato verdict/API/DTO/MCP, commit de contrato propio + verificacion independiente, gates + full suite vs 75aa2968 capturando el exit code de turbo). Sin push.

## Tasks

- T1 (S6) Route: gentle-ai-worker (then gentle-ai-verify). Directional description/guide for antisymmetric relation types (default `PRECEDES` + default antisymmetric types + stack-declared antisymmetric types), prompt tests, docs (`stack-ontology.mdx` etc.). Status: done. Risk: item 3 (mirrored prompt text). Commit: 2a6e189cbade3555ceac1cd7541da649169b558c.
- T2 (S1, S2, S3, S4, S5) Route: gentle-ai-worker. Guard arm `inverted_ordering` + new `SemanticClassification` across the four exhaustive places + severity/band decision + contract surface (DTO/API/MCP/persisted rows/docs) + tests. Status: done. Risk: item 3 (contract change, own commit, independent `gentle-ai-verify`). Commit: 36b369cc5c25e8c0ad261825996606f202d0cfa2.
- T3 (S7) Route: gentle-ai-verify. Whole-feature independent verification over the feature document and all `S#`; full gates (`tsc`, `typecheck:tests`, `typecheck:kg`, `typecheck:foundation`, `lint`, `FALLOW_BASE=75aa2968 fallow:ci`, `fallow:kg`, `build`) + FULL SUITE detached vs base `75aa2968` (expected base counts: Test Files 1454 passed | 4 skipped (1458); Tests 10530 passed | 5 skipped (10535); 0 failed) capturing the turbo exit code explicitly and retaining the run dir. Status: done. Risk: none. Verdict: PASS at verified head 2a6e189cbade3555ceac1cd7541da649169b558c (verification-only; see L7).

## Log

**L1** — the original assignment, verbatim:

```text
Project assignment for branch feat/inverted-ordering-class:

Implement UNIT U3 — ordering-inversion contradiction class (CONTRACT CHANGE). Base: new `main` @ `75aa2968d12c1781f91ebaf85ed5ab72d6383b5c` (contains U2: unordered candidate key + declared antisymmetric relationship types + PRECEDES antisymmetric in default + firmas->firma). Own branch/worktree, **no push**.

## Context — what U2 delivered (verify file:line first; STOP and report if different)
- `core/contradiction/candidates.ts`: current key `from\0type` pass + NEW unordered pass for types declared antisymmetric (`unorderedPairKey :397`, `unorderedGroupsOfStack :423`, `unorderedCandidatesWithin :444`, selector options `:628-644`), dedupe rule: current pass first, unordered skips already-emitted edge-id pairs.
- `Ontology.antisymmetricRelationshipTypes` (`core/ontology.ts:117-134,344,510`) round-trips via `StoredOntology` (`stack_ontology.ts:109,174`); `PRECEDES` antisymmetric in default (`default_ontology.ts:302`); `PATCH/POST /stacks` persist it.
- Real-model probe evidence (arm A, 12/20 calls): across documents the same fact arrives with opposite directions — `CU-01 activo PRECEDES firma` vs `ONB-01 firma PRECEDES activo` (both endpoints canonical `activo`/`firma`, same type `PRECEDES` declared antisymmetric). Forces are null on those edges (4/16 asserted:positive elsewhere; 0 opposed-force pairs).

## Required outcome (proposal-with-stop rule: if any part cannot be sustained, STOP and propose instead of forcing)
1. **Guard arm for inverted ordering**: a candidate pair of the SAME type `T` declared antisymmetric with **opposite directions** (`A->B T` and `B->A T`, same unordered endpoint set) must be classified as an ordering contradiction. Decide: which module/arm (`semantic/guards.ts` `evaluateSemanticGuards` `:445-514` currently arms context_divergence, temporal_divergence, cardinality, opposed_polarity, compatible_modality, unsettled), the detection basis (e.g. `basis: "inverted_ordering"`), and what the guard needs from the candidate/claims (does the unordered-key candidate carry both edge directions? does `SemanticClaim` need a direction marker or the ordered pair? `normalizeEdge` `contradiction/normalize.ts:82-95` sets predicate = edge.type — design the minimal carrier).
2. **New `SemanticClassification`** (e.g. `inverted_ordering`) — update ALL FOUR exhaustive places (`semantic/types.ts:53-60` union · `semantic/questions.ts:114-129` `CLASSIFICATION_CRITERIA` + the question for it · `semantic/policy.ts:119-136` switch · `contradiction/severity.ts:70-72` `CONTRADICTORY_CLASSIFICATIONS` / `keepsFinding :157-164`). **Propose** severity/band (e.g. equivalent to direct_contradiction for exclusives) and whether it enters `CONTRADICTORY_CLASSIFICATIONS`; justify from the existing severity model (`severity.ts`, band clamp `assess.ts`).
3. **Contract surface**: verdict/finding DTO, API, MCP (`mcp/contradiction-verdicts.ts` etc.), persisted rows (`db/migration_contradiction_verdicts.sql` / contradiction-store) and docs (`docs/kg-mcp.md`, `docs/ingest-api-contract.md`, any contradiction-engine doc).
4. **Tests (RED→GREEN, deterministic):** inverted pair of a declared antisymmetric type -> finding with the new classification (through the public evaluation path, not internal storage); pair of a NOT-declared type (e.g. `PART_OF`) -> no ordered finding; same direction (agreement) -> no finding; duplicates/dedupe still produce one candidate; the existing 2 functional pairs of the current key still work; whatever severity/policy you propose is asserted.

## ODD duties
- Feature doc `odd/tasks/inverted-ordering-class.md` (header; `## Specs` `S#`; `## Tasks`; `## Log` L1 = this request verbatim). Commit slices; the contract-change commit must be its own reviewable commit (Risk item 3) **plus independent `gentle-ai-verify` verification**. Docs with behavior. Never touch ratchet baselines; never `--no-verify`/`HUSKY=0`; no generic graph mutation; `graph_events` append-only.

## Gates + verification (report counts/exits/run dir)
- `tsc --noEmit`, `typecheck:tests` (2 known base entries), `typecheck:kg`, `typecheck:foundation`, `lint` (9 base max-lines), `FALLOW_BASE=75aa2968 fallow:ci`, `fallow:kg`, `build`.
- **FULL SUITE** detached vs base **75aa2968 (Test Files 1454 passed | 4 skipped (1458); Tests 10530 passed | 5 skipped (10535); 0 failed)** — retain run dir + capture the turbo exit code explicitly this time (do not leave it unproven); no concurrent vitest.
- Report: branch + HEAD sha, `git log --oneline 75aa2968..HEAD`, `git diff --stat`, clean?, the classification/severity/band decision with justification, exact files touched, RED→GREEN counts, gates, full suite counts + run dir + exit code, FAILED/SKIPPED/UNPROVEN, Risk.
```

**L2** — the Manager scope-extension message, verbatim:

```text
AMPLIACION DE ALCANCE (Chief; commit aparte si preferis): la DESCRIPCION/guia de direccion.
Que la descripcion de `PRECEDES` — y de TODO tipo declarado antisimetrico (en el default y en la declaracion del stack, si el stack aporta descripcion) — diga explicitamente la convencion de direccion: **'subject happens BEFORE / precedes object'**, con un ejemplo EN ESE ORDEN.
Motivo: T4 de U2 midio que hoy el texto de PRECEDES NO dice subject=earlier/object=later (el open prompt ya renderiza la descripcion y 1 ejemplo `EVENT Backup PRECEDES EVENT Deployment`, pero la direccion es la unica senal y es ambigua) — causa probable de la inversion de CU-01 en open.
Implementacion: donde viven las descripciones (default-ontology-descriptions.ts para PRECEDES y los tipos antisimetricos del default; para declaraciones de stack, considerar un campo opcional de descripcion o una frase de direccion generada para todo tipo en antisymmetricRelationshipTypes). Agrega tests del prompt: texto direccional presente en default (PRECEDES) y cuando el stack declara un tipo antisimetrico; docs actualizadas (stack-ontology.mdx etc.).
```

**L3** — T2 work unit (closes T2; the contract-change slice, S1–S5), verified but not committed (`Commit: pending close-out`).

What was implemented: guard arm rule 3 `inverted_ordering` in `semantic/guards.ts` (after rule 2, before the cardinality branch, now rules 4-6), applied through the public engine path; `inverted_ordering` added to the eight classification vocabulary sites (`types.ts` union, `questions.ts` `CLASSIFICATION_CRITERIA`, `policy.ts` base table, `severity.ts` `CONTRADICTORY_CLASSIFICATIONS`, `assess.ts` `CLASSIFICATION_ARMS`, `guards.ts` `SemanticClassificationBasis`) plus `lint/semantic-contradiction.ts` `JUDGED_RELATION`; the antisymmetry axiom reaches the guard through `EvaluateCandidatesDeps.antisymmetricPredicates` -> `assessSemanticConflict` -> `evaluateSemanticGuards`, sourced from the existing `RunContradictionEngineInput.antisymmetricRelationshipTypes` (wiring from compile-chunks/kg index/committed-graph-assessment verified already present); `suppressesAsMultiValued` exempts an inverted pair; docs updated (`docs/kg-mcp.md` "No transitivity (S5)", `docs/ingest-api-contract.md` §contradiction report, `docs/contradiction-false-positives.md` rule-number table and new paragraph); no schema change (`kg_contradiction_verdicts.classification` and `kg_contradiction_findings.classification` are plain `text` with no CHECK); no DTO/MCP payload key change.

Severity/band decision: `inverted_ordering` IS in `CONTRADICTORY_CLASSIFICATIONS` and is NOT band-clamped (`clampBandFor` keeps clamping only `partial_conflict`). Rationale: an inverted ordering of a declared antisymmetric relation is a structural either/or, not an overlap, and that set is shared by the reporting gate, the served `contested` mark and the HIGH-tier rationale.

Convention: (a) the antisymmetry axiom is threaded as an optional guard input list (`GuardInput.antisymmetricPredicates`, `SemanticConflictAssessmentInput.antisymmetricPredicates`), NOT as a field on `SemanticClaim` — direction is already carried by `subjectId`/`objectId`; (b) `inverted_ordering` joins `CONTRADICTORY_CLASSIFICATIONS` with no band clamp and policy base `human_review`; (c) the antisymmetric declaration wins over the multi-valued suppression for inverted pairs (`suppressesAsMultiValued` reuses `isInvertedOrdering`), so a type declared both ways still yields `inverted_ordering`; (d) the classification lives in SIX exhaustive sites, not four — the compiler forced `CLASSIFICATION_ARMS` (`assess.ts`) and `JUDGED_RELATION` (`lint/semantic-contradiction.ts`) as well.

Evidence: RED 12 failed / 84 passed over the 6 focused files; GREEN 7 files / 121 tests over the focused files (96 over the original 6) and 68 files / 466 tests over `core/contradiction` + `core/semantic` + `core/lint`; `tsc --noEmit` 0, `typecheck:kg` 0, `typecheck:foundation` 0, `typecheck:tests` 1 (the 2 known base entries, neither in a touched file), `lint` 9 base max-lines entries and no new one, `fallow:ci` 0, `fallow:kg` 0 (two complexity findings introduced by the first draft — `evaluateSemanticGuards` cognitive and `baseRecommendation` CRAP — were removed by extracting `cardinalityVerdict` and turning the base table into `BASE_RECOMMENDATION`).

**L4** — T2 fix round after the independent verification returned BLOCKER (closes the two findings inside the same work unit, still `Commit: pending close-out`).

Blocker 1, the missed persisted-row contract: `semantic_assessment_cache.valid_cache_classification` listed only the first seven classifications while `SemanticClassification` now has eight, so `recordAssessment`/`assessPairWithCache` (`core/registry/assessment-cache.ts`, both typed on the union) failed at the write with SQLSTATE 23514. Fixed by widening the CHECK to the whole closed union (unknown values still refused) in `db/schema.sql` (mirror), in `db/migration_contradiction_registry.sql` (kept in step with `schema.sql`, exactly as its `idx_cases_claim_a`/`_b` already are), and by a NEW registered migration `db/migration_contradiction_cache_classification.sql` (drop + re-add the constraint, idempotent, no data change) registered in `scripts/apply-schemas.sh` immediately after the registry file. No already-applied migration's history was rewritten; the upgrade path mirrors the `migration_contradiction_case_claim_indexes.sql` precedent. `core/registry/assessment-cache.ts` needed no code change. No doc enumerates the assessment cache vocabulary, so none was stale.

Blocker 2, the doc: every `guards.ts` cite in `docs/contradiction-false-positives.md` was re-measured against the final `guards.ts` (rule 1 `:536`, rule 2 `:542`, rule 3 `:550`, `cardinalityVerdict` `:506-518` with `:512`/`:515`/`:518` and the call at `:567`, rule 7 `:577`, rule 8 `:594`, tables `:244`/`:304`, helpers `:375`/`:396`), and the two cites this unit's own edits had shifted were corrected too (`types.ts:96`, `evaluate.ts:517`). The false sentence ("rule 3 is the one arm that decides a contradiction rather than clearing one") was rewritten: rule 3 tests DIRECTION over one unordered endpoint pair, sits in the comparability tier, is the only arm gated on a Stack-declared axiom, and is not the only arm that accuses — rule 7 `opposed_polarity` decides `direct_contradiction` from the fields alone.

Probe tests added: self-loop of a declared type left to the judgement (no candidate at the selector, `partial_conflict` through `assessSemanticConflict`); distinct-object pair unchanged and suppressed when also multi-valued; edge-order symmetry with and without the multi-valued declaration; context and window outranking the ordering rule in the guards (`context_mismatch`, `temporal_change` twice); and in `schema-contradiction-registry.test.ts` an `inverted_ordering` cache row that now stores and reads back while `probably_fine` still fails 23514. The registry test's private mint/drop helpers were replaced by `createSuiteDatabase` (the package's one per-run helper) to keep the duplication gate clean.

Evidence: RED observed first — `schema-contradiction-registry.test.ts` failed with `ordering: "23514"` against `accepted` (1 failed | 5 passed) before any DDL changed; GREEN 8 focused files / 136 tests, the schema pair-mirror and idempotence suites 6 files / 43 tests, 68 files / 475 tests over `core/contradiction` + `core/semantic` + `core/lint`; `typecheck:kg` 0, `tsc --noEmit` 0, `lint` 9 base entries and no new one, `fallow:kg` 0, `fallow:ci` 0 (still a zero-file comparison while uncommitted).

**L5** — T2 narrow fix after the re-verification of L4 (`Commit: pending close-out`, no code changed): the `schemaOnly` branch of the registry parity test was not isolated, because `createSuiteDatabase` pre-applies the whole `SCHEMA_FILES` set and `schema.sql`'s `create table if not exists` was therefore a no-op (reverting the mirror's CHECK to seven values still passed). Fixed in `schema-contradiction-registry.test.ts` alone by extracting `applyIsolated` (drops the four registry tables children-first, then applies ONE file) and using it for BOTH parity branches, so each copy builds the tables alone; proven by reverting `schema.sql`'s CHECK to seven values in a throwaway `mktemp -d` copy of the worktree, where the parity case failed on `fromMigrationFile` vs `fromSchemaFile` (1 failed | 5 passed) while the temp copy was removed afterwards and the worktree left unmutated. Gates re-run: `typecheck:kg` 0, `fallow:kg` 0, `lint` 9 base entries and none in the file, the registry test 6 passed alone.

**L6** — T1 work unit (closes T1; the direction-description slice, S6), verified but not committed (`Commit: pending close-out`).

What was implemented: one canonical constant `ANTISYMMETRIC_DIRECTION` (`core/ontology-descriptions.ts:46`), the S6 literal phrase `subject happens BEFORE / precedes object` plus the in-order reading pattern, shared by the default vocabulary and the prompt renderer; `relationshipGuidanceLines` (`core/ontology-descriptions.ts:202`) renders the relationship-type guidance lines and appends that sentence once to a declared antisymmetric type whose own description omits the phrase, leaving every other line and an undescribed declaration unchanged; `core/default-ontology-descriptions.ts:75` rewrites `PRECEDES` (the default's only antisymmetric type, asserted in `default-ontology.test.ts`) to state the convention and the in-order example `EVENT Backup PRECEDES EVENT Deployment`; `core/graph-prompt.ts:538` delegates the relationship lines to that helper, so the strict and open prompts both carry it. No new declaration field, no DTO or stored-shape change, no schema change. The legacy byte-pinned fixture line (`core/extraction-prompt.fixture.ts:71`) was updated to the new text, and its three existing assertions stay the pin they were; the new tests are behaviour assertions, not new content pins. Docs updated in `docs/configuration/stack-ontology.mdx` (antisymmetric section, description keys, the `strict` guidance bullet, the default axiom) and `docs/ingest-api-contract.md` (the `open` bullet and the "generated direction sentence" paragraph).

Convention: (a) ONE canonical direction constant (`ANTISYMMETRIC_DIRECTION`) read by both the default description and the renderer, with the recognition phrase derived from it so the two cannot drift; (b) the generated direction sentence is emitted only for a DESCRIBED type declared in `antisymmetricRelationshipTypes`, and only when its description lacks the phrase (no doubling, no new declaration field); (c) an undescribed declaration still renders the prompt byte-identically (documented contract preserved); (d) no new content pins, only the existing legacy fixture line was updated for the new text.

Evidence: RED 5 failed / 45 passed over the 3 focused files (phrase count 1 where 2 was asserted, in the strict, open and default-vocabulary suites); GREEN 5 files / 84 tests over the focused files, 9 files / 127 tests including the neighbouring ontology, stack-ontology and prompt-wiring suites; `tsc --noEmit` 0, `typecheck:kg` 0, `typecheck:foundation` 0, `typecheck:tests` 1 (the 2 known base entries, neither in a touched file), `lint` 9 base entries and none in a touched file, `fallow:ci` 0, `fallow:kg` 0.

**L7** — T3 close-out (verification-only task, closes T3): independent whole-feature verifier evidence.

Verdict: PASS on every `S#` (S1–S8). Verified head `2a6e189cbade3555ceac1cd7541da649169b558c`, base `75aa2968d12c1781f91ebaf85ed5ab72d6383b5c`; `git log --oneline 75aa2968..HEAD` = `2a6e189c` (T1) and `36b369cc` (T2); worktree clean; diff 32 files `+1285/−137`; no ratchet baseline touched.

Gates (exact exits): `tsc --noEmit` exit 0; `typecheck:tests` exit 1 with only the 2 known base entries (`web-error-redaction.test.ts` 1 > baseline 0; `viewer-graph.test.ts` 11 -> 0); `typecheck:kg` exit 0 (876 files, 0 diagnostics); `typecheck:foundation` exit 0; `lint` exit 1 with only the 9 known base max-lines entries (none in changed files); `FALLOW_BASE=75aa2968 fallow:ci` exit 0, non-vacuous (32 files compared, 0 dead-code / 0 complexity / 0 duplication); `fallow:kg` exit 0; `build` exit 0.

Full suite (gate of record, detached scratch, no concurrent vitest): `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` — turbo exit code 0, `Tasks: 1 successful, 1 total`; Test Files 1455 passed | 4 skipped (1459); Tests 10566 passed | 5 skipped (10571); 0 failed; delta vs base `75aa2968` (1454 passed | 4 skipped (1458); 10530 passed | 5 skipped (10535)) = +1 passed file, +36 passed tests, skipped unchanged. Retained run dir: `/tmp/verify-u3-full3-W3bPxY/run2`.

FAILED/SKIPPED/PENDING: none failing; the only non-zero exits are the documented base tolerances above (`typecheck:tests` 2 base entries, `lint` 9 base entries). UNPROVEN: remote push state (no network) — no push was performed.

Note on verifier probe tests: the whole-feature verifier returned an optional durable probe test proposal (9 tests, S2/S3/S4/S6, verified green in scratch). It was NOT added: feature test adequacy was already met by the T1/T2 tests (the verifier confirmed no gap), and adding a test file after the gate-of-record full-suite run would change the verified head's full-suite evidence. Recorded here for the Manager.

Next step: this docs-only close-out commit; feature branch `feat/inverted-ordering-class` left unpushed for the Manager.
