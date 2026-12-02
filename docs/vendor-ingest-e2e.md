# The real-vendor ingest lane

`pnpm test:vendor-e2e` is the third command in this repository that spends money at a real vendor
endpoint; `docs/vendor-integration-tests.md` owns the first two. It exists because every other suite
on the ingest path replaces one half of the pipeline: `packages/api/src/host/
ingest-kg-compile-corpus.test.ts` drives the real coordinator with a hand-built `prepare` and a
scripted engine socket, and `ingest-compile-corpus.e2e.ts` asks the real vendor but starts from a
graph that was seeded rather than extracted. **No suite in this repository drives EXTRACTION or
EMBEDDINGS against a real endpoint**, so nothing notices the day the real model stops emitting the
entity a corpus expects. That gap is the whole of this lane's claim.

## The command

```bash
pnpm test:vendor-e2e
```

One shell wrapper, quoted from the root `package.json`:

```text
bash scripts/vendor-e2e-run.sh
```

The wrapper sources ONE file into a subshell, strips every database name from it, and only then runs
`node scripts/vendor-e2e-preflight.ts && vitest run --config vitest.vendor-e2e.config.ts`. The
`&&` is the contract: a refusal exits `2` before vitest starts, so unmet environment cannot become a
run that collected nothing and reported a green exit. The config collects exactly one glob,
`test/vendor/**/*.vendor-e2e.ts`, with `maxWorkers: 1` and `fileParallelism: false`.

## The environment: the documented subshell technique

This lane uses the technique `docs/vendor-integration-tests.md` documents under *How the variables
reach the process*, and nothing else. There is no lane-specific env file to create: the operator's
own file is sourced, inside a subshell, by `scripts/vendor-e2e-run.sh`:

```bash
( set -a; . "${VENDOR_E2E_ENV_FILE:-./.env}"; set +a
  unset DATABASE_URL AKS_DATABASE_URL AKS_TEST_DATABASE_URL LLMWIKI_TEST_DATABASE_URL \
        POSTGRES_URL POSTGRES_HOST PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
  node scripts/vendor-e2e-preflight.ts && exec node_modules/.bin/vitest run --config vitest.vendor-e2e.config.ts )
```

Each line carries weight, and the reasons are the documented ones:

- **`( … )`** ends the exports with the command. The next thing run in that terminal inherits nothing.
- **`set -a`** marks sourced assignments for export. WITHOUT it the names are plain shell variables,
  `node` inherits none of them, and the preflight reports every required name missing — a symptom
  indistinguishable from a wrong path or a misspelled file name.
- **`set +a`** stops auto-exporting for anything else inside the subshell.
- **`unset …`** is this lane's addition, and it is the point: sourcing brings the WHOLE file, and a
  normal `.env` almost certainly names `DATABASE_URL`, which outranks the per-run
  `AKS_DATABASE_URL` (`packages/llmwiki-kg/ts/src/database-url.ts`). The lane takes the credentials
  and drops the database, because a pinned database would make this BILLED run write where it does not
  own. The lane's database is always the ephemeral pgvector container.

`VENDOR_E2E_ENV_FILE` overrides which file is sourced — `./.env` is only the default:

```bash
VENDOR_E2E_ENV_FILE=/path/to/your/exports pnpm test:vendor-e2e
```

**Nothing in the wrapper echoes anything.** No `set -x`, no printing of a sourced value, at any step.
The vitest config itself loads no file at all: it inherits the environment the wrapper built, because
a config that loaded a different source would gate a different run than the one it starts.

### `test/vendor/vendor-e2e.env.example` is DOCUMENTATION, not input

The template beside the lane lists the NAMES this lane needs, with placeholder values, so an operator
can audit their own `.env` against it. **Nothing reads it** — not the wrapper, not the preflight, not
vitest — and nothing copies it anywhere. It is a checklist that lives where the lane lives.

`.gitignore` excludes `.env.*` and the project `.env`, while the template is tracked because its
name matches neither pattern:

```text
$ git check-ignore .env                # prints the path: it IS ignored
.env
$ git check-ignore test/vendor/vendor-e2e.env.example   # prints nothing, exit 1: it is TRACKED
exit=1
```

The `-v` form is the one to avoid for this question: on an allowlisted path it prints the `!` line and
exits `0`, which reads like a match to anyone who does not know that a negation is a match whose
meaning is the opposite. The template needs no allowlist entry, because no pattern matches it.

### A database name in the ENVIRONMENT is refused, by name

The wrapper strips the eleven names below before the preflight runs, so a refusal here means the name
arrived through a channel the wrapper does not cover — the caller's shell, a CI job, an outer wrapper.
It is refused with exit `2` rather than stripped again: silently repairing a caller's environment would
hide whoever set it, and the next run would inherit the same mistake.

```text
vendor-e2e-preflight: REFUSING to start — this run would carry a pinned database.
  pinned: DATABASE_URL

the lane's database is the ephemeral pgvector testcontainer the run provisions for itself;
a pinned database makes this BILLED run write somewhere it does not own, and DATABASE_URL
outranks the per-run connection string the test chain publishes
(packages/llmwiki-kg/ts/src/database-url.ts).
the wrapper (scripts/vendor-e2e-run.sh) strips these names from the file it sources, so this one
arrived through a channel it does not cover: unset it where the command is started and re-run.
```

The refused names are `DATABASE_URL`, `AKS_DATABASE_URL`, `AKS_TEST_DATABASE_URL`,
`LLMWIKI_TEST_DATABASE_URL`, `POSTGRES_URL`, `POSTGRES_HOST`, `PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, `PGPASSWORD`. The offending NAME is printed; a value never is.

## Required environment, by name

Never a value. The preflight reads presence, and compares a value only where the value is a
documented literal or a documented shape.

| Variable | What it enables | Without it |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | The engine's decision calls, which the ingest's post-commit assessment makes. | exit `2` |
| `LLMWIKI_CONTRADICTION_ENGINE` | The engine's runtime, which answers `undefined` for every value except the literal `1`. | exit `2`, naming the literal it needs |
| `LLMWIKI_PROVIDER` | The wiki dimension's chat and embedding provider resolution. | exit `2` |
| `LLMWIKI_DIMENSIONS` | Both dimensions. The preflight prints which names it enables and refuses unless `wiki` and `kg` are both there. | exit `2` |
| `EMBEDDING_DIM` | The embedding column this run writes. A plain positive integer, compared as a shape and never printed. | exit `2` |
| `LLMWIKI_EMBEDDING_MODEL` | The embedding model the wiki resolves and the graph bridges from. | exit `2` |
| one of `OPENAI_EMBEDDINGS_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | The chat/embedding credentials. Which one a run needs depends on `LLMWIKI_PROVIDER`, whose value the preflight never reads, so the group is satisfied by any member. | exit `2` |

Optional, each with a default in code, reported as `configured (value not printed)` or
`using default`: `LLMWIKI_MODEL`, `OPENAI_EMBEDDINGS_BASE_URL`, `OPENAI_BASE_URL`,
`LLMWIKI_JEV_BASE_URL`, `LLMWIKI_JEV_MODEL`, `LLMWIKI_CONTRADICTION_MAX_PAIRS`.

The preflight also scans every collectable lane file for an import of
`core/extraction-provider-env`, which DELETES `TYPESAFE_API_KEY` and `LLMWIKI_CONTRADICTION_ENGINE`
inside the worker, and refuses on any specifier it cannot read. See `docs/vendor-integration-tests.md`
*The `extraction-provider-env.ts` hazard*; the guard is the same shape, over `test/vendor` instead of
the KG vendor tree.

## The corpus, and the chunk count it MEASURED

`test/fixtures/vendor-ingest-corpus.ts` holds two arms built from one template, so the control
differs from the contradictory arm in its DATA and not in its path:

- **contradictory** — `servicio-pagos` requires `redis-obligatorio` and `redis-no-obligatorio`, an
  obligation and its own negation, asserted of one subject.
- **compatible** — `servicio-checkout` requires `cache-de-sesion` and `cache-de-carrito`, two caches a
  service can plainly require at once.

Both bodies also cite `[[no-such-page]]`. **That link does NOT reach the record as a `broken-wikilink`
finding** — a live run refuted that premise, see *what the wiki half proves, and what it does not*
below. The corpus rides one document so that one ingest exercises both dimensions: the graph's
candidate pair and the wiki's compile.

**`C = 1` chunk per document, measured rather than estimated, after the body was halved to four sections.** The chunker's unit is 1024 tokens
with 200 of overlap (`packages/llmwiki-kg/ts/src/core/chunking.ts:22-24`), and the count was taken by
running that chunker over the fixture body in a throwaway script outside the worktree:

```bash
node --experimental-strip-types /tmp/chunk-probe.mjs
# contradictorio chars: 3781 chunks: 1 sizes: 3780
# compatible     chars: 3808 chunks: 1 sizes: 3807
```

The probe imported `packages/llmwiki-kg/ts/dist/core/chunking.js` and called `splitText(body)`, which
is the identical call `chunkAndEmbed` makes (`core/embedding.ts:43`, defaults unchanged), so the
chunker's number IS the real path's number. There is no second figure to report: the embedder's
tokenizer sizes the vectors, it does not move a boundary.

## The call budget

Two arms × `ATTEMPTS = 3` attempts × one document of `C = 1` chunk, with `P = 1` candidate pair per
attempt (two objects in distinct classes, so the node pass adds none):

| Surface | Per attempt | Per run (`N = 3`) | Arithmetic |
| --- | --- | --- | --- |
| chat completions | `2C = 2` | `2N·C = 6` | one extraction call and one page-generation call per chunk |
| embeddings | `ceil(C/256)+1 = 2` | `2N·(ceil(C/256)+1) = 12` | the batch call plus the query embedding |
| engine decisions | `P = 1` | `2N·P = 6` | one `decide()` per admitted pair |

**Money.** This document does not invent a rate. The cost is those call counts times YOUR rates for
your provider and for the decision endpoint; the numbers above are the multipliers you apply them to.

**Hard bounds.** `maxWorkers: 1` and `fileParallelism: false` are part of the budget, not a
performance preference: parallel files would multiply in-flight requests nobody counted. The
per-attempt request counts are ASSERTED against the ceiling above — a run that makes more calls than
budgeted fails — and each attempt's observed counts are printed, never pinned:

```text
[vendor-e2e] contradictorio #1: chat 4/4, embeddings 2/2, decisions 1/1, latencies 812ms
```

`testTimeout` is 1 800 000 ms per arm: `3 attempts × (2 chat calls + 1 decide) × ~90 s` worst case is
810 s, plus the container's adoption, schema replay and compile walk. The ~90 s is
`TRANSIENT_ATTEMPTS = 3` (`core/llm/retry.ts:45`) against a 30 s request timeout
(`core/jev/config.ts:65`); the retry fires only on `429`, `5xx` and a missing status.

## The strict half, and the probed half

**Strict, both arms** — every assertion is structural, and none of them depends on what the model
said:

1. `ingest.status === "succeeded"`.
2. `compile.dimensions.kg.state.status === "succeeded"`, with `startedAt <= endedAt`.
3. The KG compile's stage sequence is exactly `extraction → ontology → classification`.
4. `lint.steps.kg.status === "complete"`, and the KG lint's `rulesRun` equals
   `kgDispatchedRuleEntries()` — derived from the detector list (`LINT_DETECTORS.length` in
   `core/lint/lint-stack.ts`), never a literal.
5. The WIKI dimension in the SAME record: `compile.dimensions.wiki.state.status === "succeeded"`,
   `lint.steps.wiki.status === "complete"`, and its own corpus run in the ledger — `scope: "corpus"`,
   `outcome: "completed"`, `rulesRun` equal to `DISPATCHED_RULE_ENTRY_COUNT`, the count its own
   registry derives. No rule ID is asserted; see the next section.
6. Every threat inside the closed union `{HIGH, MEDIUM, LOW}`.
7. The three reconciliation equalities: `Σ findingsByThreat + untieredCount === findingCount`;
   `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount`; and, per page,
   `findings.length + omittedCount === byDimension[d].findingCount`.

**Probed, printed and never pinned:** the per-attempt request counts and decision latencies; and the
judged tiers the record carries. The HIGH claim is a **FLOOR over three attempts** — "at least one of
three judges this pair grave" — and is never `expect(threat).toBe("HIGH")`.

**Anti-vacuity:** the engine was actually invoked (`decisions >= 1` on every attempt), and the
compatible control must produce no HIGH across its three attempts. The zero is earned by a real run,
never by absence.

**Not observable at this seam, and therefore not printed:** the engine's `band`, `confidence` and
`classification` per decision. The job record drops them on purpose (`jobs/types.ts`: "Dropped on
purpose: … confidence, classification, severityBand"), and this lane does not parse a vendor payload
to recover them. Latency IS measured, because the request counter sees each call.

## What the wiki half proves, and what it does not

The first live run of this lane (2026-12-02) asserted something that turned out to be false, and the
record of it matters more than the assertion did: the corpus body contains `[[no-such-page]]`, the
wiki's lint step reached `complete`, and the settled record carried **zero** `broken-wikilink`
findings.

The rule's real input explains it. `checkBrokenWikilinks`
(`packages/wiki/src/linter/rules.ts:84-118`) walks `root/concepts/*.md` (`rules-shared.ts:104-128`)
and scans the CONTENT of each compiled page with `WIKILINK_PATTERN`. That content is written by the
page-generation model, so whether a `[[…]]` survives the model's rewrite is the model's decision —
not a property of the ingest API, and not something this corpus can guarantee.

So the assertion was **deleted, not weakened**, and the wiki half now proves exactly this:

| Fact | How it is asserted |
| --- | --- |
| the wiki's compile ran and changed the corpus | `compile.dimensions.wiki.state.status === "succeeded"` |
| its own lint ran to the end | `lint.steps.wiki.status === "complete"` |
| that run is in the ledger, as the corpus scope | `lintRun.scope === "corpus"`, `lintRun.outcome === "completed"` |
| it dispatched what its registry derives | `lintRun.rulesRun === DISPATCHED_RULE_ENTRY_COUNT` (17 today, never a literal here) |
| its bucket exists and reconciles | `byDimension.wiki.findingCount` is a number; the page equality holds |

It does **not** prove that any particular wiki rule fires on this corpus. A rule that never fires on
this shape is a fact about the corpus and the model, and pretending otherwise would be a green light
over an assertion nobody can make true. The alternative considered was a second ingest that deletes or
renames a link target — rejected because it needs the FIRST page to carry a resolvable `[[target]]`,
which is the same model dependence paying twice.

## What a pass and a failure mean

- **Pass** — both arms green, three attempts each. Says the real extraction produced the entities the
  corpus names, the real embeddings wrote a chunk set, the graph compiled and linted, the real engine
  was asked about the pair, and the wiki dimension's own lint reported its broken wikilink — all in
  ONE settled record that reconciles with itself.
- **Failure, and what it is not** — a red run is a statement about ONE sample of a remote model on ONE
  day. It never says the product is wrong; it says this corpus, at this model version, did not
  produce what the contract needs (for instance, extraction dropped the negation pair, so the engine
  was never asked). Read the printed counts first: `decisions 0` is a corpus/retrieval fact, and
  `chat` above its ceiling is a pipeline fact.

A run that bypasses the preflight (invoking the config directly) still FAILS rather than skipping: no
credentials make the provider calls throw, and this lane has no `skipIf` anywhere.

## How the run stays outside every default selector

- The file name ends in `.vendor-e2e.ts`, which matches neither vitest's default `include`
  (`*.{test,spec}`) nor the glob the other two opt-in configs name.
- `scripts/test-partition.ts` enumerates `*.test.ts` only (`:43`), so neither `test:unit` nor
  `test:integration` can name it.
- No `exclude` entry was added anywhere: a suffix nothing matches is a property of the file, while an
  `exclude` line is a line a refactor deletes.

## Status

**NOT EXECUTED.** This lane was written and gated (`tsc`, `typecheck:kg`, `typecheck:tests`, `lint`,
`fallow`) but never run: it bills, and the operator runs it. Every figure above is derived from the
corpus, the chunker's constants and the retry policy — except `C = 2`, which is measured. When the
first live run happens, its observations belong in this section as observations, and no constant in
the lane may be tightened on the strength of one green day.
