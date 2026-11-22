# lint-resolution-store

Feature: a human-resolution mechanism for `HIGH` threat findings, so a blocked ingest can be justified or rejected and that decision survives later compilations.
Branch: `feat/lint-resolution-store`. Scope owner: Lead. Read this document up to `## Log` before starting any task.

## Specs

### S1 — The user is always asked

"A `HIGH` is generally a contradiction error. A future mechanism will cover all cases, but **regardless, the user is always asked**."

Every `lintVerdict(findings).decision === "review"` must produce a **resolvable pending record**, whether or not the findings are contradictions. A `HIGH` with no contradiction pair is still blocked, still asked, and is resolvable by its own stable identity (S7 fallback).

### S2 — Justify commits

"If the human justifies, it commits."

Justifying a pending record commits the artifact that was held when the ingest was blocked. The commit happens exactly once per token; a second justify of the same token is refused, not re-committed.

### S3 — Reject does not commit, and names the change

"If not, it does not commit and the response **names what must change for that document to pass**."

The reject response carries, per finding, the text naming what must change for that document to pass. Nothing is written to the wiki.

### S4 — The justification arrives out of band

"The justification may arrive \"via api or mcp\" — so it cannot be a held-open transaction."

The blocked ingest must **close every connection and return a token**. No transaction, no lock and no open database handle may survive the blocked response. The pending record is durable on disk before the response is written, so a process restart cannot lose it.

### S5 — A resolved contradiction stays resolved across other sources

"**A resolved contradiction must not be reported again by future compilations of OTHER sources.** The human suggested \"maybe a field that helps this\"."

An acceptance recorded for a contradiction key suppresses that same contradiction when a later ingest of a different source re-detects it, for as long as its evidence fingerprint (S10) is unchanged.

### S6 — Stable wiki finding identity

KG stamps `kgf:` + 16 hex of sha256 over `[stackId, rule, class, subject, message, occurrence]` (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:41-51`, `:71-82`). Wiki findings have no id at all today (`packages/wiki/src/linter/types.ts:9-28`). Add the mirror image:

- prefix `wf:`, 16 hex characters;
- canonical input `JSON.stringify([stackId, rule, severity, file, message, line ?? null, entityType ?? null, occurrence])`;
- `occurrence` counts prior findings with an identical content tuple, in report order, exactly as `stampFindingIds` does;
- `threat` is deliberately **excluded**: it is derived from severity or overridden, and an override change must not change identity;
- identity is **computed at stamping time**, never stored by a rule. The linter stays report-only (S11).

### S7 — A contradiction key distinct from the finding id

The finding id is per-occurrence. The human's S5 needs identity of the **contradiction**, canonical regardless of which document produced it or in what order:

- a finding may optionally carry `contradiction?: Contradiction`, where `Contradiction = { sides: readonly [Side, Side] }` and `Side = { identity: string; evidence: readonly string[] }`;
- `contradictionKey = "cck:" + sha256(JSON.stringify(sorted([sideA.identity, sideB.identity]))).slice(0, 16)` — **the two sides sorted**, so ingesting A-then-B and B-then-A yield the same key;
- **fallback:** a `HIGH` with no `contradiction` resolves on its finding id;
- a test must prove ingestion order does not change the key, and that the contradiction key is never equal to any finding id.

### S8 — Durable pending record with a token

A blocked ingest writes `.llmwiki/pending-resolutions/<token>.json` holding:

- `token`, `stackId`, `createdAt`, `expiresAt`, `status` (`pending` | `resolved` | `rejected` | `expired`);
- `resolutionKey` (S7) and the stamped finding identities it covers;
- the **held artifact** serialized — the prepared write, not the source document and not the compiled pages (`StoredWikiWrite` = `{ input, slug, writeStatus }`, `packages/wiki/src/dimensions/wiki/store-dimension.ts:31-34`), which is plain JSON;
- the remediation payload (S9).

### S9 — Remediation text per finding

"What is wrong" and "what to change" are different fields. Each pending finding carries `whatIsWrong` and `whatMustChange`, and the two are never the same string. Today's message is neither actionable nor per-finding: `INGEST_BLOCKED_BY_THREAT_MESSAGE = "ingest blocked: a high threat requires human review"` (`packages/wiki/src/dimensions/coordinator.ts:194-196`). That constant stays as the error's own message; the per-finding remediation is additional structured data.

### S10 — Staleness by evidence fingerprint

An acceptance records the evidence fingerprint it covered: `sha256 over JSON.stringify(sorted(union of both sides' evidence identities))`. **If that set changes, the acceptance is stale and the finding re-reports.** Without this, one accept permanently silences a growing contradiction.

### S11 — Constraints that must not be broken

- "Report-only linters stay incapable of writing. The linter classifies; the ingest enforces." No rule, no linter module and no stamping function writes to disk.
- "`LintVerdict<T>` already makes blocked-without-cause a type error (`readonly [T, ...T[]]` for `review`). Keep that property."
- Nothing in this feature may import across the `wiki` <-> `kg` boundary (`pnpm run lint` enforces it).
- The dimension protocol already separates `prepare` from `commit` (`packages/wiki/src/dimensions/types.ts:61-64`, `:111-136`; `store-dimension.ts:325-352`). Holding a `PreparedWrite` and committing it later satisfies S4 and S2 **without re-running the compile** — the LLM is non-deterministic and a re-run would commit an artifact the human never saw. **Do not re-run compile on justify.**

### S12 — Expiry

An unresolved pending record must not leak. Past `expiresAt` it is discarded, and the document requires re-ingest. Default TTL 24 h, overridable by env var `LLMWIKI_PENDING_RESOLUTION_TTL_MS`, following the constants convention at `packages/wiki/src/utils/constants.ts:252-560`.

### S13 — Named gaps (do not silently skip, do not overclaim)

- **The file-authority ingest path has no gate at all.** `packages/wiki/src/services/ingest/service.ts:302` is `if (authority.kind === "file") return await ingestAsFiles(root, input);` and `ingestAsFiles` (`service.ts:228-232`) projects straight through `projectSourceMarkdown` with no classification. **Out of scope for this feature, named explicitly:** covering it means building a classification stage on a path that has none — that is the future contradiction engine's work, not this store's. It must be reported in the closing result with its `path:line`.
- **KG enforces nothing today.** "`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:85-91`" says the decision is COMPUTED AND NOT ENFORCED — "this dimension reports its decision and enforces nothing". Do not claim KG enforcement you did not build. KG is extended only if it fits the same seam; otherwise it is named as an open gap.
- **`accept_finding` already exists as a deliberate no-op stub** (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:5-44`): "This unit has no acceptance store yet, so it never accepts anything… it writes nothing". It is KG-scoped, takes only `stackId` + `findingId`, and **recomputes** the report — the opposite of S11's hold-and-commit. This feature does **not** change it. The wiki-side store is the natural future backend for that stub; name that follow-up, do not fake it.
- The pending-record token identifies the held artifact; the **acceptance is keyed on `resolutionKey` (S7)**, not on the token and not on the finding id. Both requirements are satisfied by taking the token on the wire and persisting under the contradiction key.

## Tasks

One line per task: ID, linked specs, route, commit.

- T1 — stable wiki finding identity `wf:` + stamping | S6 | worker | `feat(lint): stamp stable wiki finding identities`
- T2 — contradiction sides, order-independent `cck:` key, fallback | S7, S1 | worker | `feat(lint): derive order-independent contradiction keys`
- T3 — durable pending-resolution store, token, TTL expiry | S8, S12 | worker | `feat(ingest): persist pending resolutions with a token and TTL`
- T4 — acceptance store keyed on contradiction key, evidence fingerprint, staleness | S10, S5 | worker | `feat(ingest): record acceptances with an evidence fingerprint`
- T5 — per-finding remediation payload (`whatIsWrong` / `whatMustChange`) | S9 | worker | `feat(lint): add per-finding remediation text`
- T6 — coordinator wiring: hold the prepared write, persist the pending record, close connections, return the token | S1, S4, S11 | worker | `feat(ingest): hold the prepared write when a HIGH blocks ingest`
- T7 — resolution surface over API and MCP: list, justify (commits the held artifact), reject (names the change) | S2, S3, S4, S11 | worker | `feat(ingest): expose justify and reject over api and mcp`
- T8 — suppression of an accepted contradiction across other sources while the fingerprint holds | S5, S10 | worker | `feat(ingest): suppress resolved contradictions across sources`
- T9 — docs, help text, and the named gaps S13 | S13, S9 | worker | `docs: document the HIGH resolution flow and its named gaps`

## Log

### L1 — the human's request, verbatim

- A `HIGH` is generally a contradiction error. A future mechanism will cover all cases, but **regardless, the user is always asked**.
- If the human justifies, it commits. If not, it does not commit and the response **names what must change for that document to pass**.
- The justification may arrive "via api or mcp" — so it cannot be a held-open transaction.
- **A resolved contradiction must not be reported again by future compilations of OTHER sources.** The human suggested "maybe a field that helps this".

### L2 — the assignment's task chain, verbatim

1. **Stable finding identity for wiki findings.** KG has `findingsId = "kgf:" + 16 hex sha256` over `[stackId, rule, class, subject, message, occurrence]`. Wiki has none. Without stable identity, a justification approves a string the next run produces differently.
2. **A contradiction key distinct from `findingId`, and this is the hard part.** `findingId` is per-occurrence; the human's third requirement needs identity of the CONTRADICTION, canonical regardless of which document produced it or in what order. **Hash the two conflicting sides sorted, so ingesting A-then-B and B-then-A yield the same key.** An order-dependent key produces either a duplicate re-report or a false "already resolved" — both silent.
3. **Durable pending record with a token.** Holds the compiled artifact (the prepared pages), closes every connection, returns the token. No transaction waits on a human.
4. **Resolution surface over API and MCP**: justify (with a motive) or reject. Keys on the contradiction key, not the finding id.
5. **Commit the held artifact on justify.** Do NOT re-run the compile: the LLM is non-deterministic and re-running would commit an artifact the human never saw.
6. **Remediation text per finding.** "What is wrong" and "what to change" are different fields. The current message `INGEST_BLOCKED_BY_THREAT_MESSAGE` is neither actionable nor per-finding.
7. **Staleness field — the human's "campo que ayude".** An acceptance must record the evidence fingerprint it covered (the set of source/assertion identities present at acceptance). **If that set changes, the acceptance is stale and the finding re-reports.** Without this, one accept permanently silences a growing contradiction — an accept that outlives its justification.
8. **Expiry.** An unresolved pending record must not leak; TTL then discard, with the document requiring re-ingest.

### L3 — verified evidence, gathered before the first write

- The gate is `packages/wiki/src/dimensions/coordinator.ts:234-237`: `const verdict = lintVerdict(findings); if (verdict.decision === "review") { ... throw new IngestBlockedByThreat(verdict, runReportsOf(runs)); `. `IngestBlockedByThreat` is `coordinator.ts:177-191`. The assignment cited `:632-639` and `:211-212`; the verified locations are `:234-237` and `:194-196`.
- `packages/foundation/src/lint-threat.ts`: `Threat = "HIGH" | "MEDIUM" | "LOW"` (:58), `ThreatBearing = { severity, threat? }` (:105-108), `threatOf` (:121-122), `threatForSeverity` (:76-89) returns MEDIUM for both warning and error — so no production rule emits HIGH today, confirmed.
- Wiki finding shape: `LintResult { rule, severity, file, message, line?, entityType?, threat? }` at `packages/wiki/src/linter/types.ts:9-28` — **no id field**.
- `stampFindingIds` and `deriveFindingId` at `packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:41-51` and `:71-82`; prefix `kgf:`, length 16.
- `PreparedWrite { unchanged, handle }` at `packages/wiki/src/dimensions/types.ts:61-64`; the handle is `StoredWikiWrite { input, slug, writeStatus }` at `packages/wiki/src/dimensions/wiki/store-dimension.ts:31-34`; `commit(prepared, scope)` at `store-dimension.ts:325-352` commits source document and page row and defers `artifactPath` to `afterCommit`.
- The ungated file path: `packages/wiki/src/services/ingest/service.ts:302` and `ingestAsFiles` `:228-232`.
- `accept_finding` no-op stub: `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:5-44` and `:561-583`.
- Existing local-state conventions under `.llmwiki/`: `curated-links.json` (`packages/wiki/src/compiler/curated-links-store.ts`), `pending-embeddings.json` (`packages/wiki/src/utils/pending-embeddings.ts`), the job registry (`packages/wiki/src/services/ingest/jobs/registry.ts`), atomic write helpers (`packages/wiki/src/utils/atomic-write.ts`), lock file (`packages/wiki/src/utils/lock.ts`).
- Tool-registration test `test/mcp-server.test.ts:71-91` asserts an **exact** sorted tool-name list, so any new MCP tool fails it until the list is updated.

### L4 — architecture decisions taken by the Lead

- The pending token identifies the held artifact; the acceptance is keyed on the contradiction key. This resolves the assignment's requirements 3 and 4 without a second identity.
- Identity and key derivation live in `packages/wiki/src/linter/` as pure functions, so the linter stays report-only.
- Two stores, not one: pending resolutions (transient, TTL) and acceptances (durable, fingerprinted). They have different lifetimes and different writers.
- KG is **not** extended: its enforce-nothing stance is documented, and `accept_finding` stays the honest no-op it is. Named as an open gap in S13.
- The `authority.kind === "file"` path is **not** covered here and is reported as an explicit out-of-scope gap with its `path:line`.

### L5 — verified delivery evidence

| Task | Commit | Subject |
| --- | --- | --- |
| T0 | 0150b168 | docs(odd): add lint-resolution-store feature document |
| T1 | 66961005 | feat(lint): stamp stable wiki finding identities |
| T2 | fa762752 | feat(lint): derive order-independent contradiction keys |
| T3 | f179664d | feat(ingest): persist pending resolutions with a token and TTL |
| T4 | 6b479be6 | feat(ingest): record acceptances with an evidence fingerprint |

- Correction: `pnpm run lint` caught a 40-line test arrow at T3's `pending-store.test.ts:160`. It was fixed at the source in 92189373 without any `eslint-disable`; the ratchet cannot record a new allowance, so no rebaseline was attempted.
