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
| T5 | 65f948dc | feat(lint): add per-finding remediation text |
| T6a | 42a7f386 | feat(ingest): hold the prepared write when a HIGH blocks ingest |
| T6b | d92e6bc8 | feat(ingest): persist a pending resolution when ingest blocks |
| T7a | 6451010b | feat(ingest): justify commits the held artifact and reject names the change |
| T7b | 87eb7bed | feat(ingest): expose justify and reject over api and mcp |
| T8 | a3b9d327 | feat(ingest): suppress resolved contradictions across sources |
| T3 fix | 92189373 | fix(test): split an over-long pending-resolution test |
| T9 | 11e962bc | docs: document the HIGH resolution flow and its named gaps |
| T9 fix | 87b8181f | fix(test): align the mcp tool inventory with the resolution tools |

- Correction: `pnpm run lint` caught a 40-line test arrow at T3's `pending-store.test.ts:160`. It was fixed at the source in 92189373 without any `eslint-disable`; the ratchet cannot record a new allowance, so no rebaseline was attempted.

### L6 — named gaps carried forward

Each gap below was re-read at T9 and its CURRENT `path:line` is the one written here. The
`## Specs` S13 citations above are the ones the specs were accepted with; three of them moved
(`service.ts:302` -> `:521`, `:228-232` -> `:417`, `accept-finding.ts:5-44` -> `:49-55`), and the
specs are left as written rather than reflowed. `docs/high-threat-resolutions.md` states the same
three gaps with the current lines, so the public claim and the internal record agree.

1. **The file-authority ingest path has no gate and no suppression.**
   `packages/wiki/src/services/ingest/service.ts:521` is
   `if (authority.kind === "file") return await ingestAsFiles(root, input);`, and `ingestAsFiles`
   is `service.ts:417`. That path projects through `projectSourceMarkdown` with no classification,
   so it has no `lintVerdict`, no hold and no suppression filter. Classifying it is the future
   contradiction engine's work. Pinned as deliberately unchanged by
   `packages/wiki/src/services/ingest/resolution-hold.test.ts:343-357` ("the file-authority ingest
   path (S13 gap, deliberately unchanged)").
2. **KG enforces nothing today, and that is deliberate.**
   `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:85-91` reads "COMPUTED AND NOT ENFORCED",
   and says why: the graph's earliest commit precedes classification, so a refusal at
   `finishCompile` would leave rows committed under a refusal. This feature did not extend KG and
   does not claim KG enforcement.
3. **`accept_finding` remains a deliberate no-op stub with no acceptance store.**
   `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:49-55` is the section "No store, no write
   (S28)": no table, no column, only `select`s, and a refusal on every request it is asked today.
   It is unchanged by this feature. The wiki-side acceptance store
   (`.llmwiki/acceptances.json`, `packages/wiki/src/services/resolution/acceptance-store.ts`) is
   the natural future backend for that stub — it is NOT wired to it, and that wiring is follow-up,
   not delivered work.

Carried with the three: **no production lint rule emits `HIGH` yet.** `threatForSeverity`
(`packages/foundation/src/lint-threat.ts:89-96`) maps `info -> LOW` and both `warning` and
`error -> MEDIUM`, and says so at `:79-80` ("`error` deliberately does NOT map to `HIGH`"). The
mechanism is live and unexercised by any shipped rule: it is proven by fixtures and integration
tests, so a reader must not conclude that a `HIGH` exists in the tree today.

### L7 — status

One line per spec. `covered` means implemented and pinned by a test; `covered-in-part` means
delivered with a named part left open; `not-covered` would mean undelivered. No spec is
`not-covered`.

| Spec | Status | Evidence |
| --- | --- | --- |
| S1 — the user is always asked | covered | `blockOnVerdict` holds on every `review` (`packages/wiki/src/dimensions/coordinator.ts:619-646`); the `wf:` fallback key (`packages/wiki/src/linter/contradiction-key.ts:130-133`); `review-hold.test.ts:281-306`, `resolution-hold.test.ts:256-301`, `resolution-actions.test.ts:268`, `suppression.test.ts:393` |
| S2 — justify commits, exactly once | covered | `justifyPendingResolution` (`packages/wiki/src/services/resolution/resolution-actions.ts:376-397`), one acceptance per key then `resolved` (`:410-431`); `resolution-actions.test.ts:238-330`, `api-resolutions.test.ts:264`, `mcp/resolutions.test.ts:205-231` |
| S3 — reject does not commit and names the change | covered | `rejectPendingResolution` (`resolution-actions.ts:442-458`) and `REJECT_NEXT_STEP`; per-finding text from `packages/wiki/src/linter/remediation.ts:376`; `resolution-actions.test.ts:331`, `api-resolutions.test.ts:293-306`, `mcp/resolutions.test.ts:233` |
| S4 — the justification arrives out of band | covered | record durable BEFORE the throw, handles discarded after (`coordinator.ts:632-646`); `packages/wiki/src/services/resolution/pending-store.ts` owns the file; routes `packages/api/src/host/api-resolutions.ts:198-215`, `:271-280`; MCP transport `packages/wiki/src/mcp/resolution-tools.ts:72-99`; `review-hold.test.ts:297`, `resolution-hold.test.ts:257-289` |
| S5 — a resolved contradiction stays resolved across other sources | covered | `packages/wiki/src/services/resolution/suppression.ts:51-88`, wired at `packages/wiki/src/services/ingest/service.ts:568`; `suppression.test.ts:314-330`, `:353`, `:380`, `:417`; `review-hold.test.ts:333-357` |
| S6 — stable wiki finding identity | covered | `packages/wiki/src/linter/finding-id.ts:136-175` (`wf:` + 16 hex, `threat` excluded); `finding-id.test.ts:35-75` |
| S7 — a contradiction key distinct from the finding id | covered | `contradiction-key.ts:110-133` (`cck:` over the SORTED identities, `wf:` fallback); `contradiction-key.test.ts:56-104` |
| S8 — durable pending record with a token | covered | `packages/wiki/src/services/resolution/types.ts` (`PendingResolution`, held artifact = `StoredWikiWrite`), `pending-store.ts`; `pending-store.test.ts:143-181`, `resolution-hold.test.ts:402` |
| S9 — remediation text per finding | covered | `packages/wiki/src/linter/remediation.ts:376` (`FindingRemediation` with `findingId` / `whatIsWrong` / `whatMustChange`), carried on the record; `remediation.test.ts:75-122` |
| S10 — staleness by evidence fingerprint | covered | `contradiction-key.ts:165-168` (`ev1:` over the sorted, deduped union), `acceptance-store.ts:209` (`live` / `stale` / `absent`), compared stored-versus-current at `suppression.ts:69-88`; `acceptance-store.test.ts:149`, `suppression.test.ts:330`, `resolution-actions.test.ts:255` |
| S11 — the constraints that must not be broken | covered | the linter modules this feature added import `node:crypto` and local types only (`finding-id.ts:60-62`, `remediation.ts:49-50`); no wiki↔kg import was added; justify replays the held write through `commit` (`packages/wiki/src/services/ingest/service.ts:353-365`) and prepares nothing (`resolution-actions.test.ts:239`); `LintVerdict<T>` untouched |
| S12 — expiry | covered | `packages/wiki/src/utils/constants.ts:480-492` (env var, 24 h default), `pending-store.ts:191-196` (parse + fallback), `:460-478` (sweep, `isExpired`), swept at ingest start (`service.ts:389`, `:496`); `pending-store.test.ts:193-220`, `resolution-actions.test.ts:352`, `resolution-hold.test.ts:327` |
| S13 — named gaps | covered-in-part | all three gaps named with verified `path:line` (L6, and `docs/high-threat-resolutions.md`); the file-authority path is named and pinned, not closed (`resolution-hold.test.ts:343-357`); KG enforcement and `accept_finding` are deliberately untouched. Naming is delivered; the three gaps themselves stay open by design |

Docs delivered with this task: `docs/high-threat-resolutions.md` (new, the flow end to end),
`docs/guides/http-ingest-jobs.mdx` (the 409 and the three routes), `docs/guides/mcp-agent-integration.mdx`
(the two new tools, the structured refusal, the corrected counts),
`docs/configuration/environment-variables.mdx` (`LLMWIKI_PENDING_RESOLUTION_TTL_MS`),
`docs/kg-mcp.md` and `docs/kg-mcp-stdio-entrypoint.md` (16 wiki tools, 21 in the union), `README.md`.
One route list that had become incomplete was repaired where it lives:
`packages/api/src/host/api.ts:2-8`.

### L8 — gate of record

- `corepack pnpm exec turbo run test --filter=//` on 87b8181f: EXIT=0, `Tasks: 1 successful, 1 total`, `Cached: 0 cached`, 7m36s.
- `Test Files 1038 passed | 5 skipped (1043)`, `Tests 7550 passed | 12 skipped (7562)`, 0 failed.
- Delta accounted: the stated baseline 1027 files / 7430 tests + 1 test from pre-existing commit 9793bf4b = 1027 / 7431 at the head this feature started from; this feature added 11 test files and 119 tests (11 new files + test/mcp-server.test.ts modified) = 1038 / 7550. Zero residual.
- `packages/llmwiki-kg/ts/src/core/jev/vendor-contract.test.ts` reported SKIPPED (7 tests) naming TYPESAFE_API_KEY: the vendor contract is UNVERIFIED in this run, as intended. CI must never be given that key.
- Follow-ups NOT closed here: `test/mcp/stdio-self-served-kg.test.ts:348` test title and `test/mcp/mcp-auth-policy.test.ts:28` comment still say "19-name"; `.github/scripts/docker-images-check.sh` was not executed (needs a Docker image build); `packages/wiki/src/mcp/server.ts` `instructions` does not mention the two new tools.
