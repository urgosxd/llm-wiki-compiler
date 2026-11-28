# lint-triggers-the-engine

Branch `feat/lint-triggers-engine`, cut from `main` at `a36af3a2`. A STRUCTURAL change with zero intended
behaviour delta: the compile stops calling the lint layer twice and calls it once, and the lint
orchestrates its own phases.

## Specs

### S1 — the compile makes exactly ONE call into the lint layer

After this slice, `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts` contains **no call** to
`evaluateVerdictOnTransaction` and **no call** to `assessCommittedContradictions`. It makes one call
into the lint layer: the ingest lint orchestrator. The model becomes what the requirement names — the
compile calls the LINTER, and the linter calls the ENGINE.

### S2 — that one entry point owns the phases

The orchestrator receives the transaction runner (`run`) and sequences, itself:

1. **tx1** — accepts the compile's graph write, then evaluates the DETERMINISTIC verdict on that same
   transaction, then applies the refusal; the callback returning commits, a refusal throwing rolls back.
2. **with NO transaction open** — computes the change set from the prepared rows and runs the billed
   assessment.
3. **with NO transaction open** — runs the interim step the compile needs before persistence (the
   classification questions).
4. **tx2** — opens the transaction that persists the contradiction findings and verdicts the
   assessment reported, together with the compile's own final step; the statements inside it are the
   compile's body, kept in their original order. See L10: an earlier revision of this item said the
   orchestrator performed the persistence itself, which would have reordered tx2.

The phase order and the transaction boundaries are exactly those of `main` at `a36af3a2`: nothing is
reordered, and no transaction is added. The compile supplies the per-phase bodies; the orchestrator owns
which transaction each one runs in.

### S3 — the engine call stays OUTSIDE every transaction, and this is why

`assessCommittedContradictions` performs a **billed network call to the vendor**. A transaction held
across it would hold a connection and its locks across an HTTP request. The orchestrator therefore opens
no transaction around the assessment, and the assessment's own short READ transaction
(`neighbourhoodInShortTransaction`, `core/lint/semantic-contradiction.ts`) stays its own: it closes
before the first billed request. The engine's position relative to transactions is untouched by this
slice. This is also why a thin wrapper that merely hid one call would be wrong — it could not own the
boundaries, and the whole point is who owns them.

### S4 — findings and verdicts persist in the SAME transaction as today

The contradiction findings and verdicts are persisted in tx2, exactly where they are persisted today,
in one transaction with the compile's final step. A finding is stored with the decisions about the same
graph, or not at all. No persistence moves into a new transaction.

### S5 — both existing entry points survive with their names and signatures

`evaluateVerdictOnTransaction` (`routes/ingest/verdict-gate.ts:193`) and
`assessCommittedContradictions` (`core/lint/semantic-contradiction.ts:598`) are not renamed, not
re-scoped, not deleted. `assessCommittedContradictions` has four direct test callers
(`engine-graph-live.e2e.ts:409`, `contradiction-quarantine.test.ts:186`,
`contradiction-gate-barriers.test.ts:105`, `contradiction-wiki-path-configured.test.ts:148`) and the
orchestrator calls it directly, because both live in `core/lint/`.

`evaluateVerdictOnTransaction` is also called by the orchestrator, which imports it from
`routes/ingest/verdict-gate.js`. That is a deliberate outward edge and the only one: the deterministic
gate is the lint's own judgement, and injecting it through the compile would put a lint entry point back
in the seam this change exists to clear. It closes no cycle — `verdict-gate.ts:94-101` imports
`FindingReader` from core lint as a TYPE-ONLY edge, erased at runtime. See L9: an earlier revision of
this spec claimed a cycle and was wrong.

### S6 — behaviour is unchanged, and the proof is that nothing moved

Same findings. Same verdicts. Same THREE refusal shapes: structural 409 with rollback and no `res_` token;
wiki hold that returns a `res_` token; semantic 409 with the rows landing and a `res_` token. Same
transaction count at the seam as measured today — **4** with the engine enabled (the read stage, tx1,
the assessment's own short read, tx2) and **3** with the engine unconfigured, which opens no read; both
numbers are already asserted at `compile-contradiction-assessment.test.ts:250` and `:350`.
Same billed `decide()` count for a given corpus. Same persisted finding and verdict rows for a
representative ingest. **No behavioural test is edited to make this pass.** If a behavioural test needs
editing, behaviour changed and the change is wrong.

### S7 — the content pin becomes a property pin

`core/lint/lint-verdict.test.ts` (the region around `:354-407`) reads `compile-chunks.ts` as SOURCE TEXT
and asserts a literal call expression plus the ordering of literal block headers. That pin is not
behaviour evidence: it certifies the source text of the architecture this slice replaces, and the repo's
own rule (`AGENTS.md:322`, "Never re-add a content pin; ones that survive are legacy, not precedent")
says so. It is rewritten to assert the **property** it was protecting:

- the ingest seam reaches the deterministic gate through exactly ONE lint entry point, and names no
  engine call of its own; and
- the billed engine call sits OUTSIDE every transaction.

The property is asserted structurally, not by substituting one literal for another. If the property
cannot be asserted without re-pinning source text, the pin is DELETED and the reason is recorded in this
document and in the commit message — a pin that cannot assert a property is decoration. This is the one
and only test edit authorised on this branch, and it contributes nothing to the behaviour proof.

### S8 — placement, and the line ceiling

The orchestrator lives in `packages/llmwiki-kg/ts/src/core/lint/` — where a lint orchestrator belongs,
and outside `INGEST_TREES`, so the vocabulary-equality pin at `lint-verdict.test.ts:334` is untouched by
construction. Nothing under `routes/**` is moved or renamed to accommodate the design.

`compile-chunks.ts` sits at 398 effective lines against `max-lines: 399`. If the change needs room there,
enough is EXTRACTED first, inside this slice, and what was moved and why is recorded in this document.
No padding, no comment compression to buy a line, no raised limit.

The ceiling was hit for real. The phase bodies alone took `compile-chunks.ts` to 429 effective lines,
so enough was extracted into a NEW sibling module, `routes/ingest/compile-stages.ts`, leaving
`compile-chunks.ts` at 352 effective (864 raw) and the new module at 85 effective: the classification
stage, the tx2 body (`persistClassification` → `persistContradictionFindings` →
`persistContradictionVerdicts` → `commitWith`, in that unchanged order), and the two classification
helpers they call. Nothing was padded, no comment was compressed, no limit was raised and no
`eslint-baseline.json` entry was edited.

### S9 — explicitly NOT in scope

No behaviour change. The deterministic rules, the engine internals, the threat tiers, the quarantine and
the store are untouched. Nothing under `routes/**` is renamed or moved. Dead surface found while working
is RECORDED in Findings below, not deleted: deleting dead surface is its own authorisation and its own
evidence.

## Findings (recorded, not fixed)

### F1 — `readBoundVerdict` is dead production surface

`routes/ingest/verdict-gate.ts:173` calls `evaluateVerdictOnTransaction` inside `readBoundVerdict`, and
`readBoundVerdict` has **no production caller**: the only references are
`compile-ontology-degrade.test.ts:251,273,276`, and `odd/tasks/cross-dimension-lint-order.md:53` already
records it as dead production surface. Recorded here, deliberately NOT deleted on this branch.

### F2 — the ingest path crosses THREE transaction boundaries, not two

Four `run` calls execute on an engine-enabled compile: `compile.ts:621` (short read transaction),
`compile-chunks.ts:396` (tx1), `semantic-contradiction.ts:660` (the assessment's short READ transaction,
opened lazily, guard at `:659`), `compile-chunks.ts:418` (tx2). Designing against "two transactions"
would have silently dropped the assessment's read. This is why S2 names three boundaries at the seam and
S6 pins the count at 3 rather than 2.

### F3 — the two entry points live in two different layers

`evaluateVerdictOnTransaction` is route-layer (`routes/ingest/verdict-gate.ts`),
`assessCommittedContradictions` is core lint (`core/lint/semantic-contradiction.ts`). No existing module
owns both. **This is the reason the change is structural rather than a rename**: there is no single
"lint layer" to point the compile at today, so one has to be created, and only one edge (route -> core
lint) may be traversed.

### F4 — five test files cite line numbers of `compile-chunks.ts` that moved

The file shrank 936 -> 863 raw lines, so `compile-contradiction-response.test.ts:49`,
`recompile-verdict-flip.test.ts:21`, `core/health/reextraction-timestamps.test.ts:23`,
`engine-graph-pair-probe.test.ts:32,282` and `packages/api/src/kg-ontology-contract-parity.test.ts:348`
now cite stale positions. Comments only; no assertion reads them. Not fixed here: `AGENTS.md` makes
documentation consult-only, and this slice's scope is the structural change.

## Tasks

- T1 — create this feature document. Linked: S1-S9. Route: worker.
- T2 — RED: rewrite the content pin at `core/lint/lint-verdict.test.ts` into the property pin of S7, and
  observe it fail against today's `compile-chunks.ts` (which still names the engine call). Linked: S7.
  Route: worker.
- T3 — GREEN: add the ingest lint orchestrator under `core/lint/`, route `compileChunks` through one call,
  keep both entry points' names and signatures. Linked: S1-S5. Route: worker.
- T4 — the transaction-count invariant at the seam: 3 with the engine enabled, unchanged. Linked: S6.
  Route: worker.
- T5 — ceiling: if `compile-chunks.ts` must grow, extract enough out first and record what and why.
  Linked: S8. Route: worker.
- T6 — inert-ness proof: contradiction and ingest suites green with no behavioural test edited; persisted
  rows byte-identical on a representative ingest; the three refusal shapes; the billed count; the census.
  Linked: S6. Route: verifier.
- T7 — commits on `feat/lint-triggers-engine`, hooks on, no push. Linked: S1-S9. Route: worker.

## Log

L1 — RELAYED (via manager; relayed, not a verbatim quotation of the human). The requirement as relayed:

````text
The compile must trigger the LINTER, and the linter must trigger the ENGINE. Today the compile calls two
lint-layer functions directly (evaluateVerdictOnTransaction at compile-chunks.ts:398 inside tx1, and
assessCommittedContradictions at :406 outside any transaction), so the architecture reads as 'the compile
orchestrates lint', not 'the compile calls the linter and the linter calls the engine'. Make the stated
model true.
````

Relayed with it, as a hard design constraint: the engine call sits outside a transaction deliberately
(it performs a network call to the vendor), so a single lint entry point must be transaction-aware and
own the phases — a thin wrapper that merely hides one call was rejected explicitly.

L2 — CORRECTION, measured in STEP 1 reconnaissance, and adopted. The relayed model said "two
transactions". The code runs four `run` calls on an engine-enabled compile, and the assessment opens its
own short read transaction lazily and closes it before the billed calls. The three-boundary shape is
therefore the real one. Recorded as F2; S2 and S6 name three boundaries and a seam count of 3.

L3 — CORRECTION, measured in STEP 1, and adopted. The relayed model implied one "lint layer" holding both
entry points. They are in two layers (route vs core lint), so the orchestrator is a NEW module and the
change is structural, not a rename. Recorded as F3.

L4 — DECISION (manager), on the content pin. The "no test edited" rule was found unmeetable as stated:
`lint-verdict.test.ts` pins the literal `await evaluateVerdictOnTransaction(tx,` inside the file being
restructured. Decision: ONE test edit authorised — rewrite the pin to assert the PROPERTY, structurally,
not a new literal; if the property cannot be asserted without re-pinning text, delete the pin and record
why. Behaviour proof still comes from the behavioural suites, unedited. S7 records the condition.

L5 — DECISION (manager), on the vocabulary pin. Do not edit it: solve by design. The orchestrator goes
in `core/lint/`, outside `INGEST_TREES`, and nothing under `routes/**` moves or is renamed. S8.

L6 — DECISION (manager), on the line ceiling. `compile-chunks.ts` is at 398 effective lines against 399.
If growth is needed, extract first, inside this slice, and record what and why. No padding, no comment
compression, no raised limit. S8.

L7 — DECISION (manager). `verdict-gate.ts:173 readBoundVerdict` has no production caller: record it as a
finding, do not delete it in this slice. Recorded as F1.

L8 — CORRECTION, measured in the BEFORE baseline, and adopted. S6 originally pinned the seam count at 3.
The baseline measures 4 with the engine configured — the read stage, tx1, the assessment's short read,
tx2 — and 3 with the engine unconfigured, exactly as `compile-contradiction-assessment.test.ts:250` and
`:350` already assert, and consistent with F2. S6 now states both numbers, because the assessment's
lazily-opened read is one of the four and a count of 3 would have hidden it.

L9 — CORRECTION, found by the implementation worker and adopted. S5 originally required
`evaluateVerdictOnTransaction` to be INJECTED into the orchestrator, justified by a claimed cycle:
"`verdict-gate.ts` already imports core lint (`FindingReader`), and the reverse edge would close a
cycle". Measured, that claim is false — `verdict-gate.ts:94-101` is `import type { FindingReader }`, a
type-only edge erased at runtime, and nothing imports the orchestrator back. The worker refused to
guess between the pin and the constraint and asked. Decision: the orchestrator imports the gate itself
and `lintCompile` takes no `judge` parameter. The determinism moved, not the behaviour: the compile now
holds no lint entry point at all, which is exactly what S1 asks for. Injection would have required
either reintroducing a forbidden binding into the seam or editing four test call sites — both worse.

L10 — DEVIATIONS from S2 and S8, reported by the implementation worker and accepted.

(a) S2 phase 4 said the orchestrator persists the contradiction findings and verdicts itself. It does
not: hoisting those statements into tx2 there would have put them before or after the compile's
`persistClassification` and `commitWith`, i.e. it would have REORDERED tx2, which this task forbids.
So tx2's body stays compile-side, in `compile-stages.ts`, unchanged in order and arguments, and the
orchestrator owns only the transaction. The behaviour S4 requires — findings and verdicts persisted in
the same transaction as today — holds either way; the sentence was wrong about who types it.

(b) The S8 ceiling was reached, not approached: the phase bodies took `compile-chunks.ts` to 429
effective lines. S8's own remedy was applied — extract — landing in a third new file,
`routes/ingest/compile-stages.ts`, taking it back to 352 effective. Recorded above in S8.

(c) One expression moved one phase earlier: `jevModel: classification?.config.model ?? ""` is now
evaluated in the classification stage (the "between" phase, nothing open) instead of inside the tx2
callback. Judged inert: it is a pure read of an injected, immutable config object, the string is
identical, and no row or observation exists between the two points.


L11 — RESULT of the independent inert-ness proof (T6), run by a verifier that did not implement the
change and was told to disbelieve the implementer's report. Every line below is its measurement.

PASS — NO behavioural test edited. The only test file differing is `lint-verdict.test.ts`, the
authorised pin. 1207 tracked test files before and after; no test file added; the two neighbouring pins
in that file (`ALLOWED_VERDICT_READERS` equality, the `GATE_MODULE` caller-transaction pin) are context
lines in the diff and still green.

PASS — the whole contradiction + ingest surface: 108 files / 525 tests, 525 passed, 0 failed, 0
skipped, exit 0.

PASS — the three refusal shapes, unchanged: structural 409 with rollback and NO `res_` token
(`compile-required-relationship-refusal.test.ts:177,195,210,218`); wiki hold RETURNING a `res_` token
(`wiki-hold-path-proof.test.ts:268,280`, `resolution-hold.test.ts:281,288`); semantic 409 with the rows
LANDING and a `res_` token (`compile-contradiction-block.test.ts:139,150,154`).

PASS — the transaction invariant and the billed count, unchanged: `openAtCall toEqual([0])` and
`counting.runs() toBe(4)` / `toBe(3)` at `compile-contradiction-assessment.test.ts:247,250,350`; the
pair-cap `client.requests.length` assertions and the seam's wire-count assertion untouched and green.

PASS — persisted rows BYTE-IDENTICAL. The representative ingest's findings and verdicts, normalized,
hash to sha256 `390d24da1207c5ee91cdb89e4ff8b429f1d34fe91e0e882fc8dc601d6c217007` before the change and to
the SAME hash in two independent runs after it; `diff -u` against the before file is EMPTY. Volatile
fields (UUIDs, `kgf:`, `res_`, `ev1:`, ISO timestamps) are masked, and the masking method was itself
validated by two before runs agreeing.

PASS — sizes under the ceiling: `compile-chunks.ts` 352 effective (was 398), `compile-lint.ts` 59,
`compile-stages.ts` 85.

PASS — `gates:static` exit 0 (tsc 7.5s, typecheck:tests 19.5s, typecheck:kg 8.8s, lint 15.7s with no
regression, fallow:kg 1.9s, fallow:ci 4.2s VACUOUS). `build` exit 0 in 9.1s.

CENSUS — 1202 collected files / 8469 collected tests against a baseline of 1206 / 8467. Tests +2 is
exactly this pin: one content case removed, three dependency cases added. Files −4 is a MEASUREMENT
artifact, not a loss: four env-gated `describe.skipIf` files (`aks-gateway`, `ingest-gateway`,
`pages-gateway`, `hatch-worker-env-probe`) were collected in the baseline only because that run had
their gate variables open. Collected-but-untracked is EMPTY, so no test file was added.

GAP, recorded rather than papered over. The deleted content pin carried TWO claims. The first — who the
seam depends on — is now asserted structurally, by the three dependency assertions. The second — the
ORDER of the phases, and that the refusal sits before tx2 — is no longer asserted structurally, and S7's
fallback was taken: delete rather than re-pin source text. It remains proven BEHAVIOURALLY, by unedited
assertions: the engine is never called with a transaction open (`openAtCall toEqual([0])`), and an
`assessed` outcome that persisted a finding can only exist if tx1 COMMITTED, because the assessment reads
the committed change set in its own transaction and a rolled-back row would leave it nothing to assess.
A pin that cannot assert a property is decoration; this one half could, and half could not.

`fallow:ci` was VACUOUS on the uncommitted tree — exit 0 comparing nothing, because
`merge-base(main, HEAD)` was HEAD. Re-run after the commits; recorded in L12.

L12 — COMMITS, and the post-commit re-run. The document is committed as 54166853 and the structural
change as ce7b1db2. `fallow:ci` was vacuous before those commits (merge-base was HEAD, so it compared
nothing); re-run afterwards it reports: Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since main (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)

L13 — REBASE onto a moved main, and the evidence RE-TAKEN on the new base.

The branch was cut at `a36af3a2`. Main moved twice, to `4bdc9fe4` — twelve commits, among them the
retirement filter that splices `retirementClause` into the core graph reads. The file intersection was
stated as evidence BEFORE the replay: `git diff --name-only a36af3a2..4bdc9fe4` (35 files) against
`a36af3a2..HEAD` (5 files), reconciled with `comm -12` = EMPTY. Main did touch the ingest route
(`routes/ingest/request.ts`, `routes/ingest/stack-totals.ts`) and the `core/lint/` directory (the four
deterministic rules), but no file this branch touches.

The replay was clean: no conflict of any kind, no `--skip`, no `-X`, no amend. All three commits
replayed with identical patch-ids (`bfa363f3`, `07f75780`, `9580fce0`), so the content is byte-identical
and only the base moved: `54166853` -> `61d76ec5`, `ce7b1db2` -> `bac98c3e`, `e7dcfe21` -> `9b95fc5f`.

Post-replay, measured on the new base and reported separately from the pre-rebase runs: `gates:static`
exit 0, all six gates ok (tsc 8.4s, typecheck:kg 9.5s, typecheck:tests 21.3s, fallow:ci 3.0s,
fallow:kg 1.3s, lint 15.3s). `fallow:ci` is NOT vacuous on this base: it compared the real delta against
local main and reported "0 dead-code, 0 complexity, 0 duplication introduced since main". `build` exit 0.

The row dump was RE-TAKEN on THREE trees, because the earlier hash was measured against a base that no
longer exists and main's retirement filter edits exactly the reads this scenario exercises: BEFORE
`a36af3a2`, MAIN `4bdc9fe4` WITHOUT this change, OURS `9b95fc5f` WITH it. All three normalize to the SAME
sha256, `390d24da1207c5ee91cdb89e4ff8b429f1d34fe91e0e882fc8dc601d6c217007`, and two independent OURS runs
agree. So the hash did not move, and that is ATTRIBUTED rather than assumed: the three-way equality says
the delta is zero, which is a stronger statement than our change being invisible against the old base
alone — main's clause is spliced into the deterministic rules and the neighbourhood read, and this
scenario's rows pass through them unchanged. The 108-file / 525-test contradiction+ingest surface is
green on the rebased tree (exit 0, 0 failed, 0 skipped), and the invariant holds: 4 transactions, `[0]`
open at the billed call, exactly one billed request.

One measurement note kept for the record: MAIN's first dump run used a symlinked `node_modules` and broke
`test/artifact/bundle-engine.test.ts` on `@repo/kg` resolution; re-measured with a real copy of the
`node_modules` trees and a forced rebuild, it normalized to the same hash. The methodology was fixed, the
result did not depend on it.

L14 — TWO RULINGS recorded, and both are about NOT doing something.

(a) F4 — the five test files whose comments cite now-stale `compile-chunks.ts` line numbers — is ACCEPTED
DEBT, deliberately not fixed. The load-bearing evidence of this slice is that the ONLY test file
differing is the authorised pin; editing five files for five comment numbers would destroy that evidence
in order to buy accurate citations. Line numbers in this repository are commit-anchored, so they rot by
design: the citation was true when written, and no assertion reads it.

(b) The third new file, `routes/ingest/compile-stages.ts`, is accepted although it was not enumerated in
the allowed edit surfaces in advance. S8's extract-first remedy authorised extraction and this IS that
remedy applied: the phase bodies alone took `compile-chunks.ts` to 429 effective lines against a limit of
399, and the extraction is the reason the ceiling file SHRANK to 352, not the reason it grew. The rule
this establishes: an extraction that was not pre-enumerated is acceptable when it makes the ceiling file
smaller, and unacceptable when it is a way to avoid extracting.
