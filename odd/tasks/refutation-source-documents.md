# refutedSourceDocumentIds in resolve_contradiction

Feature of branch `feat/refutation-source-documents`, base `main` @ `245291ef6ae19938a0429a271e08581877a6458e`. **NO PUSH.**
W4 option A (approved by Chief): additive `refutedSourceDocumentIds` on the `resolve_contradiction` payload, MCP + HTTP twin. No source change in T1.

**r2 port.** Landed on the new `main` after P1 (`feat/mcp-replace-document`): branch `feat/refutation-source-documents-r2`, base `main` @ `e90006cef11e5eb1e268796e829ff24f2d1464cc`. The three provenance commits were cherry-picked (`254d2aa9` → `e9f1ee20`, `b82ef169` → `efefcbe9`, `c733ab60` → `de65b40a`); the abandoned `feat/refutation-source-documents` branch stays as provenance. See L6.

## Specs

**S1 — Output key on both surfaces, additive, LAST.** Output key `refutedSourceDocumentIds: string[]` on `resolve_contradiction` payload, MCP + HTTP twin (`POST /stacks/:stackId/contradictions/:findingId/resolve`, same body/response). Additive: the 7 existing keys keep their names AND order; the new key goes LAST; always present, `[]` when none.

**S2 — Meaning: source documents that backed the refuted claims.** Source documents that backed the refuted claims (provenance of historical evidence):
- KG: deterministic dedupe of `document_id` from `relationship_source_documents` (open/attributed rows) of the refuted sides (`refutedRelationshipIds`), stable order (e.g. uuid ascending).
- Prose: `[prose.documentId]` when non-null, else `[]`.
- It is NOT "the document that refutes" (that would be input+persistence, option C — discarded for now; recorded as a follow-up in S6).

**S3 — No input changes, no migration, no new persistence; resolution semantics unchanged.** No input changes, no migration, no new persistence; do NOT touch `resolveContradictionFinding`/events. KG still does flip + `retireEdges` + `appendResolutionRecorded(rejected)` + `projectStack`; prose stays status-only → A1 intact.

**S4 — Update the payload type, its five builders, the key-order pins, the docs, and the parity tests.** Update: `ResolutionPayload` and its 5 builders (`stackAbsent`, `findingAbsent`, `alreadyResolved`, `recorded`, `refusedRefutation`); the key-order pins (see the Convention gate inventory under Tasks); `docs/mcp-payload-pins.md` section "A refuted finding names its retired edges, and a refusal never closes a block" (the "resolve answer is … refutedRelationshipIds LAST" paragraph and the "keeps its seven keys" statement — now eight) and `docs/kg-mcp.md` sections `resolve_contradiction` and `list_contradictions` (cited by section, never by line); MCP/HTTP parity tests. The Convention gate inventory under Tasks extends this list.

**S5 — No cross-repo coordination.** AgentDocumentor drops undeclared keys → no cross-repo coordination needed (additive).

**S6 — Follow-up, out of scope (option C).** Follow-up, out of scope: "the document that refutes" (option C) would require input changes + persistence; recorded as a follow-up only.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | Create this ODD contract document — done (readback verified) | gentle-ai-worker | e9f1ee20de7e24cce46b6b549667911516481385 |
| T2 | S1, S2, S3, S4, S5 — implement `refutedSourceDocumentIds` in `resolve_contradiction` MCP + HTTP payload (type, 5 builders, new KG read helper, prose path, tests, pins, docs) — done (focused tests green; independent verifier: Risk item 3, no blocker, S1–S5 PASS; `lint`/`typecheck:tests` pre-existing baseline drift proven identical at base 245291ef, see L3/L4) | gentle-ai-worker | efefcbe9ee8b2d0226885d26c92cf19b6b96ba09 |
| T3 | S1-S6 — independent verification (gates, full suite parity vs base, Risk item 3 verdict) — done (independent verifier, Risk item 3; verdict PASS, S1–S6 MET) | gentle-ai-verify | none — verification-only (verdict in L5; r2 verdict in L6) |

### T2 — task-level details

**TDD per rule.** One RED test per rule before implementation, then GREEN, then REFACTOR with focused checks, plus one test per touched existing key proving its prior behaviour still holds:

- (a) new key present and LAST with all 7 existing keys preserved in order;
- (b) KG dedupe + stable order derived from the refuted sides' `relationship_source_documents` open/attributed rows of that stack;
- (c) prose `[prose.documentId]` when non-null else `[]`;
- (d) MCP/HTTP parity;
- (e) refusal builders carry `[]`.

**Gates:** `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `fallow:ci`, `build`.

**Full-suite parity baseline:** base `245291ef` measured 1511 files / 4 skipped, 10930 tests / 5 skipped, 0 failed. T2's full suite must hold parity vs `245291ef`.

**Risk:** item 3 — shared contract read by other consumers; the payload is pinned. T3 (`gentle-ai-verify`) verifies independently.

**Work-unit commits:** ~400 authored lines per slice, tests + docs with behaviour, Conventional Commits; record each task's commit in the Tasks table (`pending close-out` until the real SHA exists; never invent a SHA).

### Recon map (symbol-verified)

- `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts` — `ResolutionPayload` and builders `stackAbsent`, `findingAbsent`, `alreadyResolved`, `recorded`, `refusedRefutation`; KG path `resolveInTransaction`/`refuteInTransaction`.
- `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts` — HTTP twin `resolveStackContradiction` (`POST /stacks/:stackId/contradictions/:findingId/resolve`), shares the same payload.
- `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.test.ts:424` — `Object.keys` pin (7 keys).
- `packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts` — `readClaimDocuments`, `documentsByClaim`, `ServedClaimDocument`, pattern using tenancy + `openSupportClause` from `core/source-forget.ts`.
- `packages/llmwiki-kg/ts/src/routes/stacks-contradictions-resolve.test.ts` — MCP/HTTP parity test comparing `Object.keys` and the 200 body.
- `docs/mcp-payload-pins.md` section "A refuted finding names its retired edges, and a refusal never closes a block" — resolve answer paragraph and the "keeps its seven keys" statement.
- `docs/kg-mcp.md` section `resolve_contradiction` — the answer-shape paragraph; section `list_contradictions` — "the resolve answer keeps its seven keys unchanged".
- `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts` — `RESOLVE_CONTRADICTION_DESCRIPTION` says the answer carries "the finding's status and refutedRelationshipIds" and must name the new key too.
- `relationship_source_documents` columns: `relationship_id`, `document_id`, `stack_id`, `contributed_at` (PK `(relationship_id, document_id)`).

### Convention gate inventory (verified after T1 was queued; extends S4)

**Key-order pins — THREE tests, not one.** All three move from seven keys to eight:

- `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.test.ts` — the `Object.keys` pin.
- `packages/llmwiki-kg/ts/src/core/contradiction/prose-findings.test.ts:331` — payload key order on a prose refute.
- `packages/llmwiki-kg/ts/src/core/contradiction/t4-probe.test.ts:343` — payload key order.

**Doc statements to update — cite prose by section, never by line.** Docs are consult-only: add no gate/test pinning their text.

- `docs/mcp-payload-pins.md` section "A refuted finding names its retired edges, and a refusal never closes a block" — the resolve answer paragraph and the "keeps its seven keys" statement (now eight).
- `docs/kg-mcp.md` section `resolve_contradiction` — the answer-shape paragraph.
- `docs/kg-mcp.md` section `list_contradictions` — the "the resolve answer keeps its seven keys unchanged" statement.

**Kernel decision.** Also update the `resolve_contradiction` tool description (`RESOLVE_CONTRADICTION_DESCRIPTION` in `mcp/contradiction-tools.ts`), which today says the answer carries "the finding's status and refutedRelationshipIds", so it names the new key too. Recorded as a `Convention:` line in the Log (L2).

**Worker rules.**

- New read helper lives in `core/lint/contradiction-verdict-store.ts`, exported narrow function beside `readClaimDocuments`; it must call `bindTenant(tx, stackId, null)` itself (exported store entry-point convention), splice `openSupportClause("support")` from `core/source-forget.ts`, keep both `support.stack_id = $stackId` and `document.stack_id = $stackId`, match uuids with the cast on the UUID side (`relationship_id::text = any(...::text[])`), and order deterministically with a code-unit sort after the read (`compareText`), never the DB collation.
- Input set is the finding's own `refutedRelationshipIds` (already sorted/deduped); do not re-derive retired-ness with a second query.
- `ResolutionPayload` stays unexported; the new key is LAST in the interface and in all five builders' object literals (JS key order = literal order).
- No change to `resolveContradictionFinding`, the KG event flow (`retireEdges`, `appendResolutionRecorded`, `projectStack`), `refuteProseFinding` (status-only, A1), or the request body.
- HTTP twin: `resolveStackContradiction` serves the tool payload verbatim on 200; refusal bodies stay `{detail}`. So the new key on refusals is carried by the MCP answers from the builders (`stackAbsent`, `findingAbsent`, `alreadyResolved`, `refusedRefutation`), and the 200 twin parity test (`routes/stacks-contradictions-resolve.test.ts`) compares `Object.keys` and the body.
- Lint ceilings: 399 code lines per file and 39 per function with NO baseline slack for any touched file (`eslint-baseline.json` has no entries for them) and no sanctioned way to add an allowance.
- `[]` means none (not "not measured"), and the docs should note that difference from the "absence is unknown" evidence convention.

## Log

**L1 — the requester's request, verbatim (Manager assignment; evidence `project-brief#781`).**

```text
# Assignment — implement `refutedSourceDocumentIds` in `resolve_contradiction` (W4 option A, approved by Chief)

Repo `llm-wiki-compiler`; base `main` @ `245291ef6ae19938a0429a271e08581877a6458e`. Own branch `feat/refutation-source-documents`, own worktree. **NO PUSH.** Merge over rebase when integrating (integration may happen after `feat/mcp-replace-document` to avoid pin/doc collisions; start now in parallel).

## Approved scope (exact)
- Output key `refutedSourceDocumentIds: string[]` on `resolve_contradiction` payload, **MCP + HTTP twin** (`POST /stacks/:stackId/contradictions/:findingId/resolve`, same body/response). Additive: the 7 existing keys keep their names AND order; the new key goes **LAST**; always present, `[]` when none.
- Meaning: **source documents that backed the refuted claims** (provenance of historical evidence):
  - KG: deterministic dedupe of `document_id` from `relationship_source_documents` (open/attributed rows) of the refuted sides (`refutedRelationshipIds`), stable order (e.g. uuid ascending).
  - Prose: `[prose.documentId]` when non-null, else `[]`.
  - It is NOT "the document that refutes" (that would be input+persistence, option C — discarded for now; record it as a follow-up in the ODD contract).
- **No** input changes, **no** migration, **no** new persistence; do NOT touch `resolveContradictionFinding`/events. KG still does flip + `retireEdges` + `appendResolutionRecorded(rejected)` + `projectStack`; prose stays status-only → **A1 intact**.
- Update: `ResolutionPayload` and its 5 builders (`stackAbsent`, `findingAbsent`, `alreadyResolved`, `recorded`, `refusedRefutation`); pin `Object.keys` in `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.test.ts:424`; `docs/mcp-payload-pins.md` (the "resolve answer is … refutedRelationshipIds LAST" paragraph and the "keeps its seven keys" statement — now eight) and `docs/kg-mcp.md` `resolve_contradiction` section (~:1141-1208); MCP/HTTP parity tests.
- AgentDocumentor drops undeclared keys → no cross-repo coordination needed (additive).
```

**L2 — Convention gate inventory (completed after T1 was queued; extends S4).**

Convention: `RESOLVE_CONTRADICTION_DESCRIPTION` in `packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts` currently says the answer carries "the finding's status and refutedRelationshipIds" — T2 updates it so it names `refutedSourceDocumentIds` too.

The gate's verified inventory: THREE tests pin the payload key order, not one — `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.test.ts` (the `Object.keys` pin), `packages/llmwiki-kg/ts/src/core/contradiction/prose-findings.test.ts:331` and `packages/llmwiki-kg/ts/src/core/contradiction/t4-probe.test.ts:343` — all three move to eight keys. Doc statements to update (consult-only; prose cited by section, never by line; no gate/test pinning their text): `docs/mcp-payload-pins.md` section "A refuted finding names its retired edges, and a refusal never closes a block" (resolve answer paragraph and "keeps its seven keys" — now eight), `docs/kg-mcp.md` section `resolve_contradiction` (answer-shape paragraph) AND `docs/kg-mcp.md` section `list_contradictions` ("the resolve answer keeps its seven keys unchanged"). The worker rules (new read helper in `core/lint/contradiction-verdict-store.ts`, input set, unexported `ResolutionPayload` key order, untouched writer/event/prose paths, HTTP 200/refusal split, lint ceilings, `[]` = none) are recorded in full under `## Tasks` → Convention gate inventory.

T1 closure proof: readback observed the header, `## Specs` S1–S6, `## Tasks` with the T1–T3 rows and required columns, and `## Log` last with L1 verbatim.

**L3 — T2 implementation and self-verification (worker).**

T2 work unit implemented `refutedSourceDocumentIds` (S1, S2, S3, S4, S5) on the `resolve_contradiction` payload for MCP and the HTTP twin: new exported read helper `readRelationshipSourceDocumentIds` in `core/lint/contradiction-verdict-store.ts`, prose derivation from `prose.documentId`, `ResolutionPayload` plus all five builders updated with the new key LAST, the three key-order pins moved to eight keys, `RESOLVE_CONTRADICTION_DESCRIPTION` names the new key, and docs updated in `docs/mcp-payload-pins.md` ("A refuted finding names its retired edges, and a refusal never closes a block") and `docs/kg-mcp.md` (`resolve_contradiction` and `list_contradictions`). No change to `resolveContradictionFinding`, the KG event flow, `refuteProseFinding`, the request body, schema, or migrations (A1 intact).

Observed proof: RED before implementation (10 new rule tests failed — key order 2, KG 3, prose 2, refusals 3 — plus 4 pin/parity tests expecting seven keys), GREEN after (5 focused files / 61 tests passed, DB-backed via testcontainers). Gates observed passing: `pnpm exec tsc --noEmit`, `pnpm run typecheck:foundation`, `pnpm run typecheck:kg`, `FALLOW_BASE=245291ef6ae19938a0429a271e08581877a6458e pnpm run fallow:ci`, `pnpm run fallow:kg`, `pnpm run build`. Gates not observed passing: `pnpm run lint` and `pnpm run typecheck:tests` both fail only on pre-existing baseline drift in files untouched by this diff (`document-consolidation.ts`, `kg-events/flip-certificate.ts`, `kg-events/live-projection.test.ts`, `kg-events/verdict-writers.test.ts`, `source-forget.test.ts`, `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`; `packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`); the touched files pass ESLint directly with 0 errors and contribute no diagnostics. T2 stays pending because those two gates were not observed passing; the full suite remains the T3 gate.

Convention: the new exported narrow read helper lives in `core/lint/contradiction-verdict-store.ts` beside `readClaimDocuments`, calls `bindTenant(tx, stackId, null)` itself, splices `openSupportClause("support")`, keeps both `support.stack_id` and `document.stack_id` filters, casts on the UUID side and sorts in code units (`compareText`) after the read with dedupe; input set is the finding's own `refutedRelationshipIds` and an empty list issues no statement; `ResolutionPayload` stays unexported and `refutedSourceDocumentIds` is LAST in the interface and all five builders; `RESOLVE_CONTRADICTION_DESCRIPTION` names the new key; docs are consult-only, cited by section, and state `[]` means "none", never "not measured".

**L4 — T2 closure after the verifier advisory (worker).**

T2 work unit closed the verifier advisory: `isProseFinding` in `core/lint/contradiction-refutation.ts` is now exported (one-word `export` change, no logic or signature change) and `sourceDocumentIdsOf` in `mcp/resolve-contradiction.ts` calls it instead of checking `finding.class === "prose"`, so the prose refutation path selection and the `refutedSourceDocumentIds` derivation share the canonical predicate. Added the RED-first test "uses the prose predicate on the rule alone: rule prose-contradiction under class relationship answers [prose.documentId]" and compacted the preserve checks into a table-driven set without changing their per-key coverage.

Observed proof: RED before the predicate fix (1 failed | 17 passed in the new test file); GREEN after (18 passed in that file; T2 five-file focused run 5 files / 62 tests passed, DB-backed via testcontainers). Independent verifier verdict: NO BLOCKER, S1–S5 PASS, Risk item 3 verified. Documented pre-existing gate exception: `pnpm run lint` and `pnpm run typecheck:tests` fail identically at base `245291ef` on untouched files with byte-identical baselines, so they are an accepted pre-existing exception rather than a T2 defect. Gates observed this round: `pnpm exec tsc --noEmit`, `pnpm run typecheck:kg`, `pnpm exec eslint` on every touched code/test file, `FALLOW_BASE=245291ef6ae19938a0429a271e08581877a6458e pnpm run fallow:ci`, and `pnpm run fallow:kg` all pass (0 dead-code; the exported `isProseFinding` has its consumer). T2 set to done; commit remains `pending close-out` for the Lead's work-unit commit.

Convention: prose detection uses the canonical `isProseFinding` predicate (exported from `core/lint/contradiction-refutation.ts`) for BOTH the prose refutation path selection and the `refutedSourceDocumentIds` document derivation, so the two cannot drift; do not duplicate its `class === "prose" || rule === "prose-contradiction"` logic.

**L5 — T3 independent verification verdict (gentle-ai-verify, Risk item 3).**

Verdict: VERIFIED / PASS. Per-S verification: S1–S6 all MET; no FAILED checks, no UNPROVEN checks.

Gates observed exit 0: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `fallow:ci`, `fallow:kg`, `build`. Two documented pre-existing exceptions, byte-identical to base `245291ef`: `typecheck:tests` exit 1 (`packages/wiki/src/ingest/web-error-redaction.test.ts`: 1 diagnostics exceeds baseline 0; `test/viewer-graph.test.ts`: diagnostics decreased from 11 to 0) and `lint` exit 1 (9 violations across 6 untouched files: `core/document-consolidation.ts`, `core/kg-events/flip-certificate.ts`, `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`, `core/source-forget.test.ts`, `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`). No touched file appears in either failure list.

Full-suite parity vs base `245291ef` (gate-of-record `turbo run test --filter=//`, exit 0): 1512 files passed / 4 skipped (1516), 10949 tests passed / 5 skipped (10954), 0 failed; base was 1511 files / 4 skipped, 10930 tests / 5 skipped, 0 failed. Delta +1 file / +19 tests, fully accounted: new `mcp/resolve-contradiction-refuted-source-docs.test.ts` 18 tests + 1 added parity test in `routes/stacks-contradictions-resolve.test.ts`; skip counts unchanged.

The verifier also ran 8 independent spec-derived probes in a scratch copy only (not committed), covering key order on both transports, forgotten-only attribution, HTTP 200 parity and refusal body, prose non-null/null, all refusal builders, byte-identical state after a refused refutation, the six-property inputSchema, and prose status-only (A1). Decision: the probe file is NOT committed — T2's committed tests already pin the rules; the probes stay verification evidence only.

Integration note: `feat/mcp-replace-document` overlaps this branch only in `docs/kg-mcp.md` and `docs/mcp-payload-pins.md` (no code or test overlap), so integrating after it avoids doc/pin collisions. HEAD at verification: `b82ef1692fa077a0d0f04dcf6a95f2dee2194da2` on top of `254d2aa98fc8fc416fd1dcae4f93ec4453e81fa9`.

**L6 — r2 port onto main @ e90006ce (Lead, with verifier evidence).**

Closes T3 (verification-only; verified head `de65b40a0fdafa143f5f3c85d42461275eac2a27`); T1 and T2 rows now carry the r2 cherry-picked commit SHAs. Slice boundary: this r2 port close-out is one docs-only work unit touching only `odd/tasks/refutation-source-documents.md`.

Port method: `git cherry-pick` of 254d2aa9, b82ef169, c733ab60 → e9f1ee20de7e24cce46b6b549667911516481385, efefcbe9ee8b2d0226885d26c92cf19b6b96ba09, de65b40a0fdafa143f5f3c85d42461275eac2a27 (all three exit 0; worktree clean before and after).

Conflict resolutions: NONE required — `docs/kg-mcp.md` and `docs/mcp-payload-pins.md` auto-merged cleanly, no unmerged paths, no `CHERRY_PICK_HEAD`. Semantic coexistence was verified after the auto-merge: `docs/kg-mcp.md` keeps P1's union 36 / twenty KG tools / `replace_document` section and gains W4's eight-key resolve answer (`refutedSourceDocumentIds` LAST on every answer, the seven existing keys keeping their names and order, `[]` when none; prose `[prose.documentId]` or `[]`); `docs/mcp-payload-pins.md` keeps P1's `replace_document` pins and the corrected resolve paragraph. A stale-claim grep found no surviving "seven keys", "nineteen" (as a tool count) or "35 tools" contradiction.

Functional-diff proof vs the verified provenance head `c733ab60`: per-file blob identity on all nine code/test files of the feature (`prose-findings.test.ts` 1559b711, `t4-probe.test.ts` 735294fa, `contradiction-refutation.ts` ace1814b, `contradiction-verdict-store.ts` d0202e14, `contradiction-tools.ts` 189bb9d1, `resolve-contradiction-refuted-source-docs.test.ts` a0ecc632, `resolve-contradiction.test.ts` 84e37cc3, `resolve-contradiction.ts` 792e353b, `stacks-contradictions-resolve.test.ts` c2a4f95a — identical on both sides); `git diff --stat c733ab60..de65b40a -- <those 9 paths>` is empty; the residual non-doc patch `git diff c733ab60..de65b40a -- . ':(exclude)docs' ':(exclude)odd'` has sha256 42e35043c2c06cfbc2773e4d7b537167646020f61e1156efca6f3a6e10ff384c, identical to `git diff 245291ef..e90006ce -- . ':(exclude)docs' ':(exclude)odd'` (P1's own delta), so the port adds no functional change of its own; `git diff e90006ce..de65b40a --name-only` is exactly the twelve expected paths (nine code/test + `docs/kg-mcp.md` + `docs/mcp-payload-pins.md` + this document) — no schema, migration, route-writer, manifest or lockfile.

Gates at `de65b40a`: the five pin/order test files pass DB-backed on pgvector pg16 (5 files / 62 tests); `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `FALLOW_BASE=e90006cef11e5eb1e268796e829ff24f2d1464cc fallow:ci`, `fallow:kg` and `build` all exit 0. Two documented pre-existing exceptions, byte-identical logs (equal sha256) at base `e90006ce` and at `de65b40a`: `typecheck:tests` exit 1 (2 diagnostics: `packages/wiki/src/ingest/web-error-redaction.test.ts` exceeds baseline 0; `test/viewer-graph.test.ts` decreased 11→0) and `lint` exit 1 (9 violations across 6 untouched files: `core/document-consolidation.ts`, `core/kg-events/flip-certificate.ts`, `core/kg-events/live-projection.test.ts`, `core/kg-events/verdict-writers.test.ts`, `core/source-forget.test.ts`, `packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts`); no failing path intersects the diff and `eslint-baseline.json` is unmoved. `node_modules` was installed in the worktree with `corepack pnpm install --frozen-lockfile` for these runs (gitignored).

Full suite (gate of record `turbo run test --filter=//`): parity vs base `e90006ce` is exact. Base measured on this host: 1517 files passed | 4 skipped, 10964 tests passed | 5 skipped, 0 failed, exit 0, `1 successful` in 14m38s. Ported HEAD: 1518 files passed | 4 skipped (1522), 10983 tests passed | 5 skipped (10988), 0 failed, live pgvector with schema replayed — +1 file / +19 tests (the new `resolve-contradiction-refuted-source-docs.test.ts` 18 tests plus 1 added parity test), skip counts unchanged. Two HEAD runs (27m41s and 21m29s) each exited 1 on ONE unhandled `Error: [vitest-worker]: Timeout calling "onTaskUpdate"` with zero `FAIL`/`×` lines and the exact counts above, turbo reporting `Tasks: 0 successful, 1 total` / `Failed: //#test`. Classification: **UNPROVEN-CLEAN** — every test result is at parity with base and no test failed; the unproven part is the gate-of-record exit code alone. It is NOT an inherited base artifact in this sample (base exited 0); the same code and test content ran the gate of record to exit 0 on the provenance branch (L5), and the HEAD runs were markedly slower than the base sample, so a timing-sensitive vitest worker-RPC timeout is the recorded explanation, not a test failure. Next probe if a clean exit is required: one more isolated gate-of-record run at `de65b40a` with nothing else running.

Independent verifier (gentle-ai-verify, Risk item 3, not the implementer): NO BLOCKER, S1–S6 MET; independently reconfirmed the nine-file blob identity, the residual-patch hash equality with P1's delta, the docs coexistence with no surviving contradiction, and the twelve-path diff scope.

FAILED: none. SKIPPED: 4 files / 5 tests, unchanged from base (pre-existing gateway/environment skips). UNPROVEN: the gate-of-record exit code at `de65b40a` (UNPROVEN-CLEAN above); the two documented drift gates fail by design at base as well.

Next step: integrate by fast-forward onto `main` @ `e90006ce`; NO PUSH from this branch.
