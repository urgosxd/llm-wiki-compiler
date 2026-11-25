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
