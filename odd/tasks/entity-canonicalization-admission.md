# Feature: entity canonicalization at extraction admission

Branch: `feat/entity-canonicalization-admission` · Base: `main` @ `45f3c0bd6698f828ada51903bf6323df42e5cc0b`
Status: in progress

## Specs

S1. `canonicalEntityName(surface)` is applied ONLY to the incoming entity name at extraction ADMISSION, before the identity key is derived (`deriveIdentityKey` / `declaredIdentityKey`). Verified admission seams on base `45f3c0bd`: `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:238` -> `packages/llmwiki-kg/ts/src/core/kg-events/consolidation-emissions.ts:71`. Chief's words: "applied ONLY to the incoming entity name at extraction ADMISSION, before the identity key is derived (`deriveIdentityKey`/`declaredIdentityKey`)". Admission decision D1 (from the convention gate): the production ingest route supplies `identityKey` from `resolveIdentityKeys` (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:596-612` -> `packages/llmwiki-kg/ts/src/core/identity/resolve.ts:131,147`), so the same single exported function is applied there before key derivation, and in `declaredIdentityKey`'s derived branch for callers that supply no key. A `matched` resolution keeps the existing row's key verbatim. The `nameToId` key, the log endpoint resolution, and relationship endpoint names (`fromEntityName` / `toEntityName`, which are entity names) are canonicalized with it; the stored display name keeps the incoming spelling, trimmed, when `canonicalEntityName(incoming) === incoming.trim().toLowerCase()`, and otherwise stores the canonical form (`Active` and `estado Activo` store display `activo`, `José` stores `jose`, `Alpha` keeps display `Alpha`), so `canonicalEntityName(stored display name)` equals the identity key and log endpoint resolution accepts the endpoint's canonical key first and its raw pre-change name key as a fallback (the D3-winning node wins when both exist, and an endpoint is refused only when no declared node matches either key); relationship `type` / `predicate` are never canonicalized.

S2. `canonicalEntityName(surface)` semantics, in this order: trim + lowercase (`storedNameKey` lowercases too) -> strip accents via Unicode NFD normalization and removal of combining marks (U+0300..U+036F) -> strip ONE leading `estado ` or `status ` prefix only when the remainder after the prefix is non-empty -> exact lookup in a small es/en map -> mapped target, otherwise the normalized surface unchanged. Map contents: `active`, `activation`, `activar`, `become active`, `becomes active`, `status active` -> `activo`; the already-canonical target `activo` passes through unchanged. The map lives in the catalog next to `ENTITY_ALIASES` (`packages/llmwiki-kg/ts/src/core/catalog/default_catalog.ts:146-157`) as its own export, NOT a `TypeCatalog` field, NOT part of the catalog document, and therefore with NO catalog version bump and NO migration, no new table, no new column. The function lives in a new module `packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.ts`; `normalizeCatalogName` (`core/catalog/names.ts`) is not widened. The function is idempotent: `canonicalEntityName(canonicalEntityName(x)) === canonicalEntityName(x)`.

S3. Targets are always already-stored canonical names (e.g. `activo`): the canonicalization must NOT invent a new identity key for an existing entity, must NOT update any existing row, and must leave `kg_identity_key_is_fixed` (`packages/llmwiki-kg/db/schema.sql:660-678`) and historical edges untouched (edges join by UUID and match on the 5-tuple). Decision D3 (existing-identity precedence): before minting a canonical derived key, resolve the mention against existing identities using the pre-change raw derivation (`storedNameKey`/raw lowercase name); a raw-key match keeps that identity and its `identityKey` verbatim, only when no existing identity matches the raw name may the canonical derived key be used (and then it may still match an existing canonical row such as `activo`), and if both a legacy raw-key row and a canonical row exist the raw existing match wins verbatim; applied at `resolveIdentities`/`resolveIdentityKeys` and the direct document-consolidation path.

S4. No schema change, no data migration, no touching `identity/key.ts`'s key derivation rules (`storedNameKey` / `deriveIdentityKey` keep their semantics — the canonicalization happens in admission, producing the input name).

S5. Tests (RED -> GREEN), deterministic, public interface only:
(a) an existing row's `identity_key` is unchanged after an ingest/admission that canonicalizes — prove via the DB/trigger path or the admission result, not internal storage;
(b) `'estado Activo'`, `'Active'`, `'activation'`, `'activo'`, `'become active'` all produce ONE identity key / one canonical entity (`activo`);
(c) accent folding is pinned as global accent stripping: `'activación'` -> `'activacion'`, and `'estado Activación'` -> `'activacion'`;
(d) a surface form NOT in the map is passed through unchanged (no over-folding): an entity literally named `'status'` alone must not vanish or become `'activo'`, and `'estado'` alone stays `'estado'`;
(e) relationship/predicate names are NOT touched (relation-only vs entity-only — entity only): `relationship.type` / `predicate` stays verbatim, while relationship endpoint names canonicalize as entity names.

## Tasks

- T1 (S1-S5) Route: gentle-ai-worker. Author this feature document. Status: done (observed proof in L2). Commit: pending close-out.
- T2 (S1-S5) Route: gentle-ai-worker. Implement `canonicalEntityName` + catalog map + admission seams (`compile-chunks.ts`/`resolve.ts`, `declaredIdentityKey`, entity and endpoint names), RED -> GREEN tests (a)-(e), and doc updates (`docs/configuration/kg-type-catalog.mdx`, `docs/configuration/stack-ontology.mdx`). Status: done (observed proof in L3-L5). Commit: pending close-out.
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

**L3** — T2 done (source + tests + docs slice; slice boundary: `default_catalog.ts`, new `canonical-entity.ts` and two new test files, `document-consolidation.ts`, `consolidation-emissions.ts`, `resolve.ts`, `compile-chunks.ts`, three docs pages, and this feature document). Lead decision D2 recorded verbatim:

```text
## Decision D2 (display-name preservation)
Canonicalize the **identity key**, the `nameToId` key, the log endpoint resolution, and relationship endpoint names with `canonicalEntityName`. For the **stored display name** of an entity, apply this rule:

- let `canonical = canonicalEntityName(incomingName)` and `lower = incomingName.trim().toLowerCase()`;
- if `canonical === lower` (canonicalization changed nothing beyond case), store the incoming spelling unchanged (e.g. `'Alpha'` keeps display `'Alpha'`, key `'alpha'`);
- otherwise (accent stripping, prefix stripping, or map rewrite changed the name), store `canonical` (e.g. `'Active'` -> display `'activo'`, key `'activo'`; `'José'` -> display `'jose'`, key `'jose'`; `'estado Activo'` -> display `'activo'`).

Invariant this preserves: `canonicalEntityName(stored display name)` equals the entity's identity key, and every log endpoint reference canonicalizes to the same lowered node key the log holds for that entity (including existing rows matched by key). Do not weaken S5; do not edit any path outside your existing Allowed edit surfaces; leave the frozen fixture and out-of-surface test files untouched.
```

Observed consequence: the preservation rule keeps the 80+ existing display-case expectations and the frozen certificate fixture green without editing any out-of-surface test or fixture. Observed proof after D2: focused files 2 files / 17 tests passed; `core` suite 230 test files / 1873 tests passed; the 5 previously failing out-of-surface files plus `core/kg-events/flip-certificate.test.ts` 6 files / 55 tests passed; `test/no-generic-graph-mutation.test.ts` 1 file / 15 tests passed; `tsc --noEmit`, `typecheck:kg` (868 files, 0 diagnostics), `typecheck:foundation` exit 0; `lint` exit 1 with only the 9 pre-existing max-lines keys (document-consolidation has the same 46/41 function counts as base). RED before implementation: focused 2 failed files / 5 failed tests / 12 passed; after D2 extension RED 5 failed / 12 passed of 17, then GREEN 17 passed. No commit made by this worker.

Convention: skills loaded `engineering-architecture`, `local-docs`, `verification-planning`; placement rule — the es/en map is a separate exported const beside `ENTITY_ALIASES` in `core/catalog/default_catalog.ts` (not catalog-document data, no version bump), and `canonicalEntityName` lives in a new `core/catalog/canonical-entity.ts` module without widening `normalizeCatalogName`.

**L4** — T2 blocker B1 (S3 unmet) and Lead decision D3 recorded verbatim:

```text
## Blocker B1 (S3 unmet)
Admission now derives keys only from `canonicalEntityName`, so a pre-existing row whose stored key predates canonicalization (`Active`/key `active`, `José`/key `josé`, `Status Report`/key `status report`, `Estado Civil`/key `estado civil`) never matches the canonical key and a re-ingest mints a sibling row (`activo`, `jose`, `report`, `civil`). Verifier differential via exported `resolveIdentityKeys`: base reused the legacy rows, the change creates new keys.

### Required fix — Lead decision D3 (existing-identity precedence)
Before minting a canonical derived key, resolve the mention against existing identities using the pre-change raw derivation (`storedNameKey`/raw lowercase name, i.e. the identity key an existing row already holds). If an existing identity matches the raw name, keep that identity and its `identityKey` verbatim (same semantics as a `matched` resolution). Only when no existing identity matches the raw name may the canonical derived key be used, and then it may still match an existing canonical row (e.g. `activo`). If both a legacy raw-key row and a canonical row exist, the raw existing match wins verbatim. Apply this precedence at every admission site that derives keys: `resolveIdentities`/`resolveIdentityKeys` (`core/identity/resolve.ts`, `routes/ingest/compile-chunks.ts`) and the direct document-consolidation path (`core/document-consolidation.ts`, `core/kg-events/consolidation-emissions.ts`) so direct callers cannot mint a duplicate either. Do not modify `identity/key.ts` or `db/schema.sql`.
```

Observed fix evidence: added the durable probe `packages/llmwiki-kg/ts/src/core/catalog/canonical-entity-existing-identity.test.ts` (RED before D3: focused 3 files -> 3 failed tests / 20 passed of 23; GREEN after: 3 files / 23 tests passed: pure 12, admission 10, existing-identity 1). Extended `canonical-entity-admission.test.ts` with the DB legacy-key non-duplication case (`active` key preserved, row count stays 1, mention maps to the legacy row id), re-admission idempotence (rows unchanged, 2 `NodeDeclared` events), preserved-case/accented edge endpoints, and the D2 invariant over admitted rows. `core` suite: 231 test files / 1879 tests passed, 0 failed; the 6 previously green files: 6 files / 55 tests passed; `test/no-generic-graph-mutation.test.ts`: 1 file / 15 tests passed; `tsc --noEmit`, `typecheck:kg` (869 files, 0 diagnostics), `typecheck:foundation` exit 0; `lint` exit 1 with only the 9 pre-existing max-lines keys (46/41 on `document-consolidation.ts`, unchanged from base). Advisory fixes applied: `stripStatusPrefix` now trims the remainder (`estado  x` -> `x`, pinned by a pure test) and `endpointNamed` uses `replaceAll` for the quoted key. No path outside the existing allowed edit surfaces was touched; no commit made by this worker.

**L5** — T2 blocker B2 (legacy-named rows in the log) and Lead decision D4 recorded verbatim:

```text
## Blocker B2 (S1/S3 unmet for legacy-named rows in the log)
Reproduction across versions on one shared DB: base code seeds a Stack with entities `["Active","José"]` -> rows `{name:"Active", identity_key:"active"}` and `{name:"José", identity_key:"josé"}`. Current code re-ingests a document with the same two entities plus relationship `Active -> José` (`RELATES_TO`, predicate `Deja sin efecto`) and throws:
`the edge endpoint "Active" is not declared by this log, so its row id cannot be resolved: ...`
with `WORK_EDGES []`, while base writes the edge (`written: 1`).
Cause: `declaredEndpoints` resolves log nodes by the canonical key (`activo`), but `declaredNodesByName` keys nodes by `node.name.toLowerCase()` (`declared-ids.ts:106-108`) and a pre-change node stores display `"Active"` -> `"active"`. Your legacy test created the legacy row through current code, whose D2 display becomes `"activo"`, so it masked the defect.

### Required fix — Lead decision D4 (endpoint lookup accepts the raw name key)
Entity admission already knows the D3 outcome (raw existing match vs canonical). Relationship endpoint resolution against the log must accept the endpoint's pre-change raw name key in addition to the canonical key: canonical first, raw-lowercased pre-change name key as fallback (and, when both exist, resolve to whichever node the log actually declares — the D3-winning entity). Never throw for an endpoint that resolved to an existing entity under D3; refuse only when no declared node matches either key. Keep `relationship.type`/`predicate` verbatim, do not rename or update the legacy row, and do not touch `identity/key.ts` or `db/schema.sql`.
```

Observed fix evidence: added the D4 DB regression to `packages/llmwiki-kg/ts/src/core/canonical-entity-admission.test.ts` seeding legacy `NodeDeclared` rows (`Active`/`active`, `José`/`josé`) through `createKgEmitter` and asserting `written === 1` with verbatim `type`/`predicate`; RED before D4: focused 3 files -> 1 failed / 23 passed of 24; GREEN after: 3 files / 24 tests passed (pure 12, existing-identity 1, admission 11). `core` suite: 231 test files / 1880 tests passed, 0 failed; the 6 previously green files: 6 files / 55 tests passed; `test/no-generic-graph-mutation.test.ts`: 1 file / 15 tests passed; `tsc --noEmit`, `typecheck:kg` (869 files, 0 diagnostics), `typecheck:foundation` exit 0; `lint` exit 1 with only the 9 pre-existing max-lines keys and no new violation. Implementation: `declaredEndpointByKeys` in `core/kg-events/declared-ids.ts` resolves candidate keys in order (canonical first, raw `deriveIdentityKey({ name })` fallback, D3-winning node id tie-break and last resort) and `declaredEndpoints` builds the candidate keys; the old `endpointNamed` quote-replacement helper was removed. Docs `stack-ontology.mdx` states the D4 fallback. No path outside the allowed edit surfaces (with `declared-ids.ts` added) was touched; no commit made by this worker.
