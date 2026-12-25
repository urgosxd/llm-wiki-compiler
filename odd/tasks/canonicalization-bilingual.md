# Feature: canonicalization bilingual + plurals (UNIT 2)

Branch: `feat/canonicalization-bilingual` · Base: `main` @ `f6cafc3270ee0bb946d289779bfb655edaaeb38e`
Status: complete (verified at 47bd6d339c4d5b8898db10642e3613d94af892cf)

## Specs

S1. `CANONICAL_ENTITY_NAMES` (`packages/llmwiki-kg/ts/src/core/catalog/default_catalog.ts:165-172`) gains exactly these entries, verbatim, keys written in the accent-stripped lowercase form the lookup uses (`canonical-entity.ts:48-56` strips accents before its `Object.hasOwn` check):

```
activate: "activo",
activates: "activo",
activacion: "activo",
activaciones: "activo",
activations: "activo",
signature: "firma",
signatures: "firma",
signing: "firma",
```

The six existing entries stay byte-identical and are NOT reordered; the eight new lines are appended after them, the five `activo` keys first and then the three `firma` keys. `firma` itself gets NO entry: it passes through as itself (`canonicalEntityName("Firma") === "firma"`, and `estado firma` reaches it through the repeated `estado `/`status ` prefix strip). Rejected on purpose, and each must stay unmapped: `activars` (not a Spanish word — `activar` is an infinitive), `actives` (plural of a noun whose sense is not this one; never an observed surface), `sign` (an English word whose unrelated senses — letrero, señal, indicio — a global map cannot distinguish, and never observed as an entity name). `signing` IS included although `sign` is not: it is an observed real-model endpoint of the bilingual case ("successful document signing"), and as the gerund naming the signing act it is `firma`.

S2. Target rule, pinned: **a mapped target is always a stable canonical name** — for `activo` the name the graph already stores (`canonical-entity.ts:10-11`), for `firma` the canonical es side of the bilingual pair this unit's real-model case establishes (`Activo PRECEDES firma`, `firma TRIGGERS activo`, corpus "Documento firmado"). A target is never derived from the input surface, never a mid-canonicalization form, and relationship/predicate types are never canonicalized — entity names only. The admission mechanism is NOT changed: `canonical-entity.ts:36-58` keeps its exact normalization order (trim + lowercase → NFD accent strip → repeated `estado `/`status ` strip → exact lookup in the map); no new module, no `TypeCatalog` field, no catalog-document entry, no catalog version bump, no schema change, no migration, `kg_identity_key_is_fixed` untouched, historical edges untouched; a canonicalized admission joins an existing identity, it never rewrites a stored one.

S3. Supersession stated exactly: `'activación'`, `'Activación'` and `'estado Activación'` now canonicalize to `activo` (previously `activacion`), and `'Signature'`/`'signature'`/`'signing'` to `firma`. Under the D5 display rule this means an admission of `activación` now stores display `activo` as well as key `activo` (a map hit rewrites the display to the canonical form). Global accent folding still applies to every other surface: `'José'` keeps display `'José'` with key `jose` and `'Comité de Cambios'` keeps its display with key `comite de cambios`. `canonical-entity.ts`'s JSDoc (`:10-11`, `:17-19`) states the reversed behaviour and MUST be corrected — comment-only, no executable line changed. `odd/tasks/entity-canonicalization-admission.md` is a historical record: NOT edited, its lines stay as written; the supersession is recorded in this document's `## Log`.

S4. Tests, deterministic, RED before GREEN: (a) the six previously-mapped surfaces still give `activo`; (b) the new `activo` surfaces `'Activo'`, `'activate'`, `'activates'`, `'activación'`, `'activations'`, `'activaciones'` and `'estado Activación'` all give `activo`; (c) `'firma'`, `'Firma'`, `'signature'`, `'signatures'` and `'signing'` all give `firma`; (d) unmapped surfaces pass through unchanged — `'status'` stays `'status'`, `'estado'` stays `'estado'`, `'Custom Entity'` stays `'custom entity'` (display `'Custom Entity'`), and `'sign'`, `'actives'`, `'activars'` stay themselves; (e) idempotence holds for every new surface; (f) an existing row's `identity_key` is unchanged after a canonicalizing admission, proven through the admission/DB path. The four pre-existing assertions that pin the reversed `activación → activacion` expectation are REWRITTEN to the new truth, not deleted: `canonical-entity.test.ts:28` expects `"activo"`, `:29` expects `"activo"`, `:74` (display) expects `"activo"`, and `canonical-entity-admission.test.ts:174-180` is retitled and re-expects `"activo"`. Pure-map cases go in `packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.test.ts`; the DB case extends the existing case in `packages/llmwiki-kg/ts/src/core/canonical-entity-admission.test.ts` as long as that file stays under 400 lines — otherwise a new co-located `*.test.ts` beside it reusing the same harness pattern. Every test stays under 40 lines.

S5. Docs updated in the same commit as the code: `docs/configuration/stack-ontology.mdx` §"Entity-name canonicalization at admission" and `docs/configuration/kg-type-catalog.mdx`'s canonicalization paragraph take the new enumeration verbatim (`activate, activates, activacion, activaciones, activations, signature, signatures, signing`), and the sentences this change falsifies are rewritten too — the "`activación` folds to `activacion`, not to `activo`" claim and the D5 display example that uses `activación`; a still-valid accent example takes its place (`José` → `jose`). Per root `AGENTS.md` §"Documentation is consult-only" NO test, gate or CI check may assert the doc text: the docs half is verified by reading. `docs/AGENTS.md` rules apply: cite living docs as `path (section)`, never `path:line`.

S6. Boundaries: `eslint-baseline.json`, `test-typecheck-baseline.json` and the fallow duplication baseline are NOT edited; no `--no-verify`, no `HUSKY=0`; no generic graph mutation (`addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`); `test/no-generic-graph-mutation.test.ts` stays green; the map insertion order pinned in S1 is the only ordering choice (existing entries are not re-sorted).

## Tasks

- T1 (S1-S6) Route: gentle-ai-worker. Author this feature document. Status: done. Commit: a29e8a639cff725ca7a1e97d2d8cc68697b5dd5e.
- T2 (S1-S6) Route: gentle-ai-worker. Extend `CANONICAL_ENTITY_NAMES` (S1), correct the reversed JSDoc comment-only (S3), RED→GREEN tests (S4), docs (S5). Risk: item 3. Status: done. Commit: 94edf592f8d2feed5375b1b510e9fdee9a072d1d.
- T3 (S1-S6) Route: gentle-ai-verify. Independent verification: gates, detached full suite vs base `f6cafc32`, per-`S#` verdict. Verification-only (no source commit). Status: done. Verdict: S1-S6 MET (PASS); Verified head: 47bd6d339c4d5b8898db10642e3613d94af892cf; Verification-only (no source commit). The first round at `94edf592` returned BLOCKED on one change-caused lint violation (`canonical-entity.test.ts:120 max-lines-per-function 44>39`), which T5 remediated.
- T4 (S1-S6) Route: gentle-ai-worker. Close-out: fill every `Commit:` with the real SHA, record verdicts in `## Log`. Status: done; Commit: this commit.
- T5 (S1, S4) Route: gentle-ai-worker. Fix slice for the T3 blocker: split the `canonicalEntityName — idempotence` describe so no arrow function exceeds 39 lines and add the map probe test (exact 14-key order, targets, unmapped surfaces, repeated prefix strip); production code untouched. Status: done. Commit: 47bd6d339c4d5b8898db10642e3613d94af892cf.

## Log

**L1** — the assignment, verbatim:

```
Project assignment for branch feat/canonicalization-bilingual:

Implement UNIT 2 — extend `CANONICAL_ENTITY_NAMES` with plurals and a bilingual pair, using the existing admission mechanism (no migration, guard intact). Base: `main` @ `f6cafc3270ee0bb946d289779bfb655edaaeb38e`. Own branch/worktree `feat/canonicalization-bilingual`, **no push**, do not touch other branches/checkouts.

## Evidence
Real-model probe (f6cafc32): `Activo/active/activation/activar -> activo` already collapse via `canonicalEntityName` (`core/catalog/canonical-entity.ts:36-58`) + map `CANONICAL_ENTITY_NAMES` (`core/catalog/default_catalog.ts:165-172`). But `activations` does NOT collapse and `activación -> activacion` does not reach `activo`; and the bilingual pair `firma` vs `signature` stays two entities (a temporal contradiction across the two documents shares only `activo`).

## Required outcome
- Extend **`CANONICAL_ENTITY_NAMES`** (`packages/llmwiki-kg/ts/src/core/catalog/default_catalog.ts`) using the existing admission mechanism (`canonicalEntityName` — verify file:line and re-verify the map path first):
  - **plurals/variants of already-mapped forms** -> `activo`: `activations`, `activación`, `activaciones`, `activars`? (only what is justified);
  - **the bilingual pair of the case** -> `firma` (canonical): `signature`, `signing`, `sign` (pick and justify; document the choice). `firma` passes to `firma`.
- **Rule: target is always a stable canonical name; relationship types NOT touched**; entity names only. Existing rows' `identity_key` unchanged; no migration; `kg_identity_key_is_fixed` untouched; historical edges valid.
- **Deterministic tests RED→GREEN:** `Activo`, `activación`, `activations`, `activaciones`, `signature`, `firma` collapse as specified (`activo`/`firma`); an unmapped surface (e.g. `status`, `Custom Entity`) passes unchanged; existing rows' identity_key unchanged (prove through the admission/DB path).

## ODD duties
- Feature doc `odd/tasks/canonicalization-bilingual.md` (header, `## Specs` numbered `S#`, `## Tasks`, `## Log` L1 = this request verbatim). Commit slices, Conventional Commits, tests+docs together. Update docs describing canonicalization (`docs/configuration/stack-ontology.mdx` or the canonicalization doc).
- Never touch ratchet baselines; never `--no-verify`/`HUSKY=0`; no generic graph mutation; if fallow flags duplication report it.

## Gates + verification
- `tsc --noEmit`, `typecheck:tests` (2 known base entries), `typecheck:kg`, `typecheck:foundation`, `lint` (base max-lines only), `FALLOW_BASE=f6cafc32 fallow:ci`, `fallow:kg`, `build`.
- **FULL SUITE** detached vs base **f6cafc32 (1449/1453 files; 10451 passed / 5 skipped / 10456 tests; 0 failed)** — retain run dir + path; no concurrent vitest. Report RED→GREEN counts.
- Report: HEAD sha, git log f6cafc32..HEAD, diff --stat, clean?, the exact map additions with justification (file:line), tests, gates, full suite counts + run dir, FAILED/SKIPPED/UNPROVEN, Risk.
```

**L2** — T1 closed: authored `odd/tasks/canonicalization-bilingual.md` with S1-S6 and T1-T4; slice boundary: docs-only, no source touched; next step T2.

**L3** — T2 closed (S1, S3, S4, S5 satisfied; S2 and S6 honoured as constraints): `CANONICAL_ENTITY_NAMES` gained the eight S1 entries verbatim and in the pinned order (`default_catalog.ts:172-179`), the reversed JSDoc in `canonical-entity.ts` was corrected comment-only, tests went RED (7 failed / 22 passed of 29) → GREEN (29 passed of 29), and the two `docs/configuration/*.mdx` pages carry the new enumeration. Slice boundary: one work unit — map, tests and docs together; no commit made (parent closes out with the real SHA). Convention: `local-docs` was the mandatory injected skill for the `docs/configuration/*.mdx` edits (`docs/AGENTS.md` and `docs/README.md` read before touching `docs/`), and no test pins the doc text — root `AGENTS.md` §Documentation is consult-only, so the docs half is verified by reading.

**L4** — T5 closed (S1, S4; T3 blocker): `canonical-entity.test.ts` had one change-caused lint violation (`canonical-entity.test.ts:120 max-lines-per-function Arrow function has too many lines (44). Maximum allowed is 39.`), reproduced before the fix. The `canonicalEntityName — idempotence` describe was split into `canonicalEntityName — idempotence` (S4e new surfaces) and `canonicalEntityName — idempotence of the pre-existing vocabulary`, and one top-level probe test now pins the map's exact 14-key order (S1), that every target is `activo` or `firma` with no `firma` self-entry, that `sign`/`actives`/`activars`/`firmas` stay themselves (S4d), and that `estado estado Activación` is `activo`. Every assertion that existed is kept; the file is 194 lines. Observed after: vitest 30 passed of 30 (18 pure-map + 12 admission), lint prints the 9 pre-existing base violations and the `canonical-entity.test.ts` entry is gone (exit 1 unchanged, no baseline edited), `typecheck:tests` prints the two known base entries in files this branch never touched. Slice boundary: test file only — production code stays byte-identical to `94edf592`, no docs, no baseline. Convention: `local-docs` was the mandatory injected skill (no `docs/` edit in this slice; the reading convention recorded in L3 is unchanged).

**L5** — T3 verdict and T4 close-out; feature complete at head `47bd6d339c4d5b8898db10642e3613d94af892cf`.

T3 verdict at the final head `47bd6d339c4d5b8898db10642e3613d94af892cf`: S1 MET, S2 MET, S3 MET, S4 MET, S5 MET, S6 MET; overall PASS.

First verification round, at `94edf592`: BLOCKED on exactly one change-caused defect — lint `packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.test.ts:120 max-lines-per-function Arrow function has too many lines (44). Maximum allowed is 39.` — remediated by T5 (`47bd6d33`), test-only, production code byte-identical.

Gates observed at the final head, with their exits: `tsc --noEmit` 0; `typecheck:kg` 0 (869 files, 0 diagnostics); `typecheck:foundation` 0; `typecheck:tests` exit 1 with ONLY the 2 known pre-existing base entries (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`); `lint` exit 1 with ONLY 9 pre-existing base-debt violations in untouched files (`document-consolidation.ts`, `flip-certificate.ts`, `live-projection.test.ts`, `verdict-writers.test.ts`, `source-forget.test.ts`, `page-removal-retires-graph.test.ts`) and ZERO naming a file changed on this branch; `FALLOW_BASE=f6cafc32 fallow:ci` 0 (0 dead-code, 0 complexity, 0 duplication introduced); `fallow:kg` 0 in the earlier round; `build` 0.

Full suite at the final head: run dir `/tmp/verify-u2b-fullsuite-tIVXe0` (log `run.log`), exit 0, `Test Files 1449 passed | 4 skipped (1453)`, `Tests 10457 passed | 5 skipped (10462)`, 0 failed, turbo `1 successful`. The earlier round at `94edf592` was `/tmp/verify-u2-fullsuite-VBpadt` with 1449 passed / 4 skipped files and 10456 passed | 5 skipped (10461), 0 failed — the +1 test is T5's probe. Base `f6cafc32` was 1449 files / 10451 passed | 5 skipped (10456) / 0 failed.

Focused canonicalization tests: RED 7 failed | 22 passed (29) → GREEN 29 passed (29), then 30 passed (30) after T5 (18 pure-map + 12 admission, database reachable via `pgvector/pgvector:pg16`).

FAILED: none at the final head (the two non-zero exits above are pre-existing base state). SKIPPED: 4 files / 5 tests, env-gated, same as base. UNPROVEN: `fallow:kg` was not re-run at the final head (0 introduced in the earlier round); git does not record hook execution, though the hooks are wired and their gates pass.

Durable-map convention: the T5 probe test now pins the exact 14-key vocabulary of `CANONICAL_ENTITY_NAMES`, so a future unit that adds a canonical key must update that pin — a deliberate design consequence of S1.

Next step: Manager acceptance; the branch is NOT pushed.
