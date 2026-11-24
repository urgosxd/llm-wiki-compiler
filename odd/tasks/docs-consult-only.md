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
T7 — L8: strip the surviving citation assertions from `x-source-scope.test.ts` (deleted whole), `caveats.test.ts`, `request-pins.test.ts` and `preview-pins.test.ts`, and remove the now-dead `assertXSourceHolds`; commit `test: delete the remaining documentation-citation pins (consult-only docs)` (SHA reported to the Lead: a tree cannot name the commit that contains it).
T8 — L9: strip the last citation-class `it`s (`preview-pins` body parity, plus the residue the drift measurement found in `blocked-409.test.ts` and `state-pins.test.ts`), remove the helpers they orphaned, and measure ZERO redness under total `x-source` drift in two passes; commit `test: strip the last citation-derived property parity`.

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

L8 (T7 at HEAD `432bc84c`, branch `chore/docs-consult-only-final`; this is the slice L7 left open).
Ruling executed: citation-class assertions fail because a document citation no longer matches the
code at that location, and they go; structural assertions read only the already-loaded JSON
artifact and they stay. Where an `it` mixed both, the structure stayed and only the citation
assertion was removed, with the title rewritten so it no longer claims what went away.

Environment (owner-authorized, prerequisite for every check): this worktree had no `node_modules`.
`corepack pnpm install --frozen-lockfile` rc=0 (628 packages, 1.4 s, warm store); afterwards
`node_modules/.pnpm` and all four `@repo/*` links exist and `node_modules/.package-lock.json` does
not, so `test/global-setup.ts` accepts the tree. `git status --porcelain` empty before and after;
`HEAD:package.json` = `d549058b`, `HEAD:pnpm-lock.yaml` = `52587d44`, both unchanged. `node_modules`
is covered by `.gitignore:8`.

Base state of the four files: 4 files / 35 tests, all green (x-source-scope 2, caveats 13,
request-pins 10, preview-pins 10).

RED probe, exactly as assigned (`docs/openapi/ingest.openapi.json`, one `x-source` line number
`types.ts:169` -> `types.ts:1`, line 1715 of the artifact): **1 failed / 34 passed**.
RED: `x-source-scope.test.ts > every x-source in the document resolves, not just the walked
subtrees > resolves every node carrying an x-source to the anchor it claims`.
GREEN (every other `it` in the four files), including every `it` whose citation subject the probe
did not touch. That probe is one node, so it cannot by itself redden a pin that resolves a
different citation; the P/S ruling was therefore made empirical per file with four further
temporary drifts, each reverted to committed bytes with `git checkout --`, after which
`git status --porcelain` and `git diff --stat` showed the artifact clean:
- drift every citation in `packages/api/src/host/api*.ts` (49 values) -> RED:
  `preview-pins > declares the POST on one token, keyed by the pending token, with no request body`,
  `preview-pins > documents the token parameter as required, with the store's own grammar`,
  `preview-pins > documents the preview body the host module declares, member for member`,
  `preview-pins > documents the held write without the caller's own source document`,
  `request-pins > resolves the x-source of every REQUIRED request field`,
  `request-pins > documents as required exactly the fields the code refuses to do without`,
  `x-source-scope > resolves every node carrying an x-source to the anchor it claims`. 7 failed.
- drift every `jobs/types.ts` citation (48) -> RED: `caveats > declares the lint property on
  IngestJob, referenced and sourced`, `caveats > documents exactly the lint fields the code
  declares, each one sourced`, `caveats > documents the code's threat levels, each sourced, none
  promised at zero`, `x-source-scope > resolves every node ...`. 4 failed.
- drift every `packages/llmwiki-kg` citation (18) -> RED: `x-source-scope > resolves every node ...`
  only. 1 failed.
- drift all 156 citations -> 10 failed, the union of the above plus nothing new: the four
  `preview-pins` above, the three `caveats` above, the two `request-pins` above, and
  `x-source-scope > resolves every node ...`. The other 25 stayed green under a total drift, which
  is the empirical definition of structure: they never read the code a citation points at.
- Two pins were vacuous and never appear in any red list, even with all 156 citations drifted:
  `request-pins > backs a claimed schema validator with a validator on the cited line` (no body
  declares `x-validation: "schema"`; both bodies are `hand-rolled`, so its body never ran) and
  `request-pins > keeps every documented enum member a quoted literal on its cited line` (no
  request-body property carries an `enum`). They are the debt class S4 describes, deleted with
the rest.

Deleted, per file (10 `it`s in total: 8 in `request-pins.test.ts` and 2 with the whole deleted file):
- `x-source-scope.test.ts` DELETED (2 `it`s): `resolves every node carrying an x-source to the
  anchor it claims` (citation) and `covers the parameter and response-schema nodes the
  operations-and-schemas walk skips` (green under every probe, deleted per the ruling: it asserts
  that citations EXIST on `parameters`/`responses` nodes, which is coverage of the provenance walk
  whose only consumer was the deleted anchor check, not a schema or `paths` guarantee).
- `request-pins.test.ts` (8 `it`s, leaving 2): `backs a claimed schema validator with a validator on the cited
  line`, `resolves the x-source of every REQUIRED request field`, `documents as required exactly the
  fields the code refuses to do without`, `keeps every documented enum member a quoted literal on
  its cited line`, and the whole `the request pins can fail` describe with its four `it`s: `rejects
  an enum member the cited line does not quote`, `reports a required list that dropped a field the
  guard refuses to do without`, `accepts the two members the cited line really quotes`, `reports a
  required field whose node carries no x-source`. Helpers that went
  with them: `requiredFromCode`, `REQUIRED_GUARDS`, `enumProblems`, `requiredOf`, `propertyNode`,
  `CONFIRM_SOURCE`.
- `caveats.test.ts`: no `it` deleted; 3 had only their citation assertions removed.
- `preview-pins.test.ts`: no `it` deleted; 2 lost an `assertXSourceHolds` call and 1 lost a citation
  expectation.

Kept, with the citation assertion removed and the title rewritten where it claimed one:
- `caveats > declares the lint property on IngestJob, referenced to JobLintState` (was `... referenced
  and sourced`): `toBeDefined` + `$ref === "#/components/schemas/JobLintState"` kept.
- `caveats > requires every lint field the schema documents` (was `documents exactly the lint fields
  the code declares, each one sourced`): `required` vs documented names inside the artifact kept;
  the `propertyNamesFrom(point.file, point.line)` comparison and the per-field `assertXSourceHolds`
  flatMap removed.
- `caveats > documents the code's threat levels, none promised at zero` (was `..., each sourced,
  none promised at zero`): the union-members-vs-documented-keys comparison and the "always 0"
  refusal kept; per-level `assertXSourceHolds` removed. The assignment's caveats bullet named only
  two `it`s in that file; this third one also called `assertXSourceHolds` (line 220 at base) and the
  drift probe reddened it, so the class rule applied.
- `preview-pins > declares the POST on one token, keyed by the pending token, with no request body`:
  `assertXSourceHolds` on the operation removed, `requestBody` absence kept.
- `preview-pins > documents the token parameter as required, with the store's own grammar`:
  `assertXSourceHolds` on the parameter removed; `isJsonObject` guard, `required === true` and the
  `^[A-Za-z0-9_-]+$` pattern kept.
- `preview-pins > says the compiled pages do not exist before the decision` (was `..., and names the
  line that prevents it`): `PAGES_GAP_PHRASE` kept, the `toContain("services/resolution/types.ts:25")`
  expectation removed.
- Untouched: the verdict-enum, forbidden-job-properties, threat-required, absent-level-prose and
  deprecation `it`s in `caveats`; the validation-kind and `NO_SCHEMA_PHRASE` `it`s in
  `request-pins`; the preview property-set, forbidden-property, `x-reachable-today` and failure-case
  `it`s in `preview-pins`; every prose-containment assertion; `anchor.test.ts`; the artifact.

`x-source.ts`: `assertXSourceHolds`, `anchorString` and `resolveLine` removed as dead, together with
the `source-text.js` import they needed; `X_SOURCE_PATTERN`, `SourcePoint`, `xSourceString` and
`splitXSource` kept (`blocked-409.test.ts`, `state-pins.test.ts` and `preview-pins.test.ts` import
the last two). Post-edit population of `grep -rn "assertXSourceHolds" --include=*.ts .`: exactly 1
line, `x-source.ts:6`, and it is the header comment that records why the function is gone -- no code
reference survives.

`AGENTS.md` UNCHANGED: its "Documentation is consult-only" section is still true sentence by
sentence after these deletions (the policy, the 938/947 evidence, "ones that survive are legacy, not
precedent" -- which now covers the surviving preview property-set pins -- and the carve-out naming
behaviour and structural artifact checks, which still exist). Editing it would have been a style
change, not a correction.

Checks: `vitest run packages/api/src/parity/openapi-ingest` rc=0, 9 files / 74 tests passed (base
directory had 10 files; the one file and its 2 tests are the deletion above, and `request-pins`
went 10 -> 2; `caveats` 13 -> 13 and `preview-pins` 10 -> 10 by retitle only). `pnpm exec tsc
--noEmit` rc=0. `pnpm run typecheck:tests` rc=0, "2011 files checked; 234 baseline diagnostics in 85
files; no regression" (2012 before: the deleted file). `pnpm run fallow:ci` rc=0, "0 dead-code, 0
complexity, 0 duplication introduced since main". `pnpm run lint` rc=1 on exactly the two
pre-existing files named in S8 (`packages/api/src/host/api-resolutions.test.ts`,
`test/services/preview-readonly.test.ts`), no violation in any file this slice touched; not fixed,
not baselined, `eslint-baseline.json` untouched.

Consequence, recorded not acted on: `x-source` lines are now read by no gate at all. What can
change silently from here: a miscited `x-source` line number anywhere in the artifact, a citation
that points past the end of its file, a `x-source-anchor` that no longer matches the line it names
(the extension is now read by nothing), a request field marked `required` that no guard enforces,
a request enum member the code rejects, and a `JobLintState` field the cited interface does not
declare. The construct-identity tool (`anchor.ts` + `anchor.test.ts`) and the artifact-schema pins
still fail loudly.

Open decision handed to the Manager, not taken here: `preview-pins > documents the preview body the
host module declares, member for member` and `preview-pins > documents the held write without the
caller's own source document` read the code through `codeProperties()` (`splitXSource` +
`propertyNamesFrom` at the cited line) and BOTH go red when the artifact's citations drift -- the
api.ts drift probe reddened them. The assignment said to leave the property-set `it`s untouched
while also saying a kept `it` that reddens under a drift probe is citation-class; the explicit keep
won and the evidence is recorded here, because deleting them would remove the only doc-vs-code
member parity those two schemas have.


L9 (T8 at HEAD `368e7b8d`, branch `chore/docs-consult-only-final`). Two things: a rule applied to the
`it`s L8 left flagged, and the first measurement of the POST-edit tree. L8's open question is closed
here by the Lead's withdrawn keep ruling; the drift residue below is what L8's method could not see.

The rule, stated once and applied to everything below: any `it` that can go red because a citation in
`docs/openapi/ingest.openapi.json` points somewhere else is citation-class and does not survive.
Literal or self-contained artifact assertions are structure and stay.

TASK 1 — the two flagged `its`, both citation-class.
- DELETED `preview-pins > documents the preview body the host module declares, member for member`.
  Its whole body was `compare(pointer, node, codeProperties(...))`, and `codeProperties` resolved the
  artifact's own `x-source` to read `PendingResolutionPreview` — the api.ts drift reddened it. Deleted
  with the `describe` retitled `the preview documents the fields it answers with (S3)`.
- STRIPPED, not deleted, `preview-pins > documents the held write without the caller's own source
  document` -> retitled `documents the held write as slug and writeStatus, without the caller's own
  source document`. Removed exactly one expectation:
  `const problems = compare(held.pointer, held.node, codeProperties(held.pointer, held.node)); expect(problems, ...).toEqual([])`.
  KEPT unchanged: `expect([...documentedProperties(held.node)].sort()).toEqual(["slug", "writeStatus"])`
  and `expect(descriptionOf(held.node)).toContain(NOT_ECHOED_PHRASE)`.
- `caveats.test.ts` CONFIRMED, by reading and by grep: the retitled lint-fields `it` (`requires every
  lint field the schema documents`) reads no code at all — `schemaAnchored` + `documentedProperties` +
  `lint["required"]`, compared INSIDE the artifact. `grep -n "propertyNamesFrom\|lineAt" caveats.test.ts`
  prints nothing, so no such read survived; nothing removed there. The file's remaining code read is
  `membersFrom`/`sourceLines` on the hardcoded `THREAT_SOURCE = "packages/foundation/src/lint-threat.ts"`
  + `export type Threat =` marker, which is a fixed path in the test, not a citation in the artifact.
- File header of `preview-pins.test.ts` rewritten: the paragraph that said the field list is "read from
  the source and not copied here" is false once the parity comparison is gone; it now says the field
  list is asserted as literal artifact content and why member parity is deliberately not pinned.

TASK 2 — the acceptance condition, measured for the first time on the post-edit tree.
Consumer population, from the two assigned greps, not from memory:
- `grep -rln "ingest.openapi.json" --include=*.ts .` -> ONE file, `packages/api/src/parity/openapi-ingest/document.ts`
  (the loader). The artifact has no other direct consumer.
- `grep -rln "loadDocument\|DOCUMENT_PATH" --include=*.ts packages/ test/` -> `document.ts`,
  `selectors.ts`, and exactly 8 test files: `blocked-409`, `caveats`, `flow-labels`, `locator`,
  `preview-pins`, `request-pins`, `route-coverage`, `state-pins`. The three
  `packages/llmwiki-kg/ts/src/routes/...` hits are `loadDocumentText`/`uploadDocument`, unrelated
  identifiers, not the artifact. `anchor.test.ts` is NOT in the population (it reads `mkdtemp` fixture
  copies); it was still run, because it is cheaper to include it than to argue.
So the consumer test population is exactly those 8 files; every run below used
`corepack pnpm exec vitest run packages/api/src/parity/openapi-ingest` (9 files with `anchor.test.ts`).

Two drift passes, each on the tree about to be committed, each reverted to committed bytes afterwards
(`git checkout -- docs/openapi/ingest.openapi.json`, then `git status --porcelain` and
`git diff --stat -- docs/openapi/ingest.openapi.json` both empty of that path, plus
`sha1sum` of the working file equal to `git show HEAD:...`'s `e16a97c6`). No citation was ever "fixed";
no prose, description, phrase or count was touched — the scripts rewrite the integer after the colon in
`"x-source": "path:N"` and nothing else (156 values, 156 changed lines, 1:1 before/after in the diff).

- PASS A — every `x-source` line moved to a WRONG BUT EXISTING line of its own file (`drift_existing.py`:
  deterministic, half the file's length away, so it lands AFTER the cited construct about half the time).
  `drift=156/156`. PRE-EDIT tree: **6 failed | 67 passed**, 2 files failed — and BOTH files were absent
  from every red list L8 collected. POST-EDIT tree: **0 failed | 67 passed, 9 files passed**.
- PASS B — every `x-source` line set to `path:1` (L8's method, `drift.py '*'`). `drift=156/156`.
  PRE-EDIT tree: **5 failed | 68 passed**, 2 files failed. POST-EDIT tree: **0 failed | 67 passed,
  9 files passed**.
ACCEPTANCE: zero failed tests on both passes, post-edit. MET.

WHY L8's FIVE PASSES FOUND NONE OF THIS. `writeJsonBodyKeys`, `propertyNamesFrom` and `membersFrom` all
scan FORWARD from the cited line, so rewinding a citation to `:1` still finds the construct and stays
green: pass B alone is blind to them. Pass A caught one `it` that pass B did not
(`blocked-409 > documents exactly the keys writeBlockedByThreat passes to writeJson`,
`writeJsonBodyKeys` at `api-resolutions.ts:389` after drift vs `:125` committed). The predecessor's
method could not have found this residue; moving a line number to a *wrong but later* line is what makes
a forward scanner fail.

RESIDUE STRIPPED (6 `it`s in 2 files, all measured red, none of them in L8's record):
- `blocked-409.test.ts`, 8 -> 5 tests, `describe the 409 blocked body is the body the writer produces`
  retitled `the pending payload a client reads is the hold record's`:
  - DELETED `documents exactly the keys writeBlockedByThreat passes to writeJson` (body:
    `compare(pointer, node, writerKeysOf(...))` reading the writer at the schema's `x-source`).
  - DELETED `documents the three fields of FindingRemediation and no others` (body:
    `compare(..., codeProperties(...))`), and the `describe the remediation a client renders is the shape
    the source produces` that held it, which is left with no `it`.
  - DELETED `documents the pending type's own members` (`compare(..., membersAt(xSourceString(...)))`;
    the red was `review-hold.ts:361 does not name a construct with members within 40 lines`).
  - KEPT `documents the pending payload the hold record carries` — it reads `review-hold.ts:179`, a
    FIXED line written in the test, not an artifact citation, so it stayed green under both passes and
    is outside the class; also kept `allows the null pending...` and the three self-tests that read
    fixed lines.
- `state-pins.test.ts`, 6 -> 3 tests, `describe the job status vocabularies are the code's` retitled
  `the job status vocabularies hold together`:
  - DELETED `documents the ingest status union the code declares` and `documents the compile status
    union the code declares` (body: `unionProblems`, i.e. documented enum vs `codeMembers` read at the
    node's `x-source`, plus the `x-terminal` list vs `terminalMembers` read at `x-terminal-source` — both
    are reads of code through the artifact, so both halves are citation-derived and the `it` has nothing
    left without them).
  - DELETED `rejects a status the union does not declare` (a self-test whose body called
    `codeMembers(schema.pointer, schema.node)` on the real node, so it reddened with the artifact's
    citation; it also proved a pin that no longer exists).
  - KEPT, retitled `marks no state terminal that its own enum does not document` (was `marks exactly the
    terminal states the settling predicates accept`; the artifact-internal `x-terminal` subset check,
    green under both passes, and the title no longer claims the predicate), plus `rejects a node with no
    x-terminal-source` and `reads the settled set from the predicate, not from the union` (fixed line).
- `preview-pins.test.ts`, 10 -> 9 tests (the Task 1 deletion above).

HELPERS ORPHANED AND REMOVED (fallow:ci named them, so none of this is judgement):
- `preview-pins.test.ts`: `codeProperties`, and the now-unused `propertyNamesFrom`, `splitXSource`,
  `xSourceString` imports. `compare` STAYS (the two self-tests that prove it can fail use it) and
  `documentedProperties` stays.
- `blocked-409.test.ts`: `writerKeysOf`, `codeProperties`, the now-unused anchors `PENDING_TYPE_ANCHOR`
  and `REMEDIATION_TYPE_ANCHOR`, and the `xSourceString` import. `membersAt`, `compare`,
  `documentedProperties`, `propertyNamesFrom`, `writeJsonBodyKeys`, `splitXSource` all stay in use.
- `state-pins.test.ts`: `unionProblems`, `codeMembers`, `compareList`, and the `xSourceString` import.
- `x-source.ts`: `xSourceString` and `X_SOURCE_PATTERN` — first `fallow:ci` run said
  "1 dead-code: x-source.ts:21 X_SOURCE_PATTERN, :38 xSourceString", i.e. this slice removed the last
  consumer of both. Removed with the `JsonObject`/`JsonValue` import; `splitXSource` and `SourcePoint`
  stay (`blocked-409`, `state-pins` and `request-pins` import `splitXSource`). Header rewritten: it now
  records that the shape check went with the citation pins.

Per-file counts AFTER this slice (`vitest run packages/api/src/parity/openapi-ingest`, 9 files / 67
tests): anchor 12, blocked-409 5, caveats 13, flow-labels 12, locator 4, preview-pins 9, request-pins 2,
route-coverage 7, state-pins 3. Delta from `368e7b8d` (74): -7, fully attributed — preview-pins -1
(Task 1), blocked-409 -3, state-pins -3. No `it` disappeared without a name here.

FENCE RESPECTED: the artifact's prose, descriptions, phrases and counts are untouched (the drift is a
line number and it was reverted; identical sha1). The prose-containment checks survive and were GREEN
under both passes — `PAGES_GAP_PHRASE`, `PREVIEW_UNREACHABLE_REASON`, `NOT_ECHOED_PHRASE`, both threat
count `it`s and every `descriptionOf(...).toContain(...)`, which is why `caveats.test.ts` is still 13/13
and `preview-pins` only lost the one parity `it`. That a PROSE drift reddens them is untouched and is a
separate decision going to the Manager.

Checks: `vitest run packages/api/src/parity/openapi-ingest` rc=0, 9 files / 67 tests; `tsc --noEmit`
rc=0; `typecheck:tests` rc=0, "2011 files checked; 234 baseline diagnostics in 85 files; no regression";
`fallow:ci` rc=0, "0 dead-code, 0 complexity, 0 duplication introduced since main" (first run was rc=1
with the two x-source.ts exports, fixed by deleting them, not by a suppression); `lint` rc=1 on exactly
the two pre-existing files named in S8 (`packages/api/src/host/api-resolutions.test.ts`,
`test/services/preview-readonly.test.ts`), no violation in any file this slice touched, not fixed, not
baselined. Limits: preview-pins 162 lines, blocked-409 103, state-pins 81, x-source.ts 45; longest test
well under 40 lines. Turbo full gate NOT run (the Lead runs it next, alone).

Consequence, recorded not acted on: this slice widens L8's silent-change list. What can now change with
no gate failing: every item in L8's list, plus the 409 body's field list against `writeBlockedByThreat`
and against `FindingRemediation`/`ReviewHoldPending`, the documented `IngestStatus`/`CompileStatus` enums
against the unions they cite, the `x-terminal` list against the predicates it cites, the preview body's
member parity against `PendingResolutionPreview`, and the SHAPE of an `x-source` value itself (nothing
validates it any more: `X_SOURCE_PATTERN` is gone). Still loud: `anchor.ts`/`anchor.test.ts` construct
resolution, every prose pin, and the artifact-internal structure pins (property presence, `$ref`,
`required` vs documented, forbidden sets, `x-terminal` subset, `x-reachable-today`).

Commit: this commit (`test: strip the last citation-derived property parity`) — a tree cannot name its
own SHA; the SHA is reported to the Lead in the handoff.
