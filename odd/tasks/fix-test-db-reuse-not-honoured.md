# Feature: `TESTCONTAINERS_REUSE_ENABLE=false` must mean "do not adopt"

Branch `fix/test-db-reuse-not-honoured`. Closes the residual reuse path left open by
`odd/tasks/test-database-isolation.md` S9: the harness still adopts a container it did not create,
and the variable that a run believes disables adoption only reaches teardown.

## Specs

### S1 — The defect: reuse OFF does not stop adoption.

**A test run printed `[test-database] adopted running pgvector container` while `TESTCONTAINERS_REUSE_ENABLE=false` was set for the run.**

The same observation matters in this repository's own terms, quoted from the request: **`test-database-isolation` was built to refuse exactly this.** **A run that adopts a server it did not create validates against a schema and a dataset it did not establish. That is how a schema-drifted container produced red DB suites for days, and how a green run can prove nothing — the failure mode `rows-only-stack.ts:54` returning silently when no DB is reachable already demonstrated in a different shape.**

Recorded as the Lead reported it: **Reported by the lead as "pre-existing `globalSetup` behaviour".** **Treat "pre-existing" as a description, not a defence — it is the defect.**

### S2 — Locate the read site and the adoption decision, with `path:line`.

**Locate the adoption decision and the environment variable's read site, with `path:line`.** **Establish whether the variable is read at all, read with a default that inverts its meaning, read under a different name, or read and then overridden.** **Name the exact expression.**

Every premise carries `path:line`. The premises supplied by the Lead for `test/fixtures/testcontainers-postgres.ts` at `6b1144cc`:

- `:142` `const REUSE_DISABLED_ENV_VAR = "TESTCONTAINERS_REUSE_ENABLE";`
- `:176-178` `function reuseEnabled(env)` returns `env[REUSE_DISABLED_ENV_VAR] !== "false"`
- `:440` is its ONLY consumer: `if (reuseEnabled(env)) { ... return; } await container.stop()` inside `releaseSharedTestDatabase` — teardown, not adoption.
- `containerBuilder()` at `:190-196` calls `.withReuse()` UNCONDITIONALLY, and `startOrAdoptContainer()` at `:198-224` derives `const reused = before.has(containerName(container))` after `containerBuilder().start()`.

### S3 — The states must be distinguishable and stated.

**State precisely when adoption happens and under what condition it should not.** **The three states must be distinguishable and stated: reuse ON and a candidate exists; reuse OFF and a candidate exists; reuse OFF and no candidate exists.** **A run that cannot create its own database must fail loudly, not adopt.**

The Lead's ruling, with its diagnosis and its four-case table, is quoted in full in `L2`.

### S4 — Make the variable authoritative.

**Make the variable authoritative.** **With it false, an existing candidate is never adopted — and say what happens instead: refuse with a named error, or create a fresh one. Choose, justify, and make the refusal text name the variable and the container it declined to adopt.**

### S5 — The tests, behavioural.

**Bisected, spawned-process where the harness spawns:**

- **Reuse OFF with a foreign container present: no adoption.** **The assertion is behavioural — the run must not use the foreign server.** **Prove it with something the foreign server cannot satisfy: a schema marker the adopted container lacks, or a unique database name the adopted one cannot have.** **An assertion that passes because nothing checked is not a pin.**
- **Reuse ON: adoption still works.** **This is the "existing behaviour still holds" case, and it is the one a careless fix breaks.**
- **Reuse OFF with no container present: a fresh one is created and used, or a named refusal is raised — matching whichever you chose in step 3, pinned by its exact message.**
- **A test that would have caught today's observation: with the variable false and a candidate present, the adoption line must not appear.** **Reject the fix if the only thing it changes is the log line while the behaviour stays adopted.**

### S6 — The differential, because this is shared code the request did not name.

**Check the boundary you are touching:** **this lives in the test-database harness, shared by the database-backed suites across `packages/llmwiki-kg`, `src/dimensions/kg/` and any other consumer.** **It is shared code by construction, so per this repository's own rule you must run the differential described below.**

**For each database-backed consumer of this harness, run the same scenario against the previous code (a copy of the base commit in a `mktemp -d` scratch directory, never committed) and against your change; compare stdout, stderr and exit code.** **Any difference nobody asked for is a regression to fix and pin.** **A committed test must never read git history or a fixed commit.**

### S7 — Constraints.

- **Report every premise with `path:line`.** **An absence claim needs the command whose output was empty.** **Three briefs in this campaign carried invented paths.**
- **Do not adopt a container to test adoption.** **Use the state you find and construct what you need.**
- **`LLMWIKI_TEST_ALLOW_NO_DATABASE=1` is a local escape hatch only and must never be set in a committed script or in CI.** **If a test needs it, the test is wrong.**
- **No `.env`, no keys, no credentials, no provider spend.**
- **Nothing pushed, no PR, no merge.**

### S8 — Delivery.

**Work-unit commits, Conventional Commits, `Risk:` line — the honest one here is `Risk: item 6`, because the regression a reader must fear is "the suite silently stopped validating what it claimed to validate", and that is exactly what today's observation already is.**

## Tasks

Columns: id | covers | route | commit | status. Commit `76bace9b` is slice 1 (the harness fix and its
tests) and commit `2c230893` is slice 2 (this record). The fill of the commit column below ships in a
third, docs-only bookkeeping commit, because a commit cannot record its own SHA.

T1 | covers S1-S8 | document | 2c230893 | done
T2 | covers S1-S5, S7-S8 | worker: harness fix — the adoption gate honours the variable, RED-before-GREEN tests; surfaces `test/fixtures/testcontainers-postgres.ts` and a new focused test file | 76bace9b | done
T3 | covers S6 | worker: the differential over database-backed consumers (scratch copy of the base commit, never committed) | 2c230893 | done — evidence: two consumer trees (`packages/llmwiki-kg`, `src/dimensions/kg`) × three scenarios, plus the 5-file bounded differential, all with identical normalised stdout/stderr/exit against a never-committed base copy (`L9`)
T4 | covers S1-S8 | verify: independent verification against every S# | 2c230893 | done — evidence: per-spec verdicts S1-S5, S7 MET; S6 and S8 closed by this task (`L9`)
T5 | covers S8 | delivery: `pnpm run gates:static`, `pnpm run test:affected`, and the work-unit commits | 76bace9b, 2c230893 | done — `gates:static` exit 0 (6/6), `build` exit 0, `test:affected` exit 0 (5 files, 37 tests), gate of record `turbo run test --filter=//` exit 0 (966 files, 6972 tests, `1 successful`); both commits carried by the repository's own pre-commit hook

## Log

- L1 — the human's original request, verbatim:

  Project assignment for branch fix-test-db-reuse-not-honoured:

  Make `TESTCONTAINERS_REUSE_ENABLE=false` actually mean "do not adopt". Today the suite announces an adopted container with the variable set to false.

  ## The observation, from a run today
  **A test run printed `[test-database] adopted running pgvector container` while `TESTCONTAINERS_REUSE_ENABLE=false` was set for the run.** **Reported by the lead as "pre-existing `globalSetup` behaviour".** **Treat "pre-existing" as a description, not a defence — it is the defect.**

  **Why it matters in this repository's own terms: `test-database-isolation` was built to refuse exactly this.** **A run that adopts a server it did not create validates against a schema and a dataset it did not establish. That is how a schema-drifted container produced red DB suites for days, and how a green run can prove nothing — the failure mode `rows-only-stack.ts:54` returning silently when no DB is reachable already demonstrated in a different shape.**

- L2 — Ruling by the Lead, verbatim, with premises from the source (`path:line` in `test/fixtures/testcontainers-postgres.ts` at `6b1144cc`):

  Ruling by the Lead, with premises from the source (path:line in test/fixtures/testcontainers-postgres.ts at 6b1144cc):
  - :142 `const REUSE_DISABLED_ENV_VAR = "TESTCONTAINERS_REUSE_ENABLE";`
  - :176-178 `function reuseEnabled(env)` returns `env[REUSE_DISABLED_ENV_VAR] !== "false"`
  - :440 is its ONLY consumer: `if (reuseEnabled(env)) { ... return; } await container.stop()` inside `releaseSharedTestDatabase` — teardown, not adoption.
  - containerBuilder() at :190-196 calls `.withReuse()` UNCONDITIONALLY, and `startOrAdoptContainer()` at :198-224 derives `const reused = before.has(containerName(container))` after `containerBuilder().start()`.
  Diagnosis: the variable is READ, but on the teardown path only; the adoption path never consults it, so `.withReuse()` is always armed and any container whose creation-options hash matches is adopted regardless of the variable. Inverted meaning: with reuse OFF the run still adopts, and then teardown stops ({\em removes}) the container it adopted.
  Three states, as ruled:
  (a) reuse ON + candidate exists -> adopt (unchanged, ~120ms path preserved);
  (b) reuse OFF + candidate exists -> NEVER adopt; the run creates a container of its own, because Docker is up and a run that can create its own database must not be blocked by somebody else's leftover. Belt-and-braces: if adoption happens anyway while reuse is off, the run refuses loudly rather than publishing that server, and the refusal names TESTCONTAINERS_REUSE_ENABLE and the container it declined;
  (c) reuse OFF + no candidate exists -> create fresh (unchanged);
  (d) reuse OFF + Docker cannot create -> the existing loud `unavailable` chokepoint, unchanged.

- L3 — the Lead's correction to `L2`, which is binding on how the second defect is read. The sentence
  in `L2` that contains `{\em removes}` is corrected to read: "stops (that is, removes) the container
  it adopted". The bracket directive was a transcription artifact, not a phrase; the meaning is the
  destructive one, and `stop()` on a reusable container removes it (`autoRemove` defaults to true,
  already measured in the header of `test/fixtures/testcontainers-postgres.ts`).

- L4 — the measured library premise, verbatim, so no later reader has to re-derive it:

  `node_modules/testcontainers/build/generic-container/generic-container.js:91: if (process.env.TESTCONTAINERS_REUSE_ENABLE !== "false" && this.reuse) { return this.reuseOrStartContainer(client); }`

  (testcontainers `12.2.1`). The same variable is set to `"false"` by `.github/workflows/ci.yml:93`
  and `.github/workflows/publish.yml:199`, and `turbo.json:53` passes it through, so the gate runs
  that report the defect are exactly the runs whose `env` said "do not adopt". The harness's `env`
  parameter could not reach that decision at all: the library reads `process.env` directly, and only
  once `.withReuse()` is armed — which the harness armed unconditionally.

- L5 — the ruling implemented by T2, as decided in `L2` and corrected in `L3`:

  The harness owns the answer. `env` is threaded down the whole acquire path (`resolveHandoff` ->
  `runDecidedHandoff` -> `startContainerHandoff` -> `acquireContainer` -> `startOrAdoptContainer` ->
  `containerBuilder`), and `.withReuse()` is armed ONLY when that `env` enables reuse, so a run told
  reuse is off cannot adopt whatever `process.env` says in the process it happens to run in.
  `adoptionOutcome(reuseIsEnabled, reused)` states the three states as a pure exported table, and
  `(false, true)` — a candidate the library handed back while reuse is off — is REFUSED by name:
  `reuseOptOutRefusal(name)` names `TESTCONTAINERS_REUSE_ENABLE`, the container, and the deliberate
  way to use it, is published as a FATAL `unavailable` record, and leaves the container running and
  untouched. The accepted vocabulary stays `!== "false"`: widening it to `0`/`no`/`off` or making it
  case-insensitive would diverge from the library and would be an unrequested requirement change.
  With reuse off `startedContainer` can now only ever hold a container this run created, so teardown
  cannot remove somebody else's.

- L6 — the review findings accepted against the T2 change, and what closed each (T2 itself is NOT redone):

  F1 (CRITICAL) — the "reuse ON still adopts" case was ambient-environment dependent and would have
  failed in CI: `harnessEnv(true)` only fills a COPIED object, while the library reads
  `process.env` (`generic-container.js:91`), the value this repository's own gate sets to `"false"`
  (`.github/workflows/ci.yml:93`, forwarded by `turbo.json:53`). Closed by stubbing the real
  `process.env` for the duration of every case that needs the library to consider reuse
  (`vi.stubEnv` in `beforeEach`, `vi.unstubAllEnvs` in `afterEach`) IN ADDITION to the environment
  object handed to the harness, and by running the file GREEN both with the variable exported
  `false` and with it unset.

  F2 — the reuse-OFF pin was vacuous in any environment that exported the variable: with both
  channels saying `false` the library vetoes reuse itself, so the previous code also starts fresh.
  Closed by making the divergence the constructed state — the harness object says `"false"` while
  `process.env` is stubbed to `"true"` — which is exactly the state in which the previous code
  adopted and the fixed code must not, stated in plain English in the case's header comment and at
  the `beforeEach`. RED measured against a scratch copy of `6b1144cc` with the variable exported
  `false`: six of six assertions failed, including the candidate's own removal.

  F3 — the file's own cleanup re-introduced the destructive class: `afterAll` released with reuse
  OFF unconditionally while `startedContainer` also holds ADOPTED containers, so a failing reuse-ON
  case would have stopped (that is, removed) a container this file did not create. Closed by
  releasing each publication with the SAME environment that published it (a `pendingReleases`
  stack) and by removing containers only through ids this file recorded (`docker rm -f <id>`, never
  a name, never a label), each case self-seeding with publish -> release-keep -> publish.

  F4 — the fixture header claimed the run's `env` is the ONLY authority for reuse, which is false in
  the ON direction: arming `.withReuse()` cannot make the library reuse while
  `process.env.TESTCONTAINERS_REUSE_ENABLE` is `"false"`. Closed by rewriting that paragraph to the
  true statement — the harness's `env` can VETO adoption, it cannot GRANT it — and by correcting
  the same stale `.withReuse()`-is-unconditional premise at `.github/workflows/ci.yml:86-88`,
  `.github/workflows/publish.yml:194-196`, `turbo.json:41-43` and `test/control-gates.test.ts:284-285`,
  with the edit confined to comment lines and `turbo run test --filter=// --dry=json` still exiting 0.

  F5 (small) — `toContain("started")` also matched the unrelated
  `[test-database] LLMWIKI_TEST_DATABASE_URL is set; no container started`. Closed by asserting the
  exact prefix `[test-database] started <image> ` and, separately, the absence of `adopted running`.

- L7 — the premise F2 rests on, measured and recorded so no later reader re-derives it: the previous
  code adopts ONLY when the harness's `env` diverges from the process's `process.env`.
  `test/global-setup.ts` calls `publishSharedTestDatabase()` with no `env` argument, so a plain
  `vitest run` with the variable truly exported never reaches the defect — global setup's answer and
  the library's answer agree, and the library vetoes reuse for both. The differential measured this
  on a base copy: the defect appears only where a caller hands the harness an environment whose
  switch disagrees with `process.env`, which is the state the strengthened test constructs
  deliberately instead of inheriting it.

- L8 — measured documentation corrections, recorded so no later reader inherits an overclaim:

  (i) The `L2` premise line ranges were off for two functions, and this is the correction: at base
  (`6b1144cc`) `containerBuilder()` is at `test/fixtures/testcontainers-postgres.ts:207-212`, not
  `:190-196`, and `startOrAdoptContainer()` starts at `:220`, not `:198-224`. `:142`, `:176` and
  `:440` were exact. Verified with `git show 6b1144cc:test/fixtures/testcontainers-postgres.ts`.
  (ii) The earlier claim that "the only prose change is the header paragraph" was wrong.
  `acquireContainer`'s docstring and `releaseSharedTestDatabase`'s docstring also changed. Comments
  only: no assertion and no behaviour change rides on them.
  (iii) The measured boundary, recorded so nobody later overclaims what this change fixes: the
  reported `vitest run` symptom is NOT reachable through `test/global-setup.ts:144-145`, which calls
  `publishSharedTestDatabase()` with no `env`, so the harness env IS `process.env` and the library
  vetoes reuse itself when the variable is truly `"false"`. The previous code adopted only when a
  caller handed the harness an `env` that diverged from `process.env`; the change closes that
  API-level hole. A variable STRIPPED from the environment leaves `env` without the key, so reuse
  stays armed — that failure mode is NOT addressed by this change and remains open.
  (iv) The measured vocabulary, unchanged from base and matching testcontainers: only the exact
  string `"false"` disables; `FALSE`, `0` and `no` still adopt. Widening it would diverge from the
  library and was deliberately not done.
  (v) The refusal row `(reuse false, reused true)` is unreachable while `.withReuse()` is armed
  conditionally. It is kept as an invariant so that re-arming `.withReuse()` unconditionally cannot
  silently restore the defect. It is NOT covered end to end and must never be described as exercised.

- L9 — the independent verification verdicts, and the differential result they rest on:

  Spec verdicts: S1, S2, S3, S4, S5 and S7 MET; S6 and S8 closed by this task (the differential ran,
  and the work-unit commit carries the `Risk: item 6` line the spec requires).
  RED evidence measured on a base copy of `6b1144cc` with `TESTCONTAINERS_REUSE_ENABLE` exported
  `false`: the base adopted the container and then its reuse-off teardown removed the adopted
  container — the destructive second half of the defect observed, not argued.
  GREEN in both ambient configurations: the change's own tests pass with the variable exported
  `false` and with it unset.
  The bounded differential over the database-backed consumer trees returned a clean result: identical
  normalised stdout, stderr and exit code against the never-committed base copy, so no unrequested
  behaviour change was introduced by threading `env` through the acquire path.

- L10 — delivery bookkeeping. The two work-unit commits on `fix/test-db-reuse-not-honoured` are
  `76bace9b` (slice 1, the harness fix and its tests) and `2c230893` (slice 2, this record). The table
  is closed by a third, docs-only commit that fills the commit column above, because a commit cannot
  contain its own SHA; nothing pushed, no pull request, no merge. `scripts/fallow-ci.sh` in the
  pre-commit hook reported its usual warning that local `main` already contains this checkout, so its
  `new-only` comparison measured nothing — the same caveat as before, verdict pass, and the gate that
  actually covered the change is the gate of record in `T5`.
