# kg-first-high-producer — the first production `HIGH` from the KG

Feature branch `feat/kg-first-high-producer`, base `main` = `5948d901`. Turns `kg.relationship-cycle` into the first production rule that emits `threat: "HIGH"`, so the durable acceptance store, the resolution tokens and the human-review gate fire on real rows for the first time.

## Specs

**S1 — The tier rule (user, verbatim).** "wiki tiene medium, kg tiene medium, high".

Operative consequences, as stated: wiki is `MEDIUM`-only and cannot block (`BLOCKING_DIMENSIONS = ["kg"]`); the KG may emit `MEDIUM` and `HIGH`; only `HIGH` blocks, and a `HIGH` block is a block **with human review**. Today zero production producers emit `HIGH`, so that gate has never fired.

The criterion that selects the rule, verbatim: a cycle over a type the stored declaration says is acyclic asserts that the model and the data contradict each other. It rests on positive stored facts — a declaration plus edges closing the cycle — so absence can never carry it, and no machine can decide which side is wrong. That is what human review exists for.

Acceptance: `kg.relationship-cycle` emits `threat: "HIGH"` in production, as one line in the existing finding literal. No KG rule becomes `severity: "error"`. `threatForSeverity` is not touched. No other rule's tier changes. Wiki emits no `HIGH`.

Population, derived from `RULE_ANCHORS` and reported by name: rules emitting `HIGH` before this unit = 0; after = 1 (`kg.relationship-cycle`).

**S2 — A red block must say that it is red.** Verbatim from the assignment: "A `HIGH` refusal currently carries `findingId/rule/subject/message` (`causeOf:323-330`) and `lint_kg` exposes no `threat` field — so a red block never states that it is red. Carry `threat` on the refusal cause and on the `lint_kg` finding payload, and pin it. This is not optional polish: it is the difference between a block a human can act on and one they cannot."

Acceptance: a `HIGH` refusal's cause carries `threat: "HIGH"`; the `lint_kg` finding payload exposes `threat`; both are pinned by tests that fail if the field is removed.

**S3 — Proven end to end on REAL rows.** Verbatim: "Prove it end to end on REAL rows. Re-point the fabricated fixture at `routes/ingest/compile-verdict-refusal.test.ts` at rows the detectors actually derive. An assertion that has never passed over real data is not a pin."

The chain, on existing seams: emit in the detector finding literal over real rows → `stampFindingIds` via `lint-stack.ts` → gate (`lint-kg`) → `lintVerdict` → `verdict-gate` → `refuseUnlessClear` → `IngestBlockedByVerdict` → `verdictRefusalDetail` → resolution token = the `kgf:` `findingId` in the refusal cause, recomputable by the same detectors → `acceptFinding` → `recordAcceptance` → `withoutAcceptedFindings` drops it → verdict `proceed`.

Acceptance: the blocking finding in `routes/ingest/compile-verdict-refusal.test.ts` is derived from rows the detectors read, not from a fabricated `KgIdentifiedFinding[]`; the refusal's `kgf:` token equals the `findingId` the same detectors recompute; accepting it by that token records an acceptance that `withoutAcceptedFindings` drops, and the same rows then yield `proceed`.

**S4 — The tier is the only behaviour that changed.** Verbatim: "A differential check that the tier is the only behaviour that changed. Under `MEDIUM`, the same rows must still `proceed`; under `HIGH`, `review`. Zero compensating changes to the detectors."

Acceptance: one test drives the same real rows twice and observes `proceed` under `MEDIUM` and `review` under `HIGH`, with the detectors unchanged between the two observations.

**S5 — Invariants that must not move.** `deriveFindingId` is unchanged: it hashes `[rule, class, subject, message]` plus `stackId` and `occurrence`, and does not hash threat, tier, severity or engine — which is why promoting a rule cannot orphan a stored acceptance. Do not edit the cycle rule's `message` or `class` to make a test pass: that DOES orphan every stored acceptance, silently. `threatForSeverity` (`packages/foundation/src/lint-threat.ts`) is not touched. `eslint-baseline.json` is not touched. Documentation is consult-only and is not edited.

**S6 — Out of scope, and why.** `subject_ambiguous` is gated on `anchor.rowAnchored`, true only for `kg.orphan-entity`, so it cannot fire for cycle findings and is not a precondition here; it remains a real defect for `kg.orphan-entity` and is its own unit, after — do not fix it in passing. Not this unit either: `A10`/`A8` tiers, the semantic engine, retrieval, and `classifyThreats` on the file-authority path.

## Tasks

- **T1** — S1-S6 — Author this feature document before the first source write. Route: `gentle-ai-worker`, surfaces `odd/tasks/kg-first-high-producer.md`. Commit: f08e1b9f.
- **T2** — S1 — Emit `threat: "HIGH"` in the `kg.relationship-cycle` finding literal: one line in the existing literal, no table entry, no new code path, no change to `threatForSeverity`. Test-first: RED test that the rule's finding carries `HIGH` (and that no other KG rule does). Route: `gentle-ai-worker`. Commit: a7dee820.
- **T3** — S2 — Carry `threat` on the refusal cause and on the `lint_kg` finding payload; pin both. Test-first: RED test that a `HIGH` refusal states its tier. Route: `gentle-ai-worker`. Commit: cf8672b2.
- **T4** — S3 — Re-point the fabricated fixture at rows the detectors derive, and drive the whole chain including the `kgf:` token, `acceptFinding`, `recordAcceptance` and `withoutAcceptedFindings` → `proceed`. Route: `gentle-ai-worker`. Commit: 18b607de.
- **T5** — S4 — Differential check over the same real rows: `MEDIUM` → `proceed`, `HIGH` → `review`, detectors untouched. Route: `gentle-ai-worker`. Commit: 18b607de.
- **T6** — S1/S2 — Stop the tree serving the claim that no production rule declares `HIGH`: both flow-surface registers now state the one producer, its trigger and its human review, and a parity guard keeps every served sentence in step with it. Added to this document after it was written. Route: `gentle-ai-worker`. Commit: 873cf613.
- **T7** — S1-S6, protected not covered — Run the house-rule gates nobody had run over the final tree (`lint`, `tsc --noEmit`, `typecheck:tests`, `fallow:ci`) and split the verdict-refusal suite back under the 400 effective-line cap without losing a case. Covers no `S#` directly: it protects S1-S6 by making the gates honest. Route: `gentle-ai-worker`. Commit: e07690ba (the split; this record ships in the docs commit after it).
- **T8** — S1-S6 — Independent verification, verdict per `S#`, against isolated state where the check mutates data. Route: `gentle-ai-verify` (never a worker that wrote the change). Commit: n/a — a verification produces no commit.
- **T9** — S1-S6 — Gate of record, alone on the host: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`; base is 1102 passed files / 7988 passed tests at `5948d901`; account for every file and every test; nothing committed after the gate. Route: `gentle-ai-verify`. Commit: n/a — a gate produces no commit.

## Log

- **L1** — user, verbatim: "wiki tiene medium, kg tiene medium, high"
- **L2** — Manager assignment, verbatim: "Create `odd/tasks/kg-first-high-producer.md` per ODD **before the first source write**, then give the blocking tier its first real producer. Gate alone, hand off." — "**`kg.relationship-cycle` becomes the first `HIGH`.** Not `A9`, not `domain-range` — a prior nomination of mine named a **health axis** (`A9`) instead of a finding rule, which is a category error; the eight-rule population was derived from `RULE_ANCHORS` (`accept-finding.ts:206-258`) with a totality test." — "**Push and merge are not yours.**"
- **L3** — constraint set from the assignment: gate of record alone with `$?` captured numerically and no `tee`; `TESTCONTAINERS_REUSE_ENABLE` and `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset; `pnpm run lint` is RED at base in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`, byte-identical to base and absent from the baseline — not ours, not fixed, not baselined, named; `vendor-contract.test.ts` SKIPs without `TYPESAFE_API_KEY` and is UNVERIFIED, not passed; a `Risk` line is mandatory, and a new blocking path is at least `item 3` if it can refuse an ingest a human did not previously have to review.
- **L4** — recon note: the referenced attachment `odd/tasks/recon-kg-high-producer` was not delivered as a file with the assignment, so every `path:line` in the assignment is re-verified against the checkout instead of trusted.
- **L5** — T4's design and the reciprocal recomputation it observed: the refusal named `kgf:e49a8e292e8cde8b`, and the same detector, re-run over the committed Stack, derived that identical id. The design is the world's ORDER — a document whose three edges commit BEFORE the declaration that calls the type acyclic exists, so the seeding compile is admitted; the declaration is then written; a SECOND document compiled with no injected reader makes the production read lint the whole Stack on the candidate write's transaction. The hex is a per-run observation and NOT reproducible: `deriveFindingId` hashes `stackId` first (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:79-82`) and `createStack` mints a fresh one per case, so the reproducible claim is the equality `refusal-named id === recomputed id`, which is what the case asserts.
- **L6** — T6's finding, recorded as T6 reported it and checked against the code it cites: the wiki ingest path can now mint a real `res_` hold for a KG `HIGH`. `packages/wiki/src/services/ingest/service.ts:604` supplies `holdPendingResolution` (`:276`), which the coordinator hands to `blockOnVerdict` (`packages/wiki/src/dimensions/coordinator.ts:743`) and awaits at `:997`, minting a `res_` token (`packages/wiki/src/services/resolution/pending-store.ts:69`), from the review refusal folded at `coordinator.ts:916` and thrown at `:919`. NO test drives that path end to end, so `reachableToday: false` on the three `pending_resolution_*` operations was softened into "NOT a verified absence" (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:279-291`) but NOT flipped. Whether it should be flipped is the Manager's decision, not this unit's.
- **L7** — the inherited lint RED, restated as inherited and not ours: `pnpm run lint` is RED at base in `packages/api/src/host/api-resolutions.test.ts` (`max-lines` 408, `max-lines-per-function` 52) and `test/services/preview-readonly.test.ts` (two `max-lines-per-function`, two boundary `no-restricted-imports`), byte-identical to base (`git diff 5948d901 -- <both>` is empty) and absent from `eslint-baseline.json`. Re-measured after T7's split: those six violations and nothing else.
