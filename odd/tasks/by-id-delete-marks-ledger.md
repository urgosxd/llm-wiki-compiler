# by-id-delete-marks-ledger

Feature: the row-scoped by-id delete must leave the same wiki-ledger retraction mark the locator delete leaves.
Branch: `test/by-id-delete-regression-pins` — renamed from `fix/delete-by-id-marks-ledger`, the rename and its reason recorded in L4 — base commit `5f0bc4eb`.
It is **not** a fix: these are regression pins over behaviour that already exists at `5f0bc4eb` — the by-id sole-row delete already writes the ledger's retraction mark (`packages/api/src/host/api-source-retraction.ts:490`) — and the real gap is that no test pinned the by-id form's compile-job tuple, so a regression *back* to the unmarked behaviour would have gone uncaught.

## Specs

**S1** — The behaviour that actually exists, at `5f0bc4eb`. The by-id form **did** reach `markSourceRetracted` at `packages/api/src/host/api-source-retraction.ts:490` already at `5f0bc4eb`: it reaches it whenever the named row is the only row on its `storage_path`, because `rowScopedId` is `undefined` in exactly that case (`:456`) and the `else` branch at `:483-490` then runs the path-wide delete (`forgetDocumentRows`, `:484`) followed by the mark (`:490`). The "the retraction mark is not touched here" comment at `:477-481` governs only the `rowScopedId !== undefined` branch (`:471-482`), i.e. the shared-path case, where another live row still holds the path and reporting the source as retracted would be a lie. Therefore, for the sole-row id form, the deleted bucket is **not** empty, the `finalizeNothingToCompile` guard at `packages/wiki/src/compiler/index.ts:1236-1241` (condition `buckets.toCompile.length === 0 && buckets.deleted.length === 0` at `:1236`, `return await finalizeNothingToCompile({...})` at `:1237-1240`) is **not** reached, and the page **is** marked.

  > **As first written — FALSIFIED, kept visible rather than erased; see L3.** Struck through, not deleted, so the error stays on the record:
  >
  > ~~The defect: `api-source-retraction.ts:452-463` — the row-scoped by-id branch carries an explicit comment that **the wiki ledger's retraction mark is not touched**. Detection computes its deleted bucket from rows where `retracted_at is null` (`wiki.source_compile_state` diffed against the live ledger). So the by-id form removes the `stack_documents` row, leaves the ledger clean, yields an **empty deleted bucket**, the guard at `packages/wiki/src/compiler/index.ts:1236` returns `finalizeNothingToCompile`, **no marking runs, and the page keeps serving.**~~

**S2** — **The form we added can silently disable the very marking we just proved works.** That is the whole reason to fix it.

**S3** — The by-id form must write **the same retraction mark the locator form writes**, for the same reason, for the row it deleted.

**S4** — The rule as implemented, at `5f0bc4eb`. One measured fact splits the two cases before any row is deleted: `rowScopedId = source.rowsForPath > 1 ? source.documentId : undefined` (`packages/api/src/host/api-source-retraction.ts:456`). Sole row on the `storage_path` → `rowScopedId` is `undefined` → the `else` branch at `:483-490` deletes path-wide (`forgetDocumentRows`, `:484`) and writes `markSourceRetracted` (`:490`, defined at `packages/wiki/src/dimensions/wiki/source-documents-store.ts:337-353`), which sets `retracted_at` on `wiki.source_documents` for that `source_identity` — so the ledger records a retraction per PATH (`source`) while the id form deletes ONE ROW. Another live row still shares the path → `:471-482` deletes that one row (`deleteDocumentRow`, `:482`) and `:457-463` builds `notCleaned`, published at `:380-391` as `{ table, source, rows, reason }` — so the shared path is both unmarked **and** disclosed, and no path-level retraction is asserted for a loss that did not happen.

**S5** — **Two forms must never disagree silently about a table.** If you conclude the shared-path case cannot be marked **or** disclosed from that path, **that is a finding** — say so plainly and say what would be needed; do not ship a quiet disagreement.

**S6** — Required evidence 1, **By-id delete, sole row on the path:** `buckets.deleted` is **non-empty**, the derived page **loses its last owner**, and it **carries its mark**. Print the literal job `stage`/`status`/`message` and the page row's mark.

**S7** — Required evidence 2, **By-id delete, two rows sharing the path:** the survivor's page is **not orphaned**, the survivor is still `live` and still addressable, and the response **discloses** that nothing was marked — with the literal body.

**S8** — Assert every observable effect, check through the public interface, never internal storage.

**S9** — Test-first: **observe RED** for case 1 (it must fail on `5f0bc4eb` because the bucket is empty), and report the RED verbatim.

**S10** — Scope: the retraction route, the ledger mark, and their tests. **Not** the panel, **not** the two advisories from the previous unit (`finalizeNothingToCompile` under-report and the structurally anchored stage assertion — both are written down and are out of scope tonight), **not** a refactor, **not** `docs/`.

**S11** — **Write results to `BY-ID-MARKS-LEDGER.log` in your worktree root as you obtain them.**

**S12** — Run `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `pnpm run lint`. **Do not run the full suite** — CI is the gate of record; say so.

**S13** — **No push.** Commit on the branch.

## Tasks
- [ ] T0 — S10 — author this document and its Engram mirror — route: gentle-ai-worker — surfaces: `odd/tasks/by-id-delete-marks-ledger.md` — commit: tip of test/by-id-delete-regression-pins (sha in the delivery report)
- [x] T1 — **done** — S6, S7, S8, and the corrected S1 and S4 (behaviour as it exists at `5f0bc4eb`; S9 is referenced as unattainable — see L2) — pins first: add the two by-id evidence tests with their literal bodies, and record that **no RED was observable** and why (see L2/L3: the bucket is not empty at `5f0bc4eb`, so S9's required failure cannot occur). Both pins **passed on their first run**: 2 tests, 2 passed, no failing execution to quote, and none fabricated — `L2`/`L3` are why the required RED cannot exist — route: gentle-ai-worker — surfaces: the retraction-route test file(s) — commit: tip of test/by-id-delete-regression-pins (sha in the delivery report)
- [x] ~~T2~~ — **dropped**, no work — S3, S4, S5 — the behaviour it would have changed already exists at `5f0bc4eb` (`packages/api/src/host/api-source-retraction.ts:483-490` marks the sole-row path; `:471-482` with `:380-391` discloses the shared-path case), so there is no source change to make — route: none — surfaces: none — commit: none
- [x] T3 — **evidence and checks done; the commit is the only remaining step** — S11, S12, S13 — evidence and close, reduced to the regression pins: both literal bodies and their terminal tuples are written down in `L6` (the log file `BY-ID-MARKS-LEDGER.log` was transcribed there and then deleted — an untracked file at the root is a lost file), the three checks (`pnpm exec vitest related <changed files>`, `tsc --noEmit`, `pnpm run lint`) are run by the verification sibling and reported in the delivery report rather than in this document, and then one commit on `test/by-id-delete-regression-pins` stating plainly that it guards existing behaviour — route: gentle-ai-worker — surfaces: `odd/tasks/by-id-delete-marks-ledger.md` — commit: tip of test/by-id-delete-regression-pins (sha in the delivery report)

## Log

**L1** — original request, verbatim in full:

# The by-id delete must leave the same mark the locator delete leaves

Base: `fix/delete-compile-claims-reconciliation` @ `5f0bc4eb`. Branch `fix/delete-by-id-marks-ledger`.

## The defect we introduced
`api-source-retraction.ts:452-463` — the row-scoped by-id branch carries an explicit comment that **the wiki ledger's retraction mark is not touched**. Detection computes its deleted bucket from rows where `retracted_at is null` (`wiki.source_compile_state` diffed against the live ledger). So the by-id form removes the `stack_documents` row, leaves the ledger clean, yields an **empty deleted bucket**, the guard at `packages/wiki/src/compiler/index.ts:1236` returns `finalizeNothingToCompile`, **no marking runs, and the page keeps serving.**

**The form we added can silently disable the very marking we just proved works.** That is the whole reason to fix it.

## The fix, minimal — and the one structural fact that must not be skipped
The by-id form must write **the same retraction mark the locator form writes**, for the same reason, for the row it deleted.

**But the ledger records a retraction per PATH (`source`), while the id form deletes ONE ROW.** So:
```
the deleted row was the LAST live row on that storage_path
  → write the retraction mark, exactly as the locator form does
another live row still shares that storage_path
  → DO NOT mark: a path-level retraction would assert a loss that did not happen
    and would orphan pages still owned by the survivor
  → and DO NOT be silent about it: disclose it, in the response member
    that already exists for exactly this (notCleaned) or one shaped the same way
```
**Two forms must never disagree silently about a table.** If you conclude the shared-path case cannot be marked **or** disclosed from that path, **that is a finding** — say so plainly and say what would be needed; do not ship a quiet disagreement.

## Required evidence — tests, and they must print literals
1. **By-id delete, sole row on the path:** `buckets.deleted` is **non-empty**, the derived page **loses its last owner**, and it **carries its mark**. Print the literal job `stage`/`status`/`message` and the page row's mark.
2. **By-id delete, two rows sharing the path:** the survivor's page is **not orphaned**, the survivor is still `live` and still addressable, and the response **discloses** that nothing was marked — with the literal body.

Assert every observable effect, check through the public interface, never internal storage.

## Method and scope
- **Test-first: observe RED** for case 1 (it must fail on `5f0bc4eb` because the bucket is empty), and report the RED verbatim.
- **Scope:** the retraction route, the ledger mark, and their tests. **Not** the panel, **not** the two advisories from the previous unit (`finalizeNothingToCompile` under-report and the structurally anchored stage assertion — both are written down and are out of scope tonight), **not** a refactor, **not** `docs/`.
- **Write results to `BY-ID-MARKS-LEDGER.log` in your worktree root as you obtain them.**
- Run `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `pnpm run lint`. **Do not run the full suite** — CI is the gate of record; say so.
- **No push.** Commit on the branch.

## Report
What marks what, with `path:line`. Diff size and branch sha. The literal `stage`/`status`/`message` and the literal response bodies for both cases, before and after. Whether the shared-path case is markable, disclosed, or a named finding. Every check with its scope. Anything not established → `unknown`. A **Risk** line per the repository's high-risk list.

**L2** — Manager decision. The premise this feature was opened on was corrected against byte-exact source at `5f0bc4eb` (`packages/api/src/host/api-source-retraction.ts:456`, `:457-463`, `:471-482`, `:477-481`, `:483-490`, `:490`), so the quoted decision below supersedes S1's first wording:

> the by-id sole-row form DOES call markSourceRetracted at api-source-retraction.ts:490; :477-481 is scoped to rowScopedId !== undefined, i.e. the shared-path branch only; S1 as written is FALSE and the required change is the guard, not the mark

**L3** — Falsification, and the open question it leaves behind. The previous unit's `unknown` shape — *"the row-scoped by-id delete does not touch the ledger, so the bucket is empty and nothing is marked"* — is **FALSIFIED** by byte-exact source at `5f0bc4eb`: `packages/api/src/host/api-source-retraction.ts:456` (`rowScopedId = source.rowsForPath > 1 ? source.documentId : undefined`), `:471-491` (with `:483-490` the marking branch, `markSourceRetracted` at `:490`), and `:477-481`, the "not touched here" comment, scoped to `rowScopedId !== undefined`. Because that shape is refuted, **the human's original symptom — the page still serving after the delete — remains UNEXPLAINED**. It is **not** attributable to this route. **An unexplained symptom is not a closed one.** Recorded here as an open question, and deliberately not answered here: what makes the page keep serving, if not this route? No answer is asserted in this document and none may be guessed into it.

**L4** — Manager naming decision. The branch is renamed to `test/by-id-delete-regression-pins`, cut from `5f0bc4eb`. The commit must state plainly that it guards existing behaviour, and no `fix(api)` prefix may be used on a change that fixes nothing. The unit's value is now the regression pins: the by-id job tuple was genuinely unpinned, so a future regression *to* the described defect would go uncaught.

**L5** — The citation error, and the control that caught it. One entry, because the error and the thing that stopped it are the same lesson.

**The correct citation.** The `finalizeNothingToCompile` guard is at `packages/wiki/src/compiler/index.ts:1236-1241`: the condition `if (buckets.toCompile.length === 0 && buckets.deleted.length === 0) {` at `:1236`, `return await finalizeNothingToCompile({` at `:1237` with its arguments through `:1240`, and the closing `}` at `:1241`. Resolved and confirmed by opening the file.

**The path that never existed.** `packages/compiler` does not exist in this tree and never existed in its history. Read-only checks, exact:

```
$ ls -1 packages/
api
foundation
llmwiki-kg
wiki

$ git ls-files | grep -c '^packages/compiler/'
0

$ git log --all --oneline -- packages/compiler
(empty)
```

**How the error travelled.** The Lead asserted the non-existent `packages/compiler/src/index.ts:1235-1238` to the Manager, taken from an unverified explorer handoff; the Manager's original path was correct. The error travelled one hop — explorer handoff, then Lead assertion — and was accepted without being resolved: nothing in the chain opened the path it named. The range was wrong too, and in a way that shows it: at the real path the condition sits at `:1236`, so an opening line of `1235` matches nothing, and a closing line of `1238` stops short of the `return` at `:1237-1240` and its `}` at `:1241`.

**The control that worked was an agent's refusal.** Told to cite `packages/compiler/src/index.ts`, the worker refused to cite a path it could not open, and cited what it could resolve instead. Not a review, not a checklist, not a second reader: a refusal. That refusal is the only reason this document is not wrong. The mechanism worth keeping is exactly that shape — a citation is a claim that the path was opened, so a path you cannot open is not citable no matter who asserted it, and the correct response to an unresolvable citation is to say so and cite the resolvable thing, not to carry the number forward.

**L6** — Evidence, committed here because an untracked file at the root is a lost file. Transcribed from `BY-ID-MARKS-LEDGER.log` (S11) before that file was deleted. Every literal below is copied out of that log; none is inferred and none is `unknown`.

The command that produced them:

```
pnpm exec vitest run packages/api/src/host/api-source-retraction-document-id-marks.test.ts
```

The log holds two runs of that one command. Verbatim pass lines, first run:

```
 ✓ packages/api/src/host/api-source-retraction-document-id-marks.test.ts (2 tests) 2219ms
   ✓ the id form's ledger mark, when it names the ONLY row on the path (S6, S8) > marks the source retracted and lets detection orphan the page it alone owned  1250ms
   ✓ the id form's disclosure, when a sibling still holds the path (S7, S8) > keeps the survivor live and addressable, and discloses that nothing was marked  968ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
```

Verbatim pass lines, re-run:

```
 ✓ packages/api/src/host/api-source-retraction-document-id-marks.test.ts (2 tests) 2425ms
   ✓ the id form's ledger mark, when it names the ONLY row on the path (S6, S8) > marks the source retracted and lets detection orphan the page it alone owned  1414ms
   ✓ the id form's disclosure, when a sibling still holds the path (S7, S8) > keeps the survivor live and addressable, and discloses that nothing was marked  1010ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
```

The first run printed the DELETE answers and the job tuples; the `case-N-marks` lines appeared in the re-run, which the log records as identical in semantics and in every literal apart from minted uuids and job ids. The case literals below are therefore transcribed from the re-run. The log's own prose tables abbreviate the scratch path as `<scratch root>/gamma.md`; the re-run literal line carries the full path, and that full path is what is written here, so nothing is filled in from inference.

**Case 1 — by-id delete, the only row on its `storage_path` (S6).** One seeded `stack_documents` row on `<scratch root>/gamma.md`, a real `POST /api/ingest` with `compile: true` (which writes the `wiki.source_compile_state` row and the derived page), then `DELETE` by that row's document id. Literal observed values:

- DELETE response status: `202`
- DELETE response body: `{"deleted":"bf2eba6a-581e-4045-992b-4862187895af","jobId":"ing_01M8X687PX59C4K00ZJZVDADQ5"}`
- compile job `stage`: `embeddings`
- compile job `status`: `succeeded`
- compile job `message`: `Reconciled the wiki after the source was deleted: orphaned gamma.md.`
- compile job `progress`: `null`
- live listing `GET /stacks/:stackId/sources` for the identity: `[]`
- ledger state for the identity: `retracted`
- `wiki_status.orphanedPages`: `["gamma"]`
- `/api/pages` slugs: `["gamma"]`

**Case 2 — by-id delete, two rows sharing one `storage_path` (S7).** One seeded row, a real compiled ingest of the same identity, then a SECOND seeded row on that same `storage_path` (proven non-vacuous before the delete: two rows for the identity), then `DELETE` by the second row's document id. Literal observed values:

- DELETE response status: `202`
- DELETE response body: `{"deleted":"512567ce-4121-4c1d-8f0e-086ef6599a87","jobId":"ing_01M8X688SSDR50HCFGE40G1APE","notCleaned":[{"table":"wiki.kg_extracted_chunks","source":"/tmp/gplVAdJq/by-id-marks-shared-fxyeUh/gamma.md","rows":0,"reason":"the chunk ledger is keyed by (stack_id, source, content_hash) and carries no document row id, so the marks of one row cannot be separated from the surviving row's; they are left in place"}]}`
- `notCleaned[0].table`: `wiki.kg_extracted_chunks`
- `notCleaned[0].source`: `/tmp/gplVAdJq/by-id-marks-shared-fxyeUh/gamma.md`
- `notCleaned[0].rows`: `0`
- `notCleaned[0].reason`: `the chunk ledger is keyed by (stack_id, source, content_hash) and carries no document row id, so the marks of one row cannot be separated from the surviving row's; they are left in place`
- compile job `stage`: `embeddings`
- compile job `status`: `succeeded`
- compile job `message`: `Nothing to mark: no page lost its last source, so the wiki already matched the removal.`
- compile job `progress`: `null`
- `wiki_status.orphanedPages`: `[]`
- `/api/pages` slugs: `["gamma"]`
- the surviving row in the live listing, complete: `documentId` `cd251c14-c5bf-481c-aae6-c4a0c66d02c4`, `storagePath` `/tmp/gplVAdJq/by-id-marks-shared-fxyeUh/gamma.md`, `sourceIdentity` `/tmp/gplVAdJq/by-id-marks-shared-fxyeUh/gamma.md`, `state` `live`
- ledger state for the identity: `ingested`
- follow-up `DELETE` of the survivor by that published `documentId` — status `202`, body `{"deleted":"cd251c14-c5bf-481c-aae6-c4a0c66d02c4","jobId":"ing_01M8X6896W2C3SERX4H2GP9VCH"}` — the survivor stayed addressable after the delete that disclosed it had not been marked.

The log records why `notCleaned[0].rows` is `0`: this Stack runs the wiki dimension alone, so the compiled ingest recorded no `wiki.kg_extracted_chunks` rows for the source and zero is the honest count. The disclosure does not depend on the count — it is emitted whenever the path is shared, and the test pins `rows` to the ledger count read immediately before the delete, so a Stack that does hold chunk marks is covered by the same assertion.

The observation that survives the case where silence would have been easiest: **a path holding zero chunks still discloses — `rows: 0` with the reason spelled out — and the job reports `Nothing to mark: no page lost its last source, so the wiki already matched the removal.`** It does not go quiet because there was nothing to count.

**L7** — The pre-commit gate blocked the commit on a duplication finding in the NEW test file alone. Recorded because the block, the decision it forced, and the decision NOT taken are the substance of this entry.

The gate, run before the commit over the two staged paths:

```
Fallow CI: 0 dead-code, 0 complexity, 1 duplication introduced since 7d7860e141057e8d0fd346e89c9fd245f7620c08 (verdict warn; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)
```

Its clone group, from `./node_modules/.bin/fallow --root . audit --gate new-only` (the run the failing message points at for locations):

```
     12 lines  2 instances
    packages/api/src/host/api-source-retraction-both-dimensions.test.ts:288-299
    packages/api/src/host/api-source-retraction-document-id-marks.test.ts:171-182
```

The duplicated window was the local `pageSlugs` helper: five code lines plus docstring, matched token-normalized against the sibling suite's own `pageSlugs`. `pnpm exec fallow fix --dry-run` was not applicable — it offered only export removals in `packages/wiki/*` and `packages/api/src/host/wiki-hold-path-proof.fixtures.ts`, nothing inside this file — so the fix is manual. **The gate was not bypassed**: no `--no-verify`, no edit to `eslint-baseline.json` or any fallow baseline, no gate reconfiguration, and no assertion dropped to make the finding disappear.

**The decision.** Dedupe **inside the new test file only**. The staged set stayed exactly the two paths it was (`odd/tasks/by-id-delete-marks-ledger.md`, `packages/api/src/host/api-source-retraction-document-id-marks.test.ts`): `retraction-harness.ts` untouched, `api-source-retraction-both-dimensions.test.ts` untouched, every other file untouched. The sibling suite's clone is inherited debt, not this unit's to absorb, and widening the stage to three paths to name it was refused.

**The waived figure.** The earlier "the test file's full 299 lines must be in the commit" was the Lead's own acceptance detail, not a requirement from the Manager, and it is waived. The line count moved (299 → 309) because consolidating four helpers into one raised the docstring and interface cost slightly. What did not move is any assertion or any literal: the `stage`/`status`/`message`/`progress` values, both DELETE bodies, `notCleaned` and its `reason` string, `orphanedPages`, the page slugs, the ledger states and the survivor's published fields are byte-identical to `L6`. Every stdout label is unchanged too, so `L6`'s quoted `case-N-marks` lines still read the same.

**The construct that replaced it.** Four single-purpose local helpers (`orphanedPages`, `pageSlugs`, `listedFor`, `ledgerState`) became ONE `readSurfaces(world, identity): Promise<Surfaces>`, which reads the same four public surfaces in one round — the `wiki_status` MCP tool for `orphanedPages`, `GET /api/pages` for the served slugs, `GET /stacks/:stackId/sources` narrowed to the one `storage_path`, and `sourceRetractionState` for the ledger mark — and returns them as one record. Both cases call it, and a new `Surfaces` interface names what a pin is allowed to read. The `pageSlugs` window is gone by construction, not by renaming: the file no longer contains a fetch-pages-then-map helper at all. This is a different construct, and the gate is the judge — it does now pass.

Verdict after the change:

```
Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since 7d7860e141057e8d0fd346e89c9fd245f7620c08 (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)
```

The three checks, re-run after the change:

```
$ pnpm exec vitest run packages/api/src/host/api-source-retraction-document-id-marks.test.ts
 Test Files  1 passed (1)
      Tests  2 passed (2)

$ pnpm run fallow:ci
Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since 7d7860e141057e8d0fd346e89c9fd245f7620c08 (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)

$ pnpm exec tsc --noEmit
(no output, exit 0)
```
