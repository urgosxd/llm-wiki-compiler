# advisory-lock-dsn

Feature: the compilation **advisory lock** and the **work** it guards resolve **one** database through **one** resolver, plus a structural pin that no other source file re-spells the precedence. Branch `fix/advisory-lock-dsn`.

## Specs

**S1 — One resolver, the centralised one, everywhere.** Verbatim: "**One resolver, the centralised one, everywhere.**" and "**If `lock.ts` cannot import it (a package boundary), say so and name the boundary — do not re-implement the precedence locally, because a second copy is the exact defect.**" The lock reaches the resolver through an edge it already has (`lock.ts` → `dimensions/activation.ts`), because `lock.ts` carries no `@repo/kg` boundary allowance of its own.

**S2 — A structural pin, scoped over what it means to cover.** Verbatim: "**And the structural pin matters as much as the behaviour:** **a test asserting that no module other than the one resolver reads `AKS_DATABASE_URL` or `DATABASE_URL` directly.** **A behavioural test cannot catch a second copy being added next month; a structural one can.**" and "**so scope the pin over the set you actually mean: every source file that resolves a database URL.**" The pin matches literal env access and string-literal declarations only — never property reads of an already-resolved value.

NOTE — the pin's scope is HONEST BUT BOUNDED, and `## Gaps` below records exactly where its coverage stops. It must not be read as "no second copy of the precedence can exist anywhere in this repository".

**S3 — Behavioural proof, observed where the work happens.** Verbatim: "**Behavioural test: with only `DATABASE_URL` set, the lock is acquired on **that** database.** **Assert it by observing the lock where the work happens, not by reading the resolver's return value — the defect was that both ends resolved successfully and disagreed.**"

NOTE — the literal shape ("only `DATABASE_URL` set") is carried by `test/lock-advisory-database-parity.test.ts` case "locks the database named by `DATABASE_URL` alone, with no fallback name set", and it BITES: run in a scratch copy outside this repository with `databaseUrlFor` reverted to the pre-change `AKS`-only read, it fails `expected { primary: 0, fallback: 0 } to deeply equal { primary: 1, fallback: 0 }` — the old resolver found no `AKS` name and took a FILE lock, so the database the work uses held no advisory lock at all. A second case pins the `present()` trim boundary: a whitespace `DATABASE_URL` is ABSENT, so the lock lands on `AKS_DATABASE_URL`.

**S4 — The six static gates, each reported separately.** Verbatim: "**Run the `STATIC_GATES` six and report **each separately**. A `fallow:ci` that prints "compared nothing" is not a green.**"

**S5 — Reuse off, explicitly.** Verbatim: "**`TESTCONTAINERS_REUSE_ENABLE=false` explicit; report whether the run printed `started`/`reused:false`/`schema replayed`.** **The default is reuse, and unset silently adopts a ten-hour-old shared container.**"

**S6 — Scope of the run and of the delivery.** Verbatim: "**Do not run the full suite** — the gate of record is mine, one branch at a time." and "**Nothing pushed, no PR, no merge.**"

**S7 — Risk on every commit.** Verbatim: "**`Risk:` on every commit.** **This is `item 4`; state it and say what the mitigation is.**"

**S8 — No bypasses.** Verbatim: "**Never `--no-verify`, never `HUSKY=0`, no suppressions, no baselines.**"

## Allowed edit surfaces

Declared by the parent before work, with ONE addition granted mid-task and recorded in L7:

- `odd/tasks/advisory-lock-dsn.md` (this document)
- `packages/llmwiki-kg/ts/src/database-url.ts`
- `packages/llmwiki-kg/ts/src/config.ts`
- `packages/wiki/src/dimensions/activation.ts`
- `packages/wiki/src/utils/lock.ts`
- `scripts/link-candidates-db.ts`
- `test/lock-advisory-database-parity.test.ts` (new)
- `test/database-url-resolver-scope.test.ts` (new)
- `packages/llmwiki-kg/ts/src/core-index.ts` — **GRANTED mid-task (L7).** One name added to the existing `export { … } from "./database-url.js"` block, because `@repo/kg` resolves to this file (`packages/llmwiki-kg/ts/package.json` `exports["."]`) and that block is the only publication point for the resolver on that specifier. Additive; no new specifier, no lint allowance, no baseline entry.

## Gaps

The structural pin (`test/database-url-resolver-scope.test.ts`) covers the five source roots `packages/wiki/src`, `packages/llmwiki-kg/ts/src`, `packages/api/src`, `packages/foundation/src`, `scripts`. Two boundaries are recorded here rather than closed, because closing them would widen the pin beyond what this change measured:

1. **`test/` is not scanned, and `*.test.ts` is skipped inside the roots that are.** A second copy of the precedence smuggled into a test helper would NOT be caught. Concrete example: `test/fixtures/per-run-database.ts:72` declares `const DIMENSIONS_DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL";`. No production reader exists there today — the fixture sets the variable for the dimension layer and resolves nothing — so the gap is recorded, not closed.
2. **The allow-list has four modules, and one of them is a gap rather than an approval.** `scripts/schema-parity-check.ts` is labelled in the test itself as an ALLOW-LISTED GAP: it names `DATABASE_URL` as its `psql` target and declares no precedence PAIR, so it cannot disagree about which of two names wins, but it is blind to `AKS_DATABASE_URL`. And `scripts/apply-schemas.sh` (shell, `$DATABASE_URL` only) is outside the pin ENTIRELY, because the pin covers TypeScript sources.

## Tasks

- **T1** — Feature document (this file). No source write. Specs: —. Route: worker. Status: done. Commit: bc832be6
- **T2** — RED: `test/lock-advisory-database-parity.test.ts`, two real databases, the lock observed in `pg_locks` where it lands, plus the stack gate. Specs: S3, S5. Route: worker. Status: done (RED recorded in L3). Commit: bc832be6
- **T3** — RED: `test/database-url-resolver-scope.test.ts`, the structural pin over the real source tree with its allow-list and its population proof. Specs: S2. Route: worker. Status: done (RED recorded in L4). Commit: bc832be6
- **T4** — GREEN: `configuredDatabaseUrl` in `packages/llmwiki-kg/ts/src/database-url.ts`, `resolveDatabaseUrl` rewritten on top of it, the re-export in `config.ts`, and (L7) the publication on the `@repo/kg` barrel in `core-index.ts`. Specs: S1. Route: worker. Status: done. Commit: bc832be6
- **T5** — GREEN: the wiki seam — `configuredDatabaseUrl` added to the existing `@repo/kg` import and republished source-lessly, with `isDatabaseConfigured` left untouched per L7(a). Specs: S1. Route: worker. Status: done. Commit: bc832be6
- **T6** — GREEN: `packages/wiki/src/utils/lock.ts` and `scripts/link-candidates-db.ts` delegate their precedence, their own copies deleted, both docstrings corrected. Specs: S1, S3. Route: worker. Status: done. Commit: bc832be6
- **T7** — Verification and the work-unit commit: the two new files, the preserved-baseline suites, the `STATIC_GATES` six separately, `pnpm run build`, then one commit carrying the `Risk:` line. Specs: S4, S5, S6, S7, S8. Route: worker. Status: done. Commit: bc832be6
- **T8** — Close-out after an independent audit: the S3 literal case and the `present()` trim boundary added to `test/lock-advisory-database-parity.test.ts`, the ledger's hash corrected, the pin's bounded scope recorded in `## Gaps`, then one close-out commit. Specs: S3, S2, S4, S5, S6, S7, S8. Route: worker. Status: done. Commit: the close-out commit, see L11

The four recon questions. Line numbers are as they read AFTER this change (`HEAD bc832be6`); the pre-change numbers that measured the defect are kept where they are the evidence.

1. **What does `lock.ts` resolve, and through what function?** It has no precedence of its own any more: `packages/wiki/src/utils/lock.ts:354` `function databaseUrlFor(env: NodeJS.ProcessEnv = process.env): string | undefined` keeps only the policy gate (`:355` `if (stackIdOf(env) === undefined) return undefined;`, with `stackIdOf` at `:303`) and delegates at `:356` `return configuredDatabaseUrl(env);`. Before the change the same function was at `:345-349` and its only read was `:347` `const configured = (env[AKS_DATABASE_URL_ENV_VAR] ?? "").trim();`, against a private constant at `:74` `const AKS_DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL";` — that constant and that line are DELETED. Answer then: **`AKS`-only**, one name, no `DATABASE_URL` fallback and no vendored default. Answer now: **shared**, through `packages/llmwiki-kg/ts/src/database-url.ts:106` `configuredDatabaseUrl`.
2. **Where is the lock used, and what work does it guard?** `packages/wiki/src/utils/lock.ts:285` `held = await tryAcquirePostgresLock(dsn, lockKey)` inside `acquireDatabaseLock` (`:273`), reached from `acquireLock` (`:414`); the release is `releaseLock` (`:625`) and the bounded variant `acquireLockBlocking` (`:204`). The work it guards dials the resolver itself — `packages/wiki/src/dimensions/activation.ts:255` `createDimensionsDatabase` and `:417` `const databaseUrl = resolveDatabaseUrl(env);` — so the lock and the writes are the same question, and before this change they were answered by two different rules.
3. **Are there other advisory-lock sites?** One production site, not two: `packages/wiki/src/utils/lock-postgres.ts:108` `select pg_try_advisory_lock(...)` and `:143` `select pg_advisory_unlock(...)`, reached only through `lock.ts`'s facade. The remaining `pg_advisory` hits are tests and one fixture (`test/fixtures/quickstart-lock-holder.ts:61`, `:121`) plus prose in `packages/wiki/src/compiler/index.ts:379` and `packages/wiki/src/utils/mutation-lock.ts`. The brief's "these two" (lock and script) is therefore one lock site plus one script that takes **no** lock at all.
4. **Does `scripts/link-candidates-db.ts`'s resolver differ, and how?** Side by side, before:

   - `scripts/link-candidates-db.ts:177-180` (pre-change): reads `("AKS_DATABASE_URL")` only, then falls back to `testDatabaseUrl(env)` — the **test fixture's** resolver, so its answer for "unset" is a test database and `DATABASE_URL` was invisible to it.
   - `packages/llmwiki-kg/ts/src/database-url.ts:94-100` (pre-change): `DATABASE_URL` → `AKS_DATABASE_URL` → `DEFAULT_DATABASE_URL` (`:43`), each trimmed and empty-as-absent (`:72` `present`).

   Same name, opposite precedence, different fallback. After the change the script's `resolveDatabaseUrl` (`scripts/link-candidates-db.ts:180-182`) is `configuredDatabaseUrl(env) ?? testDatabaseUrl(env)`, importing the resolver at `:53` through the wiki seam, and the numbers it used to read are gone. Its only consumer is `scripts/measure-semantic-link-candidates.ts:223` `openReadOnlySession(resolveDatabaseUrl())`.

Post-change resolver citations, for the record: `packages/llmwiki-kg/ts/src/database-url.ts:58` `DEFAULT_DATABASE_URL`, `:73` `DATABASE_URL_ENV_VARS`, `:87` `present`, `:106` `configuredDatabaseUrl`, `:131` `resolveDatabaseUrl`; `packages/llmwiki-kg/ts/src/config.ts:8` and `:480`; `packages/llmwiki-kg/ts/src/core-index.ts:112-116`; `packages/wiki/src/dimensions/activation.ts:56-64` (one `@repo/kg` specifier), `:100` (the republished list), `:122` (the source-less `export { configuredDatabaseUrl };`), `:240` `isDatabaseConfigured` (unchanged from the base), `:79` the republished `AKS_DATABASE_URL_ENV_VAR`.


## Log

**L1** — The assignment brief, verbatim (its own headings demoted to bold so this document's section structure survives; the words are unchanged):

> # The advisory lock is taken on a different database than the one the work uses
>
> **What was measured**
> **`packages/wiki/src/utils/lock.ts:74,347` resolve `AKS_DATABASE_URL` alone**, while the graph resolver — which `main` now centralises — is `DATABASE_URL` (trimmed, non-empty) → `AKS_DATABASE_URL` (trimmed, non-empty) → vendored default.
>
> **If those two disagree, the lock is taken in one database and the work happens in another.** **A `pg_advisory_lock` taken on a different database is not a weaker lock; it is **no lock at all**, while the code around it believes it holds exclusivity.** **That is `Risk: item 4` — concurrency — and it is worse than having no lock, because a missing lock fails loudly and a lock in the wrong place fails by racing.**
>
> **And `scripts/link-candidates-db.ts:177` exports its **own** `resolveDatabaseUrl` with different semantics.** **A second function with the same name and different rules is how the next caller picks the wrong one.**
>
> **Verify before you fix**
> **Reproduce the split, do not take the line numbers on trust — they were quoted by a sibling unit's report, not by you.** **`path:line` quoted, or UNVERIFIED with the command whose output was empty.**
> 1. **What does `lock.ts` actually resolve, and through what function?** **Quote it, and state whether it is `AKS`-only, `DATABASE_URL`-only, or shared.**
> 2. **Where is the lock **used**, and what work does it guard?** **A lock guarding work in the same database is a different problem from one guarding cross-database work.**
> 3. **Are there other advisory-lock sites?** **`grep` for `advisory` across the repo and report the count and the paths.** **If there are more than these two, say how many.**
> 4. **Does `scripts/link-candidates-db.ts:177`'s resolver actually differ, and how?** **Quote both, side by side.**
>
> **The fix**
> **One resolver, the centralised one, everywhere.** **If `lock.ts` cannot import it (a package boundary), say so and name the boundary — do not re-implement the precedence locally, because a second copy is the exact defect.**
>
> **And the structural pin matters as much as the behaviour:** **a test asserting that no module other than the one resolver reads `AKS_DATABASE_URL` or `DATABASE_URL` directly.** **A behavioural test cannot catch a second copy being added next month; a structural one can.** **This campaign has three pin-scope findings today — a fold pin reading one file, a digest over a window, a module excluded by a string literal — so scope the pin over the set you actually mean: every source file that resolves a database URL.**
>
> **Behavioural test: with only `DATABASE_URL` set, the lock is acquired on **that** database.** **Assert it by observing the lock where the work happens, not by reading the resolver's return value — the defect was that both ends resolved successfully and disagreed.**
>
> **Rules**
> - **`Risk:` on every commit.** **This is `item 4`; state it and say what the mitigation is.**
> - **Run the `STATIC_GATES` six and report **each separately**. A `fallow:ci` that prints "compared nothing" is not a green.**
> - **`TESTCONTAINERS_REUSE_ENABLE=false` explicit; report whether the run printed `started`/`reused:false`/`schema replayed`.** **The default is reuse, and unset silently adopts a ten-hour-old shared container.**
> - **Do not run the full suite** — the gate of record is mine, one branch at a time.
> - **Never `--no-verify`, never `HUSKY=0`, no suppressions, no baselines.**
> - **Never read, print or commit `.env`, `~/.docker/config.json` or key material.** **A connection string may be quoted with the secret elided (`postgres://user:***@host/db`); never a literal.**
> - **Every premise needs a fresh `path:line` you quoted.** **A line number is a claim: adding three lines above it makes it false, and no test catches that.** **If you add lines to a file that other files cite by line number, keep the change net-zero or re-read every citation.**
> - **`comm -12` compares changed-path **sets**; after a rebase a two-range count is worthless by construction.** **Use `git diff main...HEAD` and know it only says the diffs do not overlap.**
> - **Nothing pushed, no PR, no merge.**
>
> **Report**
> **The four answers, the fix, the two tests, six gate verdicts, and every place this brief is wrong.** **Six of my premises were corrected by a sibling unit today; that was the most useful thing it did.**

**L2** — Recon corrected two of the brief's premises, and settled one seam decision.

(a) **The script is not a lock-DSN decider.** `scripts/link-candidates-db.ts` takes no advisory lock and opens no lock connection: its exported `resolveDatabaseUrl` (`:177`) is consumed once, at `scripts/measure-semantic-link-candidates.ts:223`, to open a read-only measurement session. So the script is a *second name for the same question* — the defect S1 names — not a second lock site. It is fixed here because a same-named function with opposite precedence is how the next caller picks the wrong one, not because the lock passes through it.

(b) **"Only `DATABASE_URL` set" alone does not produce a database lock, before or after.** The lock is gated on `AKS_STACK_ID` (`packages/wiki/src/utils/lock.ts:306` `stackIdOf`, used at `:346`), so a run with a DSN and no Stack locks a FILE, by design (`packages/wiki/src/utils/lock.ts:334-344`). The behavioural test therefore sets `DATABASE_URL` = database A, `AKS_DATABASE_URL` = database B **and** `AKS_STACK_ID` = a random uuid, which is the only shape in which "the lock's database" is a question at all — and asserts the gate separately, so the fix cannot be mistaken for "every project now locks Postgres".

(c) **Seam decision.** `lock.ts` gains no `@repo/kg` specifier — it has no boundary allowance for one, unlike `packages/wiki/src/utils/lock-postgres.ts:50` (which imports `createClient` from that specifier) — so it reaches `configuredDatabaseUrl` through its existing `../dimensions/activation.js` edge (`packages/wiki/src/utils/lock.ts:71`, today used for `AKS_STACK_ID_ENV_VAR`). `activation.ts` gains the name on its existing `@repo/kg` import (`:56-62`) and republishes it with a **source-less** `export { configuredDatabaseUrl };`, because a sourced re-export would be a second counted specifier and would turn the frozen ratchet allowance into a regression — the reason `:90-97` already gives for `DATABASE_URL_ENV_VARS`. The script imports the same name from `../packages/wiki/src/dimensions/activation.js`, its existing wiki-side route (`packages/wiki/src/utils/embeddings-tenant.js` and friends), so `scripts/` gains no `@repo/kg` specifier either.

**L3** — Behavioural RED, observed (`TESTCONTAINERS_REUSE_ENABLE=false`; the harness printed `started pgvector/pgvector:pg16 container ...; schema replayed`). Against unfixed `lock.ts`, `test/lock-advisory-database-parity.test.ts` failed with `AssertionError: expected { primary: +0, fallback: 1 } to deeply equal { primary: 1, fallback: +0 }` — the advisory lock was taken in the database named by `AKS_DATABASE_URL` (1 lock) and the database named by `DATABASE_URL` held none. The lock and the work disagreed, observed where the lock landed rather than through the resolver. The other two cases passed unfixed, as intended: they pin behaviour this change must PRESERVE (the fallback name still reaches the lock) and the stack gate that must not widen.

**L4** — Structural RED, observed. `test/database-url-resolver-scope.test.ts` failed with `expected [ …(2) ] to deeply equal []` and the received list was exactly `["packages/wiki/src/utils/lock.ts:74", "scripts/link-candidates-db.ts:66"]` — the two files this change cleans, and nothing else. Its population and negative/positive controls passed in the same run, so the failure was a real finding and not a broken walk.

**L5** — A third premise the brief got wrong, and the one blocking this delivery: the `@repo/kg` specifier resolves to `packages/llmwiki-kg/ts/src/core-index.ts` (`packages/llmwiki-kg/ts/package.json` `exports["."]`), whose `export { DATABASE_URL_ENV_VARS, DEFAULT_DATABASE_URL, resolveDatabaseUrl } from "./database-url.js";` block at `:113-117` is the ONLY publication point for the resolver on that specifier. `configuredDatabaseUrl` is therefore not importable from `@repo/kg` until `core-index.ts` publishes it, and `core-index.ts` is not in this task's allowed edit surfaces. Measured consequence, `pnpm exec tsc --noEmit`: exactly one error, `packages/wiki/src/dimensions/activation.ts(57,3): error TS2305: Module '"@repo/kg"' has no exported member 'configuredDatabaseUrl'` — every other edit in this change typechecks. Escalated rather than worked around: the in-surface alternative (deriving the predicate from `resolveDatabaseUrl` + `DEFAULT_DATABASE_URL` inside `activation.ts`) is a second encoding of the question S1 says must exist once.

**L6** — An observation the brief got wrong, REPORTED and deliberately NOT acted on. The brief said `resolveDatabaseUrl(env) !== DEFAULT_DATABASE_URL` and `configuredDatabaseUrl(env) !== undefined` are "equivalent by construction"; they are not, on one input. `configuredDatabaseUrl` answers `true` for an environment that spells the vendored DSN verbatim, where the comparison answers `false`. The new answer is the honest one — the operator NAMED a database — and `activation.ts:205-213` already called the old residue "harmless". Adopted as an edit first, then reverted under the parent's ruling (L7(a)): it is an unrequested behaviour change to a shared predicate read by refusal messages, riding on a `Risk: item 4` commit and pinned by no test. No test pins the residue either: the four assertions at `packages/api/src/host/ingest-unknown-stack.test.ts:122-159` use `postgresql://user@host:1/db`, never the vendored DSN. Reported to the parent as an out-of-scope finding for the Manager to schedule.

**L7** — Parent ruling on the missing surface, verbatim: "**AUTHORIZED, in addition to your current surfaces: `packages/llmwiki-kg/ts/src/core-index.ts`.** Add `configuredDatabaseUrl` to the existing `export { DATABASE_URL_ENV_VARS, DEFAULT_DATABASE_URL, resolveDatabaseUrl } from \"./database-url.js\";` block at :113-117. Additive, one name, same source specifier — no new specifier, no new lint count, no baseline question." One name was added there and nothing else in that file changed.

The same ruling carried two amendments, both adopted:

(a) **`isDatabaseConfigured` is UNCHANGED** — it still answers `resolveDatabaseUrl(env) !== DEFAULT_DATABASE_URL`, byte-identical to the base. L6 stands as a finding, not as a change.

(b) **The bundling question is answered by evidence about the artefact, not by re-encoding the precedence.** `activation.ts` imports `configuredDatabaseUrl` only to re-export it, and the build printed exactly the warning the docstring at `:90-97` predicts: `"configuredDatabaseUrl" is imported from external module "@repo/kg" but never used in "packages/wiki/src/dimensions/activation.ts".` That warning comes from the DTS pass. The JS artefact keeps the resolver AND the lock's call to it, in one module scope: `dist/index.js:573` `function configuredDatabaseUrl(env = process.env)`, `:581` `return configuredDatabaseUrl(env) ?? DEFAULT_DATABASE_URL;`, and `dist/index.js:8956-8959` the compiled `databaseUrlFor` whose last line is `return configuredDatabaseUrl(env);`. `dist/index.d.ts` has zero hits, which is correct: the name is not part of the package's published surface, and its only consumer (`utils/lock.ts`) is inlined in the same bundle. The artefact loads and runs (`node --input-type=module -e "await import('./dist/index.js')"` printed `artefact loaded; createWiki = function`), and an SDK-level probe (`createWiki({ root, env })` with `AKS_STACK_ID`, `DATABASE_URL` on an unreachable port, `LLMWIKI_PROVIDER=offline`) printed `OUTCOME: compile resolved` with no `ReferenceError` — that probe did NOT reach the lock branch, so it is a load/coherence check rather than a lock check. A dropped binding would surface as `ReferenceError: configuredDatabaseUrl is not defined` at `dist/index.js:8959`, i.e. loudly.

**L8** — Two gate failures on the first version of the new tests, both fixed at the source rather than suppressed. (a) `pnpm run lint` failed `test/lock-advisory-database-parity.test.ts:88 max-lines-per-function Arrow function has too many lines (43). Maximum allowed is 39.`, so the first case was compressed onto a `counts()` helper. (b) `pnpm run fallow:ci` reported `1 duplication introduced since main`: a 5-line clone at `test/database-url-resolver-scope.test.ts:105-109` of `test/genericity-grep-gate.test.ts:56-60`, so the pin now walks with `readdirSync(dir, { recursive: true, withFileTypes: true })` — the idiom `test/query-review-option-retired.test.ts:31` already uses — instead of hand-rolling the recursion. Neither fix touches an allowance, a baseline or a suppression.

**L9** — Verification, all observed at `HEAD bc832be6` (one commit on `fix/advisory-lock-dsn`, base `589b8c06`). Both new files, `TESTCONTAINERS_REUSE_ENABLE=false`, harness printed `started pgvector/pgvector:pg16 container …; schema replayed` on every run — never `adopted running`, never a reused container: `test/database-url-resolver-scope.test.ts` 3/3 and `test/lock-advisory-database-parity.test.ts` 3/3 passed, `Tests 6 passed (6)`. Preserved-baseline suites, same flag, same `started … schema replayed` header: `test/lock-postgres-integration.test.ts`, `test/lock-postgres.test.ts`, `test/lock-ingest-advisory-release-symmetry.test.ts`, `test/lock-postgres-crossprocess.test.ts`, `test/lock-postgres-distinct-stacks.test.ts`, `test/lock-postgres-crash-release.test.ts`, `test/compile-advisory-lock-signature.test.ts`, `test/dimensions/activation.test.ts`, `packages/llmwiki-kg/ts/src/config.test.ts`, `packages/api/src/database-url-resolver.test.ts`, `packages/api/src/graph-dsn-parity.test.ts`, `test/project-config-per-stack.test.ts`, `scripts/link-candidates-db.test.ts` — `Test Files 13 passed (13)`, `Tests 97 passed (97)`.

`pnpm run gates:static`, post-commit, all six reported by the runner and each green: `tsc — ok in 6.5 s`; `typecheck:kg — ok in 6.7 s`; `typecheck:tests — ok in 16.4 s`, printing `Test type-check: 1866 files checked; 237 baseline diagnostics in 85 files; no regression`; `fallow:ci — ok in 2.5 s`, printing `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since main (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)` and, this time, NO "compared nothing" warning — the run names its range and this checkout now has a commit to compare (`589b8c06..HEAD`), so the gate really compared; `fallow:kg — ok in 1.0 s`; `lint — ok in 12.1 s`, printing `ESLint ratchet: 1951 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression`, the same triple the base carries. Verdict line: `static gates: all 6 passed in 25.3 s`. The first `gates:static` run, made BEFORE the commit, failed `fallow:ci` with the "compared nothing" warning plus `1 duplication introduced since main` and failed `lint` on `max-lines-per-function`; both were fixed at the source (L8), and the pre-commit `fallow:ci` warning is why the gate was re-run after committing instead of being reported green from that run.

`pnpm run build`: `ESM dist/index.js 1.03 MB`, `ESM dist/api.js 1.46 MB`, `DTS ⚡️ Build success in 6011ms`, `DTS dist/index.d.ts 38.96 KB` — plus the one warning L7(b) records and discharges with artefact evidence.

**L10** — Hash bookkeeping, stated plainly, because the earlier version of this entry cited a commit no branch contained.

`bc832be6` is the work-unit commit that T1–T7 produced, and it is reachable: it is an ancestor of the branch tip and `git log --oneline fix/advisory-lock-dsn` contains it. It was amended TWICE before landing at that identity — `10fe1acf` → `6073ce84` → `bc832be6` — because the document it carries names the commit it is in, and a commit cannot contain its own hash, so the record was written and then folded back with `git commit --amend --no-edit` twice. The two intermediate objects, `10fe1acf` and `6073ce84`, are UNREACHABLE FROM ANY BRANCH — `git log --all` does not contain them — so citing them as "the commit" was a citation a reader could not resolve; `git reflog fix/advisory-lock-dsn` does still list both, at `@{3}` and `@{2}` respectively, as amended history, and `bc832be6` is the reachable work-unit commit this record cites, with the close-out commit `8ac659ff` a normal follow-up, so nothing in the record needs an amend. Every recorded commit in this document is therefore `bc832be6`, and every citation of it resolves.

The close-out commit that carries THIS line (L11) is a normal follow-up commit on top of `bc832be6`, not an amend, so it does not re-hash anything above it: `bc832be6` stays reachable whatever the branch tip becomes. Nothing was pushed.

**L11** — Close-out after an independent verifier audited `bc832be6` and returned GREEN with three findings; two were this unit's to fix and one is a named gap.

(a) **F1 — S3 was not literally covered.** The committed behavioural file proved the DISAGREEMENT case (both names set) and the Stack gate, never the shape S3 quotes verbatim ("with only `DATABASE_URL` set"). Two cases were added to the existing `describe`, reusing that file's own `counts()`/`advisoryLocksIn()` helpers and introducing no helper copy — one `fallow:ci` duplication finding from a sibling clone is what put that constraint in the brief: "locks the database named by `DATABASE_URL` alone, with no fallback name set" (env `{ DATABASE_URL: PRIMARY.url, AKS_STACK_ID: <uuid> }`, asserts `{ primary: 1, fallback: 0 }`, releases, asserts both back to 0) and "treats a whitespace `DATABASE_URL` as absent and locks `AKS_DATABASE_URL`" (env `{ DATABASE_URL: "   ", AKS_DATABASE_URL: FALLBACK.url, AKS_STACK_ID: <uuid> }`, asserts `{ primary: 0, fallback: 1 }`). Both read `pg_locks`, never a resolver return value.

**RED for F1, observed rather than asserted.** A scratch copy of this worktree was made OUTSIDE the repository (`mktemp -d`, `rsync` excluding `node_modules`/`.git`, `node_modules` symlinked back), `packages/wiki/src/utils/lock.ts` in that copy was restored to the pre-change `databaseUrlFor` (`const AKS_DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL"` read, no `configuredDatabaseUrl`), and the file was run there: `Tests 2 failed | 3 passed (5)` — the S3 literal case failed `expected { primary: 0, fallback: 0 } to deeply equal { primary: 1, fallback: 0 }` and the disagreement case failed as L3 recorded. The whitespace case PASSED unfixed, as it must: the pre-change resolver was `AKS`-only, so that input reached the same database for a different reason. `packages/wiki/src/utils/lock.ts` in THIS worktree was never modified (`git status --short` after the scratch run: only the two allowed files).

(b) **F2 — the ledger cited an unreachable commit.** See the rewritten L10.

(c) **F3 — the pin's boundary, named not widened.** `## Gaps` records the `test/` blind spot with its `test/fixtures/per-run-database.ts:72` example, and the two allow-list shrugs (`scripts/schema-parity-check.ts` as an ALLOW-LISTED GAP, `scripts/apply-schemas.sh` outside a TypeScript pin entirely).

(d) **Two gates failed on the first version of the added cases; both were fixed at the source, and the same extraction fixed both.** (i) `pnpm run lint`: `test/lock-advisory-database-parity.test.ts:96 max-lines-per-function Arrow function has too many lines (55). Maximum allowed is 39.` — inlining two cases pushed the `describe` callback past the rule, so the hooks moved to file scope and the one shape all five cases share (acquire, assert the held footprint, release, assert BOTH databases empty) was extracted into a single `expectLockIn` helper. (ii) `pnpm run fallow:ci`: `Fallow CI: 0 dead-code, 0 complexity, 1 duplication introduced since main` — a 10-line, 79-token clone between the existing disagreement case and the new S3 case, exactly the failure the brief warned about. Fixed by that same extraction: no allow-list entry, no `fallow-ignore` comment, no baseline, no `lint:update`. No case lost an assertion in the move — `expectLockIn` keeps acquire-returns-true, the held footprint, and now checks the OTHER database after release in the two preserved cases as well.

(e) **Verification, all observed on this close-out's working tree over `bc832be6`**, with `TESTCONTAINERS_REUSE_ENABLE=false`: every run printed `[test-database] started pgvector/pgvector:pg16 container …; schema replayed` — never `adopted running`, never a reused container. `test/lock-advisory-database-parity.test.ts` 5/5 and `test/database-url-resolver-scope.test.ts` 3/3, `Test Files 2 passed (2)`, `Tests 8 passed (8)`.

`pnpm run gates:static`, all six reported by the runner and each green: `tsc — ok in 6.7 s`; `typecheck:kg — ok in 7.3 s`; `typecheck:tests — ok in 17.1 s`, printing `Test type-check: 1866 files checked; 237 baseline diagnostics in 85 files; no regression`; `fallow:ci — ok in 2.5 s`, and it COMPARED — `Running fallow audit --gate new-only against its own base ref (local main), not the origin/main merge-base 6b1144cc`, no "compared nothing" warning, verdict `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since main (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)`; `fallow:kg — ok in 0.9 s`; `lint — ok in 12.0 s`, printing `ESLint ratchet: 1951 files scanned; 556 baseline violations in 394 files across 421 rule/file entries; no regression`. Verdict line: `static gates: all 6 passed in 26.0 s`.

`pnpm run build` (its own run): `ESM dist/index.js 1.03 MB`, `ESM dist/api.js 1.46 MB`, `DTS ⚡️ Build success in 6499ms`, `DTS dist/index.d.ts 38.96 KB`, plus the single warning L7(b) records and discharges. `git status --short` after the build listed only this document and `test/lock-advisory-database-parity.test.ts` — the build left no tracked churn.
