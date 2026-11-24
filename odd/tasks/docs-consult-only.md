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
