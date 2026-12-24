# Feature: entity canonicalization at extraction admission

Branch: `feat/entity-canonicalization-admission` · Base: `main` @ `45f3c0bd6698f828ada51903bf6323df42e5cc0b`
Status: in progress

## Specs

S1. `canonicalEntityName(surface)` is applied ONLY to the incoming entity name at extraction ADMISSION, before the identity key is derived (`deriveIdentityKey` / `declaredIdentityKey`). Verified admission seams on base `45f3c0bd`: `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:238` -> `packages/llmwiki-kg/ts/src/core/kg-events/consolidation-emissions.ts:71`. Chief's words: "applied ONLY to the incoming entity name at extraction ADMISSION, before the identity key is derived (`deriveIdentityKey`/`declaredIdentityKey`)". Admission decision D1 (from the convention gate): the production ingest route supplies `identityKey` from `resolveIdentityKeys` (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:596-612` -> `packages/llmwiki-kg/ts/src/core/identity/resolve.ts:131,147`), so the same single exported function is applied there before key derivation, and in `declaredIdentityKey`'s derived branch for callers that supply no key. A `matched` resolution keeps the existing row's key verbatim. The stored entity name, the `nameToId` key, and relationship endpoint names (`fromEntityName` / `toEntityName`, which are entity names) are canonicalized with it so the log's node names move with the key; relationship `type` / `predicate` are never canonicalized.

S2. `canonicalEntityName(surface)` semantics, in this order: trim + lowercase (`storedNameKey` lowercases too) -> strip accents via Unicode NFD normalization and removal of combining marks (U+0300..U+036F) -> strip ONE leading `estado ` or `status ` prefix only when the remainder after the prefix is non-empty -> exact lookup in a small es/en map -> mapped target, otherwise the normalized surface unchanged. Map contents: `active`, `activation`, `activar`, `become active`, `becomes active`, `status active` -> `activo`; the already-canonical target `activo` passes through unchanged. The map lives in the catalog next to `ENTITY_ALIASES` (`packages/llmwiki-kg/ts/src/core/catalog/default_catalog.ts:146-157`) as its own export, NOT a `TypeCatalog` field, NOT part of the catalog document, and therefore with NO catalog version bump and NO migration, no new table, no new column. The function lives in a new module `packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.ts`; `normalizeCatalogName` (`core/catalog/names.ts`) is not widened. The function is idempotent: `canonicalEntityName(canonicalEntityName(x)) === canonicalEntityName(x)`.

S3. Targets are always already-stored canonical names (e.g. `activo`): the canonicalization must NOT invent a new identity key for an existing entity, must NOT update any existing row, and must leave `kg_identity_key_is_fixed` (`packages/llmwiki-kg/db/schema.sql:660-678`) and historical edges untouched (edges join by UUID and match on the 5-tuple).

S4. No schema change, no data migration, no touching `identity/key.ts`'s key derivation rules (`storedNameKey` / `deriveIdentityKey` keep their semantics — the canonicalization happens in admission, producing the input name).

S5. Tests (RED -> GREEN), deterministic, public interface only:
(a) an existing row's `identity_key` is unchanged after an ingest/admission that canonicalizes — prove via the DB/trigger path or the admission result, not internal storage;
(b) `'estado Activo'`, `'Active'`, `'activation'`, `'activo'`, `'become active'` all produce ONE identity key / one canonical entity (`activo`);
(c) accent folding is pinned as global accent stripping: `'activación'` -> `'activacion'`, and `'estado Activación'` -> `'activacion'`;
(d) a surface form NOT in the map is passed through unchanged (no over-folding): an entity literally named `'status'` alone must not vanish or become `'activo'`, and `'estado'` alone stays `'estado'`;
(e) relationship/predicate names are NOT touched (relation-only vs entity-only — entity only): `relationship.type` / `predicate` stays verbatim, while relationship endpoint names canonicalize as entity names.

## Tasks

- T1 (S1-S5) Route: gentle-ai-worker. Author this feature document. Status: done (observed proof in L2). Commit: pending close-out.
- T2 (S1-S5) Route: gentle-ai-worker. Implement `canonicalEntityName` + catalog map + admission seams (`compile-chunks.ts`/`resolve.ts`, `declaredIdentityKey`, entity and endpoint names), RED -> GREEN tests (a)-(e), and doc updates (`docs/configuration/kg-type-catalog.mdx`, `docs/configuration/stack-ontology.mdx`). Commit: pending close-out.
- T3 (S1-S5) Route: gentle-ai-verify. Independent verification: gates, full suite vs base `45f3c0bd`, per-S verdict. Verification-only (no source commit).
- T4 (S1-S5) Route: gentle-ai-worker. Close-out: fill every `Commit:` with the real SHA, record verdicts in `## Log`. Commit: pending close-out.

## Log

**L1** — the assignment, verbatim:

```
Implement the ENTITY CANONICALIZATION unit (authorized by the Chief; minimal recommendation of the canonicalization recon). Base: **`main` @ `45f3c0bd6698f828ada51903bf6323df42e5cc0b`** (the new main after the extraction-vocabulary merge). Own branch/worktree off it, **no push**, do not touch other branches or checkouts.

## Required outcome (S1–S5 of the feature doc you must author)
1. **`canonicalEntityName(surface)`** applied **ONLY to the incoming entity name at extraction ADMISSION**, before the identity key is derived (`deriveIdentityKey`/`declaredIdentityKey`). The recon located the admission seam at `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:238` → `kg-events/consolidation-emissions.ts:71` — **re-verify these coordinates on the new main first; if anything differs, STOP and report.**
2. The function does: lowercase (already in `storedNameKey`) + **strip accents** (normalize NFD + remove combining marks) + **strip a leading `estado `/`status ` prefix** + a **small es/en map** (`active`, `activation`, `activar`, `become active`, `becomes active`, `status active` → `activo`). The map lives in the **catalog next to `ENTITY_ALIASES`** (`packages/llmwiki-kg/ts/src/core/catalog/default_catalog.ts:146-172`) — **no migration**, no new table, no new column.
3. **Targets are always already-stored canonical names** (e.g. `activo`): the canonicalization must NOT invent a new identity key for an existing entity, must NOT update any existing row, and must leave `kg_identity_key_is_fixed` (`db/schema.sql:660-678`) and historical edges untouched (edges join by UUID and match on the 5-tuple).
4. **No schema change, no data migration, no touching `identity/key.ts`'s key derivation rules** (`storedNameKey` / `deriveIdentityKey` keep their semantics — the canonicalization happens in admission, producing the input name).
5. **Tests (RED → GREEN), deterministic, public interface only:** (a) an existing row's `identity_key` is **unchanged** after an ingest/admission that canonicalizes — prove via the DB/trigger path or the admission result, not internal storage; (b) `'estado Activo'`, `'Active'`, `'activation'`, `'activo'`, `'become active'` all produce **ONE identity key / one canonical entity (`activo`)**; (c) accent folding (`'activación'` → `activación` vs `activacion` — decide and pin in S); (d) a surface form NOT in the map is passed through unchanged (no over-folding: e.g. an entity literally named `status` alone must not vanish or become `activo`); (e) relationship/predicate names are NOT touched (relation-only vs entity-only — entity only).

## ODD duties
- Create `odd/tasks/entity-canonicalization-admission.md` with the required shape: 2–3 line header; `## Specs` (numbered `S#` quoting the Chief's authorization verbatim where applicable); `## Tasks` (one line per task: ID, `S#`, route, commit); `## Log` last with `L1` = the request verbatim. Tasks T1..Tn. Commit in reviewable slices (~400 authored lines), Conventional Commits, tests+docs with behavior.
- Docs: update `docs/configuration/stack-ontology.mdx` (or wherever the extraction vocabulary/admission is described) and any doc describing entity identity; help text if any message changes.
- Never touch `test-typecheck-baseline.json` or `eslint-baseline.json`; never `--no-verify`, never `HUSKY=0`; `fallow:kg` dupes-baseline stays untouched (record any pre-existing duplication as accepted deviation as before); no generic graph mutation (`addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` forbidden, `test/no-generic-graph-mutation.test.ts` green).

## Gates + verification (report counts, exits, run dir)
- `tsc --noEmit`; `typecheck:tests` (expect the two known base entries); `typecheck:kg`; `typecheck:foundation`; `lint` (expect only base max-lines); `FALLOW_BASE=45f3c0bd fallow:ci`; `FALLOW_BASE=45f3c0bd fallow:kg`; `build`.
- **FULL SUITE** `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` detached, **vs base `45f3c0bd` (Test Files 1446 passed | 4 skipped (1450); Tests 10426 passed | 5 skipped (10431); 0 failed)** — retain the run dir and report its path; never run vitest concurrently.
- Report: branch + HEAD sha + `git log --oneline 45f3c0bd..HEAD` + `git diff --stat` + clean?, the exact canonicalization rules (file:line) and map contents, the denial cases (what is NOT canonicalized), RED→GREEN counts, gates with exits/counts, full suite counts + run dir, FAILED/SKIPPED/UNPROVEN, Risk.
```

**L2** — T1 done (docs-only slice; the whole T1 slice boundary is this file, 59 lines with this entry, no source change). Structural readback observed on `feat/entity-canonicalization-admission` at base `45f3c0bd`:

- `wc -l odd/tasks/entity-canonicalization-admission.md` → `53` before this append, `59` after.
- `grep -n '^## \|^S[1-5]\.\|^- T[1-4] ' …` → the four parts in order: `## Specs` line 6, the five spec lines at 8, 10, 12, 14, 16, `## Tasks` line 23, the four task rows at 25-28, `## Log` line 30. The three further `^## ` matches (37, 44, 49) are headings inside the verbatim `L1` fenced block, not document sections.
- `grep -c` for the five spec labels → `5` (verified after this append).
- TDD: inapplicable — documentation-only artifact; no runnable test asserts a markdown file. Risk: none. No commit made by this worker.
