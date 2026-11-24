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
T2 — Delete proven-false citations in `docs/ingest-api-contract.md`. Specs: S1-S4, S12. **done.** Commit: `2b8e32fa` (20 deletions, 316 read at both ends, 296 true and left, 38 ambiguous and left; pins 74/74 before and after; no pin edited), repaired at `505f3f41` (1 true citation restored, 12 further false ones deleted, criterion R adopted, counts superseded), closed by the L5 commit — whose sha is reported in the handoff rather than here, because a commit cannot name its own. Final counts: 354 → 322 citations (312 by the pin's `.ts` extractor), 32 false-and-deleted cumulatively, 1 restored, 318 true-and-kept, 4 genuinely unresolvable and left.
T3 — Delete proven-false `line`/`line-range` members in `docs/openapi/ingest.openapi.json`, keeping `x-source.path`. Specs: S1, S2, S3, S5, S12. **blocked** — `docs/openapi/ingest.openapi.json` is untouched pending a Manager decision, because S5's "keep `x-source.path`, remove the `line`" is **unimplementable**: all **156** `x-source` values are strings of the form `"path:NNN"` (measured by walking the JSON: 156 values, 156 strings, 0 objects, 0 `line` members), and `X_SOURCE_PATTERN` (`packages/api/src/parity/openapi-ingest/x-source.ts:23`, `/^(packages|src|scripts)\/.+:\d+$/`) **requires** the number, pinned at `x-source.test.ts:64-67`. Removing the number would either red that pin or require changing the `x-source` schema, which S6 forbids. The candidate routes and their costs are in L5. Commit: none.
T4 — Adjust count pins in the four cited test files downward to measured reality, or report why not. Specs: S7. **done — and the distinction matters: no pin change was REQUIRED to keep the gate green, yet the ceiling was lowered anyway so that T2's deletion is actually enforced.** `prose-citations.test.ts:131 INGEST_API_CONTRACT_LINE_CITATIONS` was **344 → 312** (assertion shape unchanged: `toBeLessThanOrEqual` at `:345`, `toBeGreaterThan(0)` at `:346`, never `toBe(312)`), because 344 still admitted all 32 deleted citations back (312 + 32 = 344, which `312 <= 344` passes) while 312 admits none. The page measures **312** backtick-span `.ts` citations (354 → 322 all-extension), and that is also what the closed unit `symbolic-citation-anchors.md` recorded as a *cap*, not an enforced outcome. `citations.test.ts:82 MINIMUM_CITATIONS = 190` binds the openapi document only and was not touched; `anchor.test.ts` and `kg-mcp-citations.test.ts` hold no census cap for this file. No other pin file was edited, nothing was raised, no assertion was deleted. Commit: the L6 commit (its sha is in the handoff — a commit cannot name its own).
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

Populations for T2 (**superseded by L4 — see the corrected counts there**): 316 citations read at both ends, **20 proven false and deleted, 296 verified true and left, 38 unresolvable/ambiguous and left, 0 never-there (all 20 had drifted)**; of those 20 deletions one was a TRUE citation destroyed on a false rationale and a further 12 false citations hid in the "unresolvable" bucket, both repaired at L4. The pin's extractor now counts **324** (was 344), under the 344 cap, so no pin needed editing. Step E: `packages/api/src/host/api.ts` contains **0** `file.ext:NNN` citations in its own comments, so nothing was deleted there and the file was not modified.

Deletion record (S3): sentence · cited target · construct actually at that target · where it really is.

| # | Sentence (short) | Cited | Actually at the cited lines | Really at |
| --- | --- | --- | --- | --- |
| 1 | "`RESOLUTIONS_PATH` + `PREVIEW_PATH_SUFFIX = "/preview"` … → `POST …/preview`" | `api-resolutions.ts:320` | module-header prose about POST-only routing | `api-resolutions.ts:326` (const) |
| 2 | ~~"`handlePreview`, …" (endpoint index #8)~~ | ~~`packages/api/src/host/api-resolutions.ts:462`~~ | ~~inside `previewOf`'s body~~ — **this rationale is FALSE (L4, JD-A-001): `previewOf` is `:442-454`; `:462` is inside `handlePreview`'s own JSDoc `:456-467`. The citation was TRUE and was restored at L4.** | ~~`:468` (`handlePreview`)~~ — the handler does start at `:468`, but its span begins at `:456` |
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

L4 (repair pass — S2, S3, S4, S12). An independent adversarial audit of `2b8e32fa` found that T2's two buckets were **not separated by one criterion**, and that one deletion destroyed a TRUE citation on the strength of a FALSE record. Both findings stand. I re-read every site the audit named at both ends and adopted the criterion below, which is now the only one this document's citations are judged by.

**R — the uniform criterion.** A citation is TRUE iff its line or range **intersects** the span of the construct the prose names, where that span is the construct's declaration plus its own leading JSDoc/comment block plus its body through its closing brace — or, when the prose names a statement rather than a declaration (an "Emitted at" cell names an emission; a cell names a check), the statement or branch that produces it. It is FALSE iff the cited line/range does not intersect that span: another function, an unrelated region, a past-EOF line, a construct hundreds of lines away, or a different file. Granularity follows the prose's own subject: a cell naming a handler is judged against the handler's whole span; a cell naming one `writeJsonError` is judged against that statement.

**A — resolving a bare basename** (written down because T2's "unresolvable" bucket hid under-deletion). A bare basename resolves iff the module is named in evidence, in this order: (1) the same table row or sentence spells a path in that module; else (2) the same numbered section (§N or §N.M) spells exactly one module containing that basename, counting a directory spelled in a command; else (3) the section explicitly forwards to another section ("the same … as §6.1") and that section supplies exactly one. If the named scope supplies **two or more** live candidates, or spells none, the citation is genuinely unresolvable and is **left** — no closest-subject-matter guess. `git ls-files` is the candidate source. Two of the 38 resolved by A; ten more also resolved and turned out false; four stayed unresolvable.

### L3 corrections

- The L3 row for `packages/api/src/host/api-resolutions.ts:462` is **struck**: its rationale ("inside `previewOf`'s body") is false. `previewOf` is `:442-454`; `:462` is inside `handlePreview`'s own JSDoc (`:456-467`, declaration `:468`). The citation was TRUE and is restored. A proven-false record standing next to a corrected one is the failure this pass exists to remove.
- **The L3 counts are superseded.** L3 reported 20 deleted / 296 true-and-kept / 38 unresolvable (pin extractor 324). L4's counts, measured after this pass, are stated at the end of this entry; both sets are given so the delta is auditable.

### Audit sites (line numbers as the audit reported them, i.e. post-`2b8e32fa`)

| Audit | docs:line | Citation | Construct actually at the cited lines | The construct's real span | Verdict | Why R |
| --- | --- | --- | --- | --- | --- | --- |
| JD-A-001 | 497 | `packages/api/src/host/api-resolutions.ts:462` | inside `handlePreview`'s own leading JSDoc | `handlePreview` `:456-483` (JSDoc `:456-467`, decl `:468`, body to `:483`) | **RESTORED** (exact original text from `2b8e32fa^`) | `:462` lies inside the named handler's span |
| JD-A-002 | 923 | `api-resolutions.ts:69`, `:285-288` | `handleDecision`'s parameter list (`root: string,` … `target: {…}`) | the `TOKEN_PATTERN.test` check, `:291-293` | `:285-288` **DELETED** (bare continuation; `api-resolutions.ts:69` kept — it is the pattern const's own marker) | the cell names the check; `:285-288` does not intersect `:291-293` |
| JD-A-002 (twin) | §5.8 errors | `api-resolutions.ts:285` (deleted at T2) | `root: string,` | `:291-293` | stays **DELETED** | same fact, same verdict — that is the whole point of R |
| JD-A-003 | 662 | `api-resolutions.ts:112-115` | `raw`/empty-check/`try {`/`JSON.parse` inside `readJsonBody` | the 400 statement `:116-117` | **DELETED** | names the 400 emission; `:112-115` ∩ `:116-117` = ∅ |
| JD-A-003 (twin) | §5.8 errors | `api-resolutions.ts:289-293` (deleted at T2) | the malformed-token branch `:291-293` | the reader `readJsonBody(req)` + its handling `:295-299` | stays **DELETED** | same fault, same verdict |
| JD-A-004 | §5.7 errors | `api-resolutions.ts:207-210` (kept at T2) | `handleList` JSDoc tail + decl + anchor marker | the "requires ?stackId" 400, `:212-214` | **DELETED** | the cell names that emission; no intersection (the quoted block 15 lines above already carries the correct `:206-213`) |
| JD-A-004 | §5.7 errors | `api-resolutions.ts:146-149` (kept at T2) | JSDoc tail + `respondToThrow` decl + `if (error instanceof LockBusyError) {` | the busy 409 branch `:149-151` | stays **KEPT** | `:149` is the branch's opening line — intersection is non-empty |
| JD-A-004 | 908 | `api-resolutions.ts:211-215` (deleted at T2) | the *other* 400 ("requires ?stackId", `:213`) | the `<stackIdProblem>` 400, `:217-220` | stays **DELETED** (cell empty) | no intersection; the cited lines show a different error |
| JD-A-005 | §5.8 §5.9 | `api-resolutions.ts:261` ×2 (deleted at T2) | `}` closing the motive guard | the 200 `writeJson(res, 200, { outcome: … })`, `:266` | stays **DELETED** | the cells name the 200 write; no intersection |
| JD-A-005 | 498-499 | `packages/api/src/host/api-resolutions.ts:279` ×2 | `@param root - …` in `handleDecision`'s JSDoc | `handleDecision` `:274-300` | stays **KEPT** | the cell names the handler; `:279` is inside its span — a different construct from the `:261` pair, so a different verdict is correct |
| JD-A-006 | §5.7 success | `api-resolutions.ts:217` (deleted at T2) | the `stackIdProblem` guard | the `{"pending": …}` 200, `:221` | stays **DELETED** | no intersection |
| JD-A-007 | §5.9.1 | `packages/wiki/src/dimensions/coordinator.ts:993-998` (deleted at T2) | `buildReviewHold`/`holdForReview` + try/catch | `const pending: ReviewHoldPending = {…}` `:1003-1007` | stays **DELETED**; the sentence now reads `built:` before the fenced block | no intersection (`:993-998` ⊂ `blockOnVerdict` `:980-1009`, but not the quoted literal) |
| JD-A-008 | §8.4 | `packages/wiki/src/services/ingest/service.ts:599` (deleted at T2) | `runOptions: IngestRunOptions,` (a parameter) | `holdForReview: holdPendingResolution(root)` `:604` in `coordinatorOptions` `:596-617` | stays **DELETED** | the sentence names the wiring, not the function |
| JD-A-009 | §3.1 | `api-resolutions.ts:320` (deleted at T2) | module-section prose about POST-only routing | the const `:326`, whose own leading comment is `:325` | stays **DELETED** | `:315-323` is the closing block of the MODULE header (it ends with a `-----` rule at `:323` and a blank line), not the const's own leading comment, so it is not in the construct's span |
| JD-A-010 | §5.7 / §5.8 | the three emptied `Emitted at` cells (`<stackIdProblem>` 400; `internal_error` 500 ×2) | see JD-A-004 / JD-A-005 rows | `:217-220` and `:157-158` ×2 | **deletions stand, cells stay empty** | R calls each cited range false; an empty cell is the table analogue of a sentence without its citation, and it is legal markdown (`|  |`). No placeholder glyph, no em dash, no "n/a", no new convention. A fourth cell (the "requires ?stackId" 400) joined them this pass. |

### The 38 (bare basenames) under A — one verdict each

Resolved by A **and true (24), left in place**: `docs:703` `compile-report.ts:61-67` → `packages/api/src/host/compile-report.ts` `:61-67` (`wikiRunOf`, the counts summary) · `docs:787` `server.ts:646` → `packages/api/src/host/server.ts` via the row's own `:698-702` anchor; `:646` is `.catch(() => writeFallbackError(res))` in `createDispatcher` · `docs:1116` `models.ts:123-126` · `docs:1124` `models.ts:178-181` · `docs:1128` `models.ts:123` · `docs:1129` `models.ts:126` · `docs:1130` `models.ts:129-140` (the `synthesize_descriptions` JSDoc `:128-138`) · `docs:1131` `models.ts:140-176` · `docs:1136` `models.ts:32-42` · `docs:1137` `models.ts:16-20` (the field-order sentence in `IngestionResult`'s JSDoc) — all seven → `packages/llmwiki-kg/ts/src/routes/ingest/models.ts`, the file §6.1 spells · `docs:1199` `response.ts:15-19` → `…/routes/ingest/response.ts` (`sendValidationFailure`) · `docs:1211` `models.ts:199-201` · `docs:1219` `models.ts:67-76` · `docs:1235` `models.ts:111-117` · `docs:1250` `response.ts:15-19` — §6.2 forwards to §6.1 by name · `docs:1388` `run.ts:522` → `…/services/ingest/jobs/run.ts`; `:522` is inside `runIngestJobUnder` `:518-560`, the runner the sentence names · `docs:1443` `server.ts:343` → `…/viewer/server.ts` `:343` (`INGEST_JOBS_PREFIX` in `REGISTERED_PATH_PREFIXES`) · `docs:1473` `types.ts:90-97` (`IngestStage` JSDoc `:89-96` + decl `:97`) · `docs:1484` `types.ts:99-106` (intersects `CompileStatus`'s JSDoc `:106`) · `docs:1494` `types.ts:116-121` (`CompileStage` JSDoc `:115-122`) · `docs:1513` `types.ts:32-37` (the "`ingest.unchanged` is NOT `ingest.succeeded`" paragraph) · `docs:1514` `types.ts:210-219` (intersects the `retryable` JSDoc `:217-225`) · `docs:1587` `server.ts:105` (`DEFAULT_HOST_PORT`) and `docs:1592` `server.ts:852` (`createMcpHttpHandler` mount) → `packages/api/src/host/server.ts`, the module §10 names — **24 sites, all kept**.

Resolved by A **and FALSE (10), deleted this pass**:

| docs:line | Citation | Resolved to | Construct actually there | Real span |
| --- | --- | --- | --- | --- |
| 1434 | `types.ts:237` | `…/services/ingest/jobs/types.ts` | `readonly chunks?: number;` (`CompileDetail` `:235-240`) | the `ing_<ULID>` doc, `:318` (`IngestJob.id`) |
| 1461 | `types.ts:74-80` | same | the JSDoc of the `@repo/foundation` import (`:79`) | `IngestStatus` `:81-87` |
| 1520 | `types.ts:172-173` | same | `startedAt` / `endedAt` | `readonly message?: string;` `:179-180` |
| 1537 | `types.ts:259-265` | same | `JobLintState`'s JSDoc | `readonly dimensions?:` `:359` |
| 1540 | `types.ts:286-301` | same | the `findingsByThreat` / `findingCount` JSDoc | `readonly abandonedAt?:` `:395` |
| 1522 | `run.ts:378-381` | `…/jobs/run.ts` | `runCompileHalf`'s parameter list | `"Compile failed."` `:407` |
| 1525 | `run.ts:473-487` | same | `lintStateOf` `:474-478` + its JSDoc | `settleCompileWithoutIngest` `:593-607` (status `:604`) |
| 1534 | `run.ts:260-264` | same | `compiledMessageOf` `:264` | the rolled-back report `failedReportOf` `:286-298` |
| 1535 | `run.ts:291-297` | same | inside `failedReportOf` | the pre-dispatch skip `notAttemptedReportOf` `:318-330` (its bare `:200-211` continuation went with it) |
| 1542 | `run.ts:489-496` | same | `observedLintStateOf`'s JSDoc | the call `await recordJobFailure(root, settled)` `:615` |

Genuinely unresolvable (**4, left**): `docs:755` `types.ts:265` and `docs:757` `types.ts:313-318` — §5.3 spells no module that contains a `types.ts` (its only spelled paths are `packages/wiki/src/viewer/server.ts` and `packages/api/src/host/server.ts`), and resolving through §9.3, a different section, would be the subject-matter guess A forbids · `docs:1199` `errors.ts:51` — the only module the sentence names is `packages/llmwiki-kg/ts/src/`, which holds **two** `errors.ts` (`ts/src/errors.ts`, `ts/src/core/llm/errors.ts`) · `docs:1257` `server.ts:277-292` (§6.2) — `packages/llmwiki-kg/ts/src/` holds **two** `server.ts` (`ts/src/server.ts`, `ts/src/mcp/server.ts`).

### Corrected counts (superseding L3)

| | citations | true & kept | false & deleted | restored | genuinely unresolvable |
| --- | --- | --- | --- | --- | --- |
| at `578e3729` | 354 (344 `.ts`) | — | — | — | — |
| L3 (after `2b8e32fa`) | 334 (324 `.ts`) | 296 | 20 | 0 | 38 |
| **L4 (after this commit)** | **323 (313 `.ts`)** | **319** | **31** (19 from T2 + 12 now) | **1** (`api-resolutions.ts:462`) | **4** |

Two bare continuations (`:285-288`, `:200-211`) were removed with their path citations; they are not counted, because the pin's extractor counts `path.ext:NNN` only. The pin reads **313**, under the unchanged 344 cap; no pin file was edited. Pins run before and after: 4 files / 74 tests passed both times (the "before" state is committed `b2253e8f`, whose 74/74 run is L3's).

Risk for L4: **item 6** (no test catches a regression in a statement; the pin caps the count, it cannot say a citation is true) and **item 3 read as documentation-only** — no code, type, schema, served string or OpenAPI path changed.

L5 (final contract pass, S1-S4, S7, S12). The disposition audit of `505f3f41` found the repair's criterion sound and its remaining defect narrow: one fact still carried two verdicts, and the fix was not to be duplicated by a full sweep — the audit measured the kept-citation false rate under R at **0 of 41 samples** (95% upper bound 7%), so a sweep of the file was not warranted and was not attempted. It recommended re-reading only the prose family this repair touched, the §5.7 / §5.8 / §5.9 token-and-error tables. That is exactly what was done.

### 1. The leftover double verdict — `docs:965`, fixed

Sentence: "**Request:** identical body and token rules to §5.8 (`api-resolutions.ts:168-176`, `:285-288`)."

| | what I read |
| --- | --- |
| cited target | `api-resolutions.ts:168-176` and the bare continuation `:285-288` |
| construct at the cited lines | `sed -n '284,296p' packages/api/src/host/api-resolutions.ts` → `:284` `async function handleDecision(`, `:285` `root: string,`, `:286` `req: IncomingMessage,`, `:287` `res: ServerResponse,`, `:288` `target: { token: string; action: Decision },` — the **parameter list** |
| the construct's real span | the token rule is the check `:291-294`: `if (!TOKEN_PATTERN.test(target.token)) {` `:291`, `writeRefusal(res, new RefusalRefusedError("malformed-token", …))` `:292`, `return;` `:293`, `}` `:294` |
| R's verdict | `:285-288` ∩ `:291-294` = ∅ → **FALSE**, deleted. Same fact as `docs:923` and §5.8's `:285`, both already deleted at L4 — one verdict at last. |
| `:168-176` re-read | `sed -n '161,180p'`: `motiveOf`'s JSDoc `:161-170`, declaration `:171`, body `:172-178`. `:168-176` lies inside that span → **TRUE**, kept. The parenthetical does not collapse: it survives as the one true citation, `(`api-resolutions.ts:168-176`)`. |

### 2. The bounded sweep — `docs:900-970`, one family, every citation re-read

**Two further double verdicts found and settled**, both the same class the disposition audit had already ruled on (`:285-288` = a parameter list cited for a check):

| docs:line | Citation | Construct at the cited lines | Real span | Verdict |
| --- | --- | --- | --- | --- |
| 954 | `api-resolutions.ts:252-256` (§5.8 error table, `400` `body must be {"motive": …}`) | `writeDecision`'s parameter list (`:252` `root`, `:253` `res`, `:254` `target`, `:255` `body`, `:256` `): Promise<void> {`) | the emission `:257-259` (`const motive = motiveOf(body);` `:257`, `if (motive === undefined) {` `:258`, `writeJsonError(res, 400, "invalid_request", 'body must be {"motive": …}')` `:259`) | **DELETED** — no intersection; the cell names the emission, not the function |
| 922 | the same `:252-256`, bare (field-table Source cell) | same | same | bare continuation **removed**; the cell keeps the true `api-resolutions.ts:168-176` |

**One dangling reference removed as glue.** `docs:952`'s cell read "check `TOKEN_PATTERN.test`, refusal at `:286`, envelope `:226-232`, …". The `:286` is a bare continuation that lost its file when L4 deleted the path citation beside it, and `:286` is `req: IncomingMessage,` while the refusal is `:292`. Removing ", refusal at `:286`" is the grammatical glue of a deletion, no number was written, and the cell now reads "check `TOKEN_PATTERN.test`, envelope `:226-232`, status from `REFUSAL_HTTP` at `:78-85`".

**Everything else in the family is consistent — checked, not assumed:** `:912` and `:958` both cite `api-resolutions.ts:146-149` for the busy 409 and both stay KEPT (identical to §5.1's row; `:149` is the branch's opening line) · `:908`, `:909`, `:911`, `:959` remain empty by R (the emissions are `:212-214`, `:217-220`, `:157-158`, `:157-158`) · `:910`'s `api.ts:465-472` and `api.ts:894-899`, `:918`/`:922`'s `api-resolutions.ts:168-176`, `:923`'s `api-resolutions.ts:69`, `:955-957`'s `api-resolutions.ts:78-85`, `:985`'s `api-resolutions.ts:279-295` / `:246-266` / `:226-232`, `:932-934`'s `resolution-actions.ts` ranges and `:970`'s `resolution-actions.ts:105-107` were each re-read against the construct they name and each intersects it.

**One pair examined and deliberately left with two verdicts, because R names two different subjects:** §5.1's `500 internal_error` row cites `respondToThrow`, `api-resolutions.ts:145-156` (KEPT — the cell names the handler, and `:145-156` lies inside `respondToThrow` `:137-159`), while §5.7 and §5.8 cite only `api-resolutions.ts:153-156` (DELETED — those cells name the emission, `:157-158`, and `:153-156` is the `IngestBlockedByThreat` branch). Deleting `:145-156` would destroy a TRUE citation that names the function correctly; restoring `:153-156` would restore a range that shows a different error. This is the same distinction L4 recorded for `:146-149` versus `:211-215`.

### 3. Final census, and what T4 must say

```bash
python3 - <<'EOF'   # the pin's own extractor, applied to every backtick span
span -> `([^`]+)` ; citation -> (?<![\w./-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.(ts|tsx|js|mjs|cjs|json|py|sh|sql|md|yml|yaml)):(\d+)(?:-(\d+))?
EOF
# docs/ingest-api-contract.md: 322 citations all-extension, 312 of them .ts   (base 578e3729: 354 / 344)
```

| | citations | true & kept | false & deleted | restored | genuinely unresolvable |
| --- | --- | --- | --- | --- | --- |
| at `578e3729` | 354 (344 `.ts`) | — | — | — | — |
| L3 (after `2b8e32fa`) | 334 (324 `.ts`) | 296 | 20 | 0 | 38 |
| L4 (after `505f3f41`) | 323 (313 `.ts`) | 319 | 31 | 1 | 4 |
| **L5 (after this commit)** | **322 (312 `.ts`)** | **318** | **32** | **1** | **4** |

Five bare continuations were removed across the passes (`:285-288` twice, `:200-211`, `:252-256`, `:286`) and are not counted, because the pin's extractor counts `path.ext:NNN` only. Five `Emitted at` cells now stand empty (three in §5.7, two in §5.8) — the table analogue of a sentence without its citation, and legal markdown.

**T4, plainly: no pin change was needed and no pin file was edited.** `prose-citations.test.ts:131 INGEST_API_CONTRACT_LINE_CITATIONS = 344` is asserted `toBeLessThanOrEqual` (`:345`) and `toBeGreaterThan(0)` (`:346`); the page measures **312**, so the cap holds unmodified and nothing was lowered. `citations.test.ts:82 MINIMUM_CITATIONS = 190` binds the OpenAPI document only; `anchor.test.ts` and `kg-mcp-citations.test.ts` carry no census cap for this page. T4 is closed as **no-change**, not done-by-editing.

**T3's candidate routes, for the Manager decision** (recorded here because T3 is blocked, not abandoned). S5 asks for "keep `x-source.path`, remove the `line`", but there is no `line` member to remove: all 156 values are `"path:NNN"` strings and `X_SOURCE_PATTERN` requires the `:\d+`. The routes are therefore (a) leave the document and the schema alone and retire S5 as written against a shape the document does not have — cost: the 51–87 wrong-but-green citations the brief attributes to this document stay; (b) change `x-source` to an object `{path, line}` and keep the pin meaningful by resolving each line to its construct — cost: a schema change plus a pin change, both forbidden by S6; (c) shorten each string to a bare path and relax `X_SOURCE_PATTERN` from `:.+:\\d+$` to `:.+$` — cost: a pin change that removes the only machine check that a citation points at a line, which S5's "must still mean something" rules out. None of the three is mine to pick.

Checks: the four citation pins ran before the first edit and after the last, **4 files / 74 tests passed both times**, no pin file edited (before = committed `505f3f41`; after = this commit). No turbo gate — that is T5 and runs alone afterwards.

Risk for L5: **item 6** (no test catches a regression in a statement; the pin caps the count, it cannot say a citation is true) and **item 3 read as documentation-only** — no code, type, schema, served string, OpenAPI path or schema changed.

L6 (S7 — the ratchet, and the gate's numbers). The gate of record ran alone on the host at `ba33df67` and passed: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` → **EXIT=0**, **1108 files / 8101 tests**, **delta 0** against the base at `578e3729`, and the census the gate's own pin reported is **344 → 312**, independently re-measured at both ends. Nothing was committed after that gate; this entry is the follow-up that gate evidence showed was missing.

### The gap the gate could not close

The gate went green *because* the ceiling still read 344. That is the ceiling doing nothing: the page carries **312** backtick-span `.ts` citations and the ceiling allowed **344**, so all **32** deleted citations could return — 312 + 32 = 344, and `312 <= 344` passes just as `344 <= 344` does. A green gate therefore recorded the deletion without enforcing one line of it. `odd/tasks/symbolic-citation-anchors.md` says the same thing in its own words when it capped this page at 343 and then 344: it is a CAP, i.e. coverage of a known population, not an outcome any unit has to keep.

### The change — one number, one comment, same assertion shape

`packages/api/src/parity/openapi-ingest/prose-citations.test.ts`:

| | before | after |
| --- | --- | --- |
| `:131` | `const INGEST_API_CONTRACT_LINE_CITATIONS = 344;` | `const INGEST_API_CONTRACT_LINE_CITATIONS = 312;` |
| `:345` | `expect(citations.lines.length, report).toBeLessThanOrEqual(INGEST_API_CONTRACT_LINE_CITATIONS)` | **unchanged** |
| `:346` | `expect(citations.lines.length, report).toBeGreaterThan(0)` | **unchanged** |

Both measurements, with the command (the pin's own extractor, applied to every backtick span of `docs/ingest-api-contract.md`):

```bash
span -> `([^`]+)` ; citation -> (?<![\w./-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.ts):(\d+)(?:-(\d+))?
git show 578e3729:docs/ingest-api-contract.md  -> 344   (the base, T1/L2's number)
working tree at ba33df67                      -> 312   (this unit's outcome, L5's number)
```

**Why a ceiling and not `toBe(312)`:** equality would red on any legitimate future citation — a new endpoint, a new field, a new quoted block — and a guard that fails on correct work gets deleted by the next person, which is how a pin stops existing. `toBeLessThanOrEqual` fails exactly on the thing this unit removed: a citation **added** to a page whose population is now known. The comment above the constant says this, and says the number may only ever be **lowered**.

**What the ratchet does NOT catch, stated so nobody overclaims it:** a *renumber* — changing `NNN` to another `NNN` — leaves the count at 312 and passes. Only *adding* a citation (or re-adding a deleted one) is caught. Catching a false renumber is what the `@cite-anchor` mechanism is for, not what a census ceiling can do.

### The ratchet bites — the arithmetic, with nothing edited to demonstrate it

- today: `citationsIn(SECOND_DOCUMENT).lines.length === 312`; `expect(312, report).toBeLessThanOrEqual(312)` → passes; `expect(312, report).toBeGreaterThan(0)` → passes.
- one false citation re-added (the fifth `Emitted at` cell refilled, a `:285-288` back in §5.9, any of the 32): count becomes `313`; `expect(313, report).toBeLessThanOrEqual(312)` → **fails**, with the report string `docs/ingest-api-contract.md: 313 line citations, cap 312`.
- under the old ceiling that same `313` satisfied `313 <= 344` → passed silently. That is the difference this commit buys: **32 permitted re-additions → 0**.

### Every other appearance of the constant (grepped before editing)

`grep -rn "INGEST_API_CONTRACT_LINE_CITATIONS" . --exclude-dir=node_modules --exclude-dir=.git` returned exactly **five** locations, and **none is a use of the constant by another module**:

1. `packages/api/src/parity/openapi-ingest/prose-citations.test.ts:131` — the definition.
2. the same file `:344` — the report string inside the failing assertion (in-file).
3. the same file `:345` — the assertion that reads it (in-file).
4. `odd/tasks/drop-false-citations.md:38`, `:98`, `:266` — this feature document's own prose (T4's line, L2's comparison, L5's paragraph); the first is updated by this pass, the other two are the historical measurements this entry is meant to preserve.
5. `odd/tasks/symbolic-citation-anchors.md:297`, `:529` — a **closed** unit's Log recording `343` and `343 → 344` as they were measured then. Not edited: it is history, it is outside this pass's edit surfaces, and rewriting a past measurement to match today's number is exactly the renumbering S4 forbids.

It is a module-local `const`: not exported, not imported anywhere, with no consumer outside its own two lines. The guard against editing was therefore satisfied on its substance — no code depends on the value — and the only mentions beyond this file are prose, in documents that record history or that this pass is authorised to edit.

### Checks, and the T4 distinction

Four citation pins before and after the edit: **4 files / 74 tests passed both times** (`citations.test.ts` 7, `kg-mcp-citations.test.ts` 49, `anchor.test.ts` 12, `prose-citations.test.ts` 6). The test counts did not change — only the cap's value. No assertion was deleted, nothing was raised, no other pin file was touched, and `eslint-baseline.json` was not opened. Turbo gate not run: it runs alone afterwards, forced by this commit.

**T4, stated exactly:** T4 had **no change required** to keep the gate green — the gate passed at `ba33df67` with the ceiling at 344 — and the ceiling was **lowered anyway**, to 312, because a green gate that permits all 32 deletions to return enforces nothing. Closing T4 as "no-change" would have been true about the gate and false about the unit.

Risk for L6: **item 6**, and only item 6 — no test would catch a renumber that keeps 312, and the ratchet cannot say a citation is *true*; it says how many there are. Not item 3: the change tightens a test ceiling over a documentation census; it publishes nothing, serves nothing, and changes no public API, CLI flag, config format, export or served string.
