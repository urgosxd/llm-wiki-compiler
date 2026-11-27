# The opt-in vendor run

`pnpm test:vendor` is the one command in this repository that spends money at a real vendor
endpoint. It exists because every other JEV suite runs on the scripted double in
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
reads presence (and, for the switch, its documented literal) and prints no value.

| Variable | What it enables | Without it |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | The JEV bearer credential. It is the only thing that authorises the decision call. | The preflight refuses with exit `2`, naming this variable; vitest never starts. Without the preflight (`vitest --config vitest.vendor.config.ts` directly) the suite SKIPs loudly and reports UNVERIFIED. |
| `LLMWIKI_CONTRADICTION_ENGINE` | The contradiction engine's runtime. The suite consumes `contradictionRuntime`, which answers `undefined` for every value except its enabling literal `1`. | The preflight refuses with exit `2`, naming this variable and the literal it needs. |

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

The section above names the variables and the literal one of them needs. It does not say how they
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
