# wiki-medium-only — the wiki dimension cannot block

LARGE feature on branch `feat/wiki-medium-only`. Establishes the human's rule that the wiki dimension has no `HIGH` tier, and that only a `HIGH` finding — which exists only in the KG — can block an ingest. Carries `item 1` (stored human justifications) and `item 3` (a served endpoint contract).

Read this document up to and including `## Log` before writing code. Report which `S#` your task covered.

## Specs

**S1 — Remove the wiki `HIGH` tier and the wiki blocking path.** `coordinator.ts` must not carry a branch that can refuse on a threat. **Where a construct is shared with the KG, do not delete the shared part** — `Threat`, `LintVerdict` and `LintDecision` live in `packages/foundation` and the KG still needs them. **Say precisely what you removed and what you kept, with `path:line` for each.**

**S2 — Do not delete the questions flow; re-home it.** The human asked for the flow: block, ask, justify, or reject. **Under this rule it belongs to the KG, whose refusal already throws inside the ingest transaction.** **So `/preview` and the resolution surface must be reachable from a KG refusal, or removed with the gap named.** **Deleting the endpoint and leaving no questions flow is acceptable ONLY if you state that the human's UI loses the step — because they asked for it.** **Prefer re-homing: the preview is keyed by a token today and the KG produces a refusal rather than a token; make the KG produce the token or declare why it cannot.**

**S3 — If you delete stored resolution records, that is `item 1`.** A migration that drops a table deletes human justifications that may already exist. **State whether the table is empty in practice, and if it is not, do not drop it — deprecate it and keep the rows.** **A justification a human wrote is not test data.**

**S4 — The wiki linter must still run and still report.** Removing `HIGH` from wiki must not remove the linter. **A parallel unit is wiring `classifyThreats` so the wiki lint executes in production; coordinate by keeping the findings path and removing only the blocking branch.** **If your change conflicts with that, stop and report the `path:line`.**

**S5 — `MEDIUM` never blocks, pinned by observable effect.** An ingest whose only findings are `MEDIUM` succeeds and writes its rows. **That pin must exist after this change and must fail if anyone reintroduces a blocking branch.**

**S6 — Removing a served endpoint is `item 3`.** Name every consumer you find (`grep` for the path in `packages/`, `test/`, `docs/`, `scripts/` and quote the commands), and name every one you cannot find. **A contract removed on the strength of "nothing uses it" needs the grep that proves it.**

**S7 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. **No `--no-verify`, no `HUSKY=0` — if either is used, report it as a violation.** **One gate run at a time.** Gate of record: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, **nothing committed after the gate**. Base `60b34453` = **1100 passed + 5 skipped files / 8061 passed + 12 skipped tests**. Account for every delta per test file with its count, say which half is git-verified, **and name the base you measured from.**

**S8 — This change moves lines, so it falsifies citations.** Audit every `path:line` citation into the files you touch, by reading the cited construct — **not by applying an offset**. **A prior unit measured 104 drifted versus 10 wrong-from-birth across two documents; arithmetic reproduces the drift and hides the original error.** **Report the pins' verdicts and, separately, which claims you verified by reading.**

## Tasks

_Deliberately unmarked: the commit SHAs are derivable from `git log`, and a commit after the gate of record would invalidate the record it is meant to record. The next unit that touches this document records them._

- **T1** — Provenance gate at the findings fold: a wiki-origin finding is ineligible to form a blocking verdict; a KG-origin `HIGH` still blocks. Link: S1, S4. Route: `gentle-ai-worker (in flight)`. Commit: _pending_.
- **T2** — Pins by observable effect: a `MEDIUM`-only ingest succeeds and writes its rows; a wiki-origin `HIGH` reaching the fold does not block. Link: S5. Route: `gentle-ai-worker (in flight)`. Commit: _pending_.
- **T3** — Pending-resolution surface: re-home `/preview` + justify/reject to a KG refusal, or remove it and name the lost UI step. Link: S2, S6. Route: `gentle-ai-worker`. Commit: _pending_. **Keep the surface unchanged; pin reachability by execution (kg-origin HIGH yields pending.token and a 200 preview).**
- **T4** — Pending-resolution store: measure real occupancy, then deprecate without deleting rows. Link: S3. Route: `gentle-ai-worker`. Commit: _pending_. **Keep every row; keep the writer live; NO deprecation. Satisfied by not deleting.**
- **T5** — Citation audit by reading the cited construct in every touched file. Link: S8. Route: `gentle-ai-verify`. Commit: _pending_.
- **T6** — Gate of record `turbo run test --filter=//` with per-file delta accounting against base `60b34453`. Link: S7. Route: `gentle-ai-verify`. Commit: _pending_.

## Log

**L1 (human's requirement, verbatim):** *"wiki solo tiene medium tier, no HIGH, y solo HIGH puede bloquear."*

**L2 (assignment):** LARGE tracked feature. `item 1` + `item 3`. Do not push, do not merge. The wiki dimension cannot block; its findings are `MEDIUM` or `LOW`; a `HIGH` finding blocks and `HIGH` exists only in the KG. Unreachable blocking code is the defect being removed, not left dormant.

**L3 (measured, corrects the assignment's premise for S1):** `packages/wiki/src/dimensions/coordinator.ts` is **not** wiki-only. `packages/wiki/src/dimensions/activation.ts:90` declares `KNOWN_DIMENSIONS = ["wiki", "kg"]`, and `packages/wiki/src/dimensions/coordinator.ts:714` folds `[...fold.classifierFindings, ...reported]` — findings from **both** dimension runs — into the single verdict producer `packages/foundation/src/lint-verdict.ts:116`, whose whole decision is `findings.filter((finding) => threatOf(finding) === "HIGH")`. `packages/wiki/src/linter/types.ts:34` shows `LintResult` carries no `dimension` field, so the fold cannot tell a wiki finding from a KG one. Therefore deleting the refusal branch does not remove "the wiki blocking path" alone: it removes the KG dimension-run's only blocking route through `ingestDimensions`. Per S1's own guard, the shared part stays and the edit becomes a provenance gate.

**L4 (measured, corrects the assignment's premise for S3):** there is no resolutions table and no migration to drop. The store is filesystem JSON written by `packages/wiki/src/services/resolution/pending-store.ts` under `.llmwiki/pending-resolutions` (`packages/wiki/src/utils/constants.ts:469`). Deleting the directory is still `item 1`: it destroys human justifications. Rows are therefore kept and the writer deprecated, never removed.

**L5 (open decision, blocks T3/T4):** S2's preferred outcome — re-home the preview to a KG refusal — is not free. The token is minted only by `packages/wiki/src/services/resolution/pending-store.ts:415` via the wiki-supplied `holdForReview` hook, and the KG refuses with a different error, `IngestBlockedByVerdict`, thrown at `packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:347-359` inside its own transaction. A KG refusal carries no `res_` token and the KG cannot mint one without a `kg → wiki` import, which `pnpm run lint` forbids. Priced before deciding.

**L6 (Manager ruling on S1):** the S1 correction was accepted; the brief was wrong. Provenance must be **structural** — a dimension field added **at the point where each dimension's run produces its findings, not at the fold**. **Never infer provenance by matching `kg.*` or a rule-name prefix**: wiki and KG already collided on rule ids `A6`/`A7`/`A8`, and a provenance value that can be guessed wrong is worse than none. `Threat`, `LintVerdict` and `LintDecision` in `packages/foundation` stay untouched.

**L7 (Manager ruling on S2):** the token-minting seam moves to `@repo/foundation` — **not** a wiki store used by the KG, and **not** a second store. The boundary forbids `kg -> wiki` and `wiki -> kg` both ways, so a shared seam is the only place the two can meet, exactly as `contradictionKey` already does. Publish minting/reading there and wire both dimensions to it. The shared seam is the default; deleting the surface is the fallback, not the reverse.

**L8 (Manager ruling on S3):** keep every row; deprecate the writer. Filesystem JSON at `.llmwiki/pending-resolutions` is still `item 1` — **a human justification is not test data.** That sentence belongs verbatim in the risk line of the task that touches the store.

**L9 (Manager ruling on S4):** the parallel `classifyThreats` unit's findings will report and never block; that is the rule working, not a conflict. No coordination around it.

**L10 (measured, prices L7):** the re-home is **not** cheap as written. (a) `packages/api` does not mount the KG ingest route at all: `packages/api/src/host/api.ts:79` serves `/api/ingest` from `@repo/wiki/ingest-service` only, and the KG's `IngestBlockedByVerdict` is thrown locally at `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:336` with no api-side catcher. (b) `resolutionKeys` and `evidenceFingerprints` are not derivable from `KgIdentifiedFinding`: they come from `contradictionKey` over `LintResult.contradiction` in `packages/wiki/src/linter/contradiction-key.ts`, which the KG finding shape (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:117`) does not carry. Building the foundation seam therefore means moving the store **and** re-deriving the key per dimension — a multi-package change across foundation, wiki, api, kg, OpenAPI and the parity pins — for a flow that still cannot fire until a KG rule emits `HIGH` (`findings.ts:108-117`: no production KG rule declares one).

**L11 (open, unverified — decides L7):** the mint may already be KG-reachable without any seam move. `holdForReview` runs inside `packages/wiki/src/dimensions/coordinator.ts` when the fold yields `review`, and that fold includes the `kg` dimension run (`activation.ts:90`). **If the wiki `kg` dimension adapter preserves `threat` into `LintResult`, then a KG-origin `HIGH` already mints a token**: `IngestBlockedByThreat` carries `pending`, `packages/api/src/host/api-resolutions.ts:129` answers 409, and `/preview` is reachable from a KG refusal with no foundation move and no `kg -> wiki` import — the provenance gate makes every minted token KG-origin by construction. To be verified by reading the `kg` dimension adapter once T1 stops writing in `packages/wiki/src/dimensions/`. If true, T3 shrinks to keeping the surface and documenting reachability, and T4 becomes "keep every row, keep the writer live" rather than deprecation.

**L12 (measured, S3 closed):** the pending-resolution store is **empty in practice in both roots**. This worktree has no `.llmwiki/` at all; the primary clone at `main` @ `60b34453` has `.llmwiki/` but **no** `pending-resolutions/` subdirectory — 0 records, 0 decided. No production rule in either package sets `threat:` at all (`grep -rnE "^\s*threat:\s*"` over `packages/wiki/src`, `packages/llmwiki-kg/ts/src`, `packages/foundation/src`, tests excluded → nothing), and `review` verdicts come only from `packages/foundation/src/lint-verdict.ts:117`, so `holdForReview` (`service.ts:247` via `service.ts:563`) can never fire today. Nothing is deleted from the store regardless; the risk line stays "a human justification is not test data".

**L13 (measured, L11 answered — branch one, the surface is LIVE):** the `kg` dimension adapter **preserves `threat`**. `packages/wiki/src/dimensions/kg/index.ts:870-886` `portFindings` maps `KgIdentifiedFinding[]` into the wiki `LintResult`; `:877` is `...(finding.threat === undefined ? {} : { threat: finding.threat })`. It omits `contradiction` entirely, and `packages/wiki/src/dimensions/review-hold.ts:147-148` falls back on a missing contradiction: `if (stamped.contradiction === undefined) return stamped.id;`. So a KG-origin `HIGH` yields non-empty `resolutionKeys` and a mintable, justifiable pending record.

**Consequence — the brief's premise is inverted for S2:** `review-hold.ts`, `pending-store.ts`, the `pending` payload on `IngestBlockedByThreat`, `GET /api/ingest/resolutions`, justify, reject and `/preview` all **stay**. They are the KG's flow, hosted by the shared coordinator, and the provenance gate makes every minted token KG-origin by construction. The feature removes only a wiki-origin finding's ability to form a blocking verdict. No deletion, no re-home, no foundation seam.

**L14 (blocker + decision, during commit):** the pre-commit hook refused COMMIT 1. `pnpm run fallow:ci` reported **4 duplication clone groups introduced since main**, all attributed to the two new pin files: 58 lines x2 (`classifier-only-report.test.ts:53-110` / `provenance-survives-suppression.test.ts:77-123`), 9 lines x3 (`classifier-only-report.test.ts:78-86` / `cross-dimension-lint-order.test.ts:251-259` / `provenance-survives-suppression.test.ts:93-101`), 8 lines x2 (`classifier-only-report.test.ts:152-159` / `:182-189`), 7 lines x2 (`classifier-only-report.test.ts:180-186` / `provenance-survives-suppression.test.ts:209-212`). The hook audits the whole working tree against local `main`, not the staged index, so a docs-only commit is blocked by uncommitted test code that a later commit would carry. **Decision: dedupe by extraction, never `--no-verify`.** One shared fixture module plus in-file dedupe; `cross-dimension-lint-order.test.ts` is touched only if a clone group survives. The gate is the reason the commit is durable.

**L15 (S8 citation audit - supersedes the line numbers in L3, L10, L11 and L13):** every citation this feature rested on was re-established with `grep -n`, never by applying an offset. **The earlier judgment-based audit was discarded**: it claimed `api-resolutions.ts:129` was a comment and fabricated a citation to `packages/docs/tasks/wikipedia-markdown-compile.md`, a path that never existed in this tree (`ls` exit 2, `find` empty). A citation invented and then reported 'unverifiable' is the wrong-from-birth failure S8 describes.

Corrected citations, each the raw `grep -n` hit:

| Claim | Cited as | Actual |
| --- | --- | --- |
| `KNOWN_DIMENSIONS = ["wiki","kg"]` | `activation.ts:90` | **`packages/wiki/src/dimensions/activation.ts:128`** |
| findings fold over both dimension runs | `coordinator.ts:714` | **`packages/wiki/src/dimensions/coordinator.ts:845`** |
| single verdict producer's `HIGH` filter | `lint-verdict.ts:116` | **`packages/foundation/src/lint-verdict.ts:117`** |
| `LintResult` has no `dimension` field | `types.ts:34` | `packages/wiki/src/linter/types.ts:34` (holds) |
| `portFindings` maps KG findings | `kg/index.ts:870-886` | `packages/wiki/src/dimensions/kg/index.ts:870` (holds) |
| `threat` spread only when defined | `kg/index.ts:877` | **`packages/wiki/src/dimensions/kg/index.ts:876`** |
| contradiction fallback returning `stamped.id` | `review-hold.ts:147-148` | **`packages/wiki/src/dimensions/review-hold.ts:200`** |
| token minting | `pending-store.ts:415` | **`packages/wiki/src/services/resolution/pending-store.ts:252`** (`mintToken`); `TOKEN_PREFIX` at `:69`; called at `:326` |
| 409 for a blocked ingest | `api-resolutions.ts:129` | **`packages/api/src/host/api-resolutions.ts:125`** (`writeBlockedByThreat`); `code` at `:127`; call site `:151` |
| api serves `/api/ingest` from the wiki package | `api.ts:79` | `packages/api/src/host/api.ts:79` (holds) |
| KG refusal throw | `verdict-gate.ts:347-359` | **`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:350`** |
| `refuseUnlessClear` call site | `compile-chunks.ts:336` | **`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:309`** |
| KG `threat?: Threat` declaration | `findings.ts:117` | **`packages/llmwiki-kg/ts/src/core/lint/findings.ts:239`** |
| pending-resolution store directory | `constants.ts:469` | `packages/wiki/src/utils/constants.ts:469` (holds) |
| `holdPendingResolution` and its wiring | `service.ts:247` / `:563` | **`packages/wiki/src/services/ingest/service.ts:245`**; wiring at `:563` (holds) |
| the gate's allow-list and classifier attribution | not previously cited | `packages/wiki/src/dimensions/coordinator.ts:156` (`BLOCKING_DIMENSIONS`), `:167` (`CLASSIFIER_DIMENSION`) |

**Two verdict classes, kept separate as S8 requires.** *Verified mechanically by `grep -n`:* every row above. *Verified by reading a construct, not a line:* that the fold at `coordinator.ts:845` includes both dimension runs and the classifier's findings and feeds the single producer at `lint-verdict.ts:117`; that `refuseBeforeCommit` was the base's unconditional door for classifier findings (base `coordinator.ts:766-775`, called at base `:961-963`); that the blocking gate read provenance through an object-identity map and failed open, since that defect was **reproduced by a test** rather than inferred.

**The drift pattern is the finding:** `coordinator.ts` moved because this change edited it (714 to 845), but `activation.ts` (90 to 128) and `findings.ts` (117 to 225) were never touched by this branch and were **wrong from birth**. Arithmetic would have reproduced the first and hidden the second.

**Re-pointed again at the two-engines rebase (`515d25f0`), by `grep -n` and not by an offset:** `515d25f0` rewrote `packages/llmwiki-kg/ts/src/core/lint/findings.ts` (+34/−20), moving `readonly threat?: Threat;` from **225 to 239**. The file was untouched by this branch, so a path-level diff named it and said nothing about the line. Verified at `2b2be12a` (225) and in the rebased tree (239) with the same `grep -n "readonly threat"`.
