# lint-boundary-exception — branch fix/lint-boundary-exception — base 9881e55683028fc81219c7e53d64a682708357f1

Scope: the last two diagnostics keeping `pnpm run lint` red on main, and the declared exception that retires them without weakening anything.

## Specs

S1 — Why the two imports exist. `test/services/preview-readonly.test.ts` proves that a preview answered on a held token moves nothing (no file in the wiki tree, no row in any `wiki` schema table) while the same token's commit does move both. `@repo/kg/db` (`createClient`, `createDatabase`) is what makes the row-count assertion possible at :84-86 feeding `expectInstrumentsLive(...)` at :248. `../../packages/api/src/host/server.js` (`startHost`, `buildViewerSnapshot`) is what produces the `host.origin` consumed at :250 and the real commit path-diffed at :252. Both imports are LOAD-BEARING: the assertions cannot be expressed without reaching both the kg tables and the live api host from one file.

S2 — Chosen resolution: a path-scoped exception in the boundary rule configuration, and why the others were rejected. (a) rejected: imports are load-bearing, no narrower specifier or fixture exists. (b) rejected: relocation to the only permitted, vitest-collected location `packages/api/**` (API_ZONE) lands the file where `no-restricted-imports` is set to `"off"`, replacing a declared two-specifier exception with a blanket invisible one, and re-homes a cross-package integration test out of `test/services/`. (c) chosen: the exception names one file path, carries a written rationale, and ships with a negative test proving the same imports are still reported in every other file.

S3 — The exception must not weaken any assertion, must not drop or skip the test, and must never be implemented by editing eslint-baseline.json. No `eslint-disable` comment anywhere.

## Tasks

T1 | S1 | record why the imports exist | 356e5607 | done
T2 | S2,S3 | path-scoped exception in eslint.config.mjs | 356e5607 | done
T3 | S2,S3 | negative test proving the rule still forbids the imports elsewhere | 356e5607 | done
T4 | S3 | gates: lint / typecheck / fallow | 356e5607 | done

## Log

L1 — the user request verbatim:

"Project assignment for branch fix/lint-boundary-exception: AUTHORIZED. This is the last thing keeping pnpm run lint red. main = 9881e55683028fc81219c7e53d64a682708357f1. The boundary rule is scripts/eslint-rules/dimension-boundary.mjs plus no-restricted-imports in eslint.config.mjs; it forbids wiki->kg, kg->wiki, wiki->api and kg->api. Everything else in pnpm run lint is green: these two are the only diagnostics left on main. Never satisfy the gate by editing eslint-baseline.json. No assertion weakened, no test dropped, no it.skip. Do not touch vitest.config.ts, db/schema.sql, mcp/tools.ts schemas, test/mcp/union-inventory.ts, or any production file outside what the chosen option strictly requires."

L2 — the measurement that decided the option. `eslint.config.mjs` sets `no-restricted-imports: "off"` for `API_ZONE = tree("packages/api/")` (the only vitest-collected tree the rule permits, and the one that would hide the exception as a blanket), while `WIKI_SIDE` — `packages/wiki/` plus `test/` plus `scripts/` — carries both `no-restricted-imports` and `local/dimension-boundary` with the same pattern arrays. Both imports are load-bearing at `test/services/preview-readonly.test.ts:84-86` feeding `expectInstrumentsLive` at :248, and :136-137 feeding `host.origin` at :250. No narrower specifier, fixture, or permitted vitest-collected location exists, so option (c) — a declared, path-scoped exception — is the only honest resolution.

L3 — the configuration-digest migration, accepted deliberately. Declaring the exception moves the sha256 of `eslint.config.mjs` that `scripts/lint-ratchet.ts` pins in `eslint-baseline.json` as `configuration`, so `pnpm run lint` refuses the run with "The pinned linter configuration moved (eslint.config.mjs or a linter version); review the run and accept it deliberately with pnpm run lint:update". The two diagnostics are already gone at that point. That refusal is a MIGRATION gate, not a diagnostic allowance: the configuration digest is the pinned identity of the rule set, not a count, and `applyUpdate` in `scripts/lint-ratchet.ts` is its only sanctioned writer — a hand edit is never the path. So `pnpm run lint:update` was run, and the measured diff is the `configuration` line and nothing else: 420 baseline keys before and after, 554 frozen violations before and after, zero per-key drift, `version` and `typescript` unchanged. The rule config is what declares the exception; the baseline absorbed no diagnostic, which is the distinction that keeps the "never satisfy the gate by editing eslint-baseline.json" constraint intact. The owner authorized this acceptance explicitly, conditional on exactly that dry measurement (`2145 files / 420 keys` live against `420` stored).

L4 — the SHA record. T1-T4 all landed in slice 1, `356e56070fc725dd5e81fe25fe12740fd4567801` — one commit holding the config exception, the negative test, the configuration digest it pins and this document, because a commit carrying the config without its digest leaves `pnpm run lint` red at that commit and is not a reviewable slice. The SHA is recorded here rather than inside that commit: writing it into the commit that carries it would change the SHA it names, so the record is appended in a doc-only slice after the fact.
