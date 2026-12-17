# llmwiki

A knowledge compiler. Raw sources in, interlinked wiki out, reached through the MCP server or the container image — not a CLI.

## Development Guidelines

### Code Style & Standards

- Code files (TypeScript, Python, JavaScript, shell, SQL) must be smaller than 400 lines excluding comments. Once 400 is exceeded, initiate a refactor. **Markdown and other prose/config files (`.md`, `.mdx`, `.yaml`, `.json`, `.toml`) are exempt** — long planning documents, roadmaps, and reference catalogs are allowed to grow as substance requires. Enforced by `pnpm run lint`, the step `build-and-test` declares (see "Branch protection" for why a declared check is not a running one).
- Functions must be smaller than 40 lines excluding comments and the catch/finally blocks of try/catch sections. If a function exceeds that, refactor it. Enforced by the same `pnpm run lint` rule.
- test files must be smaller than 400 lines excluding comments. Once 400 is exceeded, split the tests into multiple files. Same 400-line limit, enforced by `pnpm run lint`.
- tests must be smaller than 40 lines excluding comments and the catch/finally blocks of try/catch sections. If a test exceeds that, refactor it, or separate it into multiple tests. Same 40-line limit, enforced by `pnpm run lint`.
- Use TypeScript with proper types — avoid `any`. Enforced by `pnpm run lint`, the `build-and-test` step (see "Branch protection"); today's occurrences are frozen in `eslint-baseline.json` and only new ones fail.


### clean code rules

- Meaningful Names: Name variables and functions to reveal their purpose, not just their value.
- One Function, One Responsibility: Functions should do one thing.
- Avoid Magic Numbers: Replace hard-code values with named constants to give them meaning.
- Use Descriptive Booleans: Boolean names should state a condition, not just its value.
- Keep Code DRY: Duplicate code means duplicate bugs. Try and reuse logic where it makes sense.
- Avoid Deep Nesting: Flatten your code flow to improve clarity and reduce cognitive load.
- Comment Why, Not What: Explain the intention behind your code, not the obvious mechanics.
- Limit Function Arguments: Too many parameters confuse. Group related data into objects.
- Code Should Be Self-Explanatory: Well-written code needs fewer comments because it reads like a story.

### Comments and Documentation

- include a substantial JSDoc comment at the top of each file. For python files, use google style docstrings
- Write clear comments for complex logic
- Document public APIs and functions
- Use JSDoc comments for functions
- Keep comments up-to-date with code changes
- Document any non-obvious behavior

### Installing the workspace

The checkout is a pnpm workspace, so install it with pnpm and a frozen lockfile:

```bash
corepack pnpm install --frozen-lockfile
```

**Bare `pnpm` may be unavailable**: on the reference host the global shim's `exec`
target was deleted, so `command -v pnpm` succeeds while `pnpm --version` exits `127`.
`corepack pnpm` reaches the launcher without that dependency, which is why the
install is written that way — the bare `pnpm` forms elsewhere in this file are the
same invocation wherever `pnpm` works. The lockfile is authoritative:
`--frozen-lockfile` refuses rather than resolving a graph nobody tested.

**The suite verifies the install before it runs anything.** `test/global-setup.ts`
refuses at session start, printing that command, when `node_modules` is not a pnpm
tree — it carries `node_modules/.package-lock.json`, or has no
`node_modules/.pnpm` — or when a `@repo/api`, `@repo/foundation`, `@repo/kg` or
`@repo/wiki` link is missing. Without that check the run dies later with
`Cannot find package '@repo/kg/testing/per-run-database'`, an error that names an
internal export and hides the cause. **Do not delete `node_modules` to fix it**: the
install above is the whole fix, because the lockfile is what the tree must match.

### Test Execution Policy

The full suite takes ~9 minutes, and CI does not currently run it for you: its
trigger is declared, but no workflow run has been created since `2026-11-29T21:44:01Z`
(see "Branch protection"). For its current size run
`git ls-files '*.test.ts' | wc -l` — a baked count goes stale the moment someone
adds a test, so this file does not carry one. Run the tests your change can
actually affect; do not wait for the whole suite while iterating.

1. **Iterating on code** — run the tests related to what you touched:
   `pnpm exec vitest related <changed-file>`. This selects only files that import it.
2. **Before considering a task complete** — run `pnpm run test:affected`. It diffs
   against the merge-base and runs `vitest related` over your changes. It is
   local-iteration tooling, not a gate anything else runs: CI does not run it and
   neither does the push hook. When the change has suite-wide reach
   (`package.json`, `pnpm-lock.yaml`, `vitest.config.ts`, `tsconfig*.json`, or
   anything under `scripts/`), narrowing there would be a false negative, so it
   resolves the scope to the full unit tier and then declines to run it — that
   tier is a subset of what the root `//#test` gate covers, and running it here pays
   for the same files twice. It prints
   ```text
   affected: scope resolves to the full unit tier; run what CI runs instead:
     PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//
   not bare `pnpm test`: it never enters turbo, so the strict-env pass-through `//#test` depends on is never exercised.
   ```
   on stderr and exits `78`. It exits `69` when the change set cannot be
   computed at all (no `origin/main` or `upstream/main`, or a failed
   merge-base); exit `0` is reserved for a computation that succeeded and found
   nothing relevant. A `78` means run the root `//#test` gate by hand:
   `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`
   — the root task `//#test`, and the only task that can see a `scripts/`
   change: that directory is one of `TEST_ROOTS` in `scripts/test-partition.ts`
   and belongs to no workspace package, so no `--filter=@repo/<pkg>` can reach
   it. Not bare `pnpm test`: bare `pnpm test` never enters turbo, so it never
   exercises the strict-env pass-through `//#test` depends on — the
   configuration `turbo.json` records as having silently stripped
   `DATABASE_URL` and its two siblings at exit `0` before
   `globalPassThroughEnv` named them — which leaves a green bare run as evidence
   about a different configuration from the one the gate of record runs. Assert the
   population, not the exit code: that form once exited `127` having executed
   nothing, so read the file and test counts from its own summary, confirm
   neither is `0`, and check the run reports `1 successful`, since a stripped
   environment exits `0` too.
3. **`pnpm test`** — the exhaustive run. Required only when your change is
   cross-cutting, when you suspect a coupling the related-selection cannot see,
   or before opening a pull request. The gate of record is that run made **by hand**
   and recorded with the commit sha it ran against and the counts it reported —
   measured at `8a445adb`: 1267 files, 8849 tests, 0 failed, 4 skipped, live
   `pgvector:pg16`, schema replayed, turbo `1 successful`. CI does not currently
   make that run for you: three pushes to `main` — `e2f4c614`, `ea66ed66`,
   `8a445adb` — produced `check-runs` with `"total_count": 0`, and no run has been
   created since `2026-11-29T21:44:01Z`. The measured detail, and the one question
   it leaves open, are in "Branch protection".

Never claim a task complete on the strength of a partial run without saying which
scope you ran. Report the scope and the result together.

**`pnpm run test:integration`** is the remaining tier: `scripts/test-partition.ts`
classifies a test as integration when it spawns a child process — `runCLI(`,
`spawnSync(`, `spawn(`, `execFileSync(`, `execFile(`, `execSync(`, `npm pack`,
`fixtures/run-cli-server`, `fixtures/mcp-test-env` — so it covers spawned process
behaviour end to end rather than behaviour reached in process. `test:unit` takes
everything that does not spawn, and `pnpm test` is plain `vitest run`, which
collects both tiers.
`test/sdk/packaging.test.ts` spawns too but `vitest.config.ts` excludes it from
that collection; it runs only via `pnpm run test:pack`.

**A shared fixture moves the spawn pattern out of the test's own source, and the
partitioner reads source, not imports.** `test/pre-merge-commit-gate.test.ts` spawns
through `test/fixtures/hooks-git-fixture.ts`, so `scripts/test-partition.ts` classifies it
as `unit` today — a file that spawns is not in the tier named for spawning. Nothing is
skipped: `pnpm test` and the turbo `//#test` gate still collect the file, and
`test:integration` simply no longer lists it. **The scan reads raw text, comments and string
literals included**, so `test/hooks-wiring.test.ts` is in the integration tier because its
banned-token case lists the literal `"spawn("` (`test/hooks-wiring.test.ts:355`, in
"spawns nothing but git and stays a config write plus read-only checks"), not because of a spawn
call — tidy that list and the tier moves without a word. The repair belongs in the partitioner —
treat that fixture module as a spawn source, the way it already treats
`fixtures/run-cli-server` and `fixtures/mcp-test-env`.

**Workers are capped by measured memory, not by core count.** `vitest.config.ts`
pins `maxWorkers: 4`, and `pnpm run test:integration` lowers it further with
`--maxWorkers=2`, because those files spawn `node dist/api.js` children — the
launcher the build produces is the only executable in `dist/` — whose cost is per
child process rather than per file, and spawning is exactly what
`scripts/test-partition.ts` classifies as `integration`. Three full-suite runs on
the reference host — one per configuration, sequential and alone, peak RSS of the
whole run's process tree from its cgroup counter — measured 2 workers 809 s /
2808 MB / no swap out, 4 workers 496 s / 3816 MB / ~1 MB, and 6 workers 403 s /
5119 MB / ~400 MB with worst MemAvailable down to 2576 MB. Six workers buys 93 s
and costs the host, which is how concurrent verification runs start killing each
other. The cap is sized from the worst case `pnpm test` can actually meet — the
integration tier's per-worker peak, since that run covers both tiers unfiltered —
so **the unit tier deliberately runs below its own optimum; do not raise this
number without the integration tier's peak in hand.**

Tests must not depend on timing or external services.

**`test:unit` is not the `test/` directory.** It covers every test tree in the
repository — `test/`, `packages/`, `src/` and `scripts/` — minus the files that
spawn a child process, so the `packages/llmwiki-kg` suites are part of it, along
with the `src/dimensions/kg/` suites and `scripts/output-contracts.test.ts`.
Those `llmwiki-kg` suites are database-backed, so without Docker or
`LLMWIKI_TEST_DATABASE_URL` they fail — they do not skip. `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`
is the only escape hatch, and it downgrades those hard database failures to
skips that still report their reason, so a run that sets it verifies nothing
about them. It exists for local debugging: **CI must never set
`LLMWIKI_TEST_ALLOW_NO_DATABASE=1`**, because a green run there would then
prove nothing about the database-backed suites.

**Two opt-in suites contact an external service, and they are the deliberate
exception.** `packages/llmwiki-kg/ts/vendor/jev-engine-contract.vendor.ts` reaches
a real vendor (`api.typesafe.ai`), and so does
`packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts` (entry script
`pnpm test:engine-e2e`): every other JEV suite runs on the scripted double, so
nothing else would notice the moment that API's contract moves. **No default
selector collects either of them** — not `vitest run`, not `test:unit`, not
`test:integration`, not the turbo `//#test` gate, and not CI — so the contract is
UNVERIFIED in every run that does not invoke them by hand, and a run without its
credentials is refused by the preflight rather than quietly skipped.
**CI must never be given `TYPESAFE_API_KEY`.** A CI run holding a real credential
would pay the vendor on every run it makes and make the suite non-deterministic — an
assertion whose result depends on a remote model's answer today cannot be a gate —
which is exactly what the "no external services" rule above protects. The operator
reference is `docs/vendor-integration-tests.md`.

**The opt-in vendor run is `pnpm test:vendor`, and CI never runs it.** It is not a tier of the
suite: it runs `node scripts/vendor-preflight.ts` and then
`vitest run --config vitest.vendor.config.ts` over `packages/llmwiki-kg/ts/vendor/**/*.vendor.ts`,
which no default selector collects. The preflight refuses with exit `2` naming every missing
variable instead of skipping, because somebody who typed that command already asked for the
contract to be verified. The operator reference — the command, the required and optional variable
NAMES and their defaults' home, the call budget and the deliberate non-coverage — is
`docs/vendor-integration-tests.md`.

**The build in `test/global-setup.ts` is cached.** A content hash of the `src/`,
`packages/` and `scripts/` trees plus `tsup.config.ts`, `tsconfig.json` and
`package.json` is recorded in `.llmwiki/build-stamp.json`, so when nothing feeds
that hash a run skips the ~42 s tsup rebuild and a single-file run drops from
~48 s to under a second. To force the rebuild anyway — after a suspicious
`dist/`, for example — set `LLMWIKI_TEST_FORCE_BUILD=1`.

### Iterating per package, and why the full suite is still the gate

`turbo run test --filter=@repo/wiki` runs one package's tests and nothing else. The
selection census measured on this workspace puts `@repo/wiki` at **565** of the
**827** collected test files — 68.3% by arithmetic on those two counts — with
`@repo/foundation` at 405, `@repo/kg` at 549 and `@repo/api` at 13. That is the
iteration loop to prefer over the full run.

`test`, `lint`, `typecheck` and `fallow` all select the same way, and each routes to
the **real** root gate rather than to a weaker sibling: `@repo/kg#typecheck` spawns
`scripts/kg-typecheck.ts` itself rather than re-declaring its rules, and `lint` runs
the same ratchet scoped to the package's file set. A filtered run executes **exactly**
the filtered package's tasks — no task declares a `^test` edge, so
`--filter=@repo/wiki` starts no `@repo/foundation` task. The single pgvector database
is protected by `"concurrency": "1"` in `turbo.json`, a concurrency constraint of one
task at a time rather than a dependency edge.

**The gate of record is still the full suite, run by hand and before a PR**:
`turbo run test --filter=//`, printed with the commit sha it ran against and the
counts it reported — measured at `8a445adb`: 1267 files, 8849 tests, 0 failed,
4 skipped, live `pgvector:pg16`, schema replayed, turbo `1 successful`. A selective
run is a local iteration affordance and never a gate: a gate that runs a different
set depending on which files you happened to touch stops being a record of anything.

Four properties of that selection are worth knowing before you trust it:

- **It models static import specifiers only.** `require(`, computed `import(` and
  `new URL(` are invisible to it, and four type-only dependents are deliberately
  outside the `@repo/wiki` set: `test/provenance-metadata-shape.test.ts`,
  `test/query-candidate-id-absent.test.ts`, `test/viewer-sidebar.test.ts` and
  `test/sdk/published-dimensions-port.test.ts`. A **type** change to wiki is caught by
  the root `typecheck:tests`, not by the selective run, and a green selective run
  says nothing about it. The run prints a notice naming them; do not silence it.
- **Bare `pnpm` must be on `PATH`.** Turbo spawns the package manager itself, and
  `corepack pnpm` does not reach that spawn. On the reference host bare `pnpm` exits
  `127`, so a shim is needed — a host defect, not part of this repository.
- **`cache: false` stays on every verdict task.** Turbo is used here for selection
  and ordering, not for speed: a cache hit is a green that did not run.
- **`//` is the root project**, and a root script joins a task run only through a
  declared `//#<task>` entry. That is why the distribution's build is `//#build`, and
  why `turbo run build --filter=@repo/kg` runs `@repo/kg#build` alone — exit `0`, one
  task — and leaves `dist/` to `//#build`: filtering to a package never builds the
  distribution for you.

The design, the rejected candidates and the named gaps belong to `docs/turborepo.md`;
this section is only the operating instructions.

### Pre-Commit Checks

Before committing any work, and before considering any task complete, you must:

1. `pnpm exec tsc --noEmit`, `pnpm run typecheck:foundation` and `pnpm run typecheck:kg` —
   type-check passes, including `packages/foundation` under the four flags root `tsc` does
   not set (`exactOptionalPropertyTypes` above all) and `packages/llmwiki-kg`, which root
   `tsc` does not reach at all; step 2 covers the test trees
2. `pnpm run typecheck:tests` — the test type-check ratchet passes (no new test type errors)
3. `pnpm run build` — build succeeds
4. `pnpm run test:affected` — tests for what you changed pass. It is local-only, and
   it declines with exit `78` when the change has suite-wide reach: run `pnpm test`
   yourself then, and likewise when the change is cross-cutting or before opening a
   PR (see Test Execution Policy)
5. `pnpm run fallow:ci` — the fallow codebase health analyzer with `--gate new-only`, over an explicit `--changed-since` base (`FALLOW_BASE` when set, otherwise the merge-base with the remote-tracking `${BASE_REMOTE}/main`; `pnpm run fallow:kg` does the same for `packages/llmwiki-kg/ts`), and the command that actually gates. A run that compared zero files fails, naming its base — a green over zero compared files is not a pass. Fix all issues it reports (dead code, duplication, complexity). Use `fallow fix --dry-run` to preview auto-fixes, then `fallow fix --yes` to apply. Fix any remaining issues manually. Do not commit while it fails. `pnpm exec fallow` is the raw full-tree report and exits non-zero on inherited debt; it is not the gate.
6. `pnpm run lint` — the house-rule ratchet: 400-line files, 40-line functions, no
   `any`, and the `src/` <-> `packages/llmwiki-kg` import boundary. It passes on a
   frozen baseline and fails only on newly introduced violations. `pnpm run lint:update`
   is reduction-only, and precise about what that means: it drops the keys whose live
   count is 0, refuses to add a key, refuses to increase an existing count, and never
   writes a count that would absorb an excess. It exits non-zero while any excess
   remains unrecorded, and the drops it did make stay written — so a baseline edit and
   a red run can come out of one call, and `eslint-baseline.json` is dirty behind exit
   `1`. **A legitimate new allowance therefore cannot be recorded by the documented
   path.** Named follow-up: the ratchet offers no sanctioned way to record a reviewed,
   legitimate new allowance, so the choices are to avoid the reach entirely or to
   hand-edit `eslint-baseline.json`; closing that gap is follow-up work, not part of
   this change. Using the command to absorb an unreviewed violation still defeats the
   gate. A first freeze, and the migration after the configuration digest moves, are
   the one case that rewrites the whole set, because the counts from before a moved
   configuration are not comparable; `applyUpdate` in `scripts/lint-ratchet.ts` is the
   only writer of that file in every case, so a hand edit is never the sanctioned path.

   The boundary half of that gate is two rules reading one set of patterns.
   `no-restricted-imports` reports static `import`/`export` declarations; the local
   `local/dimension-boundary` rule (`scripts/eslint-rules/dimension-boundary.mjs`)
   reports the forms it cannot see — a dynamic `import()`, a type-level
   `typeof import()`, and a `vi.mock`/`vi.doMock`/`vi.importActual`/`vi.importMock`
   factory whose first argument names a module. A specifier that is not a string
   literal (a template with substitutions, an identifier, a concatenation) is
   reported as its own category instead of being ignored, and it is deliberately
   not resolved: the gate states that it cannot verify it rather than guessing.
   What is forbidden has not changed — `wiki → kg` and `kg → wiki` are both
   forbidden, exactly as before. `corepack pnpm run lint` regenerates the counts:
   the triple it prints — violations, files, rule/file entries — is the
   authoritative figure, and `npm run lint` (equivalently `pnpm run lint`) fails
   only on newly introduced violations; this file does not carry the numbers,
   since a baked count goes stale the moment someone adds a rule or a file. Of
   the violations the gate counts today, 80
   static sites (67 files), 30 literal dynamic-or-mocked sites (11 files) and 6
   non-literal sites (1 file) are boundary reaches, all `wiki → kg`, with
   `kg → wiki` at 0.

Never bypass these gates with `--no-verify`; fix the underlying issue instead.

The statically independent gates are cheaper together: `pnpm run gates:static` runs
`tsc`, `typecheck:tests`, `typecheck:kg`, `typecheck:foundation`, `lint`, `fallow:ci` and
`fallow:kg` two at a time, buffers each gate's output and prints it as its own labelled
block, and exits non-zero if any gate failed. `typecheck:foundation` is the newest member:
it compiles `packages/foundation/src` — and deliberately none of foundation's tests, which
`typecheck:tests` owns with its own baselined program — under `exactOptionalPropertyTypes`,
`noUncheckedIndexedAccess`, `noUnusedLocals` and `noUnusedParameters`, because root `tsc`
includes that directory without setting them.

The published timings are a **six-gate measurement** and are not restated as the current
total: on the reference host `tsc` 5.1 s, `typecheck:tests` 12.5 s, `typecheck:kg` 5.2 s,
`lint` 10.2 s, `fallow:ci` 2.1 s and `fallow:kg` 0.5 s took 35.6 s serially and ~26.7 s
behind the command, peaking at ~2.2 GB with no swap added. The seventh gate's own cost was
measured separately, against a set that had six: 2.1 s inside one `gates:static` table, and
3.4–5.6 s while the other gates ran beside it on a loaded host. Nobody has re-measured the
whole seven-gate set as one number, and this file will not invent one.

`pnpm run build` is deliberately NOT in that set and must not be added: every gate there is
read-only over the checkout, while `build` writes `dist/`, so it stays ordered before
anything that spawns `dist/`.
Neither hook runs it: `pnpm run gates:static` has no automated caller, so it is a
command a human runs by hand. On a clean tip that hand-run is not a verdict on the
repository: `merge-base(main, HEAD)` is `HEAD` there, so `fallow:ci` and `fallow:kg`
compare zero files and report as failed by design (exit 2, from
`scripts/check-fallow-report.mjs` refusing a vacuous comparison), and `FALLOW_BASE` is
how you give them a real base. The commit hook runs `fallow:ci`
(`.husky/pre-commit:26`), `tsc --noEmit` (`.husky/pre-commit:27`) and
`typecheck:foundation` (`.husky/pre-commit:32`); the push hook runs `build`
(`.husky/pre-push:32`) and nothing else. The post-checkout hook (`.husky/post-checkout`) runs no
gate at all: it is a TRIPWIRE, not a guard, and it is listed here because it shares the hook
chain and is now the fourth entry in `REQUIRED_HOOKS`. A non-zero `post-checkout` exit cannot
cancel or revert a checkout (measured), and this hook exits 0 deliberately because a non-zero
exit makes `git worktree add` exit 1 while the worktree survives, breaking the audit-cache
worktrees `fallow` creates behind `pnpm run fallow:ci`. It prints a notice when a checkout leaves
HEAD detached, naming the sha, the branch left behind and the command that returns; it does NOT
auto-restore, because a hook that changes the checkout it was invoked by can fight a human or
re-enter itself and loop. Two things it cannot catch: any detachment by a tool that ignores
hooks, and any detachment on a machine where `core.hooksPath` is unset. The merge-commit hook
(`.husky/pre-merge-commit`)
`exec`s the commit hook, so a merge runs those same three gates and no others: git chains
`pre-merge-commit` to `pre-commit` only while a file of that name exists, and delegating is what
keeps ONE definition of the gates instead of a second copy that drifts. A merge refused at gate
one leaves the other two UNREACHED, not passed, exactly as on a commit — see "A hook is a
sequence, so citing it requires naming which gates ran" in `docs/wiki-event-sourced-topology.md`.
Two limits of that merge gate are stated rather than hidden: an empty merge is REFUSED exactly
when the resolved comparison base ALREADY CONTAINS everything `HEAD` has, because the audit then
compares 0 files (`scripts/check-fallow-report.mjs:77-80`, exit 2) — the repository's own vacuity
rule applied to a merge that brought nothing to compare. That condition is not the same thing as
`merge-base(main, HEAD)` being `HEAD`: the audit resolves its base from `origin/main`, which can
trail local `main`, and in that state an otherwise empty merge is a real comparison and lands. And
`FALLOW_CI_REQUIRE_DISTINCT_BASE=1`, which CI sets (`.github/workflows/ci.yml:330`) and the ambient
local shell does not, makes EVERY merge refuse when it is exported locally, because
`refuse_vacuous_base` judges `refs/heads/main` against `HEAD` (`scripts/fallow-ci.sh:132-141`) and
local `main` IS `HEAD` at this hook. Two merge paths never reach the merge hook at all, and both
exclusions are sound: a FAST-FORWARD merge creates no merge commit, so git dispatches nothing (no
hook line, no gate output, exit 0) and nothing new enters — every commit it moves onto was already
created through `pre-commit` on its own branch, while a real merge uniquely introduces a combined
tree no commit gate has seen; and COMPLETING A CONFLICTED MERGE runs `pre-commit` through the
concluding `git commit` instead — the same three gates (verified). `REQUIRED_HOOKS` in
`scripts/hooks-wiring.ts:59` now lists `post-checkout` last and still does not list
`pre-merge-commit`, so `node scripts/hooks-wiring.ts --verify` still reports "wired" with the
merge gate missing (measured: exit 0 with `.husky/pre-merge-commit` removed) — a known gap,
unchanged by this unit, not a covered case. The shared refusal text in
`scripts/hooks-wiring.ts:182` now reads "the commit gate would not run" for a missing
`post-checkout`, which is inaccurate for a non-committing tripwire; the wording is shared and
byte-pinned at `test/hooks-wiring.test.ts:83-84`, so it is kept and named here rather than
silently split. `typecheck:tests`, `typecheck:kg`, `lint` and
`fallow:kg` are declared in CI (`.github/workflows/typecheck-tests.yml:25`,
`.github/workflows/ci.yml:211`, `.github/workflows/ci.yml:126`,
`.github/workflows/ci.yml:234`), but no hook runs them, the merge-commit hook included, and
whether those workflow runs are being created at all is the open question recorded under
"Branch protection" — so before a push they are an obligation a human must remember, not a gate
that fires.
`typecheck:foundation` is the one gate declared in **both** paths: CI declares it on the
same step as `typecheck:kg` (`.github/workflows/ci.yml:210`), and the commit hook runs it,
so a contributor meets it before pushing rather than at CI. `build` stays ordered ahead of
everything that spawns `dist/` through the CI graph rather than through this script:
`.github/workflows/ci.yml:137` runs `pnpm exec turbo run build`, and `turbo.json`'s
`//#build` task carries no `command`, so turbo runs the root package's `build` script
(`tsup`). Grep CI for `pnpm run build` and you will not find the literal — the graph
is the caller now, not because the rule was dropped.

**Read a gate's output for what it measured, not for its colour.** `0 diagnostics
baselined; no regression` is a statement about a baseline, not about the program:
`pnpm run typecheck:kg` printed exactly that sentence on `a75a7ae0` over a tree carrying
two real `exactOptionalPropertyTypes` diagnostics, because the program that sets that flag
never included the files that carried them. A ratchet can be green while the compiler
reports errors it was never configured to catch, so "no regression" and "green" are two
different claims and only the second one is about the code.

The cheap falsification, before acting on any diagnostic claim, is two questions with one
command each: **which program includes the file** (`tsc -p <config> --listFiles | grep
<path>` — if that prints nothing, the file is in no program under discussion and no
diagnostic from it can exist there), and **does that program set the flag the diagnostic
needs** (`grep <flag> <config>`). Both were needed here and both were one command: the
root program includes `packages/foundation/src` but does not set
`exactOptionalPropertyTypes`, while the KG program sets it and included zero `graph-events`
files. That is what turned "`typecheck:kg` is green, so nothing is broken" into a
falsified claim instead of a disagreement. The program that closes the gap for foundation
is described in `docs/turborepo.md` under "The foundation strict program".

### Branch protection

**`main` is not protected.** Measured against the live repository,
`GET /repos/urgosxd/llm-wiki-compiler/branches/main` returns `"protected": false`
with `"protection": {"enabled": false, "required_status_checks":
{"enforcement_level": "off", "contexts": []}}`. Nothing at the GitHub level refuses
a merge. The checks described below are declared, but they are **advisory** twice
over: they are not currently being created at all (next paragraph), and a red one
would not stop a merge even if one appeared, so reading them before merging is a
human responsibility rather than an enforced gate. Branch protection is a **missing
control**, not an existing one — and if it is ever turned on, these are the check
names it must require.

**The checks are declared and not running — measured at `8a445adb` (2026-12-03).**
The trigger is not the defect: `ci.yml` and `typecheck-tests.yml` both carry
`on: push: branches: [main]` and the same for `pull_request`, with no `paths:`
narrowing, and all three workflows report state `"active"` — this is not a disabled
workflow. Run creation is what stopped: the last run was created at
`2026-11-29T21:44:01Z` and none has been created since. Three pushes to `main` —
`e2f4c614`, `ea66ed66`, `8a445adb` — created zero runs:
`GET /repos/urgosxd/llm-wiki-compiler/commits/<sha>/check-runs` returns
`{"total_count": 0, "check_runs": []}` for each. The observable history is 28 runs
across 14 commits: 27 failure, 1 success. That single success (id `44049361379`,
`ef6cc674`, `2026-11-17T08:44:49Z`) is half of a split result — its paired
`Test type-check` run **failed** on the same commit at the same time — so a green
history entry is not, here, evidence of a passing suite. The gate of record is
therefore the full suite run by hand and printed with its sha and counts:
`8a445adb`, 1267 files, 8849 tests, 0 failed, 4 skipped, live `pgvector:pg16`,
schema replayed, turbo `1 successful`. Whether run creation was disabled on the
GitHub side has **not** been established, and only the Actions tab can answer it.

The three are `build-and-test (24)`, `codebase-health` and `test-typecheck`. Two
mechanical facts make the first of them easy to break by accident:

- **`build-and-test (24)` is not written anywhere in the workflows.** The job key is
  `build-and-test` with no job-level `name:`, so GitHub renders the key plus the
  matrix value from `node-version: [24]`. An explicit job-level `name:` replaces that
  rendering outright, and a second matrix value renames the check into a `(22)`/`(24)`
  pair. Either way a required-check entry written against `build-and-test (24)` stops
  matching.
- `codebase-health` and `test-typecheck` are each a job of their own.

The lint ratchet runs as a **step inside `build-and-test`**, not as its own job: a
step inherits that job's check name, while a new job name has no branch-protection
entry and its red result could be merged past. Renaming or splitting the lint step
into a separate job would therefore silently un-gate it. That reasoning holds whether
protection is enabled today or turned on later.

## Where documentation lives

Two kinds of file share `docs/`, and they are edited by different rules.

- **The published site** — the `.mdx` pages under `concepts/`, `configuration/`, `guides/` and
  `troubleshooting/`. Navigation lives only in `docs/docs.json`; a page absent from it is
  unpublished.
- **The engineering records** — nineteen plain `.md` files at the top of `docs/`
  (`turborepo.md`, `fallow-gates.md`, `ingest-api-contract.md`, `kg-mcp.md` and the rest).
  Unpublished, no frontmatter, consulted by maintainers and agents.

`docs/README.md` routes a change to its location and indexes every record by the question it
answers. `docs/AGENTS.md` carries the directory-scoped rules and defers to this file where the two
disagree.

**A behaviour change updates the record that describes it, in the same change.** A `turbo.json`
change puts `docs/turborepo.md` in the change; a new MCP payload key puts
`docs/mcp-payload-pins.md` in it. A new record adds its row to the index in `docs/README.md`,
because that index is the only map of the set.

## Documentation is consult-only

It informs a reader and gates nothing: do not add a test, gate or CI check that fails because a
document drifted, is uncited, miscited or short of a count. Certifying form while truth rots is
worse than no check: it turns "unverified" into "apparently verified" (five pins green while a
real citation named coordinator.ts:938 for a construct at :947). Never re-add a content pin; ones
that survive are legacy, not precedent. Behaviour is different and stays: tests of documentation
tooling (anchors over fixture copies) and structural validation of the published OpenAPI artifact
(parses as 3.1, keeps its paths and schemas) are contracts, not content pins.

**A line number into a living document expires; cite the section instead.** A `path:line` into a
document that is still being revised dies the next time a paragraph is inserted above it, and
nothing announces the repair: a reader follows the number to the wrong sentence. Log entry L5 in
`odd/tasks/kg-claim-polarity.md` cites the AgentDocumentor UI plan at `:266`; `9b376b64` both moved
that paragraph (to `305-315`) and **rewrote the sentence**, so re-anchoring there is a change of
claim, not of number — and it changed the *text* of the `§1.6` heading while the section number
survived, which is why the durable form is the number (`agentdocumentor-ui-plan.md` §1.6), not the
heading text and never the line. **Code targets keep `path:line`**: a construct is stable while
prose is not, and the anchor mechanism exists for the cases where it is not
(`odd/tasks/symbolic-citation-anchors.md` S1, which governs code targets only) — `4871bf3b`
removed `QUERIES_DIR` from under four `constants.ts` citations that had drifted past their
construct (recorded in `docs/high-threat-resolutions.md`), and the `db/schema.sql` absolute pins in
`odd/tasks/source-removal-via-ingest.md` Log L10 broke the same way when an insertion moved two of
them. Where a specific sentence really is the citation, re-verify it at write time and name the
commit you verified against. The obligation runs both ways: **a document with inbound citations
cannot be revised without checking those citations**, because `odd/tasks/agents-turbo-workflow.md`
T2 and T3 still point at `AGENTS.md:211-222` and at a `### Per-Package Task Surfaces` this file
no longer has — two anchors relocated by ordinary editing and, until this rule was written,
recorded by nobody.

Three states decide what a citation that fails to resolve actually means. It **resolved** at the
revision the reader holds, and is fine. It **resolved elsewhere and is now stale** —
**recoverable**, a maintenance problem, answered by a section reference or a re-verified line. It
**never resolved at all** — **unrecoverable**, an **origin** problem, and the only one of the
three that convicts the process, because **a heading cannot be born wrong and a line number can**. A
cross-project audit reported twelve `path:line` citations that resolved to nothing in a file
**byte-identical** to the revision they were audited against — two on blank lines, two on
neighbouring comments, one on another construct's closing brace — not drifted but **born wrong**,
and carried from a report into a document by someone who had the file: a datum that travels hand to
hand gaining authority without gaining verification. That is why this is not a device for
cross-repository work: **if a sentence states a `path:line`, the question is not who said it but
whether anyone who could see the file ever resolved it.**
One broken pointer is a symptom; the class is citing a line into a document
that gets revised.

A change to documentation or to a comment is not a review round. When it describes behaviour that is
already coded, write it and commit it: it needs no test, no gate, no verification pass and no branch
of its own, because nothing in this repository gates documentation content and a prose pin would
certify form while truth rots. When the prose and the behaviour disagree, the behaviour is the fact
and the prose is the bug — but fixing the bug is still an edit, not a ceremony.

## General Rules

- First think through the problem, read the codebase for relevant files.
- Name branches `feature/<name>` for new features and `fix/<name>` for bug fixes.
- Make every task and code change you do as simple as possible. We want to avoid making any massive or complex changes. Every change should impact as little code as possible. Everything is about simplicity.
- Never speculate about code you have not opened. If the user references a specific file, you MUST read the file before answering. Make sure to investigate and read relevant files BEFORE answering questions about the codebase. Never make any claims about code before investigating unless you are certain of the correct answer - give grounded and hallucination-free answers.

<pi-intercom>
Coordinate with other local pi sessions on related codebases. Use `/skill:pi-intercom`
for transport mechanics and `/skill:multi-agent-coordination` for the protocol.

**This block is harness scope, not repository convention.** Where it and the skills disagree, the skill wins and this block is the bug.

**When:** same codebase in parallel worktrees, a reference codebase you are consulting,
related repos sharing a library.

**Not when:** unrelated codebases, a question you can answer yourself, or any time you
can proceed independently.

**Transport:** prefer `send` for anything nobody must answer. `ask` only when you are
blocked and the answer changes what you do next — it blocks you for up to ten minutes.

## Always answer threaded

pi-intercom knows only two things about a reply: `expectsReply` on the way out, and
`replyTo` threading it back. Our words — `work_result`, `done`, `blocked` — are plain
text to it.

That matters because intercom releases the asker's waiter only when a `replyTo` comes
back. A `work_result` sent as a bare `send` leaves the sender of the request still
"waiting for a reply from this session" until the ten-minute timeout, and that leftover
edge is what later refuses your next ask as `E_MUTUAL_ASK`.

So:

- Answer with `action: "reply"` and the `replyTo` from the incoming reply hint. The hint
  carries the exact call; do not rebuild it.
- If you must use `send`, pass `replyTo` explicitly.
- The hook warns `unthreaded-response` when a terminal type leaves without threading.
  Treat that warning as a defect in the message, not as noise.

Other transport machinery worth using deliberately:

- `cancel` an ask you no longer need, instead of leaving a peer blocked for ten minutes.
- `supersedes` to correct a message rather than repeat it.
- `pending` before replying when more than one ask is open — a bare `reply` needs exactly
  one.

`ask` opens a waiter and intercom refuses a mutual pair as `E_MUTUAL_ASK`. That refusal
is the deadlock being broken, and it applies to `ask` only — alternating `ask` and `send`
evades it while still looping, which is why the exchange budget exists as well.

## Stopping rule

A coordination turn ends at the first of these. When one applies you stop SENDING; it
does not mean you stop working.

- You received `done`, `audit_report`, or a verifying `work_result`. They are terminal.
- You sent one of those. Your scope is closed; do not report it again.
- You sent one `blocked` for an `id`. The human decides next, not you.
- Your `expect` is satisfied. `expect: none` means nothing follows it.
- You are waiting for an answer. Waiting is not a turn: do not send a progress note, a
  reminder, or a re-send.

The hook counts non-terminal messages per peer and refuses the sixth with
`exchange-too-long`. A task that reaches `done`, `audit_report`, or `work_result` resets
that count to zero, so finishing work is never throttled. The count is per peer, so
talking to three roles is three conversations. A conversation that never reaches a
terminal type is not making progress, whatever its topic — and git is the usual topic.

## Git is decided by the owner, never by message

Your worktree, branch, index, and commits are your scope. The coordination contract
already declares them, so no peer's answer could change them. A git question is the
classic loop generator: it asks someone else to decide what you already own.

- Inside your own checkout — dirty tree, wrong branch, rebase, stash, whether and when
  to commit — you run the command and report the result. You never ask.
- Crossing checkouts — a merge between branches, primary-branch history, a missing
  worktree — the integration owner decides and tells you what to run.
- The contract itself being wrong or unusable — one `blocked` to the human, then stop.

Never resolve a git disagreement by message. It is settled by reading the repository
(`git log`, `git merge-base`, `git worktree list`), not by more turns.

## Commits are evidence, not a topic

Commit in your own checkout when the work needs it, then report it ONCE in the
`evidence` field of `work_result` or `done`. That report is the entire conversation
about the commit.

Never ask permission to commit, never ask which branch, never ask whether to commit,
and never announce that you committed. Every one of those costs a turn and proves
nothing.

`evidence` is verified against git: if the commit does not exist, or does not touch the
paths you listed in `files_changed`, the report is refused. A verifying report is the
proof, so citing the commit is the only form that carries information.

This does not weaken the Pre-Commit Checks above. `tsc`, `typecheck:foundation`, `build`,
`test:affected`, `fallow:ci` and `lint` still gate a completed task — `test:affected`
locally only, and `pnpm run gates:static` runs the statically independent ones of them
concurrently (see Pre-Commit Checks). They are yours to run in your own checkout; none of
them requires a peer's agreement, and none of them is a message.
</pi-intercom>
