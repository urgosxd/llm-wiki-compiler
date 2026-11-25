# Wiki contradiction field removal

Delete the never-produced `LintResult.contradiction` field and its four presence readers, keeping the
`cck:` prefix, the `ev1:` fingerprint bytes and every line the docs pin. Neutrality was proven first
(`chore/wiki-contradiction-field` base `fd0f7ae5`).

## Specs

S1 KEY BYTES. A finding that names no contradiction must get resolution key `deriveLintFindingId(stackId, finding, occurrence)` → `wf:<hex>`, byte-identical before and after. Pin: `deriveLintFindingId("stack-1", {rule:"broken-link", severity:"error", file:"concepts/a.md", message:"broken link: b", line:7}, 0) === "wf:9324adcd4d389ae0"`.

S2 FINGERPRINT BYTES. `EMPTY_EVIDENCE_FINGERPRINT` must keep emitting exactly `ev1:4f53cda18c2baa0c`. It is written into live `acceptances.json` rows for every `wf:` decision; a different byte silently makes existing acceptances stale (`acceptance-store.ts:216`) and re-reports findings a human already justified. If your refactor changes that string, the change is WRONG — stop.

S3 PREFIX RETAINED. `CONTRADICTION_KEY_PREFIX` (`cck:`, `services/resolution/resolution-actions.ts:61`) and its `startsWith` branch at `:327` stay. Only the wiki finding FIELD goes; hand-edited pending records with `cck:` keys must still validate.

S4 SCOPE OF REMOVAL. Remove exactly: `LintResult.contradiction` (`packages/wiki/src/linter/types.ts:98`), the `Contradiction`/`ContradictionSide` types (~:30), `contradictionKey()` (`linter/contradiction-key.ts`), `resolutionKey()` if it is wiki-local and unreferenced outside, and the three presence branches at `dimensions/review-hold.ts:217`, `:262`, `:279` — each replaced by its absent-field path (return `stamped.id`; return `EMPTY_EVIDENCE_FINGERPRINT`; return `""`). Nothing else.

S5 DOC LINE PIN. Do NOT shift a line number in `packages/wiki/src/dimensions/review-hold.ts` at or above line 179: `packages/api/src/parity/openapi-ingest/blocked-409.test.ts:74` reads review-hold.ts:179 and `docs/openapi/ingest.openapi.json` carries 3 `x-source` citations on it. The block comment at `:32-114` must not change length. All four edits are at >=217, so edit below 179 only.

S6 FROZEN SURFACES. Do not touch `BLOCKING_DIMENSIONS`, any KG file (`packages/llmwiki-kg/**`, `packages/wiki/src/dimensions/kg/**`, `src/dimensions/kg/**`), `db/schema.sql`, migrations, `eslint-baseline.json`, `vitest.config.ts`, `mcp/tools.ts`, `test/mcp/union-inventory.ts`, parity goldens, `docs/openapi/ingest.openapi.json`.

S7 ABORT RULE. Before deleting any exported symbol, grep the WHOLE repo (including `packages/api`, `test/`, `src/`, `docs/`) for `Contradiction`, `ContradictionSide`, `contradictionKey`, `resolutionKey`. If any reference exists outside `packages/wiki/src/**` and that file's own colocated tests, STOP, change no production code, and report the exact consumer — that would make this a consumed contract (Risk item 3).

S8 GATES. Colocated suites of every file you touch, counts BEFORE and AFTER; `pnpm run typecheck:tests`; `pnpm exec tsc --noEmit`; `pnpm run lint` exit 0 with the 554/393/420 triple; non-vacuous `fallow` audit `--changed-since fd0f7ae5`; NO full suite. Press `pnpm` as `corepack pnpm`.

S9 DIFFERENTIAL. Capture persisted-artifact bytes on the clean fd0f7ae5 tree FIRST (before any edit, the tree already IS the base), then after your change, then diff. Cover `acceptances.json`, pending-resolution records, `suppressions.json`, and the key+fingerprint for a no-contradiction finding. Any byte difference nobody asked for is a regression: revert and report, do not ship.

## Tasks

- T1: install the toolchain and capture the S9 baseline + BEFORE suite counts on the clean tree.
- T2: remove the field, the two types, `contradictionKey()`, `resolutionKey()` and the three readers (S4) inside the S5/S6/S7 boundaries.
- T3: pin the surviving bytes — S1 on `linter/finding-id.test.ts`, S2 on `dimensions/review-hold.test.ts` — and rewrite the fixtures that asserted the removed branch.
- T4: run the S9 differential over the wiki read/write paths and diff against the baseline.
- T5: run every S8 gate and commit the work unit on `chore/wiki-contradiction-field`.

## Log

- L1 (user, verbatim): 'borrar o dejar inerte que no afecte a wiki'
- L2 (writer, evidence): T1 `corepack pnpm install --frozen-lockfile` exit 0 (628 packages linked; the checkout had no `node_modules` at all). BEFORE counts on the clean tree: finding-id 8, contradiction-key 15, contradiction-surface 3, review-hold 15, resolution-hold 14, suppression 7, resolution-actions 13, acceptance-store 11, blocked-409 5. `classify-document.test.ts` was NOT run before the edit; its case count is unchanged (5 cases in both revisions, `git show HEAD:… | grep -c '^\s*it('` = 5, one assertion removed inside an existing case).
- L3 (writer, evidence): AFTER counts, 10 files / 83 tests green: finding-id 9 (S1 pin), contradiction-surface 1, review-hold 17 (dedupe pinned through `buildReviewHoldFromStamped` + S2 pin), classify-document 5, suppression 7, resolution-hold 14, resolution-actions 13, acceptance-store 11, blocked-409 5. `contradiction-key.test.ts` (15) deleted with the two functions and the fixture it pinned.
- L4 (writer, evidence): S9 differential — `/tmp/s9-baseline.json` vs `/tmp/s9-after.json`, `diff -u` empty (byte-identical): `acceptances.json`, the pending-resolution record, the `wf:` key (`wf:6cd478a1b9c2af84`), the empty-set fingerprint (`ev1:4f53cda18c2baa0c`), and both suppression verdicts (live → no survivors, stale → the finding re-reports). No `suppressions.json` exists in this tree: suppression is the `(stackId, resolutionKey, evidenceFingerprint)` equality over `acceptances.json`.
- L5 (writer, grep evidence): S7 — no reference to `Contradiction`, `ContradictionSide`, `contradictionKey()` or `resolutionKey()` outside `packages/wiki/src/**`. The repo-wide hits are unrelated and untouched: `contradictionKeyOfIdentities`/`contradictionKeyForPair` (foundation, KG), the KG `contradiction_key` column, `ContradictionRef` (frontmatter `contradictedBy`, a different feature) and prose in `odd/tasks/jev-claim-classifier.md`. Not a consumed contract, so Risk item 3 does not apply.
- L6 (writer, evidence): gates — `pnpm run typecheck:tests` 2068 files, 234 baseline diagnostics, no regression, exit 0; `pnpm exec tsc --noEmit` exit 0; `pnpm run lint` exit 0 with 554/393/420; `fallow audit --changed-since fd0f7ae5` exit 0, 12 changed files, no issues.
- L7 (writer, evidence): commit `35d32b6` — `refactor(wiki): drop the unproduced LintResult.contradiction field`. `git diff --stat fd0f7ae5..HEAD`: 12 files changed, 261 insertions(+), 643 deletions(-).
