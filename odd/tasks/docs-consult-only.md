# docs-consult-only

Make documentation consult-only: it must gate nothing. Delete the documentation-citation pins, record the
decision so it does not regress, and measure what the deletion bought.
Branch `chore/docs-consult-only`, base `3f0660eb`.

## Specs

S1. The human's decision, verbatim: "necesito que la documentacion no interfiera tanto, y que solo sea de consulta"

S2. Engineering meaning, verbatim: "no test in the gate may fail because a document drifted, is uncited, is miscited, or is short of a count." Documentation informs a reader. It does not assert anything the build verifies. Today's evidence for why: five citation pins sat green while "87 of 248 `x-source` citations in `docs/openapi/ingest.openapi.json` named the wrong construct", and another unit found "one worker deleting a true citation with a fabricated justification" that a count pin could not see. "A pin that certifies form while truth rots is worse than no pin, because it converts 'unverified' into 'apparently verified'."

S3. Delete the documentation-citation pins, each verified before acting. The assignment names five; measured at `3f0660eb`, four exist and the fifth does not:
- `packages/api/src/parity/openapi-ingest/citations.test.ts` — 259 lines; `MINIMUM_CITATIONS = 190` (:82), asserted `toBeGreaterThanOrEqual` (:235).
- `packages/api/src/parity/openapi-ingest/x-source.test.ts` — 79 lines; `X_SOURCE_PATTERN` imported (:28), mismatch values asserted `toEqual([])` (:66).
- `docs/openapi/ingest-parity/citations.test.ts` — DOES NOT EXIST. There is no `docs/openapi/ingest-parity/` directory and `git ls-files | grep ingest-parity` is empty. It is not deleted because it was never there; record it as absent, do not create or hunt for it.
- `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` — 140 lines; line-bound assertion `toBeLessThanOrEqual` (:104).
- `packages/api/src/parity/openapi-ingest/prose-citations.test.ts` — 356 lines; `INGEST_API_CONTRACT_LINE_CITATIONS = 312` (:139), `ALLOWED_LINE_CITATIONS` (:116), ceiling asserted `toBeLessThanOrEqual` (:353).

S4. Measure before deleting. For each of the four pins that exist: state what it asserts, and produce one probe showing what it WOULD have caught and one showing it passing while the truth is wrong. Report both categories with evidence: "A pin that has never caught anything is debt; a pin that catches form while truth rots is the defect we are removing."

S5. Record the decision so it does not regress: a section of under ten lines in the repository's own instruction file (`AGENTS.md`) stating that documentation is consult-only and that no gate may depend on documentation content, naming the reasoning in S2. "Without this, the next agent re-adds a citation pin and we repeat today."

S6. Report the gate cost as a measurement with the command, not an estimate: time the gate before (at `3f0660eb`, or a cited prior measurement explicitly marked inherited) and after, and report the delta. State plainly what the removal bought and what it did not: "The human asked earlier whether the citation tests were why the suite takes ~9 minutes; they are not — the cost is the integration tier and the database suites — and this unit must not let that misreading survive."

S7. Out of scope, not to be touched:
- `packages/api/src/parity/openapi-ingest/anchor.test.ts` stays: "It tests a resolver against `mkdtemp` copies of a fixture, not a document. It is a tool test: given a marker, find the construct; fail when the construct is gone. That is behaviour, and it is the only mechanism that turns silent rot into a loud break. Do not delete it."
- OpenAPI structural validation stays: `docs/openapi/ingest.openapi.json` is a published product. "Any test asserting its `paths`, `schemas`, or that it parses as valid OpenAPI 3.1 stays. What dies is provenance policing — `x-source` shape, line numbers, counts."
- Do not "fix" the 87 false `x-source` numbers: "With the pin gone they are a documentation-quality problem, not a correctness problem. Deleting a test is the scope; editing the artifact is not."
- The 316 stale citations in 12 documents and the 312 in `docs/ingest-api-contract.md` are not this unit: "With docs consult-only they stop being correctness debt — record that consequence instead of acting on it."
- `eslint-baseline.json` is never hand-edited. Code behaviour, types, schemas and served strings are untouched. `docs/AGENTS.md` (Mintlify stub) is not the repository instruction file this change amends.

S8. Method constraints:
- "Never delete a test without naming what it asserted and what its removal makes possible."
- "Do not delete a test because it is currently failing." `pnpm run lint` is RED at base in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, absent from the baseline, not ours: do not fix, do not baseline, name it in the handoff.
- Population accounting is mandatory. Base is 1108 passed files / 8101 passed tests at `3f0660eb`. Every file and every test that disappears must be attributed to a named deletion. "A negative delta with an unattributed remainder is a failure, not a success."
- A helper or fixture that exists only for a deleted pin is in scope; a shared one stays and is reported as shared. Measured at base: `document.js`, `report.js` and `source-text.js` are shared by many parity tests; `anchor.js` has exactly two consumers, `anchor.test.ts` and `prose-citations.test.ts`, and `anchor.test.ts` stays, so `anchor.js` stays.
- Gate of record, alone on the host: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. Nothing committed after the gate.
- `vendor-contract.test.ts` SKIPs without `TYPESAFE_API_KEY`; that is UNVERIFIED, not passed. CI must never hold that key.
- A `Risk` line is mandatory. If removing the pins leaves a published artifact unverified, say `item 3` and say exactly what can now change silently.
- Push and merge are not ours.

## Tasks

T1 — verify the population recorded in S3 and measure each pin per S4; record the probe evidence in this document.
T2 — delete the pins; delete only helpers or fixtures exclusive to them, and say which stayed shared.
T3 — add the consult-only section to `AGENTS.md` per S5.
T4 — commit each reviewable slice.
T5 — static gates, the before/after gate timing per S6, and population accounting per S8.
T6 — independent verification per `S#`.

## Log

L1 (human, verbatim): "necesito que la documentacion no interfiera tanto, y que solo sea de consulta"

L2 (assignment, verbatim): "no test in the gate may fail because a document drifted, is uncited, is miscited, or is short of a count." — and the rest of the assignment as recorded in S2 through S8.

L3 (measured at base before any write): `git rev-parse HEAD` = `3f0660eb9cea59180746cbbe2dad7867251fd9e6`; `git status --porcelain` empty; `git ls-files '*.test.ts' | wc -l` = 1114; `docs/openapi/` contains only `ingest.openapi.json`; `AGENTS.md` is 407 lines with `## Development Guidelines` at :5 and `## General Rules` at :305; `pnpm --version` = 11.5.0.

L4 (environment): this worktree had no `node_modules` at all — not a pnpm tree, no `node_modules/.pnpm`, no `node_modules/.package-lock.json`. Dependencies must be installed with `corepack pnpm install --frozen-lockfile` before any test, gate or timing can run. This is environment setup, not part of the change.

L5 (provenance): an earlier exploration pass reported a contradictory HEAD, a dirty tree, and the existence of `docs/openapi/ingest-parity/citations.test.ts`. All three were checked against `git` and `ls` and were false. S3 and L3 record only what those commands returned.

L6 (T1+T2 at HEAD `b3013ec8`, measured with the four pins still present and GREEN — 4 files / 68 tests: 7+6+6+49):
- Population re-verified: the four pins exist and are green today; `docs/openapi/ingest-parity/citations.test.ts` is still absent (L5), so four files are deleted, not five.
- S4 probes: transcriptions under `/tmp/dlw-probes/` (never in the repository), run with `corepack pnpm exec tsx`; the real exported `X_SOURCE_PATTERN`, `assertXSourceHolds` and `resolveAnchor` were imported rather than transcribed. Every transcription first reproduced the live pin's verdict on the real documents (green/green).
  - `citations.test.ts`: 240 tokens / 248 citations, 0 problems. WOULD-CATCH: a 189-citation document (< `MINIMUM_CITATIONS` 190); a citation past EOF (`citations.test.ts:269-270` of a 260-line file); a blank line (`:37`); a missing file. PASSES-WHILE-WRONG: `#/components/schemas/JobLintState/description` cites `packages/wiki/src/dimensions/coordinator.ts:938` for `options.classifyThreats?.(input) ?? []`, which lives at **:947**; :938 is the JSDoc line `* @throws Whatever the classifier threw, unwrapped.` — existing, non-blank, in bounds, every check green.
  - `x-source.test.ts`: all 156 `x-source` values pass `X_SOURCE_PATTERN` and resolve their anchor. WOULD-CATCH: `docs/foo.ts:12`, `packages/api/src/host/api.ts` (no `:line`), `test/foo.ts:3`. PASSES-WHILE-WRONG: `packages/api/src/host/api.ts:1` with anchor `/**` passes both checks while line 1 is the file header; and 39 of 156 real anchors occur on more than one line of their own file — `#/components/schemas/IngestDimensionState/properties/status` (`types.ts:169`, anchor `readonly status: IngestStatus;`) also passes on `:422`, a field of a DIFFERENT interface (`IngestJobAccepted`).
  - `prose-citations.test.ts`: `docs/high-threat-resolutions.md` 70 anchor / 0 line; `docs/ingest-api-contract.md` 0 anchor / **312** line at cap 312. WOULD-CATCH: a 313th line citation; an undeclared citation on the migrated page; an unresolved anchor; a basename-only anchor. PASSES-WHILE-WRONG: swapping two currently-correct citations' numbers in `packages/llmwiki-kg/ts/src/server.ts` (`:277-292` naming `handleError` vs `:222-243` naming `app.use`) keeps the count at 312 and the cap intact, every anchor still resolves, and both citations were made false — pin green.
  - `kg-mcp-citations.test.ts`: 48 claims, all green. WOULD-CATCH: a renamed token, a range past EOF, a line the page does not spell. PASSES-WHILE-WRONG: the `tools.ts:409-425` claim's first token `inputSchema: {` occurs on 9 lines of that file, and a page sentence claiming that range "requires an acceptance token" stays green while `required:` is `["stackId", "findingId"]` and the range holds no acceptance token.
- Deleted exactly those four files. No helper is orphaned: after deletion `document.js` 22, `source-text.js` 11, `report.js` 54, `finding-id.js` 19, `x-source.js` 6 importing files; `anchor.js` keeps exactly one consumer, `anchor.test.ts`, so it stays per S7. No `test-typecheck-baseline.json` entry named a deleted file.
- Remaining references: the assignment's `grep -rn 'prose-citations|citations.test|kg-mcp-citations|x-source.test' ...` prints nothing (BRE: `|` is literal); the `-E` form finds only comments in `x-source-scope.test.ts:5,7` naming the deleted `x-source.test.ts`, plus false positives from `test/query-answer-citations.test.ts`.
- Focused checks after deletion: `vitest run packages/api/src/parity/openapi-ingest packages/llmwiki-kg/ts/src/mcp` rc=0, 24 files / 222 tests passed with the test database available (no `LLMWIKI_TEST_ALLOW_NO_DATABASE`); `pnpm run typecheck:tests` rc=0, "2012 files checked; 234 baseline diagnostics in 85 files; no regression".
- Consequence recorded, not acted on (S7): the false `x-source` numbers, the migrated page's 0 line citations and the 312 in `docs/ingest-api-contract.md` stop being correctness debt and become documentation quality, because no gate reads them any more. What can now change silently: `x-source` shape and line numbers, citation counts, and every prose line citation in the two pages — the construct-identity checks (`anchor.ts`, `anchor.test.ts`) and the OpenAPI structural pins stay.

L7 (independent verification, corrections to the record). Verified MET: S3, S7, S8. Three record
errors found, corrected here rather than edited into L1-L6, which stay as written:

1. L6's consequence list for `x-source.test.ts` overstates what is now unpoliced. Line-number
   drift is STILL red: `x-source-scope.test.ts` survives and keeps resolving anchors for the nodes
   it walks (proven: `types.ts:169` -> `types.ts:1` in `docs/openapi/ingest.openapi.json` turns it
   red). What is genuinely unpoliced now: a node with NO `x-source` at all (proven: deleting the
   key from `#/components/schemas/IngestDimensionState/properties/status` leaves all 10 surviving
   parity files 84/84 green), malformed `x-source` on a node that lost its anchor, every citation
   count, every prose citation in both pages, and the `docs/kg-mcp.md` claims.
2. "87 of 248 `x-source` citations" conflates two populations. The artifact carries 156
   `x-source` values (`grep -o '"x-source"' | wc -l` = 156); 248 is the deleted pin's extractor
   count over ALL strings (240 tokens), not the x-source population. Likewise 312 is the extractor's
   count of directory-bearing backticked line citations in `docs/ingest-api-contract.md`; a raw
   `\.ts:[0-9]+` grep finds 326. The figures are quoted from the assignment in S2 and from the pin's
   own measurements; they are not inter-comparable.
3. The AGENTS.md carve-out is permission, not an inventory: nothing in this repository asserts the
   artifact's `openapi` version string, and `routes.test.ts` / `components.test.ts` never existed,
   so "parses as 3.1, declares paths and schemas" names what MAY stay, not what does.

Also established and worth keeping: the published artifact today ships 7 pointers citing
`coordinator.ts:938` for a construct that lives at `:947` -- the green-while-wrong defect this unit
removes policing for, still live in the product and now a documentation-quality problem only.

Open for the Manager, NOT acted on here: `x-source-scope.test.ts` (and `caveats.test.ts`) still call
`assertXSourceHolds`, so they still fail over a miscited document -- the same class of check this
unit deleted. S7 named only five pins and `anchor.test.ts`, so deleting them was out of scope.
