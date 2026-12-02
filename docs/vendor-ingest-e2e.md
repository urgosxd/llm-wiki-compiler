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

Two steps joined with `&&`, quoted from the root `package.json`:

```text
node scripts/vendor-e2e-preflight.ts && vitest run --config vitest.vendor-e2e.config.ts
```

The `&&` is the contract: a refusal exits `2` before vitest starts, so unmet environment cannot
become a run that collected nothing and reported a green exit. The config collects exactly one glob,
`test/vendor/**/*.vendor-e2e.ts`, with `maxWorkers: 1` and `fileParallelism: false`.

## The environment: one dedicated file, never the project `.env`

**This lane does not read `./.env`.** It reads `./.env.vendor-e2e`, by explicit path, from the vitest
config *and* from the preflight — the project `.env` is not named anywhere on this path, so the rule
`docs/vendor-integration-tests.md` states is intact for this lane rather than overridden.

Create the file by copying the committed template — which lives beside the lane, not under `.env*`,
because that is the namespace the tooling protects:

```bash
cp test/vendor/vendor-e2e.env.example .env.vendor-e2e
```

The filled copy is the OPERATOR's file: nothing in this harness writes a `.env*` path, creates one,
copies one or commits one, and that is correct rather than unfinished — a path the tooling protects
is a path the human owns.

`.gitignore` excludes `.env.*`, so the filled copy cannot be committed, while the template is tracked
because its name does not start with `.env`:

```text
$ git check-ignore .env.vendor-e2e            # prints the path: it IS ignored
.env.vendor-e2e
$ git check-ignore test/vendor/vendor-e2e.env.example   # prints nothing, exit 1: it is TRACKED
exit=1
```

The `-v` form is the one to avoid for this question: on an allowlisted path it prints the `!` line and
exits `0`, which reads like a match to anyone who does not know that a negation is a match whose
meaning is the opposite. The template needs no allowlist entry, because no pattern matches it.

### The file MAY NOT name a database, and the preflight refuses it if it does

The lane's database is the **ephemeral pgvector container** the test run provisions for itself. A
pinned database is refused, by name, with exit `2`:

```text
vendor-e2e-preflight: REFUSING to start — this run would carry a pinned database.
  pinned: DATABASE_URL (from ./.env.vendor-e2e)

the lane's database is the ephemeral pgvector testcontainer the run provisions for itself;
a pinned database makes this BILLED run write somewhere it does not own, and DATABASE_URL
outranks the per-run connection string the test chain publishes
(packages/llmwiki-kg/ts/src/database-url.ts).
remove the name(s) above from ./.env.vendor-e2e and from this shell, then re-run.
```

The refused names are `DATABASE_URL`, `AKS_DATABASE_URL`, `AKS_TEST_DATABASE_URL`,
`LLMWIKI_TEST_DATABASE_URL`, `POSTGRES_URL`, `POSTGRES_HOST`, `PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, `PGPASSWORD`. The check covers the file **and** the shell this command was started from: a
shell export pins a server exactly as well as a file does, and a guarantee that covers one channel
covers neither. The offending NAME is printed; a value never is.

**Why the precedence matters.** `packages/llmwiki-kg/ts/src/database-url.ts` resolves the graph's
connection string as `DATABASE_URL` first and `AKS_DATABASE_URL` second. A run carrying
`DATABASE_URL` would therefore send the graph write, the wiki dimension's writes and the vendored
pool to that server instead of the container.

**Why a refusal is not the only guard.** A name list is a list: a variable it does not know, or a
fallback pointing somewhere unexpected, would still get through. So the lane also asks the SERVER
what it is connected to, before it ingests anything, and fails unless the answer is the per-run
container it was handed:

```sql
select current_database() as db_name, inet_server_port() as port
```

The observed database name and port are compared with the harness URL's own, and the name must be a
per-run database name. **A billed run that writes to the operator's database is not a test, it is an
incident**, which is why the refusal (structural) and the assertion (behavioural) both exist even
though either alone would catch the ordinary mistake.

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

Both bodies also cite `[[no-such-page]]`, a page nothing creates, so the wiki compile has one
`broken-wikilink` finding to report over the page it just wrote. Both halves of the corpus therefore
ride ONE document: the wiki dimension's finding and the engine's candidate pair.

**`C = 2` chunks per document, measured rather than estimated.** The chunker's unit is 1024 tokens
with 200 of overlap (`packages/llmwiki-kg/ts/src/core/chunking.ts:22-24`), and the count was taken by
running that chunker over the fixture body in a throwaway script outside the worktree:

```bash
node --experimental-strip-types /tmp/chunk-probe.mjs
# contradictorio chars: 7357 chunks: 2 sizes: 4926,3322
# compatible     chars: 7408 chunks: 2 sizes: 4965,3340
```

The probe imported `packages/llmwiki-kg/ts/dist/core/chunking.js` and called `splitText(body)`, which
is the identical call `chunkAndEmbed` makes (`core/embedding.ts:43`, defaults unchanged), so the
chunker's number IS the real path's number. There is no second figure to report: the embedder's
tokenizer sizes the vectors, it does not move a boundary.

## The call budget

Two arms × `ATTEMPTS = 3` attempts × one document of `C = 2` chunks, with `P = 1` candidate pair per
attempt (two objects in distinct classes, so the node pass adds none):

| Surface | Per attempt | Per run (`N = 3`) | Arithmetic |
| --- | --- | --- | --- |
| chat completions | `2C = 4` | `2N·C = 12` | one extraction call and one page-generation call per chunk |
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

`testTimeout` is 1 800 000 ms per arm: `3 attempts × (4 chat calls + 1 decide) × ~90 s` worst case is
1 350 s, plus the container's adoption, schema replay and compile walk. The ~90 s is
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
   `lint.steps.wiki.status === "complete"`, and its `broken-wikilink` finding on the page the compile
   wrote.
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
