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

`LLMWIKI_CONTRADICTION_MAX_PAIRS` is ONE ceiling and it bounds BOTH pair sources. It is read at
`packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:122-126`, and the same resolved value is
forwarded to both passes: the edge pass at `evaluate.ts:535` (`selectCandidatePairs(edges, change,
{ maxPairs: deps.config.maxPairs })`, applied at `candidates.ts:274`), and the node pass at
`evaluate.ts:642-647` — `runNodePass` (`evaluate.ts:637`) passes `{ maxPairs: deps.config.maxPairs }` to
`selectNodeCandidates`, which applies it at `node-candidates.ts:366`.

It is EACH PASS's ceiling, not the run's total: each pass selects at most `maxPairs` candidates, so the
bill one run can cause is the SUM across the two passes. Measured at one `decide()` call per admitted
pair (`assess.ts:351`, looped per node candidate at `evaluate.ts:585`, one engine run per change — single
production call site `compile-chunks.ts:406`): a configured `1` permits at most **2** billed attempts
(1 edge pair + 1 node pair), and the defaults — 200 per pass, `DEFAULT_MAX_CANDIDATE_PAIRS` at
`candidates.ts:84` — permit up to **400**.

Provenance, kept traceable rather than restated as current fact: this was finding **F2**. The version of
this section written before the fix said the variable "caps EDGES only" and that a cap of `1` "still
permits 201 billed attempts" (1 edge pair + 200 node pairs); that was true of the code at the time and is
NOT true now. Resolved in L11 — one knob, one meaning, the ceiling reaches the node pass — and in L12,
which removed `DEFAULT_MAX_NODE_PAIRS` so the default has exactly one home. Do not restore the pre-fix
reading: it describes a defect, not the contract.

Therefore the end-to-end test must: use a change with NO node candidate — three stored classes the
Stack's catalog does not declare, so the zero is EARNED rather than imposed by the cap — assert that ZERO
node pairs were selected, and assert the real `decide()` call COUNT: never a comment, never a console
print, never a hope.

Implementation note (verified, decides nothing by itself): `runContradictionEngine` exposes the per-pass
counts separately (`nodeTruncation`, `evaluate.ts:251`; `truncationOf` at `evaluate.ts:715`), while the
committed seam reports only the SUM of both passes' dropped candidates (`semantic-contradiction.ts:637-638`).
The node-pair assertion therefore has to be pinned where the count is observable, and the `decide()` call
count is the assertion that holds at either entry. The per-pass reading is pinned separately by
`pair-cap-per-pass-boundary.test.ts`: a cap of `3` over a corpus holding 6 edge candidates and 210 node
candidates bills `6` (3 + 3), where a TOTAL reading of the same variable would bill `3`.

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
is `packages/llmwiki-kg/ts/src/core/lint/contradiction-runtime.ts:57` (`export function
contradictionRuntime(`). So the container is a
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

F2 — RESOLVED on branch `fix/node-pair-cap` (see L11). The human's ruling: the variable is named
`MAX_PAIRS`, so its declared meaning is pairs, not edge pairs, and the edge-only enforcement was a
bug against that meaning rather than a contract. `runNodePass` now passes the configured ceiling to
`selectNodeCandidates`, so one knob has one meaning and a configured `1` costs at most one edge pair
plus one node pair. Recorded here because this section is where the finding lives; the fix, its
test-first evidence and its documentation belong to that branch.

## Tasks

- T1 — create this feature document. Linked: S1-S5. Route: worker. Commit: 03889950eda621e274b9387980309512288df54a.
- T2 — the empirical go/no-go probe: seed entity and relationship rows against a throwaway
  Testcontainers Postgres, run `graphChangeFromCompile` → `edgesFor` → `selectCandidatePairs`, and
  assert whether the seeded rows yield at least one candidate pair after the `touchedEntityIds`
  filter. Answers ONE question with evidence. ZERO HTTP calls, ZERO `decide()` calls: it stops at the
  pair list. If the answer is NO, stop — the design must change. Linked: S1-S3. Route: worker.
  Commit: d00ddc67e405773ca44b72567728468563ce119b (the admitted direction) and
  0d264f8902640d3a977ac0c788c849bb06293b7b (the rejecting direction), plus
  ed1f405044795ee01fd912f9880f63bc4dcb4042 for the node-spend measurement over the same corpus.
  DONE, and the answer is **GO**,
  as measured: two `DEPENDS_ON` relationship rows sharing one subject and one type, with the subject
  ALONE touched, yield `edges.length = 2` and `selection.totalCandidates = 1` after
  `selectCandidatePairs`' `touchedEntityIds` filter; the rejecting case — a change naming a fourth
  seeded entity that no stored row is incident to — yields `edges.length = 0` and
  `selection.totalCandidates = 0`. Both cases assert that the two rows were stored
  (`written.length = 2`) and that `touchedEntityIds` holds exactly the one id the case names, and both
  stop at the pair list: HTTP calls `0`, `decide()` calls `0`. The node-spend measurement in
  `ed1f4050` was made over the same corpus and reads: node candidates BEFORE any cap `6`, kept `6`,
  `maxPairs` `200` (the default, not the configured cap), and with the EDGE cap set to `1` — the
  value `LLMWIKI_CONTRADICTION_MAX_PAIRS` would carry — `1` edge pair kept and `0` `decide()` calls.
- T3 — the end-to-end live suite through `assessCommittedContradictions` with the real JEV client,
  as its own opt-in config per S4/S5. AUTHORIZED for this branch by the manager; the earlier T1/T2
  slice marked it out of scope and that marking no longer stands. Linked: S1-S5. Route: worker.
  Commit: d4b4bf8a8e26b9dd95aa47a8e3236b2698640aa5. **BUILT, NOT EXECUTED — PENDING.** The real
  file suffix is `*.e2e.ts`
  (`packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts`), which no default selector
  collects; it is selected only by its own `vitest.engine-e2e.config.ts`, run only by
  `pnpm test:engine-e2e`, and that script REUSES `scripts/vendor-preflight.ts` instead of adding a
  second preflight. `packages/llmwiki-kg/ts/.fallowrc.json` declares `src/**/*.e2e.ts` as a vitest
  test entry point, so the codebase-health gate reads the file as a test entry rather than as dead
  code — the same shape that file already uses for `vendor/**/*.vendor.ts`. Proven on this branch: the default config does not list the file, the positive
  control does, the new config lists this file and nothing else, and the preflight refuses with exit
  `2` naming `TYPESAFE_API_KEY` and `LLMWIKI_CONTRADICTION_ENGINE`. Not proven, because it cannot be
  here: every assertion and the timeout budget in that config — the two variables are absent and the
  suite has never run.
- Out of scope on this branch (the T1/T2 slice; T3 was authorized afterwards): changing product
  code, adding node capping, touching the default vitest collection, modifying the existing vendor
  suite or its config, fixing F1, acting on F2.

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

L5 — T2 answered **GO**, as measured, not as an adjective: with two `DEPENDS_ON` rows sharing one
subject and one type and the subject ALONE in the change set, `edgesFor` answered `edges.length = 2`
and `selectCandidatePairs` answered `selection.totalCandidates = 1` — the `touchedEntityIds` filter
admitted the pair. The rejecting direction, a change naming a fourth seeded entity that no stored row
is incident to, answered `edges.length = 0` and `selection.totalCandidates = 0`. Both cases assert
`written.length = 2` and a `touchedEntityIds` list of exactly one id, and both stop at the pair list:
no JEV client, no `assessSemanticConflict`, no `runContradictionEngine`, no
`assessCommittedContradictions`, so HTTP calls `0` and `decide()` calls `0`. Commits `d00ddc67`
(admitted) and `0d264f89` (rejecting).

L6 — Facts the follow-up depends on, each verified before being written here.
(a) `origin/main` in this checkout is a STALE ref: `git rev-list --count origin/main..main` answers
`582` and `git rev-list --count main..origin/main` answers `0`, so the branch base is local `main` =
`43704e16b17385f36dc1b6d41f20e15e50f15cc6`, which is also `git merge-base HEAD main`. A gate that
derives its base from `origin/main` compares against `6b1144cc`, 582 commits of unrelated history; the
pre-commit fallow hook therefore re-bases itself on local `main` and says so.
(b) The S3 ceilings were independently re-verified: `DEFAULT_MAX_CANDIDATE_PAIRS = 200`
(`candidates.ts:84`) and `DEFAULT_MAX_NODE_PAIRS = 200` (`node-candidates.ts:75`), so a configured cap
of `1` still permits 1 edge pair + 200 node pairs = **201** billed `decide()` attempts, and the
defaults permit 200 + 200 = **400**.
(c) `201` and `400` are CEILINGS and not exact counts: nothing is declared functionally single-valued
— `FUNCTIONAL_RELATION_TYPES` is `[]` (`core/lint/functional-relation-types.ts:73`) — so a declared
multi-valued predicate suppresses an edge assessment instead of billing it, and the cap bounds a spend
rather than predicting one.

L7 — An independent verifier returned ACCEPT WITH NOTES on T2. Both notes are closed in commits, and
neither closure touched product code, config, the vendor suite or the default collection. Closed by
`0d264f89`: the probe proved ADMISSION but not REJECTION, so the rejecting case was added to the same
`describe` over the same seed, differing only in which entity the change names. Closed by the document
commit that follows it: the record, which still carried `(pending)` commit fields and no measured
outcome — `## Tasks` now carries T1's SHA and T2's numbers, and `L5`/`L6` hold the evidence and the
verified base facts above.

L8 — The node-spend slice, `ed1f405044795ee01fd912f9880f63bc4dcb4042`, measured what the node pass
WOULD hand the classifier over the same probe corpus, with no HTTP call and no `decide()`: three
`Policy` rows — a class the default catalog DOES declare — two `DEPENDS_ON` rows leaving the first,
and all three rows named by the change set. Measured: node candidates before any cap `6`, kept `6`,
`maxPairs` `200` (`DEFAULT_MAX_NODE_PAIRS`, because `runNodePass` passes no options), and with the
edge cap set to `1` — the value `LLMWIKI_CONTRADICTION_MAX_PAIRS` would carry — `1` edge pair kept and
`0` `decide()` calls. Two corrections belong to that record rather than to a later reader's guesses.
(a) The `6` is not what a seeded corpus yields by itself: `touchedNodes`
(`core/contradiction/node-candidates.ts:251`) keeps only entities the change names, so ALL THREE rows
have to be named as touched for the three `node-node` pairs plus three `node-ontology` pairs to exist.
A change naming one of them measures retrieval, not pairing, and would have read `0` for a reason that
has nothing to do with the cap. (b) The `decisions: 0` is a TRIPWIRE, not a proof: the probe stops at
the pair list, so nothing in it COULD spend, and `selectNodeCandidates` is pure. The number that
matters is the pair count — in production each of those six candidates becomes one billed `decide()`,
which is finding F2 and is not fixed by this slice.

L9 — T3 is BUILT and NOT EXECUTED. The suite is
`packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts` — the suffix is `*.e2e.ts`, chosen so
no default selector can collect it — and it is selected only by `vitest.engine-e2e.config.ts`, run
only by `pnpm test:engine-e2e`, which reuses `scripts/vendor-preflight.ts` instead of introducing a
second preflight. Proven on this branch, by observation: the default config lists neither the file nor
anything else for it (`vitest list` on the path prints nothing and exits `0`) while the positive
control `engine-graph-pair-probe.test.ts` IS listed; the new config lists this file and nothing else
(two collected tests); `node scripts/vendor-preflight.ts` exits `2` printing
`  missing: TYPESAFE_API_KEY` and `  missing: LLMWIKI_CONTRADICTION_ENGINE`; `scripts/test-partition.ts`
places the file in neither the unit nor the integration tier; `typecheck:tests` covers the suffix
(the file is in the program, at line 3705 of 3938). NOT proven, and it cannot be here: the two
credential variables are absent, so the suite has never run — its assertions, its structural-only
policy in practice, its classified-failure path and the timeout budget in its config are all
UNVERIFIED. The status is PENDING, not DONE, and no number in this document should be read as a live
measurement of it.

L10 — The `fallow:kg` gate refused the built suite as an UNUSED FILE, because nothing imports it —
which is the isolation S4 requires. The manager's ruling: the fix belongs in the declarative
configuration, not in a suppression comment, since a suppression would encode "exception to be
excused" for a file behaving as specified. So `packages/llmwiki-kg/ts/.fallowrc.json` gained ONE
framework entry, `vitest-engine-e2e-suite`, with `entryPoints: ["src/**/*.e2e.ts"]` and
`entryPointRole: "test"` — the exact shape the file already carries for `vendor/**/*.vendor.ts`, and
deliberately narrow: a broader glob would absorb future dead files and defeat the gate. No
`// fallow-ignore-file` comment was added anywhere. Measured after the declaration: `fallow:kg`
verdict pass with 0 dead-code, 0 complexity, 0 duplication and 0 STALE suppressions, `fallow:ci`
pass, and `pnpm run gates:static` exit `0` with all six gates green.

L11 — F2 DECIDED and FIXED, on branch `fix/node-pair-cap` (base `main` = `68b3948c36edf3f2945bbf046201cb1e2168511e`). The
ruling, as relayed by the parent and not quoted from the human: the variable is named `MAX_PAIRS`, so its declared
meaning is PAIRS — the implementation delivered EDGES only, which makes the gap a bug against the variable's own name
rather than a change of contract. No second environment variable was added: one knob, one meaning.
(a) The fix is one argument: `runNodePass` now passes `{ maxPairs: deps.config.maxPairs }` to `selectNodeCandidates`,
the same ceiling `runContradictionEngine` already forwards to `selectCandidatePairs`. `selectCandidatePairs`, the
`runNodePass` structure and every default constant are untouched. An unset variable leaves the configuration at
`DEFAULT_MAX_CANDIDATE_PAIRS`, whose value is the same `200` as `DEFAULT_MAX_NODE_PAIRS`, so the default node
behaviour is unchanged — the two defaults are equal by design and a change to either one moves that default.
(b) Measured RED, before the fix, on three touched `Policy` entities with the cap at `1`:
`nodeTruncation` read `{ maxPairs: 200, totalCandidates: 6, keptCandidates: 6, droppedCandidates: 0 }` — six node
pairs and six billed `decide()` calls against a configured cap of one. After the fix the same case reads
`{ maxPairs: 1, totalCandidates: 6, keptCandidates: 1, droppedCandidates: 5 }` with one `decide()` call, and the
same corpus with the variable UNSET still reads `{ maxPairs: 200, totalCandidates: 6, keptCandidates: 6,
droppedCandidates: 0 }` with six calls. Both sides are pinned in
`packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-both-passes.test.ts`; the unset case passed BOTH before and
after the fix, which is the differential proof that the default path did not move.
(c) The ceiling is therefore no longer a per-pass allowance: a configured `1` now permits at most one edge pair
plus one node pair — two billed attempts, not 201 — and the documented ceilings become `N_edge + N_node` rather than
`N_edge + 200`. The statement in S3 and in L6(b)/L8 that a configured `1` still permits `201` describes the DEFECT
and is superseded by this entry; those entries stay as written because they are the measurements that motivated it.
(d) Documentation updated in the same slice: the `maxPairs` field and header section of
`core/contradiction/engine-config.ts`, the cap paragraphs of `core/contradiction/node-candidates.ts`, the
`LLMWIKI_CONTRADICTION_MAX_PAIRS` paragraph of `docs/ingest-api-contract.md`, and the two comments that stated the
edge-only reading (`engine-graph-pair-probe.test.ts`, `engine-graph-live.e2e.ts`) — comments only, no assertion or
fixture changed.
(e) Checks, all observed: `pnpm exec vitest related` over the three changed sources and the new test —
`177 passed | 3 skipped` files, `1070 passed | 4 skipped` tests; `pnpm run gates:static` exit `0`, all six gates
green (tsc 9.7 s, typecheck:kg 10.3 s, typecheck:tests 24.5 s, fallow:ci 3.6 s, fallow:kg 1.6 s, lint 17.7 s);
`pnpm run build` exit `0`.
(f) Two facts recorded rather than acted on, because neither is the defect this entry fixes. `nothingAssessed`
(`core/contradiction/evaluate.ts`) still reports `nodeTruncation.maxPairs` as `DEFAULT_MAX_NODE_PAIRS` on a run that
judged nothing, which now reads inconsistently against the single ceiling on a configured deployment — a reporting
path with no candidates, left for its own decision. And the coupling in (a) means the two `200` literals must agree or
a default-config deployment silently changes what the node pass costs.

L12 — The two residuals L11(f) recorded are CLOSED, in a second commit on `fix/node-pair-cap` (8b42bd67 is not
amended). Both were the same defect class as F2, and the first was created by L11's own change, so neither was
correctly filed as "left for later".
(a) `nothingAssessed` (`core/contradiction/evaluate.ts`) stated `nodeTruncation.maxPairs` as
`DEFAULT_MAX_NODE_PAIRS` while the selection path had just been taught to use the configured cap: an operator who
configured `1` and whose diff touched nothing was told the node side ran at `200`. Measured RED first — against the
fixed 8b42bd67 tree, with the cap at `1`, both entry conditions reported `maxPairs: 200` in `nodeTruncation`
(`{ maxPairs: 200, totalCandidates: 0, keptCandidates: 0, droppedCandidates: 0 }` and `expected 200 to be 1` for the
switched-off run). After the fix both records carry the resolved cap: the same run reads `maxPairs: 1` in
`truncation` AND in `nodeTruncation`, with `0` billed decisions. Both reasons a run judges nothing reach that one
report, so both are pinned in `pair-cap-both-passes.test.ts`.
(b) The default coupling is RESOLVED by deletion, not documented. `DEFAULT_MAX_NODE_PAIRS` was a second literal for
the same number with no production consumer left: after (a) and after the L11 fix, its only code consumers were
`selectNodeCandidates`'s own `options.maxPairs ?? DEFAULT_MAX_NODE_PAIRS` fallback — which production never takes,
because `runNodePass` always passes the resolved ceiling — plus test and e2e files that import the name to assert it.
The complete consumer list, by `path:line`: `core/contradiction/evaluate.ts:346` (the reporting path just fixed),
`core/contradiction/node-candidates.ts:372` (the optionless fallback), `core/contradiction/engine-graph-pair-probe.test.ts:344`,
`core/lint/engine-graph-live.e2e.ts:543`, `core/contradiction/node-candidates.test.ts:182-184`,
`core/contradiction/pair-cap-both-passes.test.ts:114` (the unset-cap assertion), and the barrel
`core/contradiction/index.ts:34` re-exporting it to zero importers (nothing in the repository imports that barrel, and
it is not in `@repo/kg`'s `exports` map). The choice was (a) of the two offered: the remaining consumer is a
reporting/default path rather than a caller relying on a distinct node default, and the house convention already
states that the number must have ONE home — `core/contradiction/engine-config.ts` re-exports
`DEFAULT_MAX_CANDIDATE_PAIRS` from `candidates.ts` for exactly this reason ("two literals named the same thing
drift, and the number that bounds the classifier's work has exactly one home"). So the constant was removed and
`selectNodeCandidates` now falls back to `DEFAULT_MAX_CANDIDATE_PAIRS`, the pass-neutral name that governs the edge
pass, the parsed configuration and an optionless node selection alike. There is no longer a pair of defaults that
must stay equal: one constant governs all four sites, and a change to it moves them together instead of silently
moving one.
(c) Verified after both fixes: the cap file's 4 tests and `node-candidates.test.ts`'s 5 pass; `grep -rn
DEFAULT_MAX_NODE_PAIRS` across `packages/`, `test/` and `scripts/` returns nothing; `pnpm exec vitest related`,
`pnpm run gates:static` (exit `0`, six green) and `pnpm run build` (exit `0`) were run and are recorded in the
commit report.

L13 — Verification returned ACCEPT WITH NOTES on 77dec814; this commit closes the three notes. No earlier commit was
amended.
(a) CORRECTED A COST COMMENT THAT STATED THE OPPOSITE OF THE CODE. `engine-config.ts` claimed the configured value was
"the ceiling on everything one run hands the classifier", "a total per-run bound", "not a per-pass allowance that
could multiply the bill by the number of passes". The code hands EACH pass up to `maxPairs`, so the total per run is
the SUM across passes: a cap of `1` on a node-bearing change bills `2` (1 edge + 1 node) and the defaults bill up to
`400`, not 200. The paragraph now says exactly that. The paraphrase was grepped for ("total per-run", "everything one
run", "per-run bound", "number of passes", "total spend") and no other live line carried it — the surviving hit in
F2 above is the historical question, already superseded by its RESOLVED note and by L11/L12. The sentences in
`docs/ingest-api-contract.md`, `engine-config.ts`'s `maxPairs` field and `node-candidates.ts` were re-read and do not
contradict the new wording: they all say EACH pass selects at most that many.
(b) STALE ANCHORS IN SENTENCES THIS SLICE REWROTE, each target CONFIRMED before the number was changed:
`engine-graph-live.e2e.ts` cited `contradiction/evaluate.ts:624` for `runNodePass` — now `:637`;
`node-candidates.ts:296/325/279` for `nodeNodeCandidates`/`nodeOntologyCandidates`/`groupsByType` — now
`:294/323/277`; `docs/ingest-api-contract.md` cited `engine-config.ts:108-114` for the non-positive fallback — the
function is now `:121-126`. One more was found and fixed, pre-existing rather than introduced here: the same
`engine-config.ts` header cited `readPositiveInt at config.ts:68`, and `core/jev/config.ts:68` is
`DEFAULT_JEV_TIMEOUT_MS`; the function is at `config.ts:182`. Re-verified and left alone because they were correct:
`config.ts:146` (`readString`), `config.ts:240` (`parseJevConfig`), `candidates.ts:84` (`DEFAULT_MAX_CANDIDATE_PAIRS`),
`compile-chunks.ts:465` (`classVocabulary: prepared.catalog`), `core/ontology-declaration.ts:50` (`normalizeType`).
The consumer list in L12 is a SNAPSHOT at 8b42bd67 by necessity — the constant it enumerates no longer exists.
(c) THE COVERAGE GAP IS CLOSED. Nothing asserted the bill ACROSS both passes, so a regression reintroducing a per-pass
multiplication would have passed. `pair-cap-both-passes.test.ts` gained one engine-level case over a corpus that
satisfies BOTH passes — twenty touched `Policy` entities (`C(20,2) = 190` node-node + `20` node-ontology = `210`
node candidates pre-cap) plus the two `uses` rows that make one edge pair — with the cap at `1`: `truncation`
`{ maxPairs: 1, keptCandidates: 1 }`, `nodeTruncation` `{ maxPairs: 1, totalCandidates: 210, keptCandidates: 1,
droppedCandidates: 209 }`, and `client.requests.length === 2`. The bill assertion comes FIRST in the case so its
failure reads as the number that matters.
TEETH, measured rather than asserted: the same test file run against a `git archive` copy of baseline `68b3948c`
(tracked files only, so no dotenv entered the copy; the copy and its `node_modules` symlink were removed afterwards)
failed with `expected 201 to be 2 // Object.is equality` — 1 edge pair plus the 200 node pairs the baseline's
`DEFAULT_MAX_NODE_PAIRS` admitted. On this branch the same case passes with `2`, which is the fix.
(d) The verifier's scratch directory `/tmp/vf2` was removed with `rm -rf` and never inspected, and confirmed absent
by an existence test, because its `cp -a`/tar copies carried the repository's dotenv files with them.
(e) Checks after (a)-(c): the cap suite's 5 cases pass; `pnpm exec vitest related` over the changed files,
`pnpm run gates:static` and `pnpm run build` were run and are recorded in the commit report, with the `fallow:ci`
base shape reported as it occurred.

L14 — **F1 is RESOLVED, and the disposition was DELETION, not wiring** (branch `chore/remove-dead-detect`, base `main` = `ff55a7bb457cd6a79ef44db5783bc70786677cc8`). F1's own finding decided it: the function had ZERO production callers, so the ONLY thing keeping it alive was the suite — the exact shape a dead-code gate cannot see, because an import from a test is a use.

REFERENCE INVENTORY, taken BEFORE anything was deleted. `grep -rn "detectSemanticContradictions"` over `packages/ src/ test/ scripts/ docs/ odd/` returned 20 sites in 8 files, and every one was classified: **production code — none**; the definition itself (`packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts:496`, body `:496-503`) plus one comment-only mention in the same file (`:591`, the `## Why this is not …` heading of `assessCommittedContradictions`); **test code — 18 sites in 6 files** (`core/lint/semantic-contradiction.test.ts` 4, `core/lint/contradiction-gate-combinations.test.ts` 5, `core/lint/rule-tier-census.test.ts` 2, `core/lint/contradiction-wiki-path-configured.test.ts` 2, `core/contradiction/node-conflict-rule.test.ts` 4, `core/contradiction/type-mismatch-rule.test.ts` 4); **documentation/ODD record — 3 sites in 3 files** (`odd/tasks/engine-graph-integration-test.md`, `odd/tasks/fallow-kg-debt.md`, `odd/tasks/contradiction-lint-wiring.md`). **Barrel/re-export — none.** Export-surface probes all negative: no `index.ts` anywhere names the module, `packages/llmwiki-kg/ts/src/core-index.ts` does not, and `@repo/kg`'s `exports` map (`packages/llmwiki-kg/ts/package.json`) exposes `.`, `./core-index`, `./server`, `./config`, `./db`, `./mcp`, `./mcp-harness`, `./embedding-backend`, `./chat-backend`, `./wiki-credential-fallback`, five `./core/*` modules and `./testing/per-run-database` — `./core/lint/semantic-contradiction` is not among them, so the symbol was unreachable from outside the package even by path. No `export *` targets the module, and no dynamic reference exists (no `require(`, computed `import(`, `vi.mock`, `vi.doMock`, `vi.importActual` or `vi.importMock` names it; the one `describe`-adjacent hit was an ordinary call site, not a title). The `dist/` hits are gitignored build output. **No production reference existed, so the deletion was safe by F1's own gate.**

WHAT WAS DELETED. `detectSemanticContradictions` — a five-line projection, `assessSemanticContradictions(change, deps)` narrowed to `outcome.kind === "assessed" ? outcome.findings : []`. It survived only because FIVE test files used it as the package's only database-free way to reach the rule, which is a convenience seam and not a production path.

WHAT WAS DELIBERATELY KEPT, with the reason for each. `assessCommittedContradictions` (`:618`) — the production entry point (`routes/ingest/compile-chunks.ts:406`). `assessSemanticContradictions` — the live composition both projections share. The threat-tier derivation (`axesOf`, `judgedThreat`), the three rule ids, `findingOf`, `nodeFindingOf`, `messageOf`, `nodeMessageOf`, `verdictOf`, `affectedRowsOf`, `withAffectedRows`, `findingsAndVerdicts`, `neighbourhoodInShortTransaction`, `budgetDetail`, `failureDetail` — every one of them is reached by production through `assessCommittedContradictions`, so none was a candidate. `findingOf` and `nodeFindingOf` were additionally EXPORTED rather than hidden, because every sibling rule builder in this package is already an `export function` with a production caller (`cycleFinding`, `missingRelationFinding`, `relationshipDomainRangeFinding`, `unattributedResultFinding`) and the census exists precisely because that is the convention; exporting them kept four assertions on real rule code instead of deleting them. That is the unit under test, not a second entry point: it cannot start an assessment and it opens no transaction.

POPULATION EFFECT, exact and attributed. Default-collected test files removed: **1** — `core/lint/contradiction-gate-combinations.test.ts` (145 lines, 4 cases). Test cases removed: **11**, every one of them Group A-(ii), i.e. a fact about the removed composition rather than about a rule: `semantic-contradiction.test.ts` −3 (the zero-cost unconfigured guard, the blank-credential door, the credential-without-switch door); `contradiction-gate-combinations.test.ts` −4 (A1, A2, A3, A1b — the two env doors and the positive control that billed one System One call); `node-conflict-rule.test.ts` −2 (one request per candidate; the non-contradiction case that still spends the call); `type-mismatch-rule.test.ts` −2 (the compatible answer reporting nothing; the undescribed-class skip before billing). Each of those behaviours is owned by the engine's budget and the env door, and both are covered on the paths production takes — `routes/ingest/compile-contradiction-assessment.test.ts` (`engine-unconfigured`, `budget-exhausted`, `assessment-failed`), `core/contradiction/evaluate.test.ts` and `evaluate-cardinality.test.ts` (call counts per pass). Salvaged as Group A-(i), re-pointed to the rule functions and still database-free: **5** — `semantic-contradiction.test.ts` 2 (the written `HIGH`/`provider-judgement`/`semantic`/`relationship`/`open-world` axes; and S6's id, now asserted across two DIFFERENT confidences 0.91 and 0.61 so the test proves the id ignores the answer instead of merely repeating a run), `node-conflict-rule.test.ts` 1, `type-mismatch-rule.test.ts` 2. **Group B lost nothing**: both files were re-pointed to `assessCommittedContradictions` over the per-run database harness and keep every case — `rule-tier-census.test.ts` 6/6 (its contradiction row now read from `findingOf`, so the ten-rule ratchet and its `[2,1,7]`/`[2,4,4]`/`[9,1,0]` counts are untouched) and `contradiction-wiki-path-configured.test.ts` 2/2 (its positive control now drives the production path, narrowed to `kg.semantic-contradiction` findings because the node passes are live candidates there too). Net: 24 cases → 13, `−1` file, `−11` cases, no Group B loss.
