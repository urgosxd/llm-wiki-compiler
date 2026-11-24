# drop-false-citations

Delete documentation citations that are measurably false, proven false by reading both ends. Delete, do not repair, do not migrate, do not renumber.

Branch `chore/drop-false-citations`, base `578e3729`.

## Specs

S1. Delete every in-scope line citation (`file.ts:NNN`) that is measurably false. Do not repair it, do not migrate it to a `@cite-anchor`, do not renumber it. Delete is the only permitted action.

S2. A citation may be deleted only after it is PROVEN false by reading the construct at BOTH ends: where the prose claims the fact lives, and where the relevant code actually lives. Never by pattern, never by regex, never by offset. Two prior units deleted by offset and were wrong both times.

S3. For each deletion record four things: the sentence, the cited target, the construct actually at that target, and where the construct really is.

S4. Never substitute a correct number. Delete the citation and leave the sentence standing without it. "A sentence with no citation invites verification; a sentence with a false one prevents it." Renumbering is what rots.

S5. In `docs/openapi/ingest.openapi.json` the schema carries `x-source` on every node and a pin asserts that. For a false citation there, keep the `path` (verifiable and true) and remove the `line` / line-range (false). Do not remove `x-source` wholesale, and do not weaken the pin to vacuum: if a pin asserts every node has a path, that pin must still pass and must still mean something.

S6. Out of scope. Do not touch: `docs/high-threat-resolutions.md` (fully migrated to anchors at 578e3729, zero line citations over 55 anchors, resolving, orphans already retired — editing it undoes that migration); the 971 remaining citations across 13 other documents (that is the next unit, do not sweep them); any citation the anchor mechanism already resolves; code behaviour, types, schemas, served strings, OpenAPI paths or schemas (prose and comments only); `eslint-baseline.json` (never hand-edited).

S7. `citations.test.ts`, `kg-mcp-citations.test.ts`, `anchor.test.ts` and `prose-citations.test.ts` may change when a count pin now counts fewer citations. Lowering a cap to match reality is correct. Raising a cap, or deleting a pin to make a run green, is a lie: if that is the only way forward, stop and report.

S8. Gate of record, alone on the host: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` with `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. Base is 1108 files / 8101 tests at 578e3729; report the delta and account for every file and every test.

S9. Nothing committed after the gate. Do not commit pending-resolution rows or any store. Push and merge are not ours.

S10. `pnpm run lint` is red at base in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`, byte-identical to base and absent from the baseline. Not ours: do not fix, do not baseline, name it in the handoff.

S11. `vendor-contract.test.ts` SKIPs without `TYPESAFE_API_KEY`. That is UNVERIFIED, not passed. CI must never hold that key.

S12. Report the populations, not the vibes. For each of the four in-scope populations: the command, the count measured, the count deleted, and the count deliberately left with the reason. Prior counts are claims, not evidence; our own measurement wins, and we say so when it differs.

## Tasks

T1 — Measure all four populations read-only and record the commands with their counts. Route: read-only (no edit surfaces). Commit: none.
T2 — Delete proven-false citations in `docs/ingest-api-contract.md`. Specs: S1-S4, S12. Commit: `2b8e32fa` (20 deletions, 316 read at both ends, 296 true and left, 38 ambiguous and left; pins 74/74 before and after; no pin edited).
T3 — Delete proven-false `line`/`line-range` members in `docs/openapi/ingest.openapi.json`, keeping `x-source.path`. Specs: S1, S2, S3, S5, S12. Commit: pending.
T4 — Adjust count pins in the four cited test files downward to measured reality, or report why not. Specs: S7. Commit: pending.
T5 — Gate of record alone on the host, delta against 1108 files / 8101 tests. Specs: S8, S9, S10, S11. Commit: pending.

## Log

L1 (user request, verbatim):

```text
Project assignment for branch chore/drop-false-citations:

Create `odd/tasks/drop-false-citations.md` per ODD, then **DELETE every citation that is measurably false**, on a feature branch, gate alone, hand off. Do not repair, do not migrate, do not renumber. **Delete.**

## Why

`main` is `578e3729`. Documentation cites `file.ts:NNN` and two kinds of citation are false: ones that were **wrong from birth** (never pointed at what they claimed, not even on the commit that introduced them) and ones that **drifted** since. **A false citation is worse than no citation** — it transfers authority to the wrong place and the reader stops checking. The anchor mechanism (`// @cite-anchor: <id>` → prose cites `file.ts#<id>`) now exists at `578e3729` and is proven, but only `docs/high-threat-resolutions.md` is fully migrated. Everywhere else, false citations must simply go.

## IN SCOPE — four populations, all inherited and all UNTRUSTED. RE-MEASURE each before editing.

1. **10 wrong-from-birth** between `docs/ingest-api-contract.md` and `packages/api/src/host/api.ts` (prior measurement from `odd/tasks/stale-prose-repair.md`).
2. **104 drifted** across those same two files.
3. **78 wrong-but-green of 237** in `docs/openapi/ingest.openapi.json` — citations at or past a touched file's first anchor marker, which passed the old "the line has text" rule while naming the wrong construct.
4. **The 28 stale** left by merges: 14 in `docs/high-threat-resolutions.md` (NOTE: that document is migrated and its anchors resolve — see the exclusion below) and 42 in `ingest-api-contract.md`.

**These counts are prior claims, not evidence. Every one must be reproduced by your own command before you touch a line, and you must report the command next to the number. If your number differs, yours wins and you say so.**

## OUT OF SCOPE — do not touch

- **`docs/high-threat-resolutions.md`**: fully migrated to anchors at `578e3729`, zero line citations over 55 anchors, resolving. **Its orphans were already retired.** Editing it undoes today's migration.
- **The 971 remaining citations across 13 documents.** They are the *next* unit. Do not sweep them.
- **Any citation the anchor mechanism already resolves.**
- **Code behaviour, types, schemas, served strings, OpenAPI paths or schemas.** This is prose and comments only.
- **`eslint-baseline.json`.** Never hand-edit it.

## Method — the only rule that matters

**A citation is deleted only when you have PROVEN it false by reading the construct at BOTH ends** — where the prose claims the fact lives, and where the relevant code actually lives. **Never delete by pattern, by regex, or by offset.** Two prior units deleted by offset and were wrong both times. **For each deletion record: the sentence, the cited target, the construct actually at that target, and where the construct really is.**

**Do not substitute a correct number.** Renumbering is what rots; that is the entire finding of today's work. Delete the citation, leave the sentence standing without it. **A sentence with no citation invites verification; a sentence with a false one prevents it.**

**One exception, because a schema requires it:** `docs/openapi/ingest.openapi.json` carries `x-source` on every node, and a pin asserts that. **For a false citation there, keep the `path` (which is verifiable and true) and remove the `line`/line-range (which is false).** Do not remove `x-source` wholesale and do not weaken the pin to vacuum — if a pin asserts every node has a path, that pin must still pass and must still mean something.

## Constraints

- **`citations.test.ts`, `kg-mcp-citations.test.ts`, `anchor.test.ts`, `prose-citations.test.ts` may need to change** if a count pin (e.g. a `343 → 344` census cap) now counts fewer citations. **Lowering a cap to match reality is correct. Raising a cap or deleting a pin to make a run green is a lie** — if that is the only way forward, stop and report.
- **Gate of record, alone on the host**, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. Base is **1108 files / 8101 tests** at `578e3729`; report your delta against that and account for every file and every test.
- **Nothing committed after the gate.** Do not commit pending-resolution rows or any store.
- **`pnpm run lint` is red at base** in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, absent from the baseline. **Not yours. Do not fix, do not baseline, name it in the handoff.**
- **`vendor-contract.test.ts` will SKIP without `TYPESAFE_API_KEY`. That is UNVERIFIED, not passed.** CI must never hold that key.
- **Risk line is mandatory.** If you change a published artifact, say `item 3`.
- **Report the populations, not the vibes**: for each of the four, the command, the count you got, the count you deleted, and the count you deliberately left with the reason.

**Push and merge are not yours.**
```

L2 (T1/T2 measurement, read-only, run at HEAD `578e3729` on `chore/drop-false-citations`):

```bash
# every `path/file.ext:NNN` citation inside a backtick span, any extension
python3 -c "import re;..." # span -> (?<![\w./-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.(ts|tsx|js|mjs|cjs|json|py|sh|sql|md|yml|yaml)):(\d+)(?:-(\d+))?"
#   docs/ingest-api-contract.md: 354 citations, 84 distinct targets, 344 of them .ts
# the pin's own extractor agrees exactly: 344 == prose-citations.test.ts:131 INGEST_API_CONTRACT_LINE_CITATIONS
# anchor-form citations (`file.ts#id`) in the contract: 0
# bare-basename ambiguity, resolved against `git ls-files`:
#   unresolvable/ambiguous LEFT = 38 (types.ts 12 [30 candidates], models.ts 11 [2],
#   run.ts 6 [4], server.ts 5 [5], response.ts 2 [3], errors.ts 1 [2], compile-report.ts 1 [2])
#   `docker/entry.sh` and `docker-compose.yml` resolve by EXACT root-relative path match (2 suffix
#   candidates each, 1 exact) and were read, not left
# examined at BOTH ends = 354 - 38 = 316
# packages/api/src/host/api.ts: 0 `file.ext:NNN` citations in its own comments (904-line file, 1 anchor)
```

Prior claims, and where my measurement differs (S12: ours wins):

| Prior claim | Mine | Note |
| --- | --- | --- |
| 10 wrong-from-birth between the contract and `api.ts` | **0** false among the 70 api.ts-targeted citations | none of the 70 was absent from its cited region; the prior count came from an offset/anchor-marker pass |
| 104 drifted across those two files | **20** proven false in the whole contract (0 of them api.ts-targeted) | same cause; a citation 1-6 lines off inside the construct it names is not false by S2 and was left |
| 42 stale in `ingest-api-contract.md` | **20** | see the table in L3 |
| 65 citations at/past the target's first `@cite-anchor` marker | not a population I can reproduce as "false" | marker position is not evidence of anything (S2); each of those was read at both ends instead |

L3 (T2 result — S1-S4, S12): `docs/ingest-api-contract.md` only.

Populations for T2: 316 citations read at both ends, **20 proven false and deleted, 296 verified true and left, 38 unresolvable/ambiguous and left, 0 never-there (all 20 had drifted)**. The pin's extractor now counts **324** (was 344), under the 344 cap, so no pin needed editing. Step E: `packages/api/src/host/api.ts` contains **0** `file.ext:NNN` citations in its own comments, so nothing was deleted there and the file was not modified.

Deletion record (S3): sentence · cited target · construct actually at that target · where it really is.

| # | Sentence (short) | Cited | Actually at the cited lines | Really at |
| --- | --- | --- | --- | --- |
| 1 | "`RESOLUTIONS_PATH` + `PREVIEW_PATH_SUFFIX = "/preview"` … → `POST …/preview`" | `api-resolutions.ts:320` | module-header prose about POST-only routing | `api-resolutions.ts:326` (const) |
| 2 | "`handlePreview`, …" (endpoint index #8) | `packages/api/src/host/api-resolutions.ts:462` | inside `previewOf`'s body | `:468` (`handlePreview`) |
| 3 | "**Success `200`:** `{"pending": …}`" | `api-resolutions.ts:217` | the `stackIdProblem` guard | `:221` (`writeJson(… pending …)`) |
| 4 | "`400` … `<stackIdProblem>`" (§5.7 errors) | `api-resolutions.ts:211-215` | the *other* 400, "requires ?stackId" | `:216-220` |
| 5 | "`500` `internal_error`" (§5.7) | `api-resolutions.ts:153-156` | the `IngestBlockedByThreat` branch | `:157-158` |
| 6 | "`500` `{"error":{"code":"internal_error",…}}`" (§5.8) | `api-resolutions.ts:153-156` | same threat branch | `:157-158` |
| 7 | "check at … (`TOKEN_PATTERN.test`)" (§5.8) | `api-resolutions.ts:285` | `root: string,` (a parameter) | `:291` (`TOKEN_PATTERN.test`) |
| 8 | "`413`/`400` … (the bounded body reader…)" | `api-resolutions.ts:289-293` | the malformed-token refusal | `:295` (`readJsonBody(req)`) |
| 9 | "**Success `200`:** `{"outcome": "justified", …}`" | `api-resolutions.ts:261` | `}` closing the motive check | `:266` (the 200 write) |
| 10 | "**Success `200`:** `{"outcome": "rejected", …}`" | `api-resolutions.ts:261` | same | `:266` |
| 11 | "`409` … no stored chunks …" (§6.2) | `compile.ts:162` | an `import` line | `:167` (`NO_STORED_CHUNKS_STATUS = 409`), sent `:315-318` |
| 12 | "the `pending` object, "built at …"" | `packages/wiki/src/dimensions/coordinator.ts:993-998` | the hold construction + try/catch | `:1003-1007` (`const pending: ReviewHoldPending`) |
| 13 | "`IngestJob` (…): `id`, `source`, …" | `packages/wiki/src/services/ingest/jobs/types.ts:236-302` | `CompileDetail` + `JobLintState`'s doc | `:317-360` (`interface IngestJob`) |
| 14 | "a `readonly DimensionOutcome[]` …, one entry per known dimension" | `…/jobs/types.ts:265` | a line of `JobLintState`'s doc | `:359` (`readonly dimensions?:`) |
| 15 | "`dimensions?: readonly DimensionOutcome[]`" (§10 row) | `…/jobs/types.ts:265` | same | `:359` |
| 16 | "`IngestJobAccepted` (… written at `:240`, type at …)" | `…/jobs/types.ts:326-332` | `IngestJob`'s field block | `:420-428` (`interface IngestJobAccepted`) |
| 17 | "The **hold seam is wired** — `holdForReview: holdPendingResolution(root)`" | `packages/wiki/src/services/ingest/service.ts:599` | `runOptions: IngestRunOptions,` (a parameter) | `:604` (`holdForReview:` in `coordinatorOptions`) |
| 18 | "`createStacksRouter` \| `/stacks` \| `POST /`, `GET /`, …" | `routes/stacks.ts:706-710` | `updateStack`'s body | `:819-823` (the five registrations) |
| 19 | "composed into the union server at …" | `packages/api/src/host/mcp-union.ts:121-127` | end of `UnionServerOptions`' doc + `createUnionMcpServer`'s doc head | `:135-141` (`registerKgToolsOn`) |
| 20 | "`ingest.error` = … "Another mutation holds the project lock; retry."" | `packages/wiki/src/services/ingest/jobs/run.ts:424-441` | `findingsByThreatOf` | `:556` (the lock message) |

Checks: pins run before the first edit and after the last, both green and unchanged — 4 files / 74 tests (`citations.test.ts` 7, `kg-mcp-citations.test.ts` 49, `anchor.test.ts` 12, `prose-citations.test.ts` 6). No pin file was edited; `citations.test.ts:82` (openapi only) and the 190 minimum were untouched.

Pins: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec vitest run packages/api/src/parity/openapi-ingest/citations.test.ts packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts packages/api/src/parity/openapi-ingest/anchor.test.ts packages/api/src/parity/openapi-ingest/prose-citations.test.ts` → before: 74 passed; after: 74 passed.

No `vitest related docs/ingest-api-contract.md`: it is meaningless for markdown (no module graph edge), and this change is passive prose with no behaviour to test — stated, not skipped silently.

Risk for T2: **item 6** (no test would catch a regression in a *statement* of this page — the pin caps the citation count, it cannot say a citation is true) and **item 3** for the published artifact: this page is a shipped contract document but not a consumed machine contract (no code, type, schema, served string or OpenAPI path changed), so the item-3 reading is documentation-only.
