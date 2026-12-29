# refutedSourceDocumentIds in resolve_contradiction

Feature of branch `feat/refutation-source-documents`, base `main` @ `245291ef6ae19938a0429a271e08581877a6458e`. **NO PUSH.**
W4 option A (approved by Chief): additive `refutedSourceDocumentIds` on the `resolve_contradiction` payload, MCP + HTTP twin. No source change in T1.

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
| T1 | Create this ODD contract document — done (readback verified) | gentle-ai-worker | pending close-out |
| T2 | S1, S2, S3, S4, S5 — implement `refutedSourceDocumentIds` in `resolve_contradiction` MCP + HTTP payload (type, 5 builders, new KG read helper, prose path, tests, pins, docs) | gentle-ai-worker | pending close-out |
| T3 | S1-S6 — independent verification (gates, full suite parity vs base, Risk item 3 verdict) | gentle-ai-verify | pending close-out |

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
