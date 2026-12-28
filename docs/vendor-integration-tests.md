# The opt-in vendor run

`pnpm test:vendor` is one of the two commands in this repository that spend money at a real vendor
endpoint — the other is `pnpm test:engine-e2e`, in the last section of this file. It exists because
every other JEV suite runs on the scripted double in
`packages/llmwiki-kg/ts/src/core/jev/doubles.ts`, which replays payloads written from the same
`types.ts` the adapter validates them with — so the double and the assertions on it both live
here, and neither can notice the moment `api.typesafe.ai` moves. This run closes that gap, and
because it is billed, opt-in and skipped by CI, an operator needs a visible contract for it
rather than folklore. This file is that contract.

## The command

```bash
pnpm test:vendor
```

It runs two steps, joined with `&&` so a refusal never reaches vitest:

```text
node scripts/vendor-preflight.ts && vitest run --config vitest.vendor.config.ts
```

Both are literal lines of the root `package.json` (`test:vendor`). The config collects exactly
one glob, `packages/llmwiki-kg/ts/vendor/**/*.vendor.ts`, with `maxWorkers: 1` and
`fileParallelism: false` — one worker, because the stated call budget has to be an upper bound
the run can actually keep.

**Node 24 is required, not optional.** The first step is executed as
`node scripts/vendor-preflight.ts` — a TypeScript file run directly, relying on Node's unflagged
type stripping — and the workspace already requires that runtime: root `package.json` declares
`"engines": { "node": "^24" }` and every CI job pins `node-version: 24`.

## Required environment, by name

Never a value: this file names variables and what they enable, and nothing else. The preflight
reads presence (and, for the switch, its trimmed value `1`, so surrounding whitespace does not
prevent enabling it) and prints no value.

| Variable | What it enables | Without it |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | The JEV bearer credential. It is the only thing that authorises the decision call. | The preflight refuses with exit `2`, naming this variable; vitest never starts. Without the preflight (`vitest --config vitest.vendor.config.ts` directly) the suite SKIPs loudly and reports UNVERIFIED. |
| `LLMWIKI_CONTRADICTION_ENGINE` | The contradiction engine's runtime. The suite consumes `contradictionRuntime`, which answers `undefined` for every value except the trimmed value `1`, so surrounding whitespace does not disable it. | The preflight refuses with exit `2`, naming this variable and the literal it needs. |

`LLMWIKI_CONTRADICTION_ENGINE` is required because the suite drives the ENGINE's wiring rather
than rebuilding it (see *Where the client comes from*). That is a deliberate trade: one more
required variable, and no path on which the suite silently verifies less than it claims.

**The switch is not supplied by the project environment.** `LLMWIKI_CONTRADICTION_ENGINE` reaches this
suite from nothing that configures this workspace, so export it yourself, with its literal `1`, in the
same shell that provides `TYPESAFE_API_KEY` from the operator's own environment:

```bash
export LLMWIKI_CONTRADICTION_ENGINE=1
pnpm test:vendor
```

## How the variables reach the process

The section above names the variables and the trimmed value one of them needs. It does not say how they
enter the process, and an operator facing the preflight's exit `2` has exactly two ways to clear
it: the form below, which is the one actually used and verified, and the project `.env`, which is
the one forbidden. The verified form is a subshell that sources an export file kept outside the
repository:

```bash
VENDOR_ENV_FILE=/path/of/your/choosing   # outside the repository, never inside it
(
  set -a
  . "$VENDOR_ENV_FILE" || exit 1
  set +a
  pnpm test:vendor
)
```

> **Operator note, 2026-11-27 — an attributed exception, not a change to the rule.** The first live
> run of `pnpm test:engine-e2e` sourced the PRIMARY worktree's project `.env` for the bearer
> credential, on the human operator's explicit instruction, and supplied the switch separately by
> exporting `LLMWIKI_CONTRADICTION_ENGINE=1` in the same subshell — because `.env` does not carry
> that switch, and the preflight refused with exit `2` naming exactly that variable on the attempt
> that lacked it. The file was only ever SOURCED, and the subshell contained the exports so the next
> command inherited none. That sourcing was performed by an automated coding agent — a Pi worker
> process — acting on the human operator's explicit instruction, inside a contained subshell,
> without ever opening, reading, echoing or reporting its contents or any value from it. That is a
> deviation made ONCE, under instruction, by the run that produced the observations in *Status*
> below. **The rule above is unchanged and remains the guidance for everyone else**: the project
> `.env` is not the mechanism for this suite, and the out-of-repository export file is. Whether that
> rule should now change is the human's decision, and this note exists so the contradiction is
> visible and attributed rather than silently resolved.

The exact path is the operator's choice, and this document deliberately records none: no concrete
path, file name or directory for that file appears here, and none must ever be added — the
placeholder above is the whole of it. What matters is that the file lives OUTSIDE the repository.

Each line carries weight, and the reason for it is worth more than the snippet itself:

- **`( … )`** opens a subshell, so the exports end with the command instead of surviving in the
  interactive shell. The next thing run in that terminal inherits no credential.
- **`set -a`** marks assignments for export. WITHOUT it, sourcing defines plain shell variables
  that `pnpm` does not inherit, so the preflight reports both variables missing even though the
  file was read correctly — a debugging dead end that costs an hour, because the symptom is
  indistinguishable from a wrong path or a misspelled file name.
- **`|| exit 1`** stops before the suite runs when the file is absent or unreadable, instead of
  reaching the preflight and paying for its advice about variables.
- **`set +a`** stops auto-exporting for anything else inside the subshell.

**The two rules this runbook protects.** First, the credential file lives OUTSIDE the repository:
it cannot be committed, CI cannot see it, and no `.env` loader touches it. The project's `.env` is
NEVER the mechanism for this suite, and must not become one — adding a loader so the preflight will
pass is precisely the change this rule forbids. Second, who may read that file: its owner, in their
own shell, as the runbook shows. **NO agent may read, cat, grep, source, stat or otherwise open
it, nor the project `.env`.** A credential file exists to be sourced by the human who owns it, and
an agent doing it is not the same act: the human is spending their own money against their own
vendor account, while the agent is opening material it was never handed and does not need.

**What a run costs.** There has been one authorized live run, and only one: 2026-11-26, model
`jev-1.14.0`, exactly 1 billed call, no retries. An operator running this pays the vendor per run,
which is why the suite stays opt-in and must never be wired into CI.

Typing `export TYPESAFE_API_KEY=… LLMWIKI_CONTRADICTION_ENGINE=1` directly in the shell also works,
but leaves the variables in that shell until it closes, which is why the subshell form above is
preferred.

## Optional environment, by name

Each of these has a default in code, in `parseJevConfig`
(`packages/llmwiki-kg/ts/src/core/jev/config.ts:240-245`), whose default constants are
`DEFAULT_JEV_BASE_URL`, `DEFAULT_JEV_MODEL` and `DEFAULT_JEV_TIMEOUT_MS` (`:40`, `:62`, `:65`).
This file does not restate their literals: the constant is the single home for each, and a
copied default rots silently. The preflight reports each one as `using default` or
`configured (value not printed)`.

| Variable | What it overrides |
| --- | --- |
| `LLMWIKI_JEV_BASE_URL` | The vendor base URL the client appends `JEV_SYSTEM_ONE_PATH` to. |
| `LLMWIKI_JEV_MODEL` | The model id every request carries. |
| `LLMWIKI_JEV_TIMEOUT_MS` | The per-REQUEST socket timeout, not the per-test timeout. |

## What the run covers

1. **The engine's own request path.** The suite does not build a probe payload. It calls
   `assessSemanticConflict` (`packages/llmwiki-kg/ts/src/core/semantic/assess.ts`), the entry
   point of the semantic contradiction engine, with a synthetic claim pair, and the request that
   goes out is the one `buildSemanticConflictRequest` builds for it
   (`src/core/semantic/questions.ts`). The suite asserts the recorded request carries the three
   questions the engine asks and a non-empty state — the observable difference between this
   suite and a hand-built probe.
2. **The returned assessment parses, and every consumer-read field is present.** The vendor
   answers are read exactly as the consumer reads them (`assess.ts:351-356`): a `choice` answer
   under the classification question, a `choice` under the severity question, a `noul` under the
   sufficiency question. The assessment is then asserted for `claimAId`, `claimBId`, a non-empty
   `classification`, a finite `confidence` in `[0, 1]`, an `evidenceIds` array, a `recommendation`
   inside the declared vocabulary, and a `sufficiency` and `severityBand` in range.
3. **The four failure classes.** A failed call is rethrown through `classifyVendorFailure`
   (`src/core/jev/classify-vendor-failure.ts`), so the runner reports
   `TypeSafe System One (JEV) call failed: class=auth|quota|network|malformed|other` — naming the
   integration and the class, with the credential scrubbed by the repository's own redactor
   (`src/core/jev/redact.ts`). The mapping is read off the adapter's own error kinds and statuses,
   not invented: `401`/`403` → `auth`, `429` → `quota`, no status → `network`, an off-schema
   `2xx` body → `malformed`, anything else → `other`.
4. **The classifier itself, offline.** `src/core/jev/vendor-failure-classification.test.ts` runs
   in the default tier with no network and no `process.env` read, because the keyed file would
   otherwise be its only guard — and an unrun guard is not a guard.

## What the run deliberately does not cover

- **The KG LLM extraction, chat and embedding clients are NOT exercised, and adding them would
  test a route this engine never takes.** The import trace is the argument:
  `grep -rn "core/llm\|llm_clients" packages/llmwiki-kg/ts/src/core/contradiction/
  packages/llmwiki-kg/ts/src/core/semantic/` returns nothing. The engine reaches a vendor through
  exactly one seam — `deps.client.decide(request)` (`assess.ts:351`) — and that client is the JEV
  HTTP adapter. JEV does not call KG's LLM client; it is its own HTTP client. So the LLM clients
  in `src/core/llm/{complete,embeddings,tool-call}.ts` are outside this contract, and a failure
  in them cannot be observed here.
- **The engine's business rules, thresholds and data.** Guards, reconciliation, policy arms and
  severity bands are the engine's own logic and are covered offline. The live run asserts that the
  engine returned a consumable assessment, never that it returned a particular judgement.
- **Exact generated text, scores or token counts.** Nothing here pins a label, a probability, a
  token count or a model version. The model is not deterministic, so every assertion is a property
  every correct response must have. The concrete model id and the `usage` envelope are LOGGED per
  run and asserted nowhere, because `jev-latest` is an alias that moves and the code persists
  whatever id the response echoes. That is also the honest limit of a property check: only a
  recorded id, compared across runs, can detect the alias moving.

## The call budget

**One logical JEV request per run, at most 3 billed HTTP requests, 120 s per test.**

- The suite makes one `decide` call, and it is the engine's, not the test's. A recording wrapper
  memoizes the one response; the test that proves the budget re-calls it and asserts the counter
  is still 1, so a second logical call cannot spend a second request.
- The adapter's retry policy is the only retry: `TRANSIENT_ATTEMPTS` is `3`
  (`src/core/llm/retry.ts:45`) with a backoff base of 200 ms (`:48`), and it retries only `429`,
  `5xx` and a missing status. A refused credential or an off-schema body costs exactly one attempt.
- The per-test timeout is `VENDOR_TEST_TIMEOUT_MS = 120_000`, passed explicitly to the `beforeAll`
  and to every live `it()` — never inherited from a global default. The arithmetic: 3 attempts x
  the client's own per-request timeout plus two short backoff waits is ~91 s, so 120 s leaves room
  without letting a stuck socket outlive the run.

`maxWorkers: 1` and `fileParallelism: false` are part of the budget, not a performance preference:
concurrent files would multiply in-flight requests nobody counted.

## CI must never hold these credentials

The standing rule, and its reasoning, are `AGENTS.md`'s, quoted: **"CI must never be given that
key."** A CI run holding a real credential would pay the vendor on every push and make the suite
non-deterministic — *"an assertion whose result depends on a remote model's answer today cannot be
a gate"* — which is exactly what the "Tests must not depend on timing or external services" rule
protects. The default run therefore stays completely unaffected: no CI job, no turbo task and no
tier of the suite invokes this command, and no workflow needs a secret for it. A run without the
key is reported as UNVERIFIED, and that unverified state is *"the correct and cheapest outcome,
not a gap to close by exporting the credential."*

Consequence for an operator: putting the credential in a shell is a local, per-invocation
decision. Nothing in this repository exports it, defaults it, or reads it from a file — there is no
`.env` loading anywhere on this path, and if the value lives in a `.env` your shell does not export,
the preflight will refuse and name the variable. Do not add a loader to make it pass.

## How the run stays outside every default selector

Structurally, not by a configuration promise:

- **vitest's default `include`** is the `*.{test,spec}` file-name patterns, and
  `vitest.config.ts` overrides only `exclude` (`vitest.config.ts:78-83`). A `*.vendor.ts` name
  matches neither pattern and is not collected, wherever it lives.
- **`scripts/test-partition.ts`** enumerates `*.test.ts` (`:43` `const TEST_SUFFIX = ".test.ts"`,
  matched in its walk at `:130`), so neither `test:unit` nor `test:integration` can name the file
  and the turbo `//#test` task sees the same population.
- **No `exclude` entry was added anywhere.** A name no selector matches is a property of the file;
  an `exclude` line is something a refactor deletes without noticing.

A caveat for anyone reading a file listing: `grep -i vendor` on the default collection is NOT
empty. `test/vendor-fonts-target.test.ts` is a pre-existing font-vendoring suite that matches the
word. The precise greps are `grep -c '\.vendor\.ts'` and the directory path.

## The `extraction-provider-env.ts` hazard

`packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts` is a side-effect module: it assigns
seven provider values and then DELETES `TYPESAFE_API_KEY` (`:54`) and
`LLMWIKI_CONTRADICTION_ENGINE` (`:55`) as `delete process.env[...]` statements. That is correct for
the forty-five suites that import it for its `??=` defaults, and fatal here — the deletion happens
inside the worker before this suite's module body reads either variable, so the real call would go
out with no credential and fail with an auth error that looks like a bad key.

Two mechanisms keep it out: the vendor suite runs in its OWN process (`vitest.vendor.config.ts`,
which imports nothing from the workspace and repeats neither of the default config's setup hooks),
and `scripts/vendor-preflight.ts` scans every collectable `*.vendor.ts` for an import of that module
and refuses to start if one appears — plus a runtime tripwire that re-reads the key after its own
report.

## Where the client comes from, and why it is not rebuilt here

The suite obtains its client and model from `contradictionRuntime`
(`src/core/lint/contradiction-runtime.ts:57`), the module the contradiction lint rule uses. The
alternative — calling `createJevHttpClientFromEnv` and `parseJevConfig(env).model` directly, as the
suite did in an earlier revision — duplicates the two lines inside that function (`:67`, `:68`), and
a change to how production wires the client or the model would then never reach this suite.

The runtime is safe for this use: it parses configuration and assembles a transport, opens no
socket (the single outbound `transport.fetchImpl(` call site is
`packages/llmwiki-kg/ts/src/core/jev/client.ts:179`, inside `decide`), and touches no database. Its
one cost is the extra required variable described above, since it answers `undefined` unless the
engine switch is on (`:65`).

## No container, no local service

The JEV adapter and the KG LLM adapters are pure HTTP clients, so a Testcontainers fixture would
add a dependency and prove nothing:

- **JEV:** the only outbound call is `transport.fetchImpl(` at
  `packages/llmwiki-kg/ts/src/core/jev/client.ts:179`, defaulting to a bare `fetch` (`:216`). No
  socket is opened until `decide` runs.
- **KG LLM text completion and embeddings:** both route through `postJson`
  (`packages/llmwiki-kg/ts/src/core/llm/complete.ts` and `:110` of
  `packages/llmwiki-kg/ts/src/core/llm/embeddings.ts`), whose single outbound `fetch(` call site is
  `packages/llmwiki-kg/ts/src/core/llm/json.ts:80`. No pool, no DSN, no daemon.

Neither adapter imports a database module, and the vendor run's own configuration deliberately
carries no `setupFiles` and no `globalSetup`, so nothing publishes or resolves a database URL for
it. A container here would be a local dependency invented for a suite that has none.

## The opt-in engine e2e run

`pnpm test:engine-e2e` is the second command in this repository that spends money at a real vendor
endpoint. `pnpm test:vendor` above proves the vendor HTTP contract and the single-pair consumer over
claim literals the test itself authored; this run proves that the same vendor answer survives the
path production actually takes — rows stored in a database, the change set the compile projects
from them, the committed assessment seam — which no offline suite can prove and no hand-authored
pair can either. Both are opt-in, both are gated by the same preflight, and CI runs neither.

### The command

```bash
pnpm test:engine-e2e
```

It has the same two-step shape as `test:vendor`. Quoted verbatim from the root `package.json`
(`test:engine-e2e`):

```text
node scripts/vendor-preflight.ts && vitest run --config vitest.engine-e2e.config.ts
```

The `&&` is the contract, not decoration: a refusal exits `2` before vitest is ever started, so an
unmet credential cannot become a run that collected nothing and reported a green exit.

The config collects exactly one glob, `packages/llmwiki-kg/ts/src/**/*.e2e.ts`
(`vitest.engine-e2e.config.ts:56`), which today resolves to a single file,
`packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts`. The `*.e2e.ts` suffix is also what
keeps the suite out of every default selector: `vitest.config.ts` declares no `include` at all, so
vitest's default `*.{test,spec}` patterns still apply and match nothing here, and
`scripts/test-partition.ts` enumerates `*.test.ts` (`:43`), so no tier list names it either.

### Required environment, by name

The same two variables `test:vendor` requires, with the same meanings and the same requirement for
the switch: `TYPESAFE_API_KEY`, and `LLMWIKI_CONTRADICTION_ENGINE` holding the trimmed value `1`, so
surrounding whitespace does not prevent enabling it. Nothing this run needs is new, and nothing it
needs is optional.

**The preflight is REUSED, not duplicated.** The engine e2e script runs
`node scripts/vendor-preflight.ts` (root `package.json`, `test:engine-e2e`), the same file, the same
`REQUIRED_VARS` list (`scripts/vendor-preflight.ts:80-89`) and the same exit `2` (`:101`) that gate
`test:vendor`. There is no second validator to keep in sync and no second definition of "which
variables are required".

Two consequences of sharing it are worth knowing before you read the output:

- **Its messages still name the vendor suite.** The success line is built at `:386-387` and renders
  `vendor-preflight: OK — TYPESAFE_API_KEY, LLMWIKI_CONTRADICTION_ENGINE present and usable (no value
  printed)`; the closing line is verbatim `vendor-preflight: starting the vendor suite (real calls
  are billed; maxWorkers 1, fileParallelism off).` (`:389`); and the refusal's advice line is verbatim
  ``set the variable(s) named above in this shell and re-run `pnpm test:vendor`.`` (`:260`, with two
  further lines after it at `:261-262`). None of that is a different run: it is one script serving
  two entry points, and its advice to re-run
  `test:vendor` is the one line you must read past when you asked for this suite.
- **Its import guard does not cover this suite.** The scan that refuses a file importing
  `extraction-provider-env` walks `packages/llmwiki-kg/ts/vendor` only (`VENDOR_SUITE_DIR`, `:104`),
  so no preflight check clears the e2e file's imports. The file's own header says exactly that, and
  asks that it stay true (`engine-graph-live.e2e.ts:84-86`).

### What it covers

- **It starts at the production seam with a `GraphChange` production built.** The change set comes
  from `graphChangeFromCompile` (`engine-graph-live.e2e.ts:341-344`) over the ids the fixture minted
  and the number of relationship rows it wrote — the last production step before the seam under
  test. The test authors DATA only: three entity rows (`:143`) and two relationship rows over one
  predicate (`:146-149`, `:117`).
- **It drives `assessCommittedContradictions`.** The committed ingest-path entry point is called
  with `createTransactionRunner(stack.db)`, the recording runtime and the Stack's own resolved
  catalog (`:409-413`). This is the seam the ingest route calls, not a re-composition of it.
- **It wraps the REAL client and forwards to it.** `contradictionRuntime()` — production's factory —
  builds the runtime (`:266-267`) and ONLY its `client` is replaced (`:276`) by
  `recordingDecisionClient` (`:234-254`), which is built at `:275`, increments a counter (`:242`),
  calls `inner.decide(request)` (`:244`) and classifies a thrown failure before rethrowing (`:246-250`).
  The wrapper answers nothing, so a pass is a statement about the vendor rather than about a double.
- **It asserts only STRUCTURAL properties.** No model id, classification label, severity band,
  sufficiency, confidence or token count ever becomes an expectation (`:28-31`); what is pinned is
  `kind` discriminants, counts and the relations between counts (`:32-33`).
- **It needs a DATABASE, and therefore a container.** The corpus is seeded through the fixture
  (`stack.namedEntities(LIVE_ROWS)` `:338`, `stack.relationships(...)` `:340`) and read back through
  `relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change)` (`:441`), which takes a
  `Database`. So this config keeps both default hooks (`vitest.engine-e2e.config.ts:79-80`) and the
  container is resolved by `globalSetup` before collection, never inside a test (`:26-33`). That is
  the structural difference from `test:vendor`, whose config carries neither hook precisely because
  it has no database to reach (see *No container, no local service* above).
- **Two cases, one of which bills.** The first seeds, assesses and spends the decision (`:525-527`);
  the second seeds the same corpus and selects node candidates with no client at all (`:535-546`),
  which is what makes its zero assertable beside a non-zero.

### The call budget

**The ceiling in play is not set by this command.** Neither the `package.json` script nor
`vitest.engine-e2e.config.ts` carries a pair ceiling. The engine resolves it at run time:
`maxPairs: readPositiveInt(env)` (`packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:185`)
reads `LLMWIKI_CONTRADICTION_MAX_PAIRS` (`:151`) and falls back to `DEFAULT_MAX_CANDIDATE_PAIRS`
(`:88`), whose single home is `200`
(`packages/llmwiki-kg/ts/src/core/contradiction/candidates.ts:93`). So it is a runtime option read
from the environment: `200` when the variable is unset, and whatever your shell says otherwise. One
ceiling bounds all THREE pair sources (`engine-config.ts:31-39`): the edge pass at
`evaluate.ts:595-603`, the node pass at `:702-706`, and the prose pass, whose one judgement call per
unique claim-paragraph × cited-span pair lives in `core/semantic/prose-assess.ts` and is fed by the
compile-time trigger and the explicit backfill audit.

The same runtime reads two cardinality declarations from the environment
(`engine-config.ts:186-187`): `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` and
`LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES`, both empty when unset. The seeded e2e corpus
declares neither, so its pair stays at UNKNOWN cardinality and is still assessed; a shell that
exports a multi-valued declaration naming that pair would suppress it before any request when the
pair's two objects differ (a same-object opposition is never skipped) and the call budget below
would over-state the bill. The operator reference is
`docs/configuration/environment-variables.mdx` (section "Semantic contradiction engine (JEV)").

**Billed calls at that ceiling.** One `decide()` per admitted pair: `assessSemanticConflict` makes
exactly one call (`packages/llmwiki-kg/ts/src/core/semantic/assess.ts:351`), and each pass awaits one
per admitted candidate in sequence (`evaluate.ts:551-552` for the edge pass, `:645-649` for the node
pass). There are three pair sources — the edge pass, the node pass and the prose pass — so at the
ceiling:

```text
200 edge pairs + 200 node pairs + 200 prose pairs = 600 admitted pairs
600 admitted pairs x 1 decide()                   = 600 billed decide() calls
```

A configured `LLMWIKI_CONTRADICTION_MAX_PAIRS=1` therefore costs up to three billed `decide()`
calls: one edge pair plus one node pair plus one prose pair. A prose pair whose derived finding id
is already stored is skipped before any call, so a re-audit of an unchanged corpus bills nothing.

**What one `decide()` can spend in request time.** The adapter's retry policy is the only retry:
`TRANSIENT_ATTEMPTS` is `3` (`packages/llmwiki-kg/ts/src/core/llm/retry.ts:45`) and
`DEFAULT_JEV_TIMEOUT_MS` is `30_000` (`packages/llmwiki-kg/ts/src/core/jev/config.ts:65`, read at
`:244`), so:

```text
3 attempts x 30 s              = 90 s per decide()
600 decide() x 90 s            = 54 000 s per run at the ceiling
```

That last number is the honest shape of the ceiling, and this run cannot meet it: `testTimeout` is
180 s. The ceiling bounds what the engine may ASK for; the timeout bounds what one case may TAKE.

**The number actually in play here is 1.** Three entity rows and two relationship rows over one
predicate produce one edge pair and no node pair (`engine-graph-live.e2e.ts:143`, `:146-149`,
`:152`), so:

```text
1 admitted pair x 1 decide() per pair = 1 billed decide() call
1 decide() x 3 attempts x 30 s        = 90 s worst case
```

This suite drives `assessCommittedContradictions`, whose passes are the edge and node passes; it
runs no prose pass (the prose pass needs a wiki claim corpus). Across all three pair sources a
configured ceiling of `1` still permits up to 3 billed `decide()` calls — one edge, one node and one
prose pair — and the default `200` per pass permits up to `600`.

The suite asserts that count rather than assuming it: `measured.decisions` is read from the
wrapper's own counter and compared to `EXPECTED_BILLED_PAIRS` (`:502`). Raising
`LLMWIKI_CONTRADICTION_MAX_PAIRS` does not change this number — the seeded neighbourhood holds one
pairable edge and zero node candidates, so the cap is not what the cost follows here; the corpus is.

**`testTimeout: 180_000`** (`vitest.engine-e2e.config.ts:67`, wired at `:85`) is one `decide()`
plus room for the database work:

```text
90 s (3 attempts x 30 s, one decide() and its retries) + 90 s (adoption, schema probe, seed) = 180 s
```

**`hookTimeout: 60_000`** (`:70`, `:86`) is the smaller of the two because no hook here starts
anything: the container is resolved by `globalSetup` before collection (`:26-33`) and the file
declares no `beforeAll`/`beforeEach` at all, so the hook ceiling bounds fixture bookkeeping only. It
is a third of the test ceiling, not a smaller copy of it.

**`maxWorkers: 1`** (`:64`, `:81`) and **`fileParallelism: false`** (`:82`) are COST constraints,
not performance preferences: every `decide()` this run makes is billed, so two files in flight would
multiply requests nobody counted and the per-run number above would stop being an upper bound. The
vendor config pins the same two values for the same reason.

### Success criteria

**A genuine pass is both cases green, and every assertion carrying it is structural.**

1. **The assessed case.** `assessment.kind === "assessed"` (`engine-graph-live.e2e.ts:495`) is
   asserted first, and `refusedAssessment` (`:457-468`) names both the integration and the classified
   failure class when it is not, so a broken vendor answer can never read as a clean pass.
   `truncated === 0` and `suppressed === 0` (`:499-500`) say nothing was dropped by the ceiling and
   nothing was settled without a request. `verdicts.length === 1` and `decisions === 1` (`:501-502`)
   say exactly one pair was admitted AND exactly one request reached the vendor.
   `findings.length === keptVerdicts(assessment)` (`:504`) is a relation between two counts, never a
   value. Then the single verdict's `kind === "edge-pair"` (`:519`), its `candidateKey` equal to the
   key the test derives from the minted ids and the Stack (`:520`), and
   `becameFinding === (findingId !== null)` (`:521`).
2. **The node case.** `touched === 3`, `nodes.totalCandidates === 0`, `nodes.candidates` empty,
   `nodes.maxPairs === 200`, `edges.totalCandidates === 1` (`:538-545`) — the zero and the non-zero
   asserted beside each other, over the same corpus.

**There is no SKIP in this suite, and that is deliberate.** The sibling vendor suite gates itself
with `describe.skipIf(MISSING_VARS.length > 0)(SUITE_TITLE, registerLiveResponseSuite)`
(`packages/llmwiki-kg/ts/vendor/jev-engine-contract.vendor.ts:673`), so a run without credentials
reports SKIPPED and exits `0` having verified nothing. This file imports `{ describe, expect, it }`
and nothing else (`engine-graph-live.e2e.ts:89`); the string "skip" appears in it exactly once, in
prose (`:261`), and that prose says why: after the preflight has passed, an `undefined` runtime
is "a REAL failure to report rather than a reason to skip". Missing credentials therefore make
`recordingRuntime()` throw before the seam is ever called: it is invoked at `:403`, its
`real === undefined` branch throws at `:268-272`, and `assessCommittedContradictions` does not run
until `:409` — so this case produces no `not-assessed`, and `refusedAssessment` (`:457-468`), thrown
only when the seam answers `not-assessed` (`:494`), never sees it. The text it throws is built from
`INTEGRATION` (`:114`) and reads verbatim `the contradiction runtime is unconfigured: TypeSafe
System One (JEV) decision calls need TYPESAFE_API_KEY and LLMWIKI_CONTRADICTION_ENGINE=1 in this
shell` (`:269-272`) — it names both variables, so a bypassed run tells the operator exactly which
gate it skipped. **A run that bypassed the preflight FAILS; it does not exit `0`.** Read that
together with the second case: it needs no credential and passes without one, so a bypassed run
reports one failure and one pass.

**Run both opt-in suites through their pnpm script, never through `vitest run --config <file>`
directly.** The preflight lives in the script (`package.json`, `test:vendor` and `test:engine-e2e`),
so invoking the config directly is the only way to reach the suite with nothing having checked the
environment first.

### Status

**This suite has been executed against the live vendor exactly once, on 2026-11-27, and it passed.**
It ran through `pnpm test:engine-e2e`, so the preflight gated it, under Node `v24.21.0`. It collected
one file and both cases and reported `Test Files 1 passed (1)`, `Tests 2 passed (2)`, exit `0`, with
`25.32 s` of wall time for the run and `607 ms` for the file. Every figure below is what ONE billed
call did on ONE day; none of it is a target.

What the run OBSERVED — observations, never assertions, and nothing here may become an expectation,
a range or a timeout:

- **Assessment:** `assessed`. That is what the assessed case passing means; the suite asserts the
  discriminant and never a classification label, severity, sufficiency, confidence or token count.
- **Verdict count:** `1` — `verdicts.length`, which the case asserts equals the expected pair count.
- **Billed decisions:** `1` — the wrapper's own counter, asserted to equal `EXPECTED_BILLED_PAIRS`,
  so exactly one request reached the vendor and no second one was made.
- **Phase timings, printed by the suite on one line:** adoption `15.8 ms`, schema `3.8 ms`, seed
  `12.9 ms`, billed `503.4 ms`, total `536.0 ms`.
- **Run wall time:** `25.32 s` end to end (transform `773 ms`, setup `26 ms`, collect `2.21 s`,
  tests `607 ms`, prepare `117 ms`). Most of that is the pgvector container and its schema replay,
  not the call.
- **Model id:** NOT recorded, deliberately. Neither the suite nor the engine prints it and this file
  reads no vendor value, so a real call left no value to report.

What this run does NOT prove: that the vendor's answers are STABLE — one call is one sample, and two
earlier live runs of the sibling suite differed on `sufficiency` (0.5 versus 0.52) with everything
else identical — and it exercises NO node candidate, so a graph with node candidates stays
unverified end to end. The second case asserts that zero; it does not spend against it.

Both files carry the same correction in their own headers:

- `vitest.engine-e2e.config.ts:44-45`: "THE BUDGET BELOW WAS MET ONCE, on 2026-11-27 (both cases
  green, `decisions` 1, billed 503.4 ms): an OBSERVATION of one call, not a measurement — no constant
  below was tightened, and none may be."
- `packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts:7-13`: "## STATUS: EXECUTED ONCE,
  GREEN — 2026-11-27", then "OBSERVATIONS of one call, never expectations: not even the model id is
  read or pinned here".

Every figure in *The call budget* above remains DERIVED from the configuration, the corpus and the
code that spends the requests. The single run above is one observation of that arithmetic, not a
replacement for it: no timeout, ceiling or assertion was changed on the strength of one green day.
