# engine-graph-integration-test

Branch `feat/engine-graph-integration-test`. A bounded first slice: the empirical go/no-go probe only.
The end-to-end live test is OUT OF SCOPE on this branch.

## Specs

### S1 — Production code derives the candidate-pair SHAPE; the test authors DATA only

The test may author entity ROWS and relationship ROWS. It must never write a `SemanticClaim` literal and
never write an evidence id: either one lets the test author the shape it is supposed to be checking.

The shape must be produced by production code, in this order:
`relationshipEdgesOnTransaction(tx).edgesFor(change)` (factory `packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.ts:112`,
method `:114`) → `selectCandidatePairs` (`packages/llmwiki-kg/ts/src/core/contradiction/candidates.ts:265`)
→ `assessSemanticConflict` (`packages/llmwiki-kg/ts/src/core/semantic/assess.ts:340`) → the real client
over HTTP, `deps.client.decide(request)` (`assess.ts:351`).

`fixedEdgeSource` (`packages/llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.ts:228`)
must NOT appear anywhere in the new test. The reason is exact, not stylistic: its signature is
`fixedEdgeSource(rows: readonly RelationshipEdge[])` and its `edgesFor()` declares ZERO parameters
(`contradiction-test-fixtures.ts:234`), so the caller's `GraphChange` is silently dropped — it ignores
the `change` argument entirely, and that is precisely the projection defect this test exists to catch.

### S2 — Entry at the production seam, not at the engine directly

The `GraphChange` must come from `graphChangeFromCompile`
(`packages/llmwiki-kg/ts/src/core/contradiction/changeset.ts:98`), as built at
`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:405` and consumed by
`assessCommittedContradictions` at `compile-chunks.ts:406` (declared
`packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts:618`). Starting at
`runContradictionEngine` (`packages/llmwiki-kg/ts/src/core/contradiction/evaluate.ts:516`) would skip
the seam under test: the change set projection and the committed-assessment wiring are the subject.

Verified constraint, stated plainly as the honest boundary of S2 and not as a workaround:
`prepareIngest` is module-private at `compile-chunks.ts:802` (`async function prepareIngest(`, no
`export`), so a test CANNOT drive the full ingest path. The test must instead build the same
`CompileChangeInput` (`changeset.ts:68-71`: `entityIds: ReadonlyMap<string, string>` at `:69`,
`writtenRelationships: number` at `:70`) from rows IT seeded, and call `graphChangeFromCompile` itself.
That projection is the last production step before the seam, so the seam stays under test.

### S3 — Cost must be bounded AND asserted, not merely commented

`LLMWIKI_CONTRADICTION_MAX_PAIRS` is read at
`packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:107` and caps EDGES only:
`evaluate.ts:530` forwards it to `selectCandidatePairs`, which applies it at `candidates.ts:274`
against `DEFAULT_MAX_CANDIDATE_PAIRS = 200` (`candidates.ts:84`).

Node pairs are NOT covered by it. `runNodePass` (`evaluate.ts:624`) calls
`selectNodeCandidates(input.nodes ?? [], input.change, input.classVocabulary)` at
`evaluate.ts:629-633` with no options, so `DEFAULT_MAX_NODE_PAIRS = 200`
(`packages/llmwiki-kg/ts/src/core/contradiction/node-candidates.ts:75`, applied at `:368`) applies
regardless of the configured cap.

Consequence, as measured: one `decide()` call per admitted pair (`assess.ts:351`, looped per node
candidate at `evaluate.ts:580-586`, one engine run per change — single production call site
`semantic-contradiction.ts:454`). A cap of `1` therefore still permits **201** billed attempts
(1 edge pair + 200 node pairs), and the defaults permit **400** (200 + 200). The cap reads as `1`
while the bill is two orders of magnitude larger.

Therefore the end-to-end test must: use a change with NO nodes, assert that ZERO node pairs were
selected, and assert the real `decide()` call COUNT — never a comment, never a console print, never
a hope.

Implementation note (verified, decides nothing by itself): `runContradictionEngine` exposes the
per-pass counts separately (`nodeTruncation`, `evaluate.ts:550`; `truncationOf` at `evaluate.ts:701-711`),
while the committed seam reports only the SUM of both passes' dropped candidates
(`semantic-contradiction.ts:637-638`). The node-pair assertion therefore has to be pinned where the
count is observable, and the `decide()` call count is the assertion that holds at either entry.

### S4 — A SECOND opt-in config, never an extension of the existing one

The existing vendor suite is `pnpm test:vendor` = `node scripts/vendor-preflight.ts && vitest run --config vitest.vendor.config.ts`
(`package.json:49`) and it deliberately stays DB-free — "Nothing here may seed or resolve a database"
(`vitest.vendor.config.ts:29`), with both default setup hooks omitted on purpose (`:29-43`). A
container-equipped suite therefore cannot be an extension of it: it must be its own config file plus
its own file-name pattern, so that no default selector collects it. The precedent for how that is
achieved is the property of the FILE NAME rather than an `exclude` line (`vitest.vendor.config.ts:10-15`),
with the narrow glob spelled once (`vitest.vendor.config.ts:54`).

The new config must carry the same fail-fast refusal, naming the missing variable instead of skipping.
The precedent is `scripts/vendor-preflight.ts:80-90` (the required list: `TYPESAFE_API_KEY` at `:82`,
`LLMWIKI_CONTRADICTION_ENGINE` at `:86` via `:66`, whose only enabling value is the literal `1` at
`:69`/`:88`), `:101` (`EXIT_MISSING_CREDENTIAL = 2`), and `:241-242` (the two message shapes,
`  unusable: <NAME> (must be the literal 1)` and `  missing: <NAME>`).

Verified facts that bound this: CI must never hold `TYPESAFE_API_KEY` (AGENTS.md, vendor-suite
section), and no `.github/` workflow runs the vendor suite — `grep -rn "vendor\|TYPESAFE" .github/`
returns nothing across `ci.yml`, `publish.yml` and `typecheck-tests.yml`. Nothing new may be wired
into CI either.

### S5 — Why a container here, and only here

The container is justified solely because the production source under test genuinely takes a
`Database`: `relationshipEdgesOnTransaction(tx: Database)` at
`packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.ts:112`. The JEV adapter
needs none — `packages/llmwiki-kg/ts/src/core/jev/client.ts` contains no `Database` reference at all
(`grep -n Database` → zero matches), its factories are `client.ts:204`
(`createJevHttpClient`) and `client.ts:237` (`createJevHttpClientFromEnv`), and the production wiring
is `packages/llmwiki-kg/ts/src/core/lint/contradiction-runtime.ts:67`. So the container is a
consequence of the source under test, not of the engine.

## Findings (recorded, not fixed)

F1 — `detectSemanticContradictions`
(`packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts:496`) has ZERO production callers:
`grep -rn "detectSemanticContradictions"` across the repository returns the definition, one doc
comment at `:591`, and test files only. Production goes through `assessCommittedContradictions`
(`:618`). So "triggered by the linter" is true of the MODULE, not of the product wiring. Recorded
only; fixing it is out of scope on this branch and requires its own authorization.

F2 — The node-cap gap in S3 is a potential COST DEFECT in production, independent of this test.
Whether `LLMWIKI_CONTRADICTION_MAX_PAIRS` is meant to bound TOTAL spend is an open decision with the
human. Recorded only: do not guess, and do not change product code on this branch.

## Tasks

- T1 — create this feature document. Linked: S1-S5. Route: worker. Commit: (pending).
- T2 — the empirical go/no-go probe: seed entity and relationship rows against a throwaway
  Testcontainers Postgres, run `graphChangeFromCompile` → `edgesFor` → `selectCandidatePairs`, and
  assert whether the seeded rows yield at least one candidate pair after the `touchedEntityIds`
  filter. Answers ONE question with evidence. ZERO HTTP calls, ZERO `decide()` calls: it stops at the
  pair list. If the answer is NO, stop — the design must change. Linked: S1-S3. Route: worker. Commit: (pending).
- T3 — (not on this branch) the end-to-end live test through `assessCommittedContradictions` with the
  real JEV client, as its own opt-in config per S4/S5. OUT OF SCOPE on this branch. Linked: S1-S5.
  Route: worker. Commit: (not on this branch).
- Out of scope on this branch: writing the end-to-end live test, changing product code, adding node
  capping, touching the default vitest collection, modifying the existing vendor suite or its config,
  fixing F1, acting on F2.

## Log

L1 — RELAYED (via manager; not a verbatim quotation). The requirement was relayed as a statement of
intent rather than quoted from the human, so its wording below is the manager's, not theirs:

````text
The engine must be exercised through its ACTUAL USE CASE, not against synthetic claims: triggered by
the linter, against the `GraphChange` a real compilation produces, with the real JEV client on the
other end.
````

L2 — Why it exists, as relayed: the current opt-in vendor suite proves the vendor HTTP contract and
the single-pair consumer and nothing about the projection. It feeds hand-written `SemanticClaim`
literals plus one hardcoded evidence id, so the candidate-pair SHAPE is authored by the test, and a
test that authors the shape cannot detect a projection defect.

L3 — Findings F1 and F2 recorded, with the decision to record and not fix: F1 needs its own
authorization (zero production callers for `detectSemanticContradictions`), and F2 is an open cost
question for the human (`MAX_PAIRS` bounds edges only), so neither is touched on this branch.

L4 — Corrections made against the relayed brief, after reading the sources:
(a) the preflight precedent was relayed as `scripts/vendor-preflight.ts:88-107`; that range holds the
switch's `enabledValue`, the optional-variable list, the exit code and the suite-path constants, but
not the required variable names (`:82`, `:86`), not the enabling literal's home (`:66`, `:69`) and
not the refusal message shapes, which are at `:241-242`. The document cites `:80-90`, `:101` and
`:241-242` instead.
(b) the node-cap consequence was relayed as "up to 600 HTTP attempts (200 node pairs + 200 edge
pairs)"; 200 + 200 is 400, and with the cap set to `1` the ceiling is 201 (1 edge + 200 node), since
there is one engine run per change (`semantic-contradiction.ts:454`) and one `decide()` per admitted
pair (`assess.ts:351`). S3 carries the verified numbers.
